import axios from 'axios';
import { normalizeManifestUrl, swapPipeEncoding } from './config.ts';
import {
  parseManifestJsonPayload,
  parseUpstreamManifest,
  type ParsedManifestMetadata,
  type UpstreamCatalogDescriptor,
} from './manifestParser.ts';
import {
  extractAddonBlockSignal,
  fetchWithFallback,
  globalAddonCircuitBreaker,
} from './streamCache.ts';

export {
  parseUpstreamManifest,
  type ParsedManifestMetadata,
  type UpstreamCatalogDescriptor,
};

export interface ManifestProbeResult {
  url: string;
  active: boolean;
  name?: string;
  logo?: string;
  version?: string;
  description?: string;
  catalogs?: UpstreamCatalogDescriptor[];
  idPrefixes?: string[];
  error?: string;
  latencyMs: number;
}

const PROBE_CACHE_TTL_MS = 5 * 60 * 1000;
const probeResultCache = new Map<string, { result: ManifestProbeResult; cachedAt: number }>();
const knownIdPrefixesCache = new Map<string, string[]>();
const inFlightProbes = new Map<string, Promise<ManifestProbeResult>>();

export function getKnownAddonIdPrefixes(addonUrl: string): string[] | undefined {
  return knownIdPrefixesCache.get(addonUrl.trim());
}

export function setKnownAddonIdPrefixes(addonUrl: string, prefixes: string[] | undefined): void {
  const key = addonUrl.trim();
  if (!key) return;
  if (!prefixes || prefixes.length === 0) {
    knownIdPrefixesCache.delete(key);
    return;
  }
  if (knownIdPrefixesCache.size >= 500 && !knownIdPrefixesCache.has(key)) {
    const oldest = knownIdPrefixesCache.keys().next().value;
    if (oldest) knownIdPrefixesCache.delete(oldest);
  }
  knownIdPrefixesCache.set(key, prefixes);
}

export function clearKnownAddonIdPrefixes(): void {
  knownIdPrefixesCache.clear();
}

function getCachedProbe(normalizedUrl: string, now = Date.now()): ManifestProbeResult | undefined {
  const entry = probeResultCache.get(normalizedUrl);
  if (!entry) return undefined;
  if (now - entry.cachedAt > PROBE_CACHE_TTL_MS) {
    probeResultCache.delete(normalizedUrl);
    return undefined;
  }
  return entry.result;
}

function setCachedProbe(normalizedUrl: string, result: ManifestProbeResult, now = Date.now()): void {
  if (probeResultCache.size >= 500 && !probeResultCache.has(normalizedUrl)) {
    const oldest = probeResultCache.keys().next().value;
    if (oldest) probeResultCache.delete(oldest);
  }
  probeResultCache.set(normalizedUrl, { result, cachedAt: now });
}

function formatProbeError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return 'Timeout';
    }
    if (error.response?.status) {
      return `HTTP ${error.response.status}`;
    }
    if (error.code === 'ENOTFOUND') return 'Domínio não encontrado';
    if (error.code === 'ECONNREFUSED') return 'Conexão recusada';
    if (error.code) return error.code;
  }
  if (error instanceof Error && error.message.includes('Cloudflare')) {
    return 'Bloqueio Cloudflare/WAF';
  }
  return 'Inacessível';
}

async function fetchAndParseSingleManifest(
  targetUrl: string,
  timeoutMs: number,
): Promise<ParsedManifestMetadata> {
  const { data } = await fetchWithFallback(targetUrl, timeoutMs);
  const payload = parseManifestJsonPayload(data);
  return parseUpstreamManifest(payload, targetUrl);
}

export async function probeAddonManifest(
  rawUrl: string,
  timeoutMs = 8500,
  forceRefresh = false,
): Promise<ManifestProbeResult> {
  const startedAt = Date.now();
  let normalizedUrl: string;

  try {
    normalizedUrl = normalizeManifestUrl(rawUrl);
  } catch (err) {
    return {
      url: rawUrl,
      active: false,
      error: err instanceof Error ? err.message : 'URL inválida',
      latencyMs: Date.now() - startedAt,
    };
  }

  if (forceRefresh) {
    globalAddonCircuitBreaker.clear(normalizedUrl);
  } else {
    const cached = getCachedProbe(normalizedUrl);
    if (cached) {
      return cached;
    }
    const existing = inFlightProbes.get(normalizedUrl);
    if (existing) {
      return existing;
    }
  }

  const probePromise = (async (): Promise<ManifestProbeResult> => {
    let lastError: unknown = null;
    let parsed: ParsedManifestMetadata = { valid: false };

    try {
      parsed = await fetchAndParseSingleManifest(normalizedUrl, timeoutMs);
    } catch (err) {
      lastError = err;
    }

    const blockSignal = lastError ? extractAddonBlockSignal(lastError) : null;

    // Se falhou (e NÃO foi bloqueio 401/403/429) e a URL possui pipe (| ou %7C), testa a variante alternada
    if (!parsed.valid && !blockSignal) {
      const swappedUrl = swapPipeEncoding(normalizedUrl);
      if (swappedUrl) {
        try {
          const swappedParsed = await fetchAndParseSingleManifest(
            swappedUrl,
            Math.min(timeoutMs, 5000),
          );
          if (swappedParsed.valid) {
            parsed = swappedParsed;
            lastError = null;
          }
        } catch (swapErr) {
          if (!lastError) lastError = swapErr;
        }
      }
    }

    const latencyMs = Date.now() - startedAt;

    if (!parsed.valid) {
      if (blockSignal) {
        globalAddonCircuitBreaker.recordBlock(normalizedUrl, blockSignal);
      }
      return {
        url: normalizedUrl,
        active: false,
        error: lastError ? formatProbeError(lastError) : 'Manifesto Stremio inválido',
        latencyMs,
      };
    }

    globalAddonCircuitBreaker.clear(normalizedUrl);
    if (parsed.idPrefixes && parsed.idPrefixes.length > 0) {
      setKnownAddonIdPrefixes(normalizedUrl, parsed.idPrefixes);
    }

    const okResult: ManifestProbeResult = {
      url: normalizedUrl,
      active: true,
      name: parsed.name,
      logo: parsed.logo,
      version: parsed.version,
      description: parsed.description,
      catalogs: parsed.catalogs,
      ...(parsed.idPrefixes ? { idPrefixes: parsed.idPrefixes } : {}),
      latencyMs,
    };
    setCachedProbe(normalizedUrl, okResult);
    return okResult;
  })().finally(() => {
    inFlightProbes.delete(normalizedUrl);
  });

  if (!forceRefresh) {
    inFlightProbes.set(normalizedUrl, probePromise);
  }
  return probePromise;
}

export async function probeManyAddonManifests(
  urls: string[],
  timeoutMs = 8500,
  forceRefresh = false,
): Promise<ManifestProbeResult[]> {
  const uniqueUrls = Array.from(
    new Set(urls.map((u) => (typeof u === 'string' ? u.trim() : '')).filter(Boolean)),
  ).slice(0, 40);

  return Promise.all(
    uniqueUrls.map((url) => probeAddonManifest(url, timeoutMs, forceRefresh)),
  );
}
