import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CatalogCache,
  analyzeCatalogOverlap,
  analyzeCatalogSemantics,
  buildCatalogExtraSegment,
  buildManifestCatalogs,
  buildSmartCatalogPlan,
  interleaveAndDedupeMetas,
  makeCatalogItemKey,
  materializeSmartPlanToRules,
  normalizeCatalogClusterKey,
  resolveManifestCatalogRoute,
  trimCatalogMeta,
  type RawCatalogSample,
} from './catalogs.ts';
import type { StreamHubConfig } from './config.ts';

test('normalizeCatalogClusterKey separates platform, intent, and genre cleanly', () => {
  assert.equal(
    normalizeCatalogClusterKey('movie', '🔥 Filmes Em Alta BR (HD)'),
    'movie:i:trending',
  );
  assert.equal(
    normalizeCatalogClusterKey('movie', 'Trending Movies 4K'),
    'movie:i:trending',
  );
  assert.equal(
    normalizeCatalogClusterKey('movie', 'Top 10 Netflix'),
    'movie:p:netflix|i:top10',
  );
  assert.equal(
    normalizeCatalogClusterKey('movie', 'Em Alta Netflix'),
    'movie:p:netflix|i:trending',
  );
  assert.equal(
    normalizeCatalogClusterKey('series', 'Lançamentos Netflix 1080p'),
    'series:p:netflix|i:releases',
  );
  assert.equal(
    normalizeCatalogClusterKey('series', 'HBO Max Séries'),
    'series:p:max',
  );

  // Verificação direta da regra crítica: Top 10 Netflix != Em Alta Netflix != Em Alta
  const top10Netflix = analyzeCatalogSemantics('movie', 'Top 10 Netflix');
  const trendingNetflix = analyzeCatalogSemantics('movie', 'Em Alta Netflix');
  const trendingGeneral = analyzeCatalogSemantics('movie', 'Em Alta');
  assert.notEqual(top10Netflix.clusterKey, trendingNetflix.clusterKey);
  assert.notEqual(trendingNetflix.clusterKey, trendingGeneral.clusterKey);
  assert.notEqual(top10Netflix.clusterKey, trendingGeneral.clusterKey);
});

test('buildManifestCatalogs maps home, search_only, and merged groups cleanly', () => {
  const cfg: StreamHubConfig = {
    addons: [
      { url: 'https://addon-a.example/manifest.json', name: 'Addon A' },
      { url: 'https://addon-b.example/manifest.json', name: 'Addon B' },
    ],
    resolutions: ['1080p'],
    allowUnknownRes: true,
    languageMode: 'prioritize_ptbr',
    strictMetaMatch: true,
    timeoutMs: 6500,
    catalogs: [
      {
        addonUrl: 'https://addon-a.example/manifest.json',
        type: 'movie',
        id: 'top_a',
        name: 'Top A',
        mode: 'home',
        mergeGroup: 'Populares BR',
      },
      {
        addonUrl: 'https://addon-b.example/manifest.json',
        type: 'movie',
        id: 'top_b',
        name: 'Top B',
        mode: 'home',
        mergeGroup: 'Populares BR',
      },
      {
        addonUrl: 'https://addon-b.example/manifest.json',
        type: 'series',
        id: 'search_s',
        name: 'Busca Séries',
        mode: 'search_only',
      },
    ],
  };

  const manifestCatalogs = buildManifestCatalogs(cfg);
  assert.equal(manifestCatalogs.length, 2);
  assert.deepEqual(manifestCatalogs[0], {
    type: 'movie',
    id: 'sh_grp_0',
    name: 'Populares BR',
    extra: [
      { name: 'skip', isRequired: false },
      { name: 'search', isRequired: false },
    ],
  });
  assert.deepEqual(manifestCatalogs[1], {
    type: 'series',
    id: 'sh_1',
    name: 'Busca Séries',
    extra: [{ name: 'search', isRequired: true }],
  });

  const resolvedGroup = resolveManifestCatalogRoute(cfg, 'movie', 'sh_grp_0.json');
  assert.ok(resolvedGroup);
  assert.equal(resolvedGroup.isMerged, true);
  assert.equal(resolvedGroup.rules.length, 2);
});

test('analyzeCatalogOverlap detects >=70% Szymkiewicz-Simpson duplicates across IMDb/TMDB IDs and flags dead catalogs', () => {
  const samples: RawCatalogSample[] = [
    {
      addonUrl: 'https://fast-rich.example/manifest.json',
      addonName: 'Addon Rico',
      type: 'movie',
      id: 'trending_rich',
      name: 'Trending Filmes',
      ok: true,
      latencyMs: 120,
      metas: [
        { id: 'tt0137523', type: 'movie', name: 'Fight Club', releaseInfo: '1999' },
        { id: 'tt0111161', type: 'movie', name: 'The Shawshank Redemption', releaseInfo: '1994' },
        { id: 'tt0468569', type: 'movie', name: 'The Dark Knight', releaseInfo: '2008' },
        { id: 'tt1375666', type: 'movie', name: 'Inception', releaseInfo: '2010' },
        { id: 'tt0816692', type: 'movie', name: 'Interstellar', releaseInfo: '2014' },
      ],
    },
    {
      addonUrl: 'https://clone-slow.example/manifest.json',
      addonName: 'Addon Clone',
      type: 'movie',
      id: 'popular_clone',
      name: 'Populares BR',
      ok: true,
      latencyMs: 650,
      metas: [
        { id: 'tmdb:550', type: 'movie', name: 'Fight Club', releaseInfo: '1999' },
        { id: 'tmdb:278', type: 'movie', name: 'The Shawshank Redemption', releaseInfo: '1994' },
        { id: 'tmdb:155', type: 'movie', name: 'The Dark Knight', releaseInfo: '2008' },
        { id: 'tmdb:27205', type: 'movie', name: 'Inception', releaseInfo: '2010' },
      ],
    },
    {
      addonUrl: 'https://dead.example/manifest.json',
      addonName: 'Addon Morto',
      type: 'movie',
      id: 'broken',
      name: 'Catálogo Offline',
      ok: false,
      latencyMs: 3500,
      error: 'Timeout',
      metas: [],
    },
  ];

  const report = analyzeCatalogOverlap(samples, Date.now());
  assert.equal(report.totalScanned, 3);
  assert.equal(report.uniqueCount, 1);
  assert.equal(report.duplicateCount, 1);
  assert.equal(report.deadCount, 1);

  assert.equal(report.items[0].recommendedAction, 'keep_home');
  assert.equal(report.items[0].exclusiveCount, 1);
  assert.equal(report.items[1].recommendedAction, 'duplicate');
  assert.equal(report.items[1].duplicateOf?.overlapPct, 100);
  assert.equal(report.items[1].duplicateOf?.id, 'trending_rich');
  assert.equal(report.items[2].recommendedAction, 'dead');
});

test('trimCatalogMeta strips heavy fields and truncates long descriptions', () => {
  const heavy = {
    id: 'tt0137523',
    type: 'movie',
    name: 'Clube da Luta',
    poster: 'https://img.example/poster.jpg',
    releaseInfo: '1999',
    imdbRating: 8.8,
    genres: ['Drama', 'Thriller', 'Action', 'Crime', 'Extra'],
    description: 'A'.repeat(240),
    videos: [{ id: 'ep1', title: 'Heavy array' }],
    cast: ['Brad Pitt', 'Edward Norton'],
    trailers: [{ source: 'xyz', type: 'Trailer' }],
  };

  const trimmed = trimCatalogMeta(heavy) as unknown as Record<string, unknown>;
  assert.ok(trimmed);
  assert.equal(trimmed.videos, undefined);
  assert.equal(trimmed.cast, undefined);
  assert.equal(trimmed.trailers, undefined);
  assert.equal((trimmed.genres as string[]).length, 4);
  assert.equal((trimmed.description as string).length, 160);
  assert.equal(trimmed.imdbRating, '8.8');
});

test('interleaveAndDedupeMetas interleaves sources evenly, dedupes ids, and trims to pageSize', () => {
  const listA = [
    { id: 'tt1', type: 'movie', name: 'A1' },
    { id: 'tt2', type: 'movie', name: 'A2' },
    { id: 'tt3', type: 'movie', name: 'A3' },
  ];
  const listB = [
    { id: 'tt2', type: 'movie', name: 'A2 Duplicate' },
    { id: 'tt4', type: 'movie', name: 'B2' },
    { id: 'tt5', type: 'movie', name: 'B3' },
  ];

  const combined = interleaveAndDedupeMetas([listA, listB], 4);
  assert.deepEqual(
    combined.map((m) => m.id),
    ['tt1', 'tt2', 'tt4', 'tt3'],
  );
});

test('CatalogCache honors fresh vs stale SWR windows and buildCatalogExtraSegment parses query params', () => {
  const cache = new CatalogCache(1000, 5000, 10);
  cache.set('k1', [{ id: 'tt1', type: 'movie', name: 'Item 1' }], 100);

  assert.equal(cache.getFresh('k1', 800)?.length, 1);
  assert.equal(cache.getFresh('k1', 1500), undefined);
  assert.equal(cache.getStale('k1', 1500)?.length, 1);
  assert.equal(cache.getStale('k1', 5500), undefined);

  assert.equal(buildCatalogExtraSegment(undefined, { search: 'fight club', skip: '20' }), 'search=fight%20club&skip=20');
  assert.equal(buildCatalogExtraSegment('skip=40.json', { search: 'ignored' }), 'skip=40');
});

test('buildSmartCatalogPlan keeps Top 10 Netflix, Em Alta Netflix, and Em Alta strictly separate while merging true equivalents', () => {
  const addonA = 'https://addon-a.example/manifest.json';
  const addonB = 'https://addon-b.example/manifest.json';

  const inputs = [
    {
      key: makeCatalogItemKey(addonA, 'movie', 'nfx_top10'),
      addonUrl: addonA,
      addonName: 'Addon A',
      type: 'movie',
      id: 'nfx_top10',
      defaultName: 'Top 10 Netflix',
    },
    {
      key: makeCatalogItemKey(addonB, 'movie', 'netflix_top_10'),
      addonUrl: addonB,
      addonName: 'Addon B',
      type: 'movie',
      id: 'netflix_top_10',
      defaultName: 'Netflix Top 10 Filmes (HD)',
    },
    {
      key: makeCatalogItemKey(addonA, 'movie', 'nfx_trending'),
      addonUrl: addonA,
      addonName: 'Addon A',
      type: 'movie',
      id: 'nfx_trending',
      defaultName: 'Em Alta Netflix',
    },
    {
      key: makeCatalogItemKey(addonB, 'movie', 'nfx_hot'),
      addonUrl: addonB,
      addonName: 'Addon B',
      type: 'movie',
      id: 'nfx_hot',
      defaultName: 'Trending Netflix',
    },
    {
      key: makeCatalogItemKey(addonA, 'movie', 'general_trending'),
      addonUrl: addonA,
      addonName: 'Addon A',
      type: 'movie',
      id: 'general_trending',
      defaultName: 'Em Alta',
    },
    {
      key: makeCatalogItemKey(addonB, 'movie', 'general_popular'),
      addonUrl: addonB,
      addonName: 'Addon B',
      type: 'movie',
      id: 'general_popular',
      defaultName: 'Filmes Populares BR',
    },
    {
      key: makeCatalogItemKey(addonA, 'movie', 'horror_pt'),
      addonUrl: addonA,
      addonName: 'Addon A',
      type: 'movie',
      id: 'horror_pt',
      defaultName: 'Filmes de Terror',
    },
    {
      key: makeCatalogItemKey(addonB, 'movie', 'horror_en'),
      addonUrl: addonB,
      addonName: 'Addon B',
      type: 'movie',
      id: 'horror_en',
      defaultName: 'Horror Movies',
    },
  ];

  const plan = buildSmartCatalogPlan(inputs);
  // Esperado: 4 prateleiras distintas, cada uma com 2 fontes mescladas
  assert.equal(plan.length, 4);

  const byName = new Map(plan.map((s) => [s.suggestedName, s]));
  assert.equal(byName.get('Top 10 · Netflix')?.items.length, 2);
  assert.equal(byName.get('Em Alta · Netflix')?.items.length, 2);
  assert.equal(byName.get('Populares e Em Alta')?.items.length, 2);
  assert.equal(byName.get('Terror')?.items.length, 2);

  const rules = materializeSmartPlanToRules(plan, 'home');
  assert.equal(rules.length, 8);
  assert.equal(rules.filter((r) => r.mergeGroup === 'Top 10 · Netflix').length, 2);
  assert.equal(rules.filter((r) => r.mergeGroup === 'Em Alta · Netflix').length, 2);
});

test('buildSmartCatalogPlan never auto-merges catalogs from the same addon and uses Raio-X overlap for obscure names without violating platform firewall', () => {
  const addonA = 'https://addon-a.example/manifest.json';
  const addonB = 'https://addon-b.example/manifest.json';

  const samples: RawCatalogSample[] = [
    {
      addonUrl: addonA,
      addonName: 'Addon A',
      type: 'movie',
      id: 'same_pop',
      name: 'Populares',
      ok: true,
      latencyMs: 100,
      metas: [
        { id: 'tt0137523', type: 'movie', name: 'Fight Club' },
        { id: 'tt0111161', type: 'movie', name: 'Shawshank' },
      ],
    },
    {
      addonUrl: addonA,
      addonName: 'Addon A',
      type: 'movie',
      id: 'same_trend',
      name: 'Em Alta',
      ok: true,
      latencyMs: 110,
      metas: [
        { id: 'tt0137523', type: 'movie', name: 'Fight Club' },
        { id: 'tt0111161', type: 'movie', name: 'Shawshank' },
      ],
    },
    {
      addonUrl: addonA,
      addonName: 'Addon A',
      type: 'movie',
      id: 'obscure_a',
      name: 'Seleção Especial 2026',
      ok: true,
      latencyMs: 120,
      metas: [
        { id: 'tt0468569', type: 'movie', name: 'The Dark Knight' },
        { id: 'tt1375666', type: 'movie', name: 'Inception' },
        { id: 'tt0816692', type: 'movie', name: 'Interstellar' },
        { id: 'tt0133093', type: 'movie', name: 'The Matrix' },
      ],
    },
    {
      addonUrl: addonB,
      addonName: 'Addon B',
      type: 'movie',
      id: 'obscure_b',
      name: 'Curadoria Semanal',
      ok: true,
      latencyMs: 140,
      metas: [
        { id: 'tt0468569', type: 'movie', name: 'The Dark Knight' },
        { id: 'tt1375666', type: 'movie', name: 'Inception' },
        { id: 'tt0816692', type: 'movie', name: 'Interstellar' },
        { id: 'tt0133093', type: 'movie', name: 'The Matrix' },
      ],
    },
    {
      addonUrl: addonB,
      addonName: 'Addon B',
      type: 'movie',
      id: 'prime_clone',
      name: 'Prime Video Seleção',
      ok: true,
      latencyMs: 150,
      metas: [
        { id: 'tt0468569', type: 'movie', name: 'The Dark Knight' },
        { id: 'tt1375666', type: 'movie', name: 'Inception' },
        { id: 'tt0816692', type: 'movie', name: 'Interstellar' },
        { id: 'tt0133093', type: 'movie', name: 'The Matrix' },
      ],
    },
  ];

  const report = analyzeCatalogOverlap(samples, Date.now());
  const inputs = samples.map((s) => ({
    key: makeCatalogItemKey(s.addonUrl, s.type, s.id),
    addonUrl: s.addonUrl,
    addonName: s.addonName || 'Addon',
    type: s.type,
    id: s.id,
    defaultName: s.name,
  }));

  const plan = buildSmartCatalogPlan(inputs, report);

  // same_pop e same_trend do mesmo addon NÃO devem se fundir
  const popShelf = plan.find((s) => s.items.some((i) => i.id === 'same_pop'));
  const trendShelf = plan.find((s) => s.items.some((i) => i.id === 'same_trend'));
  assert.ok(popShelf && trendShelf);
  assert.notEqual(popShelf.id, trendShelf.id);

  // obscure_a + obscure_b (addons diferentes, sem plataforma, 100% overlap) DEVEM se fundir
  const obscureShelf = plan.find((s) => s.items.some((i) => i.id === 'obscure_a'));
  assert.ok(obscureShelf);
  assert.equal(obscureShelf.items.length, 2);
  assert.equal(obscureShelf.items.some((i) => i.id === 'obscure_b'), true);

  // prime_clone (plataforma Prime Video) NÃO pode se fundir com catálogo genérico mesmo com 100% overlap
  const primeShelf = plan.find((s) => s.items.some((i) => i.id === 'prime_clone'));
  assert.ok(primeShelf);
  assert.equal(primeShelf.items.length, 1);
  assert.notEqual(primeShelf.id, obscureShelf.id);
});
