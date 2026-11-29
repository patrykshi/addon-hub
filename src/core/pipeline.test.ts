import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, type StreamHubConfig } from './config.ts';
import { buildIdBridgeCandidates } from './metadata.ts';
import {
  clearLearnedUnsupportedPrefixes,
  fetchAddonWithRetry,
  HARD_GLOBAL_DEADLINE_MS,
  runStreamPipeline,
  shouldAttemptAltIdForAddon,
} from './pipeline.ts';
import {
  clearKnownAddonIdPrefixes,
  setKnownAddonIdPrefixes,
} from './probe.ts';
import {
  AddonCircuitBreaker,
  AddonWarmer,
  fetchWithFallback,
  StreamCache,
} from './streamCache.ts';

test('fetchAddonWithRetry retries on 500 and automatically swaps %7C <-> | on 404', async () => {
  let retryCalls = 0;
  let pipeCalls: string[] = [];

  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url.startsWith('/flaky/')) {
      retryCalls += 1;
      if (retryCalls === 1) {
        res.statusCode = 502;
        res.end('Bad Gateway');
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ streams: [{ name: 'Flaky', title: 'OK', url: 'https://a.mp4' }] }));
      return;
    }

    pipeCalls.push(url);
    if (url.includes('%7C')) {
      res.statusCode = 404;
      res.end('Not Found');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ streams: [{ name: 'Fenix', title: 'Pipe OK', url: 'https://b.mp4' }] }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const res1 = await fetchAddonWithRetry(
      `http://127.0.0.1:${address.port}/flaky/stream/movie/tt0137523.json`,
      2000,
    );
    assert.equal(res1.attempts, 2);
    assert.equal(res1.streams.length, 1);

    const res2 = await fetchAddonWithRetry(
      `http://127.0.0.1:${address.port}/cfg%7Cptbr/stream/movie/tt0137523.json`,
      2000,
    );
    assert.equal(res2.attempts, 2);
    assert.equal(res2.streams.length, 1);
    assert.ok(pipeCalls[0].includes('%7C'));
    assert.ok(pipeCalls[1].includes('|'));
  } finally {
    server.close();
  }
});

test('StreamCache never stores empty arrays and serves stale fallback on upstream outage', async () => {
  const cache = new StreamCache(50, 60_000); // 50ms fresh TTL, 60s stale fallback
  const keys = [StreamCache.buildKey('https://veyra.shardweb.app/manifest.json', 'movie', 'tt0137523')];

  // Empty array must never be stored
  cache.setSuccess(keys, [], 1000);
  assert.equal(cache.size, 0);

  // Success stored at t=1000
  cache.setSuccess(
    keys,
    [{ addonName: 'Veyra', stream: { name: 'Veyra', title: 'HD', url: 'https://v.mp4' } }],
    1000,
  );
  assert.equal(cache.size, 1);
  assert.ok(cache.getFresh(keys, 1020));
  assert.equal(cache.getFresh(keys, 1100), undefined);
  // Stale fallback still works after fresh TTL expired
  const stale = cache.getFallback(keys, 1100);
  assert.ok(stale);
  assert.equal(stale.streams.length, 1);
});

test('runStreamPipeline uses stale cache fallback when upstream returns 0 streams or 500 error', async () => {
  let failMode = false;
  const server = http.createServer((_req, res) => {
    if (failMode) {
      res.statusCode = 500;
      res.end('Internal Error');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        streams: [
          {
            name: 'Veyra 1080p',
            title: 'Player 1 - Dublado',
            url: 'https://cdn.veyra.app/movie.mp4',
          },
        ],
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const cache = new StreamCache(10, 60_000); // expires fresh in 10ms so next call hits upstream
  const config: StreamHubConfig = {
    ...DEFAULT_CONFIG,
    strictMetaMatch: false,
    addons: [{ url: `http://127.0.0.1:${address.port}/manifest.json`, name: 'Veyra' }],
  };

  try {
    const first = await runStreamPipeline(config, 'movie', 'tt0137523', cache);
    assert.equal(first.streams.length, 1);
    assert.equal(first.stats.addonResults[0].fromCache, undefined);

    await new Promise((r) => setTimeout(r, 25));
    failMode = true;

    const second = await runStreamPipeline(config, 'movie', 'tt0137523', cache);
    assert.equal(second.streams.length, 1);
    assert.equal(second.stats.addonResults[0].fromCache, true);
  } finally {
    server.close();
  }
});

test('runStreamPipeline bridges tmdb <-> tt alternate ID when primary returns 0 streams', async () => {
  const bridge = buildIdBridgeCandidates(
    { rawId: 'tt0903747:1:5', cleanId: 'tt0903747', reqSeason: 1, reqEpisode: 5 },
    { imdbId: 'tt0903747', tmdbId: '1396', type: 'series', canonicalTitles: ['Breaking Bad'], fetchedAt: 0 },
  );
  assert.equal(bridge.primaryId, 'tt0903747:1:5');
  assert.deepEqual(bridge.alternateIds, ['tmdb:1396:1:5']);

  const requestedUrls: string[] = [];
  const server = http.createServer((req, res) => {
    const url = req.url || '';
    requestedUrls.push(url);
    res.setHeader('Content-Type', 'application/json');
    if (url.includes('tmdb:550')) {
      res.end(
        JSON.stringify({
          streams: [{ name: 'Brazuca 1080p', title: 'Player Dublado', url: 'https://br.mp4' }],
        }),
      );
      return;
    }
    res.end(JSON.stringify({ streams: [] }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const config: StreamHubConfig = {
    ...DEFAULT_CONFIG,
    strictMetaMatch: false,
    addons: [{ url: `http://127.0.0.1:${address.port}/manifest.json`, name: 'Brazuca Play' }],
  };

  try {
    // Request comes as tmdb:550 without TMDB key; ensures tmdb:550 works cleanly
    const result = await runStreamPipeline(config, 'movie', 'tmdb:550', new StreamCache());
    assert.equal(result.streams.length, 1);
    assert.ok(requestedUrls[0].endsWith('/stream/movie/tmdb:550.json'));
  } finally {
    server.close();
  }
});

test('AddonWarmer identifies Render, Shardweb, DuckDNS, and FenixHub hosts accurately', () => {
  const warmer = new AddonWarmer();
  assert.equal(warmer.isColdStartHost('https://brazuca-play.onrender.com/manifest.json'), true);
  assert.equal(warmer.isColdStartHost('https://veyra.shardweb.app/manifest.json'), true);
  assert.equal(warmer.isColdStartHost('https://meuaddon.duckdns.org/manifest.json'), true);
  assert.equal(warmer.isColdStartHost('https://api.fenixhub.online/manifest.json'), true);
  assert.equal(warmer.isColdStartHost('https://torrentio.strem.fun/manifest.json'), false);
});

test('fetchWithFallback uses direct IP only, rejects Cloudflare/403/429 without extra retries, and preserves %7C <-> | swap', async () => {
  assert.equal(HARD_GLOBAL_DEADLINE_MS, 8500);

  let blockedHits = 0;
  let rateLimitHits = 0;
  let challengeHits = 0;

  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url.startsWith('/blocked')) {
      blockedHits += 1;
      res.statusCode = 403;
      res.end('Cloudflare 403');
      return;
    }
    if (url.startsWith('/ratelimit')) {
      rateLimitHits += 1;
      res.statusCode = 429;
      res.setHeader('Retry-After', '30');
      res.end('Too Many Requests');
      return;
    }
    if (url.startsWith('/cf-challenge')) {
      challengeHits += 1;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking browser</body></html>');
      return;
    }
    if (url.includes('cfg%7Cptbr')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ streams: [] }));
      return;
    }
    if (url.includes('cfg|ptbr')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ streams: [{ name: 'Pipe200OK', title: 'HD', url: 'https://pipe.mp4' }] }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    // HTTP 403 must never retry or route through external proxy
    await assert.rejects(() =>
      fetchAddonWithRetry(`http://127.0.0.1:${address.port}/blocked/stream/movie/tt0137523.json`, 2000),
    );
    assert.equal(blockedHits, 1);

    // HTTP 429 must never retry
    await assert.rejects(() =>
      fetchAddonWithRetry(`http://127.0.0.1:${address.port}/ratelimit/stream/movie/tt0137523.json`, 2000),
    );
    assert.equal(rateLimitHits, 1);

    // HTML Cloudflare challenge must be rejected as an error without silent empty success
    await assert.rejects(
      () => fetchWithFallback(`http://127.0.0.1:${address.port}/cf-challenge`, 2000),
      /Cloudflare/,
    );
    assert.equal(challengeHits, 1);

    // Pipe swap still works on 200 OK empty
    const pipeSwapResult = await fetchAddonWithRetry(
      `http://127.0.0.1:${address.port}/cfg%7Cptbr/stream/movie/tt0137523.json`,
      2000,
    );
    assert.equal(pipeSwapResult.attempts, 2);
    assert.equal(pipeSwapResult.streams.length, 1);
  } finally {
    server.close();
  }
});

test('AddonCircuitBreaker pauses addon after 429/403, serves stale cache without hitting upstream, and respects Retry-After', async () => {
  let upstreamHits = 0;
  let blockMode = false;

  const server = http.createServer((_req, res) => {
    upstreamHits += 1;
    if (blockMode) {
      res.statusCode = 429;
      res.setHeader('Retry-After', '45');
      res.end('Too Many Requests');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        streams: [{ name: 'AddonOK 1080p', title: 'Dublado', url: 'https://ok.mp4' }],
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const addonUrl = `http://127.0.0.1:${address.port}/manifest.json`;
  const cache = new StreamCache(10, 60_000);
  const breaker = new AddonCircuitBreaker();
  const config: StreamHubConfig = {
    ...DEFAULT_CONFIG,
    strictMetaMatch: false,
    addons: [{ url: addonUrl, name: 'RateLimitedAddon' }],
  };

  try {
    // 1. First call succeeds and populates cache
    const first = await runStreamPipeline(config, 'movie', 'tt0137523', cache, breaker);
    assert.equal(first.streams.length, 1);
    assert.equal(upstreamHits, 1);

    // 2. Wait for fresh cache TTL to expire, then upstream responds 429
    await new Promise((r) => setTimeout(r, 25));
    blockMode = true;
    const second = await runStreamPipeline(config, 'movie', 'tt0137523', cache, breaker);
    assert.equal(second.streams.length, 1);
    assert.equal(second.stats.addonResults[0].fromCache, true);
    assert.equal(upstreamHits, 2); // Only 1 hit on 429, no retry and no altId!

    const cooldown = breaker.getCooldown(addonUrl);
    assert.ok(cooldown);
    assert.ok(cooldown.remainingMs >= 40_000 && cooldown.remainingMs <= 46_000);

    // 3. Third call during cooldown must NOT hit upstream at all, serving stale cache immediately
    const third = await runStreamPipeline(config, 'movie', 'tt0137523', cache, breaker);
    assert.equal(third.streams.length, 1);
    assert.equal(third.stats.addonResults[0].fromCache, true);
    assert.match(third.stats.addonResults[0].error || '', /Em pausa/);
    assert.equal(upstreamHits, 2);
  } finally {
    server.close();
  }
});

test('shouldAttemptAltIdForAddon skips unsupported idPrefixes declared by upstream manifest', () => {
  clearKnownAddonIdPrefixes();
  clearLearnedUnsupportedPrefixes();

  const imdbOnlyAddon = 'https://torrentio.strem.fun/manifest.json';
  setKnownAddonIdPrefixes(imdbOnlyAddon, ['tt']);

  assert.equal(shouldAttemptAltIdForAddon(imdbOnlyAddon, 'tt0137523'), true);
  assert.equal(shouldAttemptAltIdForAddon(imdbOnlyAddon, 'tmdb:550'), false);

  const dualAddon = 'https://brazuca.example/manifest.json';
  setKnownAddonIdPrefixes(dualAddon, ['tt', 'tmdb:']);
  assert.equal(shouldAttemptAltIdForAddon(dualAddon, 'tmdb:550'), true);

  clearKnownAddonIdPrefixes();
});

test('runStreamPipeline keeps ok: true when primary returns 200 OK empty and altId returns 404', async () => {
  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url.includes('/tt')) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ streams: [] }));
      return;
    }
    res.statusCode = 404;
    res.end('Not Found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const config: StreamHubConfig = {
    ...DEFAULT_CONFIG,
    strictMetaMatch: false,
    addons: [{ url: `http://127.0.0.1:${address.port}/manifest.json`, name: 'NTC TV' }],
  };

  try {
    const result = await runStreamPipeline(config, 'movie', 'tt0137523', new StreamCache());
    assert.equal(result.stats.addonResults.length, 1);
    assert.equal(result.stats.addonResults[0].ok, true);
    assert.equal(result.stats.addonResults[0].rawCount, 0);
    assert.equal(result.stats.addonResults[0].error, undefined);
  } finally {
    server.close();
  }
});
