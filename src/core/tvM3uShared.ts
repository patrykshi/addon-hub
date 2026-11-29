export interface TvCatalogLike {
  type: string;
  id?: string;
  name?: string;
}

export interface TvChannelEntry {
  addonIndex: number;
  addonName: string;
  addonUrl: string;
  catalogType: string;
  catalogId: string;
  catalogName: string;
  channelId: string;
  name: string;
  group: string;
  logo?: string;
  playPath: string;
}

export interface TvM3uAddonDiagnostic {
  addonName: string;
  addonUrl: string;
  catalogsCount: number;
  channelsCount: number;
  ok: boolean;
  error?: string;
}

export interface TvM3uSummary {
  generatedAt: number;
  durationMs: number;
  tvCatalogsCount: number;
  totalChannels: number;
  groups: Array<{ name: string; count: number }>;
  sampleChannels: Array<{
    name: string;
    group: string;
    logo?: string;
    addonName: string;
  }>;
  addons: TvM3uAddonDiagnostic[];
}

export type TvChannelProbeStatus = 'online' | 'offline';

export interface TvChannelProbeItem {
  addonIndex: number;
  addonName: string;
  catalogType: string;
  channelId: string;
  name: string;
  group: string;
  logo?: string;
  status: TvChannelProbeStatus;
  latencyMs: number;
  error?: string;
}

export interface TvChannelProbeReport {
  probedAt: number;
  durationMs: number;
  totalChannels: number;
  probedCount: number;
  onlineCount: number;
  offlineCount: number;
  truncated: boolean;
  channels: TvChannelProbeItem[];
}

const STRICT_TV_TYPES = new Set([
  'tv',
  'channel',
  'channels',
  'iptv',
  'livetv',
  'live_tv',
  'live-tv',
]);

const VOD_ONLY_TYPES = new Set(['movie', 'movies', 'series', 'anime', 'animes']);

const OTHER_TV_KEYWORD_REGEX =
  /\b(canais|canal|tv\s*ao\s*vivo|live\s*tv|iptv|televisao|televisão|channels?|abertos|tv\s*aberta)\b/i;

/**
 * Identifica se um catálogo/tipo de addon Stremio representa canais de TV ao vivo.
 * Nunca classifica catálogos VOD (`movie`, `series`, `anime`) como TV, evitando falsos positivos
 * como "Apple TV+" ou "Séries de TV".
 */
export function isTvCatalog(type: string, id = '', name = ''): boolean {
  const cleanType = type.trim().toLowerCase();
  if (!cleanType) return false;
  if (VOD_ONLY_TYPES.has(cleanType)) return false;
  if (STRICT_TV_TYPES.has(cleanType)) return true;

  if (cleanType === 'other' || cleanType === 'live') {
    const combined = `${id} ${name}`.trim();
    return OTHER_TV_KEYWORD_REGEX.test(combined);
  }
  return false;
}

export function isTvCatalogRule(cat: TvCatalogLike): boolean {
  return isTvCatalog(cat.type, cat.id || '', cat.name || '');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(encoded: string): Uint8Array {
  const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padding = (4 - (base64.length % 4)) % 4;
  const padded = base64 + '='.repeat(padding);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeTvChannelId(channelId: string): string {
  const bytes = new TextEncoder().encode(channelId);
  return bytesToBase64Url(bytes);
}

export function decodeTvChannelId(encoded: string): string | null {
  const clean = encoded.trim().replace(/\.(m3u8|ts|mp4)$/i, '');
  if (!clean || !/^[A-Za-z0-9_-]+$/.test(clean)) return null;
  try {
    const bytes = base64UrlToBytes(clean);
    const decoded = new TextDecoder().decode(bytes).trim();
    return decoded || null;
  } catch {
    return null;
  }
}

export function sanitizeM3uAttr(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeM3uTitle(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatM3uPlaylist(
  channels: TvChannelEntry[],
  baseOrigin: string,
  useProxy = false,
): string {
  const cleanOrigin = baseOrigin.trim().replace(/\/+$/, '');
  const lines: string[] = ['#EXTM3U'];

  for (const ch of channels) {
    const tvgId = sanitizeM3uAttr(ch.channelId);
    const tvgName = sanitizeM3uAttr(ch.name);
    const groupTitle = sanitizeM3uAttr(ch.group || 'TV ao Vivo');
    const displayTitle = sanitizeM3uTitle(ch.name || ch.channelId);
    const logoPart =
      ch.logo && /^https?:\/\//i.test(ch.logo)
        ? ` tvg-logo="${sanitizeM3uAttr(ch.logo)}"`
        : '';

    const suffix = useProxy ? '?proxy=1' : '';
    const streamUrl = `${cleanOrigin}${ch.playPath}${suffix}`;

    lines.push(
      `#EXTINF:-1 tvg-id="${tvgId}" tvg-name="${tvgName}"${logoPart} group-title="${groupTitle}",${displayTitle}`,
    );
    lines.push(streamUrl);
  }

  return `${lines.join('\n')}\n`;
}
