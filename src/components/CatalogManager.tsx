import {
  CheckSquare,
  Layers,
  Merge,
  Search,
  Square,
  Tv,
  Unlink,
  X,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import {
  DEFAULT_CATALOG_PAGE_SIZE,
  type AddonEntry,
  type CatalogDisplayMode,
  type CatalogRule,
  type StreamHubConfig,
} from '../core/config.ts';
import {
  MAX_CATALOG_RULES,
  appendDiscoveredCatalogRules,
  applyManualMergeGroup,
  countResolvedCatalogShelves,
  dissolveManualMergeGroup,
  makeCatalogItemKey,
  renameManualMergeGroup,
  type DiscoveredCatalogInput,
} from '../core/catalogShared.ts';
import { isTvCatalog, isTvCatalogRule } from '../core/tvM3uShared.ts';
import type { AddonProbeState } from './AddonManager.tsx';

interface CatalogManagerProps {
  addons: AddonEntry[];
  probeMap: Record<string, AddonProbeState>;
  config: StreamHubConfig;
  onChange: (next: StreamHubConfig) => void;
  onGoToM3u?: () => void;
}

interface CatalogRowItem {
  key: string;
  addonUrl: string;
  addonName: string;
  type: string;
  id: string;
  defaultName: string;
  searchRequired: boolean;
  rule?: CatalogRule;
}

interface ManualMergeGroupSummary {
  key: string;
  type: string;
  name: string;
  mode: CatalogDisplayMode;
  memberCount: number;
  addonNames: string[];
}

type StatusFilter = 'all' | 'active' | 'merged' | 'inactive';

const PAGE_SIZE_OPTIONS = [15, 20, 30, 40];

function formatTypeLabel(type: string): string {
  const lower = type.toLowerCase();
  if (lower === 'movie') return 'Filmes';
  if (lower === 'series') return 'Séries';
  if (lower === 'anime') return 'Animes';
  if (lower === 'tv') return 'TV';
  if (lower === 'channel') return 'Canais';
  return type.charAt(0).toUpperCase() + type.slice(1);
}

export const CatalogManager: React.FC<CatalogManagerProps> = ({
  addons,
  probeMap,
  config,
  onChange,
  onGoToM3u,
}) => {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [addonFilter, setAddonFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [mergeNameInput, setMergeNameInput] = useState('');
  const [editingGroupKey, setEditingGroupKey] = useState<string | null>(null);
  const [editingGroupDraft, setEditingGroupDraft] = useState('');

  const configuredRules = useMemo(
    () => (config.catalogs || []).filter((rule) => !isTvCatalogRule(rule)),
    [config.catalogs],
  );

  const ruleMap = useMemo(() => {
    const map = new Map<string, CatalogRule>();
    for (const rule of configuredRules) {
      map.set(makeCatalogItemKey(rule.addonUrl, rule.type, rule.id), rule);
    }
    return map;
  }, [configuredRules]);

  const addonNameByUrl = useMemo(() => {
    const map = new Map<string, string>();
    for (const addon of addons) {
      map.set(addon.url, addon.name);
    }
    return map;
  }, [addons]);

  const { rows, discoveredTvCatalogs } = useMemo(() => {
    const list: CatalogRowItem[] = [];
    const seen = new Set<string>();
    const tvList: Array<{ addonName: string; catalogName: string }> = [];
    const seenTv = new Set<string>();

    for (const addon of addons) {
      const probedCatalogs = probeMap[addon.url]?.catalogs || [];
      for (const cat of probedCatalogs) {
        const key = makeCatalogItemKey(addon.url, cat.type, cat.id);
        if (isTvCatalog(cat.type, cat.id, cat.name)) {
          if (!seenTv.has(key)) {
            seenTv.add(key);
            tvList.push({
              addonName: addon.name,
              catalogName: cat.name?.trim() || cat.id,
            });
          }
          continue;
        }
        if (seen.has(key)) continue;
        seen.add(key);
        const defaultName = cat.name?.trim() || cat.id;
        list.push({
          key,
          addonUrl: addon.url,
          addonName: addon.name,
          type: cat.type,
          id: cat.id,
          defaultName,
          searchRequired: Boolean(cat.searchRequired),
          rule: ruleMap.get(key),
        });
      }
    }

    // Preserva regras salvas cujos manifestos ainda não responderam ao probe
    for (const rule of configuredRules) {
      const key = makeCatalogItemKey(rule.addonUrl, rule.type, rule.id);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        key,
        addonUrl: rule.addonUrl,
        addonName: addonNameByUrl.get(rule.addonUrl) || 'Addon',
        type: rule.type,
        id: rule.id,
        defaultName: rule.name,
        searchRequired: rule.mode === 'search_only',
        rule,
      });
    }

    return { rows: list, discoveredTvCatalogs: tvList };
  }, [addons, addonNameByUrl, configuredRules, probeMap, ruleMap]);

  const manualGroups = useMemo<ManualMergeGroupSummary[]>(() => {
    const grouped = new Map<
      string,
      { type: string; name: string; mode: CatalogDisplayMode; memberCount: number; addons: Set<string> }
    >();

    for (const rule of configuredRules) {
      const cleanGroup = rule.mergeGroup?.trim();
      if (!cleanGroup) continue;
      const gKey = `${rule.type.toLowerCase()}::${cleanGroup.toLowerCase()}`;
      const existing = grouped.get(gKey);
      const addonLabel = addonNameByUrl.get(rule.addonUrl) || 'Addon';
      if (existing) {
        existing.memberCount += 1;
        existing.addons.add(addonLabel);
        if (rule.mode === 'home') existing.mode = 'home';
      } else {
        grouped.set(gKey, {
          type: rule.type,
          name: cleanGroup,
          mode: rule.mode,
          memberCount: 1,
          addons: new Set([addonLabel]),
        });
      }
    }

    return Array.from(grouped.entries()).map(([key, value]) => ({
      key,
      type: value.type,
      name: value.name,
      mode: value.mode,
      memberCount: value.memberCount,
      addonNames: Array.from(value.addons),
    }));
  }, [addonNameByUrl, configuredRules]);

  const groupNamesByType = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const g of manualGroups) {
      const t = g.type.toLowerCase();
      const arr = map.get(t) || [];
      arr.push(g.name);
      map.set(t, arr);
    }
    return map;
  }, [manualGroups]);

  const shelfCounts = useMemo(
    () => countResolvedCatalogShelves(configuredRules),
    [configuredRules],
  );

  const activeRowsCount = useMemo(
    () => rows.filter((item) => Boolean(item.rule)).length,
    [rows],
  );
  const mergedRowsCount = useMemo(
    () => rows.filter((item) => Boolean(item.rule?.mergeGroup?.trim())).length,
    [rows],
  );
  const inactiveRowsCount = Math.max(0, rows.length - activeRowsCount);

  const updateRules = (nextRules: CatalogRule[]) => {
    const cleanRules = nextRules.filter((r) => !isTvCatalogRule(r)).slice(0, MAX_CATALOG_RULES);
    onChange({
      ...config,
      catalogs: cleanRules.length > 0 ? cleanRules : undefined,
    });
  };

  const handleSetRowMode = (item: CatalogRowItem, nextMode: CatalogDisplayMode | 'off') => {
    if (nextMode === 'off') {
      updateRules(
        configuredRules.filter(
          (r) => makeCatalogItemKey(r.addonUrl, r.type, r.id) !== item.key,
        ),
      );
      return;
    }

    if (item.rule) {
      updateRules(
        configuredRules.map((r) =>
          makeCatalogItemKey(r.addonUrl, r.type, r.id) === item.key
            ? { ...r, mode: nextMode }
            : r,
        ),
      );
      return;
    }

    if (configuredRules.length >= MAX_CATALOG_RULES) return;
    updateRules([
      ...configuredRules,
      {
        addonUrl: item.addonUrl,
        type: item.type,
        id: item.id,
        name: item.defaultName.slice(0, 60),
        mode: nextMode,
      },
    ]);
  };

  const handleRenameRow = (item: CatalogRowItem, rawName: string) => {
    const trimmed = rawName.slice(0, 60);
    if (item.rule) {
      updateRules(
        configuredRules.map((r) =>
          makeCatalogItemKey(r.addonUrl, r.type, r.id) === item.key
            ? { ...r, name: trimmed }
            : r,
        ),
      );
      return;
    }

    if (!trimmed.trim() || configuredRules.length >= MAX_CATALOG_RULES) return;
    updateRules([
      ...configuredRules,
      {
        addonUrl: item.addonUrl,
        type: item.type,
        id: item.id,
        name: trimmed,
        mode: item.searchRequired ? 'search_only' : 'home',
      },
    ]);
  };

  const handleAssignRowGroup = (item: CatalogRowItem, groupName: string) => {
    const cleanGroup = groupName.trim().slice(0, 60);
    if (!item.rule) {
      if (!cleanGroup || configuredRules.length >= MAX_CATALOG_RULES) return;
      updateRules([
        ...configuredRules,
        {
          addonUrl: item.addonUrl,
          type: item.type,
          id: item.id,
          name: item.defaultName.slice(0, 60),
          mode: item.searchRequired ? 'search_only' : 'home',
          mergeGroup: cleanGroup,
        },
      ]);
      return;
    }

    updateRules(
      configuredRules.map((r) => {
        if (makeCatalogItemKey(r.addonUrl, r.type, r.id) !== item.key) return r;
        if (!cleanGroup) {
          const { mergeGroup: _removed, ...rest } = r;
          return rest;
        }
        return { ...r, mergeGroup: cleanGroup };
      }),
    );
  };

  const handleEnableAll = () => {
    const discoveredInputs: DiscoveredCatalogInput[] = rows.map((row) => ({
      addonUrl: row.addonUrl,
      type: row.type,
      id: row.id,
      name: row.defaultName,
      searchRequired: row.searchRequired,
    }));
    updateRules(appendDiscoveredCatalogRules(configuredRules, discoveredInputs, MAX_CATALOG_RULES));
  };

  const handleDisableAll = () => {
    setSelectedKeys(new Set());
    updateRules([]);
  };

  const toggleSelectRow = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedItems = useMemo(
    () => rows.filter((row) => selectedKeys.has(row.key)),
    [rows, selectedKeys],
  );

  const selectedTypes = useMemo(
    () => Array.from(new Set(selectedItems.map((item) => item.type))),
    [selectedItems],
  );

  const canMergeSelected = selectedItems.length >= 2 && selectedTypes.length === 1;
  const selectedTypeForMerge = selectedTypes.length === 1 ? selectedTypes[0] : null;
  const existingGroupsForSelectedType = selectedTypeForMerge
    ? groupNamesByType.get(selectedTypeForMerge.toLowerCase()) || []
    : [];

  const handleMergeSelected = () => {
    if (!canMergeSelected) return;
    const cleanName = mergeNameInput.trim();
    if (!cleanName) return;

    const inputs: DiscoveredCatalogInput[] = selectedItems.map((item) => ({
      addonUrl: item.addonUrl,
      type: item.type,
      id: item.id,
      name: item.rule?.name || item.defaultName,
      searchRequired: item.searchRequired,
    }));

    updateRules(applyManualMergeGroup(configuredRules, inputs, cleanName, MAX_CATALOG_RULES));
    setSelectedKeys(new Set());
    setMergeNameInput('');
  };

  const handleCommitGroupRename = (group: ManualMergeGroupSummary) => {
    const trimmed = editingGroupDraft.trim();
    if (trimmed && trimmed !== group.name) {
      updateRules(renameManualMergeGroup(configuredRules, group.type, group.name, trimmed));
    }
    setEditingGroupKey(null);
    setEditingGroupDraft('');
  };

  const handleChangeGroupMode = (group: ManualMergeGroupSummary, nextMode: CatalogDisplayMode) => {
    const targetType = group.type.toLowerCase();
    const targetName = group.name.trim().toLowerCase();
    updateRules(
      configuredRules.map((rule) =>
        rule.type.toLowerCase() === targetType &&
        rule.mergeGroup?.trim().toLowerCase() === targetName
          ? { ...rule, mode: nextMode }
          : rule,
      ),
    );
  };

  const handleDissolveGroup = (group: ManualMergeGroupSummary) => {
    updateRules(dissolveManualMergeGroup(configuredRules, group.type, group.name));
  };

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((item) => {
      if (addonFilter !== 'all' && item.addonUrl !== addonFilter) return false;
      if (statusFilter === 'active' && !item.rule) return false;
      if (statusFilter === 'merged' && !item.rule?.mergeGroup?.trim()) return false;
      if (statusFilter === 'inactive' && item.rule) return false;

      if (!q) return true;
      const displayName = (item.rule?.name || item.defaultName).toLowerCase();
      const groupName = (item.rule?.mergeGroup || '').toLowerCase();
      return (
        displayName.includes(q) ||
        item.defaultName.toLowerCase().includes(q) ||
        item.addonName.toLowerCase().includes(q) ||
        item.type.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        groupName.includes(q)
      );
    });
  }, [addonFilter, rows, searchQuery, statusFilter]);

  const pageSize = config.catalogPageSize ?? DEFAULT_CATALOG_PAGE_SIZE;
  const anyChecking = addons.some((a) => probeMap[a.url]?.status === 'checking');

  return (
    <section
      aria-label="Gerenciamento de Catálogos"
      className="rounded-xl border border-white/[0.08] bg-[#10151F]"
    >
      {/* Header Toolbar */}
      <div className="flex flex-col gap-3 border-b border-white/[0.07] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-blue-400 shrink-0" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold tracking-tight text-white">
              Todos os catálogos
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-400 tabular-nums">
            {rows.length} {rows.length === 1 ? 'descoberto' : 'descobertos'} · {activeRowsCount}{' '}
            {activeRowsCount === 1 ? 'ativo' : 'ativos'} · {shelfCounts.totalShelves}{' '}
            {shelfCounts.totalShelves === 1 ? 'prateleira final' : 'prateleiras finais'}
            {manualGroups.length > 0
              ? ` · ${manualGroups.length} ${manualGroups.length === 1 ? 'mesclagem manual' : 'mesclagens manuais'}`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-slate-400">
            <span>Itens/linha</span>
            <select
              aria-label="Itens por linha de catálogo"
              value={pageSize}
              onChange={(e) =>
                onChange({
                  ...config,
                  catalogPageSize: Number(e.target.value),
                })
              }
              className="rounded-lg border border-white/[0.1] bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:border-blue-500 focus:outline-none tabular-nums"
            >
              {PAGE_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>

          {inactiveRowsCount > 0 && (
            <button
              type="button"
              onClick={handleEnableAll}
              className="inline-flex min-h-[34px] items-center rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-300 transition-colors hover:bg-blue-500/20 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              Ativar todos
            </button>
          )}

          {activeRowsCount > 0 && (
            <button
              type="button"
              onClick={handleDisableAll}
              className="inline-flex min-h-[34px] items-center rounded-lg border border-white/[0.1] bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-white/20 hover:text-white whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              Desativar todos
            </button>
          )}
        </div>
      </div>

      {/* Automatic TV -> M3U Conversion Notice */}
      {discoveredTvCatalogs.length > 0 && (
        <div className="flex flex-col gap-2.5 border-b border-white/[0.07] bg-sky-500/[0.06] px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5 min-w-0">
            <Tv className="mt-0.5 h-4 w-4 text-sky-400 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-sky-200">
                {discoveredTvCatalogs.length}{' '}
                {discoveredTvCatalogs.length === 1
                  ? 'catálogo de TV ao vivo desativado no Stremio e convertido em M3U'
                  : 'catálogos de TV ao vivo desativados no Stremio e convertidos em M3U'}
              </p>
              <p className="mt-0.5 text-xs text-slate-400 truncate">
                {discoveredTvCatalogs
                  .slice(0, 4)
                  .map((item) => `${item.addonName}: ${item.catalogName}`)
                  .join(' · ')}
                {discoveredTvCatalogs.length > 4
                  ? ` · +${discoveredTvCatalogs.length - 4}`
                  : ''}
              </p>
            </div>
          </div>
          {onGoToM3u && (
            <button
              type="button"
              onClick={onGoToM3u}
              className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/20 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              Ver lista M3U
            </button>
          )}
        </div>
      )}

      {/* Active Manual Merge Groups Section */}
      {manualGroups.length > 0 && (
        <div className="border-b border-white/[0.07] bg-[#0C1018] px-5 py-3.5">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2">
              <Merge className="h-3.5 w-3.5 text-blue-400 shrink-0" aria-hidden="true" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Prateleiras Mescladas Manualmente ({manualGroups.length})
              </h3>
            </div>
            <span className="text-xs text-slate-500">
              Os itens abaixo aparecem juntos em uma única fila no Stremio
            </span>
          </div>

          <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.07] bg-[#10151F]">
            {manualGroups.map((group) => {
              const isEditing = editingGroupKey === group.key;
              return (
                <div
                  key={group.key}
                  className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={editingGroupDraft}
                          maxLength={60}
                          onChange={(e) => setEditingGroupDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleCommitGroupRename(group);
                            if (e.key === 'Escape') {
                              setEditingGroupKey(null);
                              setEditingGroupDraft('');
                            }
                          }}
                          aria-label={`Novo nome do grupo ${group.name}`}
                          autoFocus
                          className="w-full max-w-xs rounded-md border border-blue-500/60 bg-[#0B0F17] px-2.5 py-1 text-xs font-medium text-white focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleCommitGroupRename(group)}
                          className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500 cursor-pointer"
                        >
                          Salvar
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingGroupKey(null);
                            setEditingGroupDraft('');
                          }}
                          className="rounded-md border border-white/10 px-2 py-1 text-xs text-slate-400 hover:text-white cursor-pointer"
                        >
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-sm font-medium text-white">{group.name}</span>
                        <span className="text-xs text-slate-400 tabular-nums">
                          {formatTypeLabel(group.type)} · {group.memberCount}{' '}
                          {group.memberCount === 1 ? 'catálogo' : 'catálogos'} ·{' '}
                          {group.addonNames.join(', ')}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!isEditing && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingGroupKey(group.key);
                          setEditingGroupDraft(group.name);
                        }}
                        className="rounded-md border border-white/[0.09] bg-[#0B0F17] px-2.5 py-1 text-xs text-slate-300 hover:border-white/20 hover:text-white cursor-pointer"
                      >
                        Renomear
                      </button>
                    )}

                    <select
                      aria-label={`Modo de exibição do grupo ${group.name}`}
                      value={group.mode}
                      onChange={(e) =>
                        handleChangeGroupMode(group, e.target.value as CatalogDisplayMode)
                      }
                      className="rounded-md border border-white/[0.09] bg-[#0B0F17] px-2 py-1 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
                    >
                      <option value="home">Na Home</option>
                      <option value="search_only">Apenas Busca</option>
                    </select>

                    <button
                      type="button"
                      onClick={() => handleDissolveGroup(group)}
                      className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-[#0B0F17] px-2.5 py-1 text-xs text-slate-400 transition-colors hover:border-rose-500/40 hover:text-rose-300 cursor-pointer"
                    >
                      <Unlink className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>Desfazer</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-3 border-b border-white/[0.07] px-5 py-3.5 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filtrar catálogos">
          {(
            [
              { id: 'all', label: 'Todos', count: rows.length },
              { id: 'active', label: 'Ativos', count: activeRowsCount },
              { id: 'merged', label: 'Mesclados', count: mergedRowsCount },
              { id: 'inactive', label: 'Desativados', count: inactiveRowsCount },
            ] as Array<{ id: StatusFilter; label: string; count: number }>
          ).map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'bg-[#0B0F17] text-slate-400 hover:text-slate-200 border border-white/[0.07]'
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {addons.length > 1 && (
            <select
              aria-label="Filtrar por addon"
              value={addonFilter}
              onChange={(e) => setAddonFilter(e.target.value)}
              className="rounded-lg border border-white/[0.1] bg-[#0B0F17] px-3 py-1.5 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="all">Todos os addons ({addons.length})</option>
              {addons.map((addon) => (
                <option key={addon.url} value={addon.url}>
                  {addon.name}
                </option>
              ))}
            </select>
          )}

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar catálogo ou addon..."
              aria-label="Buscar catálogo ou addon"
              className="w-full sm:w-56 rounded-lg border border-white/[0.1] bg-[#0B0F17] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Contextual Manual Merge Action Bar (when checkboxes are selected) */}
      {selectedItems.length > 0 && (
        <div className="flex flex-col gap-3 border-b border-blue-500/20 bg-blue-500/[0.07] px-5 py-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-2.5 text-xs text-blue-100">
            <Merge className="h-4 w-4 text-blue-400 shrink-0" aria-hidden="true" />
            <span className="font-medium tabular-nums">
              {selectedItems.length}{' '}
              {selectedItems.length === 1 ? 'catálogo selecionado' : 'catálogos selecionados'}
              {selectedTypeForMerge ? ` · ${formatTypeLabel(selectedTypeForMerge)}` : ''}
            </span>
            <button
              type="button"
              onClick={() => {
                setSelectedKeys(new Set());
                setMergeNameInput('');
              }}
              className="inline-flex items-center gap-1 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Limpar</span>
            </button>
          </div>

          {canMergeSelected ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleMergeSelected();
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                list="manual-merge-groups-list"
                value={mergeNameInput}
                maxLength={60}
                onChange={(e) => setMergeNameInput(e.target.value)}
                placeholder="Nome da prateleira mesclada (ex: Populares BR)"
                aria-label="Nome da prateleira mesclada"
                className="w-full sm:w-72 rounded-lg border border-blue-400/35 bg-[#0B0F17] px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-blue-400 focus:outline-none"
              />
              {existingGroupsForSelectedType.length > 0 && (
                <datalist id="manual-merge-groups-list">
                  {existingGroupsForSelectedType.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              )}
              <button
                type="submit"
                disabled={!mergeNameInput.trim()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap cursor-pointer"
              >
                <Merge className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Mesclar selecionados</span>
              </button>
            </form>
          ) : (
            <p className="text-xs text-slate-300">
              {selectedTypes.length > 1
                ? 'Selecione catálogos do mesmo tipo (ex: apenas Filmes ou apenas Séries) para mesclar.'
                : 'Marque mais 1 ou mais catálogos do mesmo tipo para criar uma mesclagem manual.'}
            </p>
          )}
        </div>
      )}

      {/* Limit Notice */}
      {configuredRules.length >= MAX_CATALOG_RULES && (
        <div className="border-b border-amber-500/20 bg-amber-500/[0.06] px-5 py-2.5 text-xs text-amber-200 tabular-nums">
          Limite máximo de {MAX_CATALOG_RULES} catálogos ativos atingido. Desative algum catálogo se quiser ativar outro.
        </div>
      )}

      {/* Direct Catalog Rows */}
      {addons.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <p className="text-sm font-medium text-slate-300">
            Nenhum addon conectado ainda.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Adicione seus addons na Etapa 01 para listar todos os catálogos disponíveis aqui.
          </p>
        </div>
      ) : rows.length === 0 ? (
        <div className="px-5 py-12 text-center">
          <p className="text-sm font-medium text-slate-300">
            {anyChecking
              ? 'Carregando catálogos dos addons conectados...'
              : 'Nenhum catálogo VOD encontrado nos addons conectados.'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {discoveredTvCatalogs.length > 0
              ? 'Os catálogos de TV ao vivo foram encaminhados automaticamente para a lista M3U.'
              : 'Addons que fornecem apenas streams continuam funcionando normalmente na busca de fontes.'}
          </p>
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="px-5 py-10 text-center">
          <p className="text-sm text-slate-400">
            Nenhum catálogo corresponde aos filtros atuais.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-white/[0.06]">
          {filteredRows.map((item) => {
            const isSelected = selectedKeys.has(item.key);
            const isActive = Boolean(item.rule);
            const currentMode: CatalogDisplayMode | 'off' = item.rule ? item.rule.mode : 'off';
            const displayName = item.rule ? item.rule.name : item.defaultName;
            const currentMergeGroup = item.rule?.mergeGroup?.trim() || '';
            const sameTypeGroups = groupNamesByType.get(item.type.toLowerCase()) || [];

            return (
              <div
                key={item.key}
                className={`flex flex-col gap-3 px-5 py-3.5 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                  isSelected
                    ? 'bg-blue-500/[0.06]'
                    : isActive
                      ? 'hover:bg-white/[0.02]'
                      : 'opacity-65 hover:opacity-95'
                }`}
              >
                {/* Left: Checkbox + Editable Name + Clean Metadata */}
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isSelected}
                    aria-label={`Selecionar ${displayName} para mesclagem manual`}
                    onClick={() => toggleSelectRow(item.key)}
                    className="mt-1 shrink-0 text-slate-400 hover:text-blue-400 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
                  >
                    {isSelected ? (
                      <CheckSquare className="h-4 w-4 text-blue-400" aria-hidden="true" />
                    ) : (
                      <Square className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={displayName}
                        maxLength={60}
                        onChange={(e) => handleRenameRow(item, e.target.value)}
                        aria-label={`Nome do catálogo ${item.defaultName}`}
                        placeholder={item.defaultName}
                        className="w-full sm:max-w-sm rounded-md border border-transparent bg-transparent px-1.5 py-0.5 -ml-1.5 text-sm font-medium text-white transition-colors hover:border-white/[0.12] hover:bg-[#0B0F17] focus:border-blue-500 focus:bg-[#0B0F17] focus:outline-none"
                      />
                    </div>
                    <p className="mt-0.5 text-xs text-slate-400 truncate">
                      {item.addonName} · {formatTypeLabel(item.type)} ·{' '}
                      <span className="font-mono text-slate-500">{item.id}</span>
                      {item.searchRequired ? ' · Apenas busca' : ''}
                    </p>
                  </div>
                </div>

                {/* Right: Manual Merge Controls + 3-State Mode Control */}
                <div className="flex flex-wrap items-center gap-2 sm:justify-end shrink-0">
                  {currentMergeGroup ? (
                    <div className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-xs text-blue-200">
                      <Merge className="h-3 w-3 shrink-0 text-blue-400" aria-hidden="true" />
                      <span className="max-w-[140px] truncate" title={currentMergeGroup}>
                        {currentMergeGroup}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAssignRowGroup(item, '')}
                        title="Remover da mesclagem"
                        aria-label={`Remover ${displayName} do grupo ${currentMergeGroup}`}
                        className="ml-0.5 text-blue-300/80 hover:text-white cursor-pointer"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  ) : sameTypeGroups.length > 0 ? (
                    <select
                      aria-label={`Adicionar ${displayName} a um grupo mesclado`}
                      value=""
                      onChange={(e) => {
                        if (e.target.value) {
                          handleAssignRowGroup(item, e.target.value);
                        }
                      }}
                      className="rounded-md border border-white/[0.09] bg-[#0B0F17] px-2 py-1 text-xs text-slate-400 hover:text-slate-200 focus:border-blue-500 focus:outline-none"
                    >
                      <option value="">+ Mesclar em...</option>
                      {sameTypeGroups.map((groupName) => (
                        <option key={groupName} value={groupName}>
                          {groupName}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  <div
                    role="group"
                    aria-label={`Exibição de ${displayName}`}
                    className="inline-flex rounded-lg border border-white/[0.09] bg-[#0B0F17] p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() => handleSetRowMode(item, 'home')}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        currentMode === 'home'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Home
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSetRowMode(item, 'search_only')}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        currentMode === 'search_only'
                          ? 'bg-slate-700 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Busca
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSetRowMode(item, 'off')}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        currentMode === 'off'
                          ? 'bg-white/[0.1] text-slate-200'
                          : 'text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      Off
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
