import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUpstreamManifest, probeAddonManifest } from './probe.ts';

test('parseUpstreamManifest extracts name, logo, version, and resolves relative logo paths', () => {
  const result = parseUpstreamManifest(
    {
      id: 'com.torrentio.stremio',
      name: 'Torrentio',
      version: '0.0.15',
      logo: '/images/logo_v1.png',
      resources: ['stream'],
    },
    'https://torrentio.strem.fun/manifest.json',
  );

  assert.equal(result.valid, true);
  assert.equal(result.name, 'Torrentio');
  assert.equal(result.version, '0.0.15');
  assert.equal(result.logo, 'https://torrentio.strem.fun/images/logo_v1.png');
});

test('parseUpstreamManifest rejects non-manifest payloads and unsafe logo protocols', () => {
  assert.equal(parseUpstreamManifest({ foo: 'bar' }, 'https://example.com/manifest.json').valid, false);
  assert.equal(parseUpstreamManifest('<html>error</html>', 'https://example.com/manifest.json').valid, false);

  const xssLogo = parseUpstreamManifest(
    {
      id: 'org.test.addon',
      name: 'Test Addon',
      logo: 'javascript:alert(1)',
    },
    'https://example.com/manifest.json',
  );
  assert.equal(xssLogo.valid, true);
  assert.equal(xssLogo.logo, undefined);
});

test('probeAddonManifest marks invalid or unreachable URLs as inactive without throwing', async () => {
  const invalid = await probeAddonManifest('not-a-valid-url');
  assert.equal(invalid.active, false);
  assert.ok(invalid.error);

  const unreachable = await probeAddonManifest('http://127.0.0.1:1/manifest.json', 800);
  assert.equal(unreachable.active, false);
  assert.ok(unreachable.error);
});

test('parseUpstreamManifest extracts catalog descriptors and search extra metadata', () => {
  const result = parseUpstreamManifest(
    {
      id: 'com.catalog.addon',
      name: 'Catálogos BR',
      resources: ['catalog', 'stream'],
      catalogs: [
        {
          type: 'movie',
          id: 'br_trending',
          name: 'Em Alta BR',
          extra: [{ name: 'skip' }, { name: 'search', isRequired: false }],
        },
        {
          type: 'series',
          id: 'br_search',
          name: 'Busca Séries',
          extra: [{ name: 'search', isRequired: true }],
        },
        {
          type: 'movie',
          id: 'br_trending',
          name: 'Duplicado mesmo id',
        },
      ],
    },
    'https://catalogs.example/manifest.json',
  );

  assert.equal(result.valid, true);
  assert.deepEqual(result.catalogs, [
    {
      type: 'movie',
      id: 'br_trending',
      name: 'Em Alta BR',
      hasSearch: true,
    },
    {
      type: 'series',
      id: 'br_search',
      name: 'Busca Séries',
      hasSearch: true,
      searchRequired: true,
    },
  ]);
});

test('parseUpstreamManifest strips UTF-8 BOM and accepts minimal catalogs/types manifests', () => {
  const bomPayload = `\uFEFF  {"id":"org.bom.addon","name":"Addon BOM","types":["movie"]}`;
  const bomResult = parseUpstreamManifest(bomPayload, 'https://bom.example/manifest.json');
  assert.equal(bomResult.valid, true);
  assert.equal(bomResult.name, 'Addon BOM');

  const typesOnlyResult = parseUpstreamManifest(
    { types: ['movie', 'series'], catalogs: [{ type: 'movie', id: 'top', name: 'Top' }] },
    'https://types.example/manifest.json',
  );
  assert.equal(typesOnlyResult.valid, true);
  assert.equal(typesOnlyResult.catalogs?.length, 1);
});

test('probeAddonManifest handles BOM-prefixed text/plain JSON and swaps %7C/| on 404 manifest', async () => {
  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url === '/bom/manifest.json') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('\uFEFF{"id":"org.bom","name":"BOM Manifest","resources":["stream"]}');
      return;
    }
    if (url.includes('/cfg%7Cptbr/manifest.json')) {
      res.statusCode = 404;
      res.end('Not Found');
      return;
    }
    if (url.includes('/cfg|ptbr/manifest.json')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: 'org.pipe.addon',
          name: 'Pipe Addon',
          version: '1.2.0',
          catalogs: [{ type: 'movie', id: 'lancamentos', name: 'Lançamentos' }],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const bomProbe = await probeAddonManifest(
      `http://127.0.0.1:${address.port}/bom/manifest.json`,
      3000,
      true,
    );
    assert.equal(bomProbe.active, true);
    assert.equal(bomProbe.name, 'BOM Manifest');

    const pipeProbe = await probeAddonManifest(
      `http://127.0.0.1:${address.port}/cfg%7Cptbr/manifest.json`,
      3000,
      true,
    );
    assert.equal(pipeProbe.active, true);
    assert.equal(pipeProbe.name, 'Pipe Addon');
    assert.equal(pipeProbe.version, '1.2.0');
    assert.equal(pipeProbe.catalogs?.length, 1);
  } finally {
    server.close();
  }
});

test('parseUpstreamManifest extracts stream idPrefixes from resource object or top-level manifest', () => {
  const topLevel = parseUpstreamManifest(
    {
      id: 'com.torrentio.stremio',
      name: 'Torrentio',
      resources: ['stream'],
      idPrefixes: ['tt', 'kitsu'],
    },
    'https://torrentio.strem.fun/manifest.json',
  );
  assert.deepEqual(topLevel.idPrefixes, ['tt', 'kitsu']);

  const resourceLevel = parseUpstreamManifest(
    {
      id: 'com.custom.br',
      name: 'Custom BR',
      resources: [
        { name: 'catalog', types: ['movie'] },
        { name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt', 'tmdb:'] },
      ],
    },
    'https://custom.example/manifest.json',
  );
  assert.deepEqual(resourceLevel.idPrefixes, ['tt', 'tmdb:']);
});


