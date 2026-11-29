import axios from 'axios';
import {
  DEFAULT_CATALOG_PAGE_SIZE,
  getAddonCatalogEndpoint,
  swapPipeEncoding,
  type CatalogDisplayMode,
  type CatalogRule,
  type StreamHubConfig,
} from './config.ts';
import {
  extractAddonBlockSignal,
  fetchWithFallback,
  globalAddonCircuitBreaker,
} from './streamCache.ts';
import {
  analyzeCatalogSemantics,
  buildSmartCatalogPlan,
  cleanCatalogDisplayName,
  makeCatalogItemKey,
  materializeSmartPlanToRules,
  normalizeCatalogClusterKey,
  stripAccents,
  type CatalogDuplicateMatch,
  type CatalogOverlapPair,
  type CatalogRecommendedAction,
  type CatalogScanItemResult,
  type CatalogScanReport,
  type CatalogSemanticProfile,
  type SmartCatalogInput,
  type SmartCatalogShelfProposal,
} from './catalogShared.ts';
import { isTvCatalogRule } from './tvM3uShared.ts';

export {
  analyzeCatalogSemantics,
  buildSmartCatalogPlan,
  cleanCatalogDisplayName,
  makeCatalogItemKey,
  materializeSmartPlanToRules,
  normalizeCatalogClusterKey,
  type CatalogDuplicateMatch,
  type CatalogOverlapPair,
  type CatalogRecommendedAction,
  type CatalogScanItemResult,
  type CatalogScanReport,
  type CatalogSemanticProfile,
  type SmartCatalogInput,
  type SmartCatalogShelfProposal,
};

export interface StremioCatalogExtra {
  name: string;
  isRequired?: boolean;
  options?: string[];
  optionsLimit?: number;
}

export interface StremioManifestCatalog {
  type: string;
  id: string;
  name: string;
  extra?: StremioCatalogExtra[];
}

export interface ResolvedCatalogRoute {
  manifestCatalog: StremioManifestCatalog;
  rules: CatalogRule[];
  isMerged: boolean;
}

export interface CatalogMetaItem {
  id: string;
  type: string;
  name: string;
  poster?: string;
  posterShape?: string;
  background?: string;
  logo?: string;
  releaseInfo?: string;
  imdbRating?: string;
  genres?: string[];
  description?: string;
}

export interface CatalogScanTarget {
  addonUrl: string;
  addonName?: string;
  type: string;
  id: string;
  name: string;
}

export interface RawCatalogSample {
  addonUrl: string;
  addonName?: string;
  type: string;
  id: string;
  name: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
  metas: CatalogMetaItem[];
}

export const CATALOG_FRESH_TTL_MS = 15 * 60 * 1000;
export const CATALOG_STALE_TTL_MS = 6 * 60 * 60 * 1000;
export const CATALOG_MAX_ITEMS_DEFAULT = DEFAULT_CATALOG_PAGE_SIZE;
const CATALOG_FETCH_TIMEOUT_MS = 3800;
const SCAN_CONCURRENCY = 6;
const OVERLAP_DUPLICATE_THRESHOLD = 0.7;

function buildStremioExtra(mode: CatalogDisplayMode): StremioCatalogExtra[] {
  if (mode === 'search_only') {
    return [{ name: 'search', isRequired: true }];
  }
  return [
    { name: 'skip', isRequired: false },
    { name: 'search', isRequired: false },
  ];
}

export function resolveAllManifestCatalogRoutes(config: StreamHubConfig): ResolvedCatalogRoute[] {
  const rules = Array.isArray(config.catalogs) ? config.catalogs : [];
  if (rules.length === 0) return [];

  const routes: ResolvedCatalogRoute[] = [];
  const groupedIndices = new Map<string, number>();

  for (const rule of rules) {
    if (isTvCatalogRule(rule)) continue;
    const cleanGroup = rule.mergeGroup?.trim();
    if (cleanGroup) {
      const groupKey = `${rule.type.toLowerCase()}::${cleanGroup.toLowerCase()}`;
      const existingRouteIdx = groupedIndices.get(groupKey);
      if (existingRouteIdx !== undefined) {
        const existing = routes[existingRouteIdx];
        existing.rules.push(rule);
        if (rule.mode === 'home') {
          existing.manifestCatalog.extra = buildStremioExtra('home');
        }
        continue;
      }

      const routeIdx = routes.length;
      groupedIndices.set(groupKey, routeIdx);
      routes.push({
        manifestCatalog: {
          type: rule.type,
          id: `sh_grp_${routeIdx}`,
          name: cleanGroup,
          extra: buildStremioExtra(rule.mode),
        },
        rules: [rule],
        isMerged: true,
      });
    } else {
      const routeIdx = routes.length;
      routes.push({
        manifestCatalog: {
          type: rule.type,
          id: `sh_${routeIdx}`,
          name: rule.name,
          extra: buildStremioExtra(rule.mode),
        },
        rules: [rule],
        isMerged: false,
      });
    }
  }

  return routes;
}

export function buildManifestCatalogs(config: StreamHubConfig): StremioManifestCatalog[] {
  return resolveAllManifestCatalogRoutes(config).map((entry) => entry.manifestCatalog);
}

export function resolveManifestCatalogRoute(
  config: StreamHubConfig,
  type: string,
  catalogId: string,
): ResolvedCatalogRoute | null {
  const cleanId = catalogId.replace(/\.json$/i, '');
  const routes = resolveAllManifestCatalogRoutes(config);
  return (
    routes.find(
      (route) =>
        route.manifestCatalog.type === type && route.manifestCatalog.id === cleanId,
    ) || null
  );
}

export function trimCatalogMeta(rawMeta: unknown): CatalogMetaItem | null {
  if (!rawMeta || typeof rawMeta !== 'object' || Array.isArray(rawMeta)) return null;
  const obj = rawMeta as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  const type = typeof obj.type === 'string' ? obj.type.trim() : '';
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!id || !name) return null;

  const trimmed: CatalogMetaItem = {
    id,
    type: type || 'movie',
    name,
  };

  if (typeof obj.poster === 'string' && /^https?:\/\//i.test(obj.poster.trim())) {
    trimmed.poster = obj.poster.trim();
  }
  if (typeof obj.posterShape === 'string' && obj.posterShape.trim()) {
    trimmed.posterShape = obj.posterShape.trim();
  }
  if (typeof obj.background === 'string' && /^https?:\/\//i.test(obj.background.trim())) {
    trimmed.background = obj.background.trim();
  }
  if (typeof obj.logo === 'string' && /^https?:\/\//i.test(obj.logo.trim())) {
    trimmed.logo = obj.logo.trim();
  }
  if (typeof obj.releaseInfo === 'string' && obj.releaseInfo.trim()) {
    trimmed.releaseInfo = obj.releaseInfo.trim().slice(0, 24);
  } else if (typeof obj.year === 'number' && Number.isFinite(obj.year)) {
    trimmed.releaseInfo = String(obj.year);
  }
  if (typeof obj.imdbRating === 'string' && obj.imdbRating.trim()) {
    trimmed.imdbRating = obj.imdbRating.trim().slice(0, 10);
  } else if (typeof obj.imdbRating === 'number' && Number.isFinite(obj.imdbRating)) {
    trimmed.imdbRating = String(obj.imdbRating);
  }
  if (Array.isArray(obj.genres)) {
    const genres = obj.genres
      .filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
      .slice(0, 4)
      .map((g) => g.trim());
    if (genres.length > 0) {
      trimmed.genres = genres;
    }
  }
  if (typeof obj.description === 'string' && obj.description.trim()) {
    const desc = obj.description.trim();
    trimmed.description = desc.length > 160 ? `${desc.slice(0, 157)}...` : desc;
  }

  return trimmed;
}

export function parseCatalogMetasPayload(data: unknown): CatalogMetaItem[] {
  let resolved: unknown = data;
  if (typeof resolved === 'string') {
    try {
      resolved = JSON.parse(resolved);
    } catch {
      return [];
    }
  }
  if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) {
    return [];
  }
  const metasRaw = (resolved as { metas?: unknown }).metas;
  if (!Array.isArray(metasRaw)) return [];

  const result: CatalogMetaItem[] = [];
  const seenIds = new Set<string>();
  for (const item of metasRaw) {
    const meta = trimCatalogMeta(item);
    if (!meta || seenIds.has(meta.id)) continue;
    seenIds.add(meta.id);
    result.push(meta);
    if (result.length >= 100) break;
  }
  return result;
}

interface ItemFingerprint {
  idKey?: string;
  titleYearKey?: string;
}

function buildItemFingerprint(meta: CatalogMetaItem): ItemFingerprint {
  const lowerId = meta.id.toLowerCase();
  let idKey: string | undefined;
  const imdbMatch = lowerId.match(/^(tt\d{5,10})/);
  if (imdbMatch) {
    idKey = imdbMatch[1];
  } else if (/^(tmdb|kitsu|mal):\d+/i.test(lowerId)) {
    idKey = lowerId;
  } else if (lowerId) {
    idKey = lowerId;
  }

  const cleanTitle = stripAccents(meta.name)
    .toLowerCase()
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const yearMatch = (meta.releaseInfo || meta.name).match(/\b(19\d{2}|20\d{2})\b/);
  const year = yearMatch ? yearMatch[1] : '';
  const titleYearKey = cleanTitle ? (year ? `${cleanTitle}:${year}` : cleanTitle) : undefined;

  return { idKey, titleYearKey };
}

interface IndexedCatalogSample {
  sample: RawCatalogSample;
  fingerprints: ItemFingerprint[];
  idKeys: Set<string>;
  titleYearKeys: Set<string>;
}

function countIntersection(a: IndexedCatalogSample, b: IndexedCatalogSample): number {
  let matches = 0;
  for (const fp of a.fingerprints) {
    if (fp.idKey && b.idKeys.has(fp.idKey)) {
      matches += 1;
      continue;
    }
    if (fp.titleYearKey && b.titleYearKeys.has(fp.titleYearKey)) {
      matches += 1;
    }
  }
  return matches;
}

export function analyzeCatalogOverlap(
  samples: RawCatalogSample[],
  startedAt = Date.now(),
): CatalogScanReport {
  const indexed: IndexedCatalogSample[] = samples.map((sample) => {
    const fingerprints = sample.metas.map(buildItemFingerprint);
    const idKeys = new Set<string>();
    const titleYearKeys = new Set<string>();
    for (const fp of fingerprints) {
      if (fp.idKey) idKeys.add(fp.idKey);
      if (fp.titleYearKey) titleYearKeys.add(fp.titleYearKey);
    }
    return { sample, fingerprints, idKeys, titleYearKeys };
  });

  const duplicateMatches = new Array<CatalogDuplicateMatch | undefined>(indexed.length);
  const maxOverlapCounts = new Array<number>(indexed.length).fill(0);
  const overlapPairs: CatalogOverlapPair[] = [];

  for (let i = 0; i < indexed.length; i += 1) {
    const itemA = indexed[i];
    if (!itemA.sample.ok || itemA.sample.metas.length === 0) continue;

    for (let j = i + 1; j < indexed.length; j += 1) {
      const itemB = indexed[j];
      if (!itemB.sample.ok || itemB.sample.metas.length === 0) continue;
      if (itemA.sample.type !== itemB.sample.type) continue;

      const intersection = countIntersection(itemA, itemB);
      if (intersection === 0) continue;

      maxOverlapCounts[i] = Math.max(maxOverlapCounts[i], intersection);
      maxOverlapCounts[j] = Math.max(maxOverlapCounts[j], intersection);

      const minSize = Math.min(itemA.sample.metas.length, itemB.sample.metas.length);
      const overlapRatio = minSize > 0 ? intersection / minSize : 0;
      const overlapPct = Math.round(overlapRatio * 100);

      if (overlapPct >= 45) {
        overlapPairs.push({
          keyA: makeCatalogItemKey(itemA.sample.addonUrl, itemA.sample.type, itemA.sample.id),
          keyB: makeCatalogItemKey(itemB.sample.addonUrl, itemB.sample.type, itemB.sample.id),
          overlapPct,
        });
      }

      if (overlapRatio >= OVERLAP_DUPLICATE_THRESHOLD) {
        // Mantém o catálogo com mais itens; em empate, o mais rápido
        const aWins =
          itemA.sample.metas.length !== itemB.sample.metas.length
            ? itemA.sample.metas.length > itemB.sample.metas.length
            : itemA.sample.latencyMs <= itemB.sample.latencyMs;

        const loserIdx = aWins ? j : i;
        const winner = aWins ? itemA.sample : itemB.sample;

        const prev = duplicateMatches[loserIdx];
        if (!prev || overlapPct > prev.overlapPct) {
          duplicateMatches[loserIdx] = {
            addonUrl: winner.addonUrl,
            type: winner.type,
            id: winner.id,
            name: winner.name,
            overlapPct,
          };
        }
      }
    }
  }

  let uniqueCount = 0;
  let duplicateCount = 0;
  let deadCount = 0;

  const items: CatalogScanItemResult[] = indexed.map((entry, idx) => {
    const { sample } = entry;
    const itemCount = sample.metas.length;
    const duplicateOf = duplicateMatches[idx];
    const exclusiveCount = Math.max(0, itemCount - maxOverlapCounts[idx]);

    let recommendedAction: CatalogRecommendedAction = 'keep_home';
    if (!sample.ok || itemCount === 0) {
      recommendedAction = 'dead';
      deadCount += 1;
    } else if (duplicateOf) {
      recommendedAction = 'duplicate';
      duplicateCount += 1;
    } else {
      uniqueCount += 1;
    }

    return {
      addonUrl: sample.addonUrl,
      addonName: sample.addonName,
      type: sample.type,
      id: sample.id,
      name: sample.name,
      ok: sample.ok,
      latencyMs: sample.latencyMs,
      ...(sample.error ? { error: sample.error } : {}),
      itemCount,
      exclusiveCount,
      sampleTitles: sample.metas.slice(0, 4).map((m) => m.name),
      clusterKey: normalizeCatalogClusterKey(sample.type, sample.name),
      ...(duplicateOf ? { duplicateOf } : {}),
      recommendedAction,
    };
  });

  return {
    scannedAt: Date.now(),
    durationMs: Math.max(0, Date.now() - startedAt),
    totalScanned: items.length,
    uniqueCount,
    duplicateCount,
    deadCount,
    items,
    overlapPairs,
  };
}

function formatCatalogError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.code === 'ECONNABORTED') return 'Timeout';
    if (error.response?.status) return `HTTP ${error.response.status}`;
    if (error.code) return error.code;
  }
  return error instanceof Error ? error.message : 'Inacessível';
}

async function fetchUpstreamCatalogMetas(
  addonUrl: string,
  type: string,
  id: string,
  extraSegment?: string,
  timeoutMs = CATALOG_FETCH_TIMEOUT_MS,
): Promise<CatalogMetaItem[]> {
  const cooldown = globalAddonCircuitBreaker.getCooldown(addonUrl);
  if (cooldown) {
    const waitSec = Math.max(1, Math.ceil(cooldown.remainingMs / 1000));
    throw new Error(`Em pausa após ${cooldown.reason} (${waitSec}s)`);
  }

  const endpoint = getAddonCatalogEndpoint(addonUrl, type, id, extraSegment);
  try {
    const { data } = await fetchWithFallback(endpoint, timeoutMs);
    const metas = parseCatalogMetasPayload(data);
    if (metas.length === 0) {
      const swapped = swapPipeEncoding(endpoint);
      if (swapped) {
        try {
          const second = await fetchWithFallback(swapped, Math.min(timeoutMs, 2500));
          return parseCatalogMetasPayload(second.data);
        } catch {
          return [];
        }
      }
    }
    return metas;
  } catch (err) {
    const blockSignal = extractAddonBlockSignal(err);
    if (blockSignal) {
      globalAddonCircuitBreaker.recordBlock(addonUrl, blockSignal);
      throw err;
    }
    const swapped = swapPipeEncoding(endpoint);
    if (swapped) {
      const second = await fetchWithFallback(swapped, timeoutMs);
      return parseCatalogMetasPayload(second.data);
    }
    throw err;
  }
}

export async function scanCatalogsOverlap(
  targets: CatalogScanTarget[],
  timeoutMs = 3500,
): Promise<CatalogScanReport> {
  const startedAt = Date.now();
  const boundedTargets = targets.slice(0, 80);
  const samples: RawCatalogSample[] = new Array(boundedTargets.length);

  let cursor = 0;
  const workerCount = Math.min(SCAN_CONCURRENCY, Math.max(1, boundedTargets.length));

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < boundedTargets.length) {
      const idx = cursor;
      cursor += 1;
      const target = boundedTargets[idx];
      const itemStart = Date.now();

      try {
        const metas = await fetchUpstreamCatalogMetas(
          target.addonUrl,
          target.type,
          target.id,
          undefined,
          timeoutMs,
        );
        samples[idx] = {
          addonUrl: target.addonUrl,
          addonName: target.addonName,
          type: target.type,
          id: target.id,
          name: target.name,
          ok: true,
          latencyMs: Date.now() - itemStart,
          metas,
        };
      } catch (err) {
        samples[idx] = {
          addonUrl: target.addonUrl,
          addonName: target.addonName,
          type: target.type,
          id: target.id,
          name: target.name,
          ok: false,
          latencyMs: Date.now() - itemStart,
          error: formatCatalogError(err),
          metas: [],
        };
      }
    }
  });

  await Promise.all(workers);
  return analyzeCatalogOverlap(samples, startedAt);
}

interface CatalogCacheEntry {
  metas: CatalogMetaItem[];
  cachedAt: number;
}

export class CatalogCache {
  private readonly store = new Map<string, CatalogCacheEntry>();
  private readonly freshTtlMs: number;
  private readonly staleTtlMs: number;
  private readonly maxEntries: number;

  constructor(
    freshTtlMs = CATALOG_FRESH_TTL_MS,
    staleTtlMs = CATALOG_STALE_TTL_MS,
    maxEntries = 600,
  ) {
    this.freshTtlMs = freshTtlMs;
    this.staleTtlMs = staleTtlMs;
    this.maxEntries = maxEntries;
  }

  getFresh(key: string, now = Date.now()): CatalogMetaItem[] | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (now - entry.cachedAt <= this.freshTtlMs) {
      return entry.metas;
    }
    return undefined;
  }

  getStale(key: string, now = Date.now()): CatalogMetaItem[] | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (now - entry.cachedAt <= this.staleTtlMs) {
      return entry.metas;
    }
    this.store.delete(key);
    return undefined;
  }

  set(key: string, metas: CatalogMetaItem[], now = Date.now()): void {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldest = this.store.keys().next().value;
      if (oldest) this.store.delete(oldest);
    }
    this.store.set(key, { metas, cachedAt: now });
  }

  clear(): void {
    this.store.clear();
  }
}

export const globalCatalogCache = new CatalogCache();
const inFlightCatalogFetches = new Map<string, Promise<CatalogMetaItem[]>>();

export function clearCatalogCache(): void {
  globalCatalogCache.clear();
}

export function interleaveAndDedupeMetas(
  lists: CatalogMetaItem[][],
  pageSize: number,
): CatalogMetaItem[] {
  const merged: CatalogMetaItem[] = [];
  const seenIds = new Set<string>();
  const maxLen = lists.reduce((acc, arr) => Math.max(acc, arr.length), 0);

  for (let row = 0; row < maxLen; row += 1) {
    for (let col = 0; col < lists.length; col += 1) {
      const candidate = lists[col][row];
      if (!candidate || seenIds.has(candidate.id)) continue;
      seenIds.add(candidate.id);
      merged.push(candidate);
      if (merged.length >= pageSize) {
        return merged;
      }
    }
  }

  return merged;
}

export function buildCatalogExtraSegment(
  pathExtra?: string,
  queryParams?: Record<string, unknown>,
): string | undefined {
  if (pathExtra && pathExtra.trim()) {
    return pathExtra.replace(/\.json$/i, '').trim();
  }
  if (!queryParams) return undefined;
  const parts: string[] = [];
  for (const key of ['search', 'genre', 'skip']) {
    const val = queryParams[key];
    if (typeof val === 'string' && val.trim()) {
      parts.push(`${key}=${encodeURIComponent(val.trim())}`);
    }
  }
  return parts.length > 0 ? parts.join('&') : undefined;
}

export async function fetchAggregatedCatalog(
  config: StreamHubConfig,
  type: string,
  catalogId: string,
  extraSegment?: string,
  cache: CatalogCache = globalCatalogCache,
): Promise<CatalogMetaItem[]> {
  const route = resolveManifestCatalogRoute(config, type, catalogId);
  if (!route || route.rules.length === 0) {
    return [];
  }

  const pageSize = Math.min(
    50,
    Math.max(10, config.catalogPageSize ?? DEFAULT_CATALOG_PAGE_SIZE),
  );
  const rulesSig = route.rules.map((r) => `${r.addonUrl}|${r.type}|${r.id}`).join(';');
  const cacheKey = `${type}::${catalogId}::${extraSegment || ''}::${pageSize}::${rulesSig}`;

  const fresh = cache.getFresh(cacheKey);
  if (fresh) {
    return fresh;
  }

  const isGlobal = cache === globalCatalogCache;
  if (isGlobal) {
    const existingFlight = inFlightCatalogFetches.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const task = (async (): Promise<CatalogMetaItem[]> => {
    try {
      const settled = await Promise.allSettled(
        route.rules.map((rule) =>
          fetchUpstreamCatalogMetas(
            rule.addonUrl,
            rule.type,
            rule.id,
            extraSegment,
            CATALOG_FETCH_TIMEOUT_MS,
          ),
        ),
      );

      const lists: CatalogMetaItem[][] = [];
      let anySucceeded = false;
      for (const item of settled) {
        if (item.status === 'fulfilled') {
          anySucceeded = true;
          lists.push(item.value);
        }
      }

      if (!anySucceeded) {
        const stale = cache.getStale(cacheKey);
        return stale ?? [];
      }

      const combined = interleaveAndDedupeMetas(lists, pageSize);
      if (combined.length > 0) {
        cache.set(cacheKey, combined);
      } else {
        const stale = cache.getStale(cacheKey);
        if (stale && stale.length > 0) return stale;
      }
      return combined;
    } catch {
      return cache.getStale(cacheKey) ?? [];
    } finally {
      if (isGlobal) {
        inFlightCatalogFetches.delete(cacheKey);
      }
    }
  })();

  if (isGlobal) {
    inFlightCatalogFetches.set(cacheKey, task);
  }
  return task;
}
