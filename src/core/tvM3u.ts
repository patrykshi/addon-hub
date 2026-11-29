import dns from 'node:dns/promises';
import net from 'node:net';
import axios from 'axios';
import {
  STREMIO_CLIENT_HEADERS,
  getAddonCatalogEndpoint,
  getAddonStreamEndpoint,
  swapPipeEncoding,
  type AddonEntry,
  type StreamHubConfig,
} from './config.ts';
import type { StremioStream } from './matcher.ts';
import { fetchAddonWithRetry } from './pipeline.ts';
import { probeManyAddonManifests, type UpstreamCatalogDescriptor } from './probe.ts';
import {
  extractAddonBlockSignal,
  fetchWithFallback,
  globalAddonCircuitBreaker,
  sharedHttpAgent,
  sharedHttpsAgent,
} from './streamCache.ts';
import {
  encodeTvChannelId,
  formatM3uPlaylist,
  isTvCatalog,
  type TvChannelEntry,
  type TvChannelProbeItem,
  type TvChannelProbeReport,
  type TvM3uAddonDiagnostic,
  type TvM3uSummary,
} from './tvM3uShared.ts';

const TV_CATALOG_FETCH_TIMEOUT_MS = 12000;
const TV_STREAM_RESOLVE_TIMEOUT_MS = 20000;
const TV_PROBE_STREAM_RESOLVE_TIMEOUT_MS = 4500;
const TV_PROBE_HTTP_CHECK_TIMEOUT_MS = 3500;
const TV_PROBE_DEFAULT_MAX_CHANNELS = 24;
const TV_PROBE_HARD_MAX_CHANNELS = 40;
const TV_PROBE_CONCURRENCY = 6;
const MAX_CHANNELS_PER_CATALOG = 1500;
const MAX_TOTAL_M3U_CHANNELS = 3000;
const TV_PLAYLIST_CACHE_TTL_MS = 3 * 60 * 1000;
const TV_STREAM_CACHE_TTL_MS = 15 * 1000;
const TV_PROBE_CACHE_TTL_MS = 60 * 1000;

interface RawTvMeta {
  id: string;
  type: string;
  name: string;
  logo?: string;
  group?: string;
}

export interface ResolvedLiveStream {
  url: string;
  title?: string;
  proxyHeaders?: Record<string, string>;
  notWebReady?: boolean;
}

const ALLOWED_PROXY_HEADER_NAMES = new Set([
  'user-agent',
  'referer',
  'origin',
  'accept-language',
  'accept',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7 ULA
  if (
    lower.startsWith('fe8') ||
    lower.startsWith('fe9') ||
    lower.startsWith('fea') ||
    lower.startsWith('feb')
  ) {
    return true; // fe80::/10 link-local
  }
  const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped) {
    return isPrivateOrReservedIpv4(v4Mapped[1]);
  }
  return false;
}

export function isPrivateOrLoopbackIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateOrReservedIpv4(ip);
  if (family === 6) return isPrivateOrReservedIpv6(ip);
  return true;
}

export function isSafePublicHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!hostname) return false;
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname === 'metadata.google.internal' ||
      hostname === 'metadata' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      return false;
    }
    if (net.isIP(hostname) !== 0) {
      return !isPrivateOrLoopbackIp(hostname);
    }
    return true;
  } catch {
    return false;
  }
}

export async function verifyPublicDnsHost(rawUrl: string): Promise<boolean> {
  if (!isSafePublicHttpUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(hostname) !== 0) {
      return !isPrivateOrLoopbackIp(hostname);
    }
    const records = await dns.lookup(hostname, { all: true });
    if (!records || records.length === 0) return false;
    return records.every((rec) => !isPrivateOrLoopbackIp(rec.address));
  } catch {
    return false;
  }
}

export function sanitizeProxyHeaders(rawHeaders: unknown): Record<string, string> | undefined {
  if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    return undefined;
  }
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(rawHeaders as Record<string, unknown>)) {
    const lowerKey = key.trim().toLowerCase();
    if (!ALLOWED_PROXY_HEADER_NAMES.has(lowerKey)) continue;
    if (typeof val !== 'string') continue;
    const cleanVal = val.replace(/[\r\n]+/g, ' ').trim().slice(0, 512);
    if (!cleanVal) continue;
    clean[key.trim()] = cleanVal;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function pickBestLiveHttpStream(
  streams: StremioStream[],
  preferredIndex?: number,
  options?: { allowUnsafeUrlForTesting?: boolean },
): ResolvedLiveStream | null {
  const candidates: Array<{
    url: string;
    title?: string;
    proxyHeaders?: Record<string, string>;
    notWebReady?: boolean;
    score: number;
    originalIdx: number;
  }> = [];

  for (let i = 0; i < streams.length; i += 1) {
    const stream = streams[i];
    if (!stream || typeof stream.url !== 'string') continue;
    const rawUrl = stream.url.trim();
    if (!rawUrl) continue;

    const urlOk = options?.allowUnsafeUrlForTesting
      ? /^https?:\/\//i.test(rawUrl)
      : isSafePublicHttpUrl(rawUrl);
    if (!urlOk) continue;

    const combinedText = `${stream.name || ''} ${stream.title || ''} ${stream.description || ''} ${rawUrl}`.toLowerCase();
    let score = 0;
    if (/\.m3u8(\?|$)/i.test(rawUrl) || combinedText.includes('hls')) score += 40;
    if (/\.ts(\?|$)/i.test(rawUrl)) score += 20;
    if (/\b(1080p|fhd|full\s*hd)\b/.test(combinedText)) score += 15;
    else if (/\b(4k|2160p|uhd)\b/.test(combinedText)) score += 12;
    else if (/\b(720p|hd)\b/.test(combinedText)) score += 10;
    if (/\b(pt-?br|brasil|br|dublado)\b/.test(combinedText)) score += 10;

    const behaviorHints = stream.behaviorHints as
      | { notWebReady?: unknown; proxyHeaders?: { request?: unknown } }
      | undefined;
    const proxyHeaders = sanitizeProxyHeaders(behaviorHints?.proxyHeaders?.request);
    const notWebReady = behaviorHints?.notWebReady === true;

    candidates.push({
      url: rawUrl,
      title: stream.title || stream.name,
      proxyHeaders,
      notWebReady,
      score,
      originalIdx: i,
    });
  }

  if (candidates.length === 0) return null;

  if (
    typeof preferredIndex === 'number' &&
    Number.isInteger(preferredIndex) &&
    preferredIndex >= 0 &&
    preferredIndex < candidates.length
  ) {
    const chosen = candidates[preferredIndex];
    return {
      url: chosen.url,
      title: chosen.title,
      proxyHeaders: chosen.proxyHeaders,
      ...(chosen.notWebReady ? { notWebReady: true } : {}),
    };
  }

  candidates.sort((a, b) => b.score - a.score || a.originalIdx - b.originalIdx);
  const best = candidates[0];
  return {
    url: best.url,
    title: best.title,
    proxyHeaders: best.proxyHeaders,
    ...(best.notWebReady ? { notWebReady: true } : {}),
  };
}

export function parseTvCatalogMetas(data: unknown, maxItems = MAX_CHANNELS_PER_CATALOG): RawTvMeta[] {
  let resolved: unknown = data;
  if (typeof resolved === 'string') {
    try {
      resolved = JSON.parse(resolved.replace(/^\uFEFF+/, '').trim());
    } catch {
      return [];
    }
  }
  if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) {
    return [];
  }
  const metasRaw = (resolved as { metas?: unknown }).metas;
  if (!Array.isArray(metasRaw)) return [];

  const result: RawTvMeta[] = [];
  const seenIds = new Set<string>();

  for (const item of metasRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    const type = typeof obj.type === 'string' && obj.type.trim() ? obj.type.trim() : 'tv';
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);

    const logoRaw =
      typeof obj.logo === 'string' && /^https?:\/\//i.test(obj.logo.trim())
        ? obj.logo.trim()
        : typeof obj.poster === 'string' && /^https?:\/\//i.test(obj.poster.trim())
          ? obj.poster.trim()
          : undefined;

    let group: string | undefined;
    if (Array.isArray(obj.genres)) {
      const firstGenre = obj.genres.find(
        (g): g is string => typeof g === 'string' && g.trim().length > 0,
      );
      if (firstGenre) {
        group = firstGenre.trim().slice(0, 60);
      }
    }

    result.push({
      id,
      type,
      name: name.slice(0, 120),
      ...(logoRaw ? { logo: logoRaw } : {}),
      ...(group ? { group } : {}),
    });

    if (result.length >= maxItems) break;
  }

  return result;
}

async function fetchTvCatalogPage(
  addonUrl: string,
  type: string,
  catalogId: string,
  extraSegment?: string,
  timeoutMs = TV_CATALOG_FETCH_TIMEOUT_MS,
): Promise<RawTvMeta[]> {
  const cooldown = globalAddonCircuitBreaker.getCooldown(addonUrl);
  if (cooldown) {
    const waitSec = Math.max(1, Math.ceil(cooldown.remainingMs / 1000));
    throw new Error(`Em pausa após ${cooldown.reason} (${waitSec}s)`);
  }

  const endpoint = getAddonCatalogEndpoint(addonUrl, type, catalogId, extraSegment);
  try {
    const { data } = await fetchWithFallback(endpoint, timeoutMs);
    const metas = parseTvCatalogMetas(data);
    if (metas.length === 0) {
      const swapped = swapPipeEncoding(endpoint);
      if (swapped) {
        try {
          const second = await fetchWithFallback(swapped, Math.min(timeoutMs, 3000));
          return parseTvCatalogMetas(second.data);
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
      return parseTvCatalogMetas(second.data);
    }
    throw err;
  }
}

function formatTvFetchError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') return 'Timeout';
    if (error.response?.status) return `HTTP ${error.response.status}`;
    if (error.code) return error.code;
  }
  return error instanceof Error ? error.message : 'Inacessível';
}

interface CachedTvDataset {
  channels: TvChannelEntry[];
  summary: TvM3uSummary;
  cachedAt: number;
}

const tvDatasetCache = new Map<string, CachedTvDataset>();
const liveStreamResolveCache = new Map<
  string,
  { stream: ResolvedLiveStream; cachedAt: number }
>();
const tvProbeReportCache = new Map<
  string,
  { report: TvChannelProbeReport; cachedAt: number }
>();

export function clearTvM3uCache(): void {
  tvDatasetCache.clear();
  liveStreamResolveCache.clear();
  tvProbeReportCache.clear();
}

function buildDatasetCacheKey(config: StreamHubConfig, routePrefix: string): string {
  const addonsSig = config.addons.map((a) => `${a.url}|${a.name}`).join(';');
  return `${routePrefix}::${addonsSig}`;
}

export async function collectTvChannelsForConfig(
  config: StreamHubConfig,
  routePrefix: string,
  forceRefresh = false,
): Promise<{ channels: TvChannelEntry[]; summary: TvM3uSummary }> {
  const startedAt = Date.now();
  const cleanPrefix = routePrefix.replace(/\/+$/, '');
  const cacheKey = buildDatasetCacheKey(config, cleanPrefix);

  if (!forceRefresh) {
    const cached = tvDatasetCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt <= TV_PLAYLIST_CACHE_TTL_MS) {
      return { channels: cached.channels, summary: cached.summary };
    }
  }

  if (config.addons.length === 0) {
    return {
      channels: [],
      summary: {
        generatedAt: Date.now(),
        durationMs: 0,
        tvCatalogsCount: 0,
        totalChannels: 0,
        groups: [],
        sampleChannels: [],
        addons: [],
      },
    };
  }

  const probes = await probeManyAddonManifests(
    config.addons.map((a) => a.url),
    6500,
    forceRefresh,
  );
  const probeByUrl = new Map(probes.map((p) => [p.url, p]));

  interface TvCatalogTask {
    addon: AddonEntry;
    addonIndex: number;
    catalog: UpstreamCatalogDescriptor;
  }

  const tasks: TvCatalogTask[] = [];
  const addonDiagnostics = new Map<number, TvM3uAddonDiagnostic>();

  for (let idx = 0; idx < config.addons.length; idx += 1) {
    const addon = config.addons[idx];
    const probe = probeByUrl.get(addon.url);
    const tvCatalogs = (probe?.catalogs || []).filter(
      (cat) => !cat.searchRequired && isTvCatalog(cat.type, cat.id, cat.name),
    );
    if (tvCatalogs.length === 0) continue;

    addonDiagnostics.set(idx, {
      addonName: addon.name,
      addonUrl: addon.url,
      catalogsCount: tvCatalogs.length,
      channelsCount: 0,
      ok: true,
    });

    for (const catalog of tvCatalogs) {
      tasks.push({ addon, addonIndex: idx, catalog });
    }
  }

  const channels: TvChannelEntry[] = [];
  const seenChannelKeys = new Set<string>();
  const groupCounts = new Map<string, number>();

  // Limita concorrência a 4 requisições simultâneas para não sobrecarregar addons de TV
  let cursor = 0;
  const workerCount = Math.min(4, Math.max(1, tasks.length));
  const taskResults = new Array<{
    task: TvCatalogTask;
    ok: boolean;
    metas: RawTvMeta[];
    error?: string;
  }>(tasks.length);

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < tasks.length) {
      const i = cursor;
      cursor += 1;
      const task = tasks[i];
      try {
        const metas = await fetchTvCatalogPage(
          task.addon.url,
          task.catalog.type,
          task.catalog.id,
        );
        taskResults[i] = { task, ok: true, metas };
      } catch (err) {
        taskResults[i] = {
          task,
          ok: false,
          metas: [],
          error: formatTvFetchError(err),
        };
      }
    }
  });

  await Promise.all(workers);

  for (const res of taskResults) {
    if (!res) continue;
    const diag = addonDiagnostics.get(res.task.addonIndex);
    if (!res.ok) {
      if (diag && diag.channelsCount === 0) {
        diag.ok = false;
        diag.error = res.error;
      }
      continue;
    }

    for (const meta of res.metas) {
      if (channels.length >= MAX_TOTAL_M3U_CHANNELS) break;
      const channelType = meta.type || res.task.catalog.type || 'tv';
      const dedupeKey = `${res.task.addonIndex}::${channelType}::${meta.id}`;
      if (seenChannelKeys.has(dedupeKey)) continue;
      seenChannelKeys.add(dedupeKey);

      const group = meta.group || res.task.catalog.name || res.task.addon.name || 'TV ao Vivo';
      const encodedId = encodeTvChannelId(meta.id);
      const playPath = `${cleanPrefix}/tv/play/${res.task.addonIndex}/${encodeURIComponent(channelType)}/${encodedId}.m3u8`;

      channels.push({
        addonIndex: res.task.addonIndex,
        addonName: res.task.addon.name,
        addonUrl: res.task.addon.url,
        catalogType: channelType,
        catalogId: res.task.catalog.id,
        catalogName: res.task.catalog.name,
        channelId: meta.id,
        name: meta.name,
        group,
        ...(meta.logo ? { logo: meta.logo } : {}),
        playPath,
      });

      groupCounts.set(group, (groupCounts.get(group) || 0) + 1);
      if (diag) {
        diag.channelsCount += 1;
        diag.ok = true;
        delete diag.error;
      }
    }
  }

  const groups = Array.from(groupCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'pt-BR'));

  const summary: TvM3uSummary = {
    generatedAt: Date.now(),
    durationMs: Math.max(0, Date.now() - startedAt),
    tvCatalogsCount: tasks.length,
    totalChannels: channels.length,
    groups,
    sampleChannels: channels.slice(0, 12).map((ch) => ({
      name: ch.name,
      group: ch.group,
      ...(ch.logo ? { logo: ch.logo } : {}),
      addonName: ch.addonName,
    })),
    addons: Array.from(addonDiagnostics.values()),
  };

  if (channels.length > 0 || tasks.length > 0) {
    if (tvDatasetCache.size >= 100 && !tvDatasetCache.has(cacheKey)) {
      const oldest = tvDatasetCache.keys().next().value;
      if (oldest) tvDatasetCache.delete(oldest);
    }
    tvDatasetCache.set(cacheKey, {
      channels,
      summary,
      cachedAt: Date.now(),
    });
  }

  return { channels, summary };
}

export async function generateM3uPlaylistForConfig(
  config: StreamHubConfig,
  baseOrigin: string,
  routePrefix: string,
  options?: { forceRefresh?: boolean; useProxy?: boolean },
): Promise<{ content: string; summary: TvM3uSummary }> {
  const { channels, summary } = await collectTvChannelsForConfig(
    config,
    routePrefix,
    Boolean(options?.forceRefresh),
  );
  const content = formatM3uPlaylist(channels, baseOrigin, Boolean(options?.useProxy));
  return { content, summary };
}

export async function resolveLiveTvStream(
  addon: AddonEntry,
  type: string,
  channelId: string,
  streamIndex?: number,
  options?: { timeoutMs?: number; allowUnsafeUrlForTesting?: boolean },
): Promise<ResolvedLiveStream | null> {
  const allowUnsafe = Boolean(options?.allowUnsafeUrlForTesting);
  const cacheKey = `${addon.url}::${type}::${channelId}::${streamIndex ?? 'best'}::${allowUnsafe ? 'test' : 'prod'}`;
  const cached = liveStreamResolveCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt <= TV_STREAM_CACHE_TTL_MS) {
    return cached.stream;
  }

  const endpoint = getAddonStreamEndpoint(addon.url, type, channelId);
  const result = await fetchAddonWithRetry(
    endpoint,
    options?.timeoutMs ?? TV_STREAM_RESOLVE_TIMEOUT_MS,
  );
  const picked = pickBestLiveHttpStream(result.streams, streamIndex, {
    allowUnsafeUrlForTesting: allowUnsafe,
  });
  if (!picked) return null;

  if (liveStreamResolveCache.size >= 500 && !liveStreamResolveCache.has(cacheKey)) {
    const oldest = liveStreamResolveCache.keys().next().value;
    if (oldest) liveStreamResolveCache.delete(oldest);
  }
  liveStreamResolveCache.set(cacheKey, {
    stream: picked,
    cachedAt: Date.now(),
  });
  return picked;
}

async function checkStreamReachability(
  initialUrl: string,
  proxyHeaders: Record<string, string> | undefined,
  timeoutMs: number,
  allowUnsafeUrlForTesting = false,
): Promise<{ online: boolean; error?: string }> {
  const headers: Record<string, string> = {
    'User-Agent': STREMIO_CLIENT_HEADERS['User-Agent'],
    ...(proxyHeaders || {}),
  };

  let currentUrl = initialUrl;

  for (let hop = 0; hop <= 2; hop += 1) {
    if (!allowUnsafeUrlForTesting) {
      const safe = await verifyPublicDnsHost(currentUrl);
      if (!safe) {
        return { online: false, error: 'Endereço bloqueado' };
      }
    }

    const attemptProbe = async (method: 'HEAD' | 'GET') => {
      const reqHeaders = method === 'GET' ? { ...headers, Range: 'bytes=0-1023' } : headers;
      const res = await axios.request<NodeJS.ReadableStream>({
        method,
        url: currentUrl,
        headers: reqHeaders,
        timeout: timeoutMs,
        maxRedirects: 0,
        responseType: method === 'GET' ? 'stream' : 'text',
        httpAgent: sharedHttpAgent,
        httpsAgent: sharedHttpsAgent,
        validateStatus: () => true,
      });
      if (method === 'GET') {
        const bodyStream = res.data as (NodeJS.ReadableStream & { destroy?: () => void }) | undefined;
        bodyStream?.destroy?.();
      }
      return res;
    };

    try {
      let res = await attemptProbe('HEAD');
      if (res.status === 405 || res.status === 501 || res.status === 400 || res.status === 403) {
        res = await attemptProbe('GET');
      }

      if (
        res.status >= 300 &&
        res.status < 400 &&
        typeof res.headers.location === 'string' &&
        res.headers.location.trim()
      ) {
        if (hop === 2) {
          return { online: false, error: 'Muitos redirecionamentos' };
        }
        currentUrl = new URL(res.headers.location.trim(), currentUrl).toString();
        continue;
      }

      if (res.status >= 200 && res.status < 300) {
        return { online: true };
      }
      return { online: false, error: `HTTP ${res.status}` };
    } catch (err) {
      return { online: false, error: formatTvFetchError(err) };
    }
  }

  return { online: false, error: 'Inacessível' };
}

export interface ProbeTvChannelsOptions {
  maxChannels?: number;
  forceRefresh?: boolean;
  streamResolveTimeoutMs?: number;
  httpCheckTimeoutMs?: number;
  allowUnsafeUrlForTesting?: boolean;
}

/**
 * Executa uma sondagem rápida pelo servidor nos canais de TV detectados
 * para informar status visual simples (online/offline) antes da geração do link final.
 */
export async function probeTvChannelsForConfig(
  config: StreamHubConfig,
  routePrefix = '',
  options?: ProbeTvChannelsOptions,
): Promise<TvChannelProbeReport> {
  const startedAt = Date.now();
  const maxChannels = Math.min(
    TV_PROBE_HARD_MAX_CHANNELS,
    Math.max(1, Math.round(options?.maxChannels ?? TV_PROBE_DEFAULT_MAX_CHANNELS)),
  );
  const forceRefresh = Boolean(options?.forceRefresh);
  const allowUnsafe = Boolean(options?.allowUnsafeUrlForTesting);
  const resolveTimeoutMs = options?.streamResolveTimeoutMs ?? TV_PROBE_STREAM_RESOLVE_TIMEOUT_MS;
  const httpCheckTimeoutMs = options?.httpCheckTimeoutMs ?? TV_PROBE_HTTP_CHECK_TIMEOUT_MS;

  const addonsSig = config.addons.map((a) => `${a.url}|${a.name}`).join(';');
  const cacheKey = `${addonsSig}::${maxChannels}::${allowUnsafe ? 'test' : 'prod'}`;

  if (!forceRefresh) {
    const cached = tvProbeReportCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt <= TV_PROBE_CACHE_TTL_MS) {
      return cached.report;
    }
  }

  const { channels } = await collectTvChannelsForConfig(config, routePrefix, forceRefresh);
  if (channels.length === 0) {
    return {
      probedAt: Date.now(),
      durationMs: Math.max(0, Date.now() - startedAt),
      totalChannels: 0,
      probedCount: 0,
      onlineCount: 0,
      offlineCount: 0,
      truncated: false,
      channels: [],
    };
  }

  const targetChannels = channels.slice(0, maxChannels);
  const results = new Array<TvChannelProbeItem>(targetChannels.length);

  let cursor = 0;
  const workerCount = Math.min(TV_PROBE_CONCURRENCY, Math.max(1, targetChannels.length));

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < targetChannels.length) {
      const idx = cursor;
      cursor += 1;
      const ch = targetChannels[idx];
      const itemStart = Date.now();
      const addon = config.addons[ch.addonIndex];

      if (!addon) {
        results[idx] = {
          addonIndex: ch.addonIndex,
          addonName: ch.addonName,
          catalogType: ch.catalogType,
          channelId: ch.channelId,
          name: ch.name,
          group: ch.group,
          ...(ch.logo ? { logo: ch.logo } : {}),
          status: 'offline',
          latencyMs: Date.now() - itemStart,
          error: 'Addon ausente',
        };
        continue;
      }

      try {
        const resolved = await resolveLiveTvStream(addon, ch.catalogType, ch.channelId, undefined, {
          timeoutMs: resolveTimeoutMs,
          allowUnsafeUrlForTesting: allowUnsafe,
        });

        if (!resolved) {
          results[idx] = {
            addonIndex: ch.addonIndex,
            addonName: ch.addonName,
            catalogType: ch.catalogType,
            channelId: ch.channelId,
            name: ch.name,
            group: ch.group,
            ...(ch.logo ? { logo: ch.logo } : {}),
            status: 'offline',
            latencyMs: Date.now() - itemStart,
            error: 'Sem stream disponível',
          };
          continue;
        }

        const reachability = await checkStreamReachability(
          resolved.url,
          resolved.proxyHeaders,
          httpCheckTimeoutMs,
          allowUnsafe,
        );

        results[idx] = {
          addonIndex: ch.addonIndex,
          addonName: ch.addonName,
          catalogType: ch.catalogType,
          channelId: ch.channelId,
          name: ch.name,
          group: ch.group,
          ...(ch.logo ? { logo: ch.logo } : {}),
          status: reachability.online ? 'online' : 'offline',
          latencyMs: Date.now() - itemStart,
          ...(reachability.error ? { error: reachability.error } : {}),
        };
      } catch (err) {
        results[idx] = {
          addonIndex: ch.addonIndex,
          addonName: ch.addonName,
          catalogType: ch.catalogType,
          channelId: ch.channelId,
          name: ch.name,
          group: ch.group,
          ...(ch.logo ? { logo: ch.logo } : {}),
          status: 'offline',
          latencyMs: Date.now() - itemStart,
          error: formatTvFetchError(err),
        };
      }
    }
  });

  await Promise.all(workers);

  let onlineCount = 0;
  let offlineCount = 0;
  for (const item of results) {
    if (item.status === 'online') onlineCount += 1;
    else offlineCount += 1;
  }

  const report: TvChannelProbeReport = {
    probedAt: Date.now(),
    durationMs: Math.max(0, Date.now() - startedAt),
    totalChannels: channels.length,
    probedCount: results.length,
    onlineCount,
    offlineCount,
    truncated: channels.length > targetChannels.length,
    channels: results,
  };

  if (tvProbeReportCache.size >= 50 && !tvProbeReportCache.has(cacheKey)) {
    const oldest = tvProbeReportCache.keys().next().value;
    if (oldest) tvProbeReportCache.delete(oldest);
  }
  tvProbeReportCache.set(cacheKey, { report, cachedAt: Date.now() });

  return report;
}

/**
 * Reescreve URLs relativas dentro de uma playlist HLS (.m3u8) para URLs absolutas
 * baseadas no endpoint upstream original, permitindo playback fluido após proxy de cabeçalhos.
 */
export function rewriteHlsManifestUrls(manifestText: string, upstreamUrl: string): string {
  const lines = manifestText.split(/\r?\n/);
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/gi, (_match, rawUri: string) => {
          try {
            const resolved = new URL(rawUri, upstreamUrl).toString();
            return `URI="${resolved}"`;
          } catch {
            return `URI="${rawUri}"`;
          }
        });
      }
      try {
        return new URL(trimmed, upstreamUrl).toString();
      } catch {
        return line;
      }
    })
    .join('\n');
}
