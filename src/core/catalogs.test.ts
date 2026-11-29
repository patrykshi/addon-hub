import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CatalogCache,
  appendDiscoveredCatalogRules,
  applyManualMergeGroup,
  buildCatalogExtraSegment,
  buildManifestCatalogs,
  dissolveManualMergeGroup,
  interleaveAndDedupeMetas,
  renameManualMergeGroup,
  resolveManifestCatalogRoute,
  trimCatalogMeta,
} from './catalogs.ts';
import type { StreamHubConfig } from './config.ts';

test('buildManifestCatalogs maps home, search_only, and manually merged groups cleanly', () => {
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

test('appendDiscoveredCatalogRules exposes all non-TV catalogs, preserves existing edits, and skips TV catalogs', () => {
  const addonA = 'https://addon-a.example/manifest.json';
  const existing = [
    {
      addonUrl: addonA,
      type: 'movie',
      id: 'pop',
      name: 'Meu Nome Editado',
      mode: 'home' as const,
    },
  ];

  const result = appendDiscoveredCatalogRules(existing, [
    { addonUrl: addonA, type: 'movie', id: 'pop', name: 'Populares Original' },
    { addonUrl: addonA, type: 'series', id: 'search_only', name: 'Buscar Séries', searchRequired: true },
    { addonUrl: addonA, type: 'tv', id: 'live_br', name: 'Canais Brasil' },
  ]);

  assert.equal(result.length, 2);
  assert.equal(result[0].name, 'Meu Nome Editado');
  assert.equal(result[1].id, 'search_only');
  assert.equal(result[1].mode, 'search_only');
});

test('manual merge helpers create, rename, and dissolve merge groups cleanly', () => {
  const addonA = 'https://addon-a.example/manifest.json';
  const addonB = 'https://addon-b.example/manifest.json';

  const initial = appendDiscoveredCatalogRules([], [
    { addonUrl: addonA, type: 'movie', id: 'm1', name: 'Populares A' },
    { addonUrl: addonB, type: 'movie', id: 'm2', name: 'Em Alta B' },
    { addonUrl: addonB, type: 'series', id: 's1', name: 'Séries B' },
  ]);

  const merged = applyManualMergeGroup(
    initial,
    [
      { addonUrl: addonA, type: 'movie', id: 'm1', name: 'Populares A' },
      { addonUrl: addonB, type: 'movie', id: 'm2', name: 'Em Alta B' },
    ],
    'Meus Filmes',
  );

  assert.equal(merged.filter((r) => r.mergeGroup === 'Meus Filmes').length, 2);
  assert.equal(merged.find((r) => r.id === 's1')?.mergeGroup, undefined);

  const renamed = renameManualMergeGroup(merged, 'movie', 'Meus Filmes', 'Filmes Favoritos');
  assert.equal(renamed.filter((r) => r.mergeGroup === 'Filmes Favoritos').length, 2);

  const dissolved = dissolveManualMergeGroup(renamed, 'movie', 'Filmes Favoritos');
  assert.equal(dissolved.length, 3);
  assert.equal(dissolved.every((r) => r.mergeGroup === undefined), true);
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

  assert.equal(
    buildCatalogExtraSegment(undefined, { search: 'fight club', skip: '20' }),
    'search=fight%20club&skip=20',
  );
  assert.equal(buildCatalogExtraSegment('skip=40.json', { search: 'ignored' }), 'skip=40');
});
