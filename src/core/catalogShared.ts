import type { CatalogDisplayMode, CatalogRule } from './config.ts';
import { isTvCatalog, isTvCatalogRule } from './tvM3uShared.ts';

export const MAX_CATALOG_RULES = 60;

export interface DiscoveredCatalogInput {
  addonUrl: string;
  type: string;
  id: string;
  name: string;
  searchRequired?: boolean;
}

export function makeCatalogItemKey(addonUrl: string, type: string, id: string): string {
  return `${addonUrl}::${type}::${id}`;
}

export function cleanCatalogDisplayName(rawName: string): string {
  const withoutEmoji = rawName
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return withoutEmoji || rawName.trim() || 'Catálogo';
}

/**
 * Adiciona automaticamente todos os catálogos VOD descobertos que ainda não
 * possuem regra configurada, ignorando catálogos de TV ao vivo (que vão para M3U)
 * e respeitando o limite máximo de regras da configuração.
 */
export function appendDiscoveredCatalogRules(
  existingRules: CatalogRule[] | undefined,
  discovered: DiscoveredCatalogInput[],
  maxRules = MAX_CATALOG_RULES,
): CatalogRule[] {
  const next = Array.isArray(existingRules) ? [...existingRules] : [];
  const seenKeys = new Set<string>(
    next.map((rule) => makeCatalogItemKey(rule.addonUrl, rule.type, rule.id)),
  );

  for (const item of discovered) {
    if (next.length >= maxRules) break;
    if (isTvCatalog(item.type, item.id, item.name)) continue;

    const key = makeCatalogItemKey(item.addonUrl, item.type, item.id);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    next.push({
      addonUrl: item.addonUrl,
      type: item.type,
      id: item.id,
      name: (item.name.trim() || item.id).slice(0, 60),
      mode: item.searchRequired ? 'search_only' : 'home',
    });
  }

  return next;
}

/**
 * Aplica uma mesclagem manual a um conjunto de catálogos selecionados do mesmo tipo.
 * Catálogos desativados incluídos na seleção são ativados automaticamente.
 */
export function applyManualMergeGroup(
  existingRules: CatalogRule[] | undefined,
  selectedItems: DiscoveredCatalogInput[],
  rawGroupName: string,
  maxRules = MAX_CATALOG_RULES,
): CatalogRule[] {
  const groupName = rawGroupName.trim().slice(0, 60);
  if (!groupName || selectedItems.length === 0) {
    return Array.isArray(existingRules) ? [...existingRules] : [];
  }

  const targetType = selectedItems[0].type;
  const sameTypeItems = selectedItems.filter(
    (item) => item.type === targetType && !isTvCatalog(item.type, item.id, item.name),
  );
  if (sameTypeItems.length === 0) {
    return Array.isArray(existingRules) ? [...existingRules] : [];
  }

  const selectedKeys = new Set(
    sameTypeItems.map((item) => makeCatalogItemKey(item.addonUrl, item.type, item.id)),
  );

  const next = (Array.isArray(existingRules) ? existingRules : []).map((rule) => {
    const key = makeCatalogItemKey(rule.addonUrl, rule.type, rule.id);
    if (!selectedKeys.has(key)) return rule;
    return {
      ...rule,
      mergeGroup: groupName,
    };
  });

  const existingKeys = new Set(
    next.map((rule) => makeCatalogItemKey(rule.addonUrl, rule.type, rule.id)),
  );

  for (const item of sameTypeItems) {
    if (next.length >= maxRules) break;
    const key = makeCatalogItemKey(item.addonUrl, item.type, item.id);
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    next.push({
      addonUrl: item.addonUrl,
      type: item.type,
      id: item.id,
      name: (item.name.trim() || item.id).slice(0, 60),
      mode: item.searchRequired ? 'search_only' : 'home',
      mergeGroup: groupName,
    });
  }

  return next;
}

/**
 * Renomeia um grupo de mesclagem manual existente (por tipo + nome atual).
 */
export function renameManualMergeGroup(
  existingRules: CatalogRule[] | undefined,
  type: string,
  oldGroupName: string,
  newGroupName: string,
): CatalogRule[] {
  const cleanOld = oldGroupName.trim().toLowerCase();
  const cleanNew = newGroupName.trim().slice(0, 60);
  if (!cleanOld || !cleanNew || !Array.isArray(existingRules)) {
    return Array.isArray(existingRules) ? [...existingRules] : [];
  }

  const targetType = type.toLowerCase();
  return existingRules.map((rule) => {
    if (
      rule.type.toLowerCase() === targetType &&
      rule.mergeGroup?.trim().toLowerCase() === cleanOld
    ) {
      return { ...rule, mergeGroup: cleanNew };
    }
    return rule;
  });
}

/**
 * Desfaz um grupo de mesclagem manual, mantendo os catálogos individuais ativos.
 */
export function dissolveManualMergeGroup(
  existingRules: CatalogRule[] | undefined,
  type: string,
  groupName: string,
): CatalogRule[] {
  const cleanGroup = groupName.trim().toLowerCase();
  if (!cleanGroup || !Array.isArray(existingRules)) {
    return Array.isArray(existingRules) ? [...existingRules] : [];
  }

  const targetType = type.toLowerCase();
  return existingRules.map((rule) => {
    if (
      rule.type.toLowerCase() === targetType &&
      rule.mergeGroup?.trim().toLowerCase() === cleanGroup
    ) {
      const { mergeGroup: _removed, ...rest } = rule;
      return rest;
    }
    return rule;
  });
}

export function countResolvedCatalogShelves(rules?: CatalogRule[]): {
  totalShelves: number;
  homeShelves: number;
  searchOnlyShelves: number;
} {
  if (!Array.isArray(rules) || rules.length === 0) {
    return { totalShelves: 0, homeShelves: 0, searchOnlyShelves: 0 };
  }

  const groupModes = new Map<string, CatalogDisplayMode>();
  let singleHome = 0;
  let singleSearch = 0;

  for (const rule of rules) {
    if (isTvCatalogRule(rule)) continue;
    const cleanGroup = rule.mergeGroup?.trim();
    if (cleanGroup) {
      const key = `${rule.type.toLowerCase()}::${cleanGroup.toLowerCase()}`;
      const prev = groupModes.get(key);
      if (prev !== 'home') {
        groupModes.set(key, rule.mode);
      }
    } else if (rule.mode === 'home') {
      singleHome += 1;
    } else {
      singleSearch += 1;
    }
  }

  let groupHome = 0;
  let groupSearch = 0;
  for (const mode of groupModes.values()) {
    if (mode === 'home') groupHome += 1;
    else groupSearch += 1;
  }

  const homeShelves = singleHome + groupHome;
  const searchOnlyShelves = singleSearch + groupSearch;
  return {
    totalShelves: homeShelves + searchOnlyShelves,
    homeShelves,
    searchOnlyShelves,
  };
}
