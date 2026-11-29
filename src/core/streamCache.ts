import http from 'node:http';
import https from 'node:https';
import axios from 'axios';
import { STREMIO_CLIENT_HEADERS, type AddonEntry } from './config.ts';
import type { RawAddonStream } from './matcher.ts';

export const sharedHttpAgent = new http.Agent({
  keepAlive: true,
  maxSockets: 64,
});

export const sharedHttpsAgent = new https.Agent({
  keepAlive: true,
  rejectUnauthorized: false,
  maxSockets: 64,
});

function isLocalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

const NATIVE_FETCH_RETRY_NET_CODES = new Set([
  'ECONNRESET',
  'EPROTO',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

function shouldTryNativeFetchFallback(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  if (
    error.code === 'ERR_CANCELED' ||
    error.code === 'ECONNABORTED' ||
    error.code === 'ETIMEDOUT'
  ) {
    return false;
  }
  // Nunca repetir imediatamente em 401/403/429 para evitar disparar alertas de abuso/rate limit
  if (error.response?.status !== undefined) {
    return false;
  }
  return typeof error.code === 'string' && NATIVE_FETCH_RETRY_NET_CODES.has(error.code);
}

export function isHtmlChallengePayload(data: unknown): boolean {
  if (typeof data !== 'string') return false;
  const trimmed = data.replace(/^\uFEFF+/, '').trim().toLowerCase();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.includes('just a moment...') ||
    trimmed.includes('cf-browser-verification') ||
    trimmed.includes('attention required! | cloudflare')
  );
}

function isValidStremioPayload(data: unknown, targetUrl = ''): boolean {
  if (!data) return false;
  const isManifestRequest = /\/manifest\.json(?:$|\?)/i.test(targetUrl);

  let resolved: unknown = data;
  if (typeof resolved === 'string') {
    const trimmed = resolved.replace(/^\uFEFF+/, '').trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
    try {
      resolved = JSON.parse(trimmed);
    } catch {
      return false;
    }
  }

  if (Array.isArray(resolved)) return true;
  if (resolved && typeof resolved === 'object') {
    const obj = resolved as {
      streams?: unknown;
      metas?: unknown;
      id?: unknown;
      name?: unknown;
      resources?: unknown;
      catalogs?: unknown;
      types?: unknown;
    };
    if (Array.isArray(obj.streams) || Array.isArray(obj.metas)) return true;
    if (
      isManifestRequest &&
      (typeof obj.id === 'string' ||
        typeof obj.name === 'string' ||
        Array.isArray(obj.resources) ||
        Array.isArray(obj.catalogs) ||
        Array.isArray(obj.types))
    ) {
      return true;
    }
  }
  return false;
}

async function tryNativeFetchJson(
  url: string,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<unknown | null> {
  if (typeof globalThis.fetch !== 'function' || isLocalUrl(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 3500));
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await globalThis.fetch(url, {
      method: 'GET',
      headers: STREMIO_CLIENT_HEADERS,
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (isHtmlChallengePayload(text)) return null;
    if (!isValidStremioPayload(text, url)) return null;
    try {
      return JSON.parse(text.replace(/^\uFEFF+/, '').trim());
    } catch {
      return text;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Executa requisição direta sempre a partir do IP do próprio servidor (sem proxies públicos
 * de terceiros que trocam o IP de saída e derrubam tokens/contas de addons).
 */
export async function fetchWithFallback(
  url: string,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<{ data: unknown; viaProxy: false }> {
  let caughtOrChallengeError: unknown = null;
  let directWasHtmlChallenge = false;

  try {
    const response = await axios.get<unknown>(url, {
      timeout: timeoutMs,
      signal: externalSignal,
      headers: STREMIO_CLIENT_HEADERS,
      httpAgent: sharedHttpAgent,
      httpsAgent: sharedHttpsAgent,
    });

    if (!isHtmlChallengePayload(response.data)) {
      return { data: response.data, viaProxy: false };
    }

    directWasHtmlChallenge = true;
    caughtOrChallengeError = new Error('Bloqueio HTML/Cloudflare retornado pelo servidor');
  } catch (directError) {
    caughtOrChallengeError = directError;
    if (externalSignal?.aborted || !shouldTryNativeFetchFallback(directError)) {
      throw directError;
    }
  }

  // Tenta Node native fetch (TLS/HTTP2 moderno, mesmo IP local) apenas em falha TLS/socket ou desafio HTML
  if (
    !externalSignal?.aborted &&
    (directWasHtmlChallenge || shouldTryNativeFetchFallback(caughtOrChallengeError))
  ) {
    const nativeData = await tryNativeFetchJson(url, timeoutMs, externalSignal);
    if (nativeData !== null) {
      return { data: nativeData, viaProxy: false };
    }
  }

  throw caughtOrChallengeError;
}

export interface AddonBlockSignal {
  status?: number;
  reason: string;
  cooldownMs: number;
}

const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutos para HTTP 429
const DEFAULT_FORBIDDEN_COOLDOWN_MS = 3 * 60 * 1000; // 3 minutos para HTTP 401/403/Cloudflare
const MIN_RETRY_AFTER_MS = 15 * 1000;
const MAX_RETRY_AFTER_MS = 15 * 60 * 1000;

function parseRetryAfterMs(rawHeader: unknown, now = Date.now()): number | undefined {
  if (rawHeader === undefined || rawHeader === null) return undefined;
  const value = Array.isArray(rawHeader) ? String(rawHeader[0] ?? '') : String(rawHeader);
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.round(seconds * 1000)));
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const diff = parsedDate - now;
    if (diff > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, diff));
    }
  }
  return undefined;
}

export function extractAddonBlockSignal(error: unknown, now = Date.now()): AddonBlockSignal | null {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    if (status === 429) {
      const retryAfterMs = parseRetryAfterMs(error.response?.headers?.['retry-after'], now);
      return {
        status,
        reason: 'HTTP 429 (limite de requisições)',
        cooldownMs: retryAfterMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS,
      };
    }
    if (status === 401 || status === 403) {
      const retryAfterMs = parseRetryAfterMs(error.response?.headers?.['retry-after'], now);
      return {
        status,
        reason: `HTTP ${status}`,
        cooldownMs: retryAfterMs ?? DEFAULT_FORBIDDEN_COOLDOWN_MS,
      };
    }
  }

  if (error instanceof Error && error.message.includes('Cloudflare')) {
    return {
      status: 403,
      reason: 'Bloqueio Cloudflare/WAF',
      cooldownMs: DEFAULT_FORBIDDEN_COOLDOWN_MS,
    };
  }

  return null;
}

export interface AddonCooldownState {
  until: number;
  remainingMs: number;
  reason: string;
  status?: number;
}

export class AddonCircuitBreaker {
  private readonly store = new Map<string, { until: number; reason: string; status?: number }>();
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
  }

  static normalizeKey(addonUrl: string): string {
    return addonUrl.trim();
  }

  recordBlock(addonUrl: string, signal: AddonBlockSignal, now = Date.now()): void {
    const key = AddonCircuitBreaker.normalizeKey(addonUrl);
    if (!key) return;
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldest = this.store.keys().next().value;
      if (oldest) this.store.delete(oldest);
    }
    this.store.set(key, {
      until: now + Math.max(1000, signal.cooldownMs),
      reason: signal.reason,
      status: signal.status,
    });
  }

  getCooldown(addonUrl: string, now = Date.now()): AddonCooldownState | undefined {
    const key = AddonCircuitBreaker.normalizeKey(addonUrl);
    const entry = this.store.get(key);
    if (!entry) return undefined;
    const remainingMs = entry.until - now;
    if (remainingMs <= 0) {
      this.store.delete(key);
      return undefined;
    }
    return {
      until: entry.until,
      remainingMs,
      reason: entry.reason,
      status: entry.status,
    };
  }

  clear(addonUrl: string): void {
    this.store.delete(AddonCircuitBreaker.normalizeKey(addonUrl));
  }

  clearAll(): void {
    this.store.clear();
  }
}

export const globalAddonCircuitBreaker = new AddonCircuitBreaker();

export interface StreamCacheEntry {
  streams: RawAddonStream[];
  cachedAt: number;
}

const STREAM_CACHE_FRESH_TTL_MS = 20 * 60 * 1000; // 20 minutos
const STREAM_CACHE_MAX_STALE_MS = 12 * 60 * 60 * 1000; // 12 horas para fallback de emergência

export class StreamCache {
  private readonly store = new Map<string, StreamCacheEntry>();
  private readonly freshTtlMs: number;
  private readonly maxStaleMs: number;

  constructor(
    freshTtlMs = STREAM_CACHE_FRESH_TTL_MS,
    maxStaleMs = STREAM_CACHE_MAX_STALE_MS,
  ) {
    this.freshTtlMs = freshTtlMs;
    this.maxStaleMs = maxStaleMs;
  }

  static buildKey(addonUrl: string, type: string, mediaId: string): string {
    return `${addonUrl}-${type}-${mediaId}`;
  }

  setSuccess(keys: string[], streams: RawAddonStream[], now = Date.now()): void {
    if (!Array.isArray(streams) || streams.length === 0) return;

    for (const key of keys) {
      if (!key) continue;
      if (this.store.size >= 3000 && !this.store.has(key)) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey) this.store.delete(oldestKey);
      }
      this.store.set(key, {
        streams,
        cachedAt: now,
      });
    }
  }

  getFresh(keys: string[], now = Date.now()): StreamCacheEntry | undefined {
    for (const key of keys) {
      const entry = this.store.get(key);
      if (!entry) continue;
      if (now - entry.cachedAt <= this.freshTtlMs) {
        return entry;
      }
    }
    return undefined;
  }

  getFallback(keys: string[], now = Date.now()): StreamCacheEntry | undefined {
    for (const key of keys) {
      const entry = this.store.get(key);
      if (!entry) continue;
      if (now - entry.cachedAt <= this.maxStaleMs) {
        return entry;
      }
      this.store.delete(key);
    }
    return undefined;
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

export const globalStreamCache = new StreamCache();

const WARMUP_HOST_SUBSTRINGS = ['onrender.com', 'shardweb.app', 'duckdns.org', 'fenixhub.online'];

/**
 * Mantido desativado por padrão para evitar pings automáticos em segundo plano
 * que geram tráfego extra e derrubam addons com proteção anti-abuso / limite de consultas.
 */
export class AddonWarmer {
  isColdStartHost(url: string): boolean {
    const lower = url.toLowerCase();
    return WARMUP_HOST_SUBSTRINGS.some((host) => lower.includes(host));
  }

  warmAddons(_addons: AddonEntry[]): void {
    // Intencionalmente desativado por padrão para evitar consultas em segundo plano
  }
}

export const globalAddonWarmer = new AddonWarmer();