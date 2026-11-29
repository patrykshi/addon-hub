import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { resolveAllManifestCatalogRoutes } from './catalogs.ts';
import {
  appendDiscoveredCatalogRules,
  countResolvedCatalogShelves,
} from './catalogShared.ts';
import { DEFAULT_CONFIG, type StreamHubConfig } from './config.ts';
import { buildManifest } from './pipeline.ts';
import {
  clearTvM3uCache,
  generateM3uPlaylistForConfig,
  isSafePublicHttpUrl,
  parseTvCatalogMetas,
  pickBestLiveHttpStream,
  probeTvChannelsForConfig,
  rewriteHlsManifestUrls,
  sanitizeProxyHeaders,
} from './tvM3u.ts';
import {
  decodeTvChannelId,
  encodeTvChannelId,
  formatM3uPlaylist,
  isTvCatalog,
} from './tvM3uShared.ts';

test('isTvCatalog detects live TV types and never misclassifies VOD movie/series catalogs', () => {
  assert.equal(isTvCatalog('tv', 'br_tv', 'Canais Abertos'), true);
  assert.equal(isTvCatalog('channel', 'ch_sports', 'Esportes'), true);
  assert.equal(isTvCatalog('channels', 'all', 'All Channels'), true);
  assert.equal(isTvCatalog('iptv', 'br', 'Brasil'), true);
  assert.equal(isTvCatalog('other', 'live_br', 'TV ao Vivo Brasil'), true);
  assert.equal(isTvCatalog('other', 'doc_list', 'Documentários'), false);

  // Nunca classificar catálogos VOD como TV mesmo contendo "TV" no nome
  assert.equal(isTvCatalog('movie', 'apple_tv', 'Apple TV+ Populares'), false);
  assert.equal(isTvCatalog('series', 'tv_shows', 'Séries de TV Em Alta'), false);
  assert.equal(isTvCatalog('movie', 'pluto_tv', 'Pluto TV Filmes'), false);
  assert.equal(isTvCatalog('anime', 'tv_animes', 'Animes TV'), false);
});

test('TV catalogs are automatically disabled from Stremio manifest, routes, smart plan, and shelf counts', () => {
  const config: StreamHubConfig = {
    ...DEFAULT_CONFIG,
    addons: [{ url: 'https://hybrid.example.com/manifest.json', name: 'HybridTV' }],
    catalogs: [
      {
        addonUrl: 'https://hybrid.example.com/manifest.json',
        type: 'movie',
        id: 'pop_movies',
        name: 'Populares',
        mode: 'home',
      },
      {
        addonUrl: 'https://hybrid.example.com/manifest.json',
        type: 'tv',
        id: 'br_channels',
        name: 'Canais Brasil',
        mode: 'home',
      },
      {
        addonUrl: 'https://hybrid.example.com/manifest.json',
        type: 'channel',
        id: 'esportes',
        name: 'Esportes Ao Vivo',
        mode: 'home',
      },
    ],
  };

  const routes = resolveAllManifestCatalogRoutes(config);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].manifestCatalog.type, 'movie');

  const manifest = buildManifest(config);
  assert.equal(manifest.catalogs?.length, 1);
  assert.equal(manifest.catalogs?.[0].name, 'Populares');
  assert.ok(!manifest.types.includes('tv'));
  assert.ok(!manifest.types.includes('channel'));

  const counts = countResolvedCatalogShelves(config.catalogs);
  assert.equal(counts.totalShelves, 1);
  assert.equal(counts.homeShelves, 1);

  const exposedRules = appendDiscoveredCatalogRules([], [
    {
      addonUrl: 'https://hybrid.example.com/manifest.json',
      type: 'movie',
      id: 'pop_movies',
      name: 'Populares',
    },
    {
      addonUrl: 'https://hybrid.example.com/manifest.json',
      type: 'tv',
      id: 'br_channels',
      name: 'Canais Brasil',
    },
  ]);
  assert.equal(exposedRules.length, 1);
  assert.equal(exposedRules[0].type, 'movie');
});

test('encodeTvChannelId and decodeTvChannelId round-trip complex IDs and strip .m3u8 suffix', () => {
  const complexIds = ['br:globo/sp.hd?v=1', 'tv_sportv_2', 'canal ação #42'];
  for (const id of complexIds) {
    const encoded = encodeTvChannelId(id);
    assert.ok(/^[A-Za-z0-9_-]+$/.test(encoded));
    assert.equal(decodeTvChannelId(encoded), id);
    assert.equal(decodeTvChannelId(`${encoded}.m3u8`), id);
  }
  assert.equal(decodeTvChannelId('invalid/path!'), null);
});

test('formatM3uPlaylist emits sanitized #EXTM3U entries and supports proxy flag', () => {
  const m3u = formatM3uPlaylist(
    [
      {
        addonIndex: 0,
        addonName: 'TV Brasil',
        addonUrl: 'https://tv.example.com/manifest.json',
        catalogType: 'tv',
        catalogId: 'abertos',
        catalogName: 'Canais Abertos',
        channelId: 'globo"sp\nfake',
        name: 'Globo SP, HD\r\nExtra',
        group: 'Abertos "BR"',
        logo: 'https://cdn.example.com/globo.png',
        playPath: '/p/abc123/tv/play/0/tv/Z2xvYm8.m3u8',
      },
    ],
    'http://192.168.1.50:3000/',
    true,
  );

  assert.ok(m3u.startsWith('#EXTM3U\n'));
  assert.ok(
    m3u.includes(
      '#EXTINF:-1 tvg-id="globo\'sp fake" tvg-name="Globo SP, HD Extra" tvg-logo="https://cdn.example.com/globo.png" group-title="Abertos \'BR\'",Globo SP HD Extra',
    ),
  );
  assert.ok(m3u.includes('http://192.168.1.50:3000/p/abc123/tv/play/0/tv/Z2xvYm8.m3u8?proxy=1'));
});

test('isSafePublicHttpUrl and pickBestLiveHttpStream prefer HLS/HD and block SSRF/private targets', () => {
  assert.equal(isSafePublicHttpUrl('https://cdn.example.com/live/ch1.m3u8'), true);
  assert.equal(isSafePublicHttpUrl('http://127.0.0.1:8080/live.m3u8'), false);
  assert.equal(isSafePublicHttpUrl('http://localhost:3000/api/health'), false);
  assert.equal(isSafePublicHttpUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafePublicHttpUrl('http://192.168.1.10/stream.ts'), false);
  assert.equal(isSafePublicHttpUrl('http://10.0.0.5/stream.ts'), false);
  assert.equal(isSafePublicHttpUrl('http://metadata.google.internal/computeMetadata/v1/'), false);
  assert.equal(isSafePublicHttpUrl('javascript:alert(1)'), false);

  const picked = pickBestLiveHttpStream([
    { name: 'Torrent only', infoHash: 'abcdef1234567890' },
    { name: 'SSRF', url: 'http://169.254.169.254/latest/meta-data/' },
    { name: 'SD Stream', url: 'https://cdn.example.com/channel.mp4' },
    {
      name: 'FHD HLS BR',
      title: '1080p PT-BR',
      url: 'https://cdn.example.com/live/master.m3u8',
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: {
          request: {
            Referer: 'https://player.example.com/',
            'User-Agent': 'CustomTV/1.0',
            Authorization: 'Bearer should-not-pass',
          },
        },
      } as Record<string, unknown>,
    },
  ]);

  assert.ok(picked);
  assert.equal(picked.url, 'https://cdn.example.com/live/master.m3u8');
  assert.equal(picked.notWebReady, true);
  assert.deepEqual(picked.proxyHeaders, {
    Referer: 'https://player.example.com/',
    'User-Agent': 'CustomTV/1.0',
  });
  assert.equal(sanitizeProxyHeaders({ Cookie: 'secret=1' }), undefined);
});

test('rewriteHlsManifestUrls resolves relative playlist segments and EXT-X-KEY URIs', () => {
  const raw = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key"',
    '#EXTINF:6.0,',
    'seg_001.ts',
    '#EXTINF:6.0,',
    '/abs/seg_002.ts',
  ].join('\n');

  const rewritten = rewriteHlsManifestUrls(raw, 'https://stream.example.com/live/ch1/index.m3u8');
  assert.ok(rewritten.includes('URI="https://stream.example.com/live/ch1/keys/enc.key"'));
  assert.ok(rewritten.includes('https://stream.example.com/live/ch1/seg_001.ts'));
  assert.ok(rewritten.includes('https://stream.example.com/abs/seg_002.ts'));
});

test('parseTvCatalogMetas supports >100 channels and preserves logos and genres', () => {
  const metas = Array.from({ length: 140 }, (_, i) => ({
    id: `ch_${i}`,
    type: 'tv',
    name: `Canal ${i + 1}`,
    logo: `https://img.example.com/${i}.png`,
    genres: ['Esportes'],
  }));
  const parsed = parseTvCatalogMetas({ metas });
  assert.equal(parsed.length, 140);
  assert.equal(parsed[0].group, 'Esportes');
  assert.equal(parsed[0].logo, 'https://img.example.com/0.png');
});

test('generateM3uPlaylistForConfig converts TV catalogs from hybrid addon into M3U and skips movie catalogs', async () => {
  clearTvM3uCache();
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/manifest.json') {
      res.end(
        JSON.stringify({
          id: 'test.hybrid.tv',
          version: '1.0.0',
          name: 'Hybrid TV Test',
          resources: ['catalog', 'stream'],
          types: ['movie', 'tv'],
          catalogs: [
            { type: 'movie', id: 'popular_movies', name: 'Filmes Populares' },
            { type: 'tv', id: 'br_live', name: 'Canais Brasil' },
          ],
        }),
      );
      return;
    }
    if (req.url === '/catalog/tv/br_live.json') {
      res.end(
        JSON.stringify({
          metas: [
            {
              id: 'br:globo',
              type: 'tv',
              name: 'Globo HD',
              poster: 'https://cdn.example.com/globo.png',
              genres: ['Abertos'],
            },
            {
              id: 'br:espn',
              type: 'tv',
              name: 'ESPN Brasil',
              genres: ['Esportes'],
            },
          ],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const addonUrl = `http://127.0.0.1:${address.port}/manifest.json`;

  try {
    const config: StreamHubConfig = {
      ...DEFAULT_CONFIG,
      addons: [{ url: addonUrl, name: 'Hybrid TV Test' }],
    };

    const { content, summary } = await generateM3uPlaylistForConfig(
      config,
      'http://192.168.1.50:3000',
      '/p/profile_test_1234567890',
      { forceRefresh: true },
    );

    assert.equal(summary.tvCatalogsCount, 1);
    assert.equal(summary.totalChannels, 2);
    assert.equal(summary.groups.length, 2);
    assert.ok(content.includes('#EXTM3U'));
    assert.ok(content.includes('Globo HD'));
    assert.ok(content.includes('ESPN Brasil'));
    assert.ok(content.includes('group-title="Abertos"'));
    assert.ok(content.includes('group-title="Esportes"'));
    assert.ok(content.includes('http://192.168.1.50:3000/p/profile_test_1234567890/tv/play/0/tv/'));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    clearTvM3uCache();
  }
});

test('probeTvChannelsForConfig reports online/offline per channel and blocks private stream hosts by default', async () => {
  clearTvM3uCache();
  let baseUrl = '';

  const server = http.createServer((req, res) => {
    if (req.url === '/manifest.json') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: 'test.probe.tv',
          version: '1.0.0',
          name: 'Probe TV Addon',
          resources: ['catalog', 'stream'],
          types: ['tv'],
          catalogs: [{ type: 'tv', id: 'live_br', name: 'Canais Brasil' }],
        }),
      );
      return;
    }
    if (req.url === '/catalog/tv/live_br.json') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          metas: [
            { id: 'ch_ok', type: 'tv', name: 'Globo HD', genres: ['Abertos'] },
            { id: 'ch_404', type: 'tv', name: 'Canal Fora', genres: ['Esportes'] },
            { id: 'ch_empty', type: 'tv', name: 'Sem Fonte', genres: ['Filmes'] },
          ],
        }),
      );
      return;
    }
    if (req.url === '/stream/tv/ch_ok.json') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ streams: [{ name: 'HLS', url: `${baseUrl}/live/ok.m3u8` }] }));
      return;
    }
    if (req.url === '/stream/tv/ch_404.json') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ streams: [{ name: 'HLS', url: `${baseUrl}/live/missing.m3u8` }] }));
      return;
    }
    if (req.url === '/stream/tv/ch_empty.json') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ streams: [] }));
      return;
    }
    if (req.url === '/live/ok.m3u8') {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.statusCode = 200;
      res.end('#EXTM3U\n#EXT-X-VERSION:3\n');
      return;
    }
    res.statusCode = 404;
    res.end('Not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const config: StreamHubConfig = {
      ...DEFAULT_CONFIG,
      addons: [{ url: `${baseUrl}/manifest.json`, name: 'Probe TV Addon' }],
    };

    const report = await probeTvChannelsForConfig(config, '', {
      forceRefresh: true,
      allowUnsafeUrlForTesting: true,
    });

    assert.equal(report.totalChannels, 3);
    assert.equal(report.probedCount, 3);
    assert.equal(report.onlineCount, 1);
    assert.equal(report.offlineCount, 2);
    assert.equal(report.channels.find((c) => c.channelId === 'ch_ok')?.status, 'online');
    assert.equal(report.channels.find((c) => c.channelId === 'ch_404')?.status, 'offline');
    assert.equal(report.channels.find((c) => c.channelId === 'ch_empty')?.status, 'offline');

    // Modo produção (padrão) bloqueia URLs loopback/privadas para proteger contra SSRF
    const prodReport = await probeTvChannelsForConfig(config, '', { forceRefresh: true });
    assert.equal(prodReport.onlineCount, 0);
    assert.equal(prodReport.offlineCount, 3);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    clearTvM3uCache();
  }
});
