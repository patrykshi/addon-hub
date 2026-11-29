export interface UpstreamCatalogDescriptor {
  type: string;
  id: string;
  name: string;
  hasSearch?: boolean;
  searchRequired?: boolean;
}

export interface ParsedManifestMetadata {
  valid: boolean;
  name?: string;
  logo?: string;
  version?: string;
  description?: string;
  catalogs?: UpstreamCatalogDescriptor[];
  idPrefixes?: string[];
}

export function stripJsonBom(raw: string): string {
  return raw.replace(/^\uFEFF+/, '').trim();
}

export function parseManifestJsonPayload(data: unknown): unknown {
  if (typeof data !== 'string') return data;
  const cleaned = stripJsonBom(data);
  if (!cleaned || (!cleaned.startsWith('{') && !cleaned.startsWith('['))) {
    return null;
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function resolveLogoUrl(rawLogo: unknown, manifestUrl: string): string | undefined {
  if (typeof rawLogo !== 'string') return undefined;
  const trimmed = rawLogo.trim();
  if (!trimmed) return undefined;

  try {
    const resolved = new URL(trimmed, manifestUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return resolved.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function extractManifestCatalogs(rawCatalogs: unknown): UpstreamCatalogDescriptor[] {
  if (!Array.isArray(rawCatalogs)) return [];
  const seen = new Set<string>();
  const catalogs: UpstreamCatalogDescriptor[] = [];

  for (const item of rawCatalogs) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const type = typeof obj.type === 'string' ? obj.type.trim().slice(0, 32) : '';
    const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 128) : '';
    if (!type || !id) continue;

    const dedupeKey = `${type}::${id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const rawName = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : id;
    const name = rawName.slice(0, 60);

    let hasSearch = false;
    let searchRequired = false;
    if (Array.isArray(obj.extra)) {
      for (const extraItem of obj.extra) {
        if (!extraItem || typeof extraItem !== 'object') continue;
        const extraObj = extraItem as Record<string, unknown>;
        if (extraObj.name === 'search') {
          hasSearch = true;
          if (extraObj.isRequired === true) {
            searchRequired = true;
          }
        }
      }
    } else if (Array.isArray(obj.extraSupported) && obj.extraSupported.includes('search')) {
      hasSearch = true;
    }

    if (Array.isArray(obj.extraRequired) && obj.extraRequired.includes('search')) {
      hasSearch = true;
      searchRequired = true;
    }

    catalogs.push({
      type,
      id,
      name,
      ...(hasSearch ? { hasSearch: true } : {}),
      ...(searchRequired ? { searchRequired: true } : {}),
    });

    if (catalogs.length >= 80) break;
  }

  return catalogs;
}

function extractManifestIdPrefixes(obj: Record<string, unknown>): string[] | undefined {
  const prefixes = new Set<string>();

  const collect = (raw: unknown) => {
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) {
        prefixes.add(item.trim().toLowerCase());
      }
    }
  };

  if (Array.isArray(obj.resources)) {
    for (const res of obj.resources) {
      if (res && typeof res === 'object' && !Array.isArray(res)) {
        const resObj = res as Record<string, unknown>;
        if (resObj.name === 'stream' && Array.isArray(resObj.idPrefixes)) {
          collect(resObj.idPrefixes);
        }
      }
    }
  }

  if (prefixes.size === 0) {
    collect(obj.idPrefixes);
  }

  return prefixes.size > 0 ? Array.from(prefixes) : undefined;
}

export function parseUpstreamManifest(
  raw: unknown,
  manifestUrl: string,
): ParsedManifestMetadata {
  const payload = parseManifestJsonPayload(raw);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false };
  }

  const obj = payload as Record<string, unknown>;
  const hasId = typeof obj.id === 'string' && obj.id.trim().length > 0;
  const hasName = typeof obj.name === 'string' && obj.name.trim().length > 0;
  const hasResources = Array.isArray(obj.resources) && obj.resources.length > 0;
  const hasCatalogs = Array.isArray(obj.catalogs) && obj.catalogs.length > 0;
  const hasTypes = Array.isArray(obj.types) && obj.types.length > 0;

  if (!hasId && !hasName && !hasResources && !hasCatalogs && !hasTypes) {
    return { valid: false };
  }

  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : undefined;
  const logo = resolveLogoUrl(obj.logo ?? obj.icon, manifestUrl);
  const version =
    typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : undefined;
  const description =
    typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim()
      : undefined;
  const catalogs = extractManifestCatalogs(obj.catalogs);
  const idPrefixes = extractManifestIdPrefixes(obj);

  return {
    valid: true,
    name,
    logo,
    version,
    description,
    catalogs,
    ...(idPrefixes ? { idPrefixes } : {}),
  };
}
