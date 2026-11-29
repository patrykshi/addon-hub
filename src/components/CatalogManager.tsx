import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  GitMerge,
  Layers,
  List,
  Loader2,
  Pencil,
  ScanSearch,
  Sparkles,
  Trash2,
  Tv,
  Unlink2,
  X,
} from 'lucide-react';
import {
  DEFAULT_CATALOG_PAGE_SIZE,
  type AddonEntry,
  type CatalogDisplayMode,
  type CatalogRule,
  type StreamHubConfig,
} from '../core/config.ts';
import {
  analyzeCatalogSemantics,
  buildSmartCatalogPlan,
  cleanCatalogDisplayName,
  makeCatalogItemKey,
  materializeSmartPlanToRules,
  type CatalogScanItemResult,
  type CatalogScanReport,
  type SmartCatalogInput,
} from '../core/catalogShared.ts';
import { isTvCatalog } from '../core/tvM3uShared.ts';
import type { AddonProbeState } from './AddonManager.tsx';

interface CatalogManagerProps {
  addons: AddonEntry[];
  probeMap: Record<string, AddonProbeState>;
  config: StreamHubConfig;
  onChange: (updater: (prev: StreamHubConfig) => StreamHubConfig) => void;
  defaultExpanded?: boolean;
  onGoToM3u?: () => void;
}

interface DiscoveredCatalogItem extends SmartCatalogInput {
  clusterKey: string;
  platformLabel: string | null;
  intentLabel: string | null;
  genreLabel: string | null;
  rule?: CatalogRule;
}

interface DisplayShelf {
  id: string;
  type: string;
  name: string;
  mode: 'disabled' | CatalogDisplayMode;
  isMerged: boolean;
  isActive: boolean;
  isDead: boolean;
  mergeReason?: string;
  platformLabel?: string | null;
  intentLabel?: string | null;
  genreLabel?: string | null;
  overlapPct?: number;
  items: DiscoveredCatalogItem[];
}

type ViewMode = 'shelves' | 'raw';
type ShelfFilterTab = 'all' | 'active' | 'merged' | 'inactive' | 'dead';

const TYPE_LABEL_MAP: Record<string, string> = {
  movie: 'Filme',
  series: 'Série',
  anime: 'Anime',
  tv: 'TV',
  channel: 'Canal',
};

export const CatalogManager: React.FC<CatalogManagerProps> = ({
  addons,
  probeMap,
  config,
  onChange,
  defaultExpanded = true,
  onGoToM3u,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [viewMode, setViewMode] = useState<ViewMode>('shelves');
  const [filterTab, setFilterTab] = useState<ShelfFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scanReport, setScanReport] = useState<CatalogScanReport | null>(null);
  const [smartFeedback, setSmartFeedback] = useState('');

  // Controle de edição/expansão por prateleira
  const [expandedShelfIds, setExpandedShelfIds] = useState<Record<string, boolean>>({});
  const [renamingShelfId, setRenamingShelfId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [customGroupDrafts, setCustomGroupDrafts] = useState<Record<string, string>>({});

  const savedRules = config.catalogs || [];
  const pageSize = config.catalogPageSize ?? DEFAULT_CATALOG_PAGE_SIZE;

  const { discoveredList, discoveredTvCatalogs } = useMemo<{
    discoveredList: DiscoveredCatalogItem[];
    discoveredTvCatalogs: Array<{ key: string; addonName: string; catalogName: string; type: string }>;
  }>(() => {
    const addonNameByUrl = new Map<string, string>();
    for (const addon of addons) {
      addonNameByUrl.set(addon.url, addon.name);
    }

    const ruleByKey = new Map<string, CatalogRule>();
    for (const rule of savedRules) {
      if (isTvCatalog(rule.type, rule.id, rule.name)) continue;
      ruleByKey.set(makeCatalogItemKey(rule.addonUrl, rule.type, rule.id), rule);
    }

    const items: DiscoveredCatalogItem[] = [];
    const tvCatalogs: Array<{ key: string; addonName: string; catalogName: string; type: string }> = [];
    const seenKeys = new Set<string>();

    for (const addon of addons) {
      const probe = probeMap[addon.url];
      const upstreamCatalogs = probe?.catalogs || [];
      for (const cat of upstreamCatalogs) {
        const key = makeCatalogItemKey(addon.url, cat.type, cat.id);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const defaultName = cat.name || cat.id;

        if (isTvCatalog(cat.type, cat.id, defaultName)) {
          tvCatalogs.push({
            key,
            addonName: addon.name,
            catalogName: cleanCatalogDisplayName(defaultName),
            type: cat.type,
          });
          continue;
        }

        const sem = analyzeCatalogSemantics(cat.type, defaultName);
        const rule = ruleByKey.get(key);
        items.push({
          key,
          addonUrl: addon.url,
          addonName: addon.name,
          type: cat.type,
          id: cat.id,
          defaultName,
          clusterKey: sem.clusterKey,
          platformLabel: sem.platformLabel,
          intentLabel: sem.intentLabel,
          genreLabel: sem.genreLabel,
          existingRule: rule,
          rule,
        });
      }
    }

    // Garante visibilidade para regras salvas VOD caso algum addon ainda não tenha terminado o probe
    for (const rule of savedRules) {
      if (isTvCatalog(rule.type, rule.id, rule.name)) continue;
      const key = makeCatalogItemKey(rule.addonUrl, rule.type, rule.id);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const defaultName = rule.name || rule.id;
      const sem = analyzeCatalogSemantics(rule.type, defaultName);
      items.push({
        key,
        addonUrl: rule.addonUrl,
        addonName: addonNameByUrl.get(rule.addonUrl) || 'Addon',
        type: rule.type,
        id: rule.id,
        defaultName,
        clusterKey: sem.clusterKey,
        platformLabel: sem.platformLabel,
        intentLabel: sem.intentLabel,
        genreLabel: sem.genreLabel,
        existingRule: rule,
        rule,
      });
    }

    return { discoveredList: items, discoveredTvCatalogs: tvCatalogs };
  }, [addons, probeMap, savedRules]);

  const discoveredByKey = useMemo(() => {
    const map = new Map<string, DiscoveredCatalogItem>();
    for (const item of discoveredList) {
      map.set(item.key, item);
    }
    return map;
  }, [discoveredList]);

  const scanByKey = useMemo(() => {
    const map = new Map<string, CatalogScanItemResult>();
    if (!scanReport) return map;
    for (const item of scanReport.items) {
      map.set(makeCatalogItemKey(item.addonUrl, item.type, item.id), item);
    }
    return map;
  }, [scanReport]);

  // Monta prateleiras finais (regras ativas agrupadas + sugestões inteligentes para itens ainda desativados)
  const shelves = useMemo<DisplayShelf[]>(() => {
    const result: DisplayShelf[] = [];
    const groupedActiveMap = new Map<string, DisplayShelf>();
    const inactiveItems: DiscoveredCatalogItem[] = [];

    for (const item of discoveredList) {
      if (!item.rule) {
        inactiveItems.push(item);
        continue;
      }

      const cleanGroup = item.rule.mergeGroup?.trim();
      if (cleanGroup) {
        const groupKey = `${item.type.toLowerCase()}::${cleanGroup.toLowerCase()}`;
        const existing = groupedActiveMap.get(groupKey);
        if (existing) {
          existing.items.push(item);
          if (item.rule.mode === 'home') {
            existing.mode = 'home';
          }
        } else {
          const shelf: DisplayShelf = {
            id: `active-grp::${groupKey}`,
            type: item.type,
            name: cleanGroup,
            mode: item.rule.mode,
            isMerged: true,
            isActive: true,
            isDead: false,
            platformLabel: item.platformLabel,
            intentLabel: item.intentLabel,
            genreLabel: item.genreLabel,
            items: [item],
          };
          groupedActiveMap.set(groupKey, shelf);
          result.push(shelf);
        }
      } else {
        const scan = scanByKey.get(item.key);
        result.push({
          id: `active-single::${item.key}`,
          type: item.type,
          name: item.rule.name || cleanCatalogDisplayName(item.defaultName),
          mode: item.rule.mode,
          isMerged: false,
          isActive: true,
          isDead: scan?.recommendedAction === 'dead',
          platformLabel: item.platformLabel,
          intentLabel: item.intentLabel,
          genreLabel: item.genreLabel,
          items: [item],
        });
      }
    }

    // Corrige isMerged para grupos que ficaram com apenas 1 item
    for (const shelf of result) {
      if (shelf.items.length > 1) {
        shelf.isMerged = true;
      }
    }

    // Para itens desativados, usa o planejador inteligente para já mostrar sugestões agrupadas
    if (inactiveItems.length > 0) {
      const smartInactivePlan = buildSmartCatalogPlan(inactiveItems, scanReport);
      for (const proposal of smartInactivePlan) {
        const hydrated = proposal.items
          .map((i) => discoveredByKey.get(i.key))
          .filter((i): i is DiscoveredCatalogItem => Boolean(i));
        if (hydrated.length === 0) continue;
        result.push({
          id: `inactive::${proposal.id}`,
          type: proposal.type,
          name: proposal.suggestedName,
          mode: 'disabled',
          isMerged: hydrated.length > 1,
          isActive: false,
          isDead: Boolean(proposal.isDead),
          mergeReason: proposal.mergeReason,
          platformLabel: proposal.platformLabel,
          intentLabel: proposal.intentLabel,
          genreLabel: proposal.genreLabel,
          overlapPct: proposal.overlapPct,
          items: hydrated,
        });
      }
    }

    return result;
  }, [discoveredByKey, discoveredList, scanByKey, scanReport]);

  const activeShelvesCount = shelves.filter((s) => s.isActive).length;
  const homeShelvesCount = shelves.filter((s) => s.mode === 'home').length;
  const searchOnlyShelvesCount = shelves.filter((s) => s.mode === 'search_only').length;
  const mergedShelvesCount = shelves.filter((s) => s.items.length > 1).length;
  const inactiveShelvesCount = shelves.filter((s) => !s.isActive && !s.isDead).length;
  const deadShelvesCount = shelves.filter((s) => s.isDead).length;
  const activeRulesCount = savedRules.length;

  // Nomes de grupos ativos por tipo (para menu "Mover para prateleira...")
  const existingGroupsByType = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const shelf of shelves) {
      if (!shelf.isActive) continue;
      const list = map.get(shelf.type) || [];
      if (!list.includes(shelf.name)) {
        list.push(shelf.name);
      }
      map.set(shelf.type, list);
    }
    return map;
  }, [shelves]);

  const filteredShelves = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return shelves.filter((shelf) => {
      if (filterTab === 'active' && !shelf.isActive) return false;
      if (filterTab === 'merged' && shelf.items.length <= 1) return false;
      if (filterTab === 'inactive' && (shelf.isActive || shelf.isDead)) return false;
      if (filterTab === 'dead' && !shelf.isDead) return false;

      if (!query) return true;
      const haystack = [
        shelf.name,
        shelf.type,
        TYPE_LABEL_MAP[shelf.type] || '',
        shelf.platformLabel || '',
        shelf.intentLabel || '',
        shelf.genreLabel || '',
        ...shelf.items.map((i) => `${i.defaultName} ${i.addonName}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [filterTab, searchQuery, shelves]);

  const filteredRawItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return discoveredList.filter((item) => {
      const scan = scanByKey.get(item.key);
      if (filterTab === 'active' && !item.rule) return false;
      if (filterTab === 'merged' && !item.rule?.mergeGroup) return false;
      if (filterTab === 'inactive' && item.rule) return false;
      if (filterTab === 'dead' && scan?.recommendedAction !== 'dead') return false;

      if (!query) return true;
      const haystack = `${item.rule?.name || item.defaultName} ${item.addonName} ${item.type} ${item.id} ${item.rule?.mergeGroup || ''}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [discoveredList, filterTab, scanByKey, searchQuery]);

  const applySmartOrganization = (reportToUse: CatalogScanReport | null) => {
    if (discoveredList.length === 0) return;
    const plan = buildSmartCatalogPlan(discoveredList, reportToUse);
    const nextRules = materializeSmartPlanToRules(plan, 'home');
    const mergedCount = plan.filter((p) => !p.isDead && p.items.length > 1).length;
    const liveShelfCount = plan.filter((p) => !p.isDead).length;
    const deadCount = plan.filter((p) => p.isDead).length;

    onChange((prev) => ({
      ...prev,
      catalogs: nextRules,
    }));

    setSmartFeedback(
      `${liveShelfCount} ${liveShelfCount === 1 ? 'prateleira organizada' : 'prateleiras organizadas'}${
        mergedCount > 0 ? ` · ${mergedCount} ${mergedCount === 1 ? 'mesclagem automática' : 'mesclagens automáticas'}` : ''
      }${deadCount > 0 ? ` · ${deadCount} vazios/offline ignorados` : ''}.`,
    );
  };

  const handleSmartScanAndMerge = async () => {
    if (discoveredList.length === 0) return;
    setExpanded(true);
    setScanning(true);
    setScanError('');
    setSmartFeedback('');

    try {
      const targets = discoveredList.slice(0, 80).map((item) => ({
        addonUrl: item.addonUrl,
        addonName: item.addonName,
        type: item.type,
        id: item.id,
        name: item.rule?.name || item.defaultName,
      }));
      const response = await fetch('/api/catalogs/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targets }),
      });
      if (!response.ok) {
        throw new Error('Falha ao analisar catálogos no servidor.');
      }
      const report = (await response.json()) as CatalogScanReport;
      setScanReport(report);
      applySmartOrganization(report);
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : 'Erro ao executar análise inteligente.',
      );
    } finally {
      setScanning(false);
    }
  };

  const handleSetShelfMode = (shelf: DisplayShelf, nextMode: 'disabled' | CatalogDisplayMode) => {
    const shelfKeys = new Set(shelf.items.map((i) => i.key));
    onChange((prev) => {
      const current = prev.catalogs || [];
      const kept = current.filter(
        (r) => !shelfKeys.has(makeCatalogItemKey(r.addonUrl, r.type, r.id)),
      );

      if (nextMode === 'disabled') {
        return { ...prev, catalogs: kept };
      }

      const additions: CatalogRule[] = [];
      const shouldUseMergeGroup = shelf.items.length > 1;
      for (const item of shelf.items) {
        if (kept.length + additions.length >= 60) break;
        additions.push({
          addonUrl: item.addonUrl,
          type: item.type,
          id: item.id,
          name: shouldUseMergeGroup
            ? item.rule?.name || cleanCatalogDisplayName(item.defaultName)
            : shelf.name,
          mode: nextMode,
          ...(shouldUseMergeGroup ? { mergeGroup: shelf.name } : {}),
        });
      }
      return { ...prev, catalogs: [...kept, ...additions] };
    });
  };

  const handleCommitShelfRename = (shelf: DisplayShelf) => {
    const cleanName = renameDraft.trim().slice(0, 60);
    setRenamingShelfId(null);
    if (!cleanName || cleanName === shelf.name) return;

    const shelfKeys = new Set(shelf.items.map((i) => i.key));
    onChange((prev) => {
      const current = prev.catalogs || [];
      const hasExisting = current.some((r) =>
        shelfKeys.has(makeCatalogItemKey(r.addonUrl, r.type, r.id)),
      );

      if (hasExisting) {
        return {
          ...prev,
          catalogs: current.map((rule) => {
            if (!shelfKeys.has(makeCatalogItemKey(rule.addonUrl, rule.type, rule.id))) {
              return rule;
            }
            if (shelf.items.length > 1 || rule.mergeGroup) {
              return { ...rule, mergeGroup: cleanName };
            }
            return { ...rule, name: cleanName };
          }),
        };
      }

      // Se a prateleira estava desativada e o usuário renomeou, ativa na Home com o novo nome
      const additions: CatalogRule[] = [];
      const shouldUseMergeGroup = shelf.items.length > 1;
      for (const item of shelf.items) {
        if (current.length + additions.length >= 60) break;
        additions.push({
          addonUrl: item.addonUrl,
          type: item.type,
          id: item.id,
          name: shouldUseMergeGroup ? cleanCatalogDisplayName(item.defaultName) : cleanName,
          mode: 'home',
          ...(shouldUseMergeGroup ? { mergeGroup: cleanName } : {}),
        });
      }
      return { ...prev, catalogs: [...current, ...additions] };
    });
  };

  const handleSplitSourceFromShelf = (shelf: DisplayShelf, item: DiscoveredCatalogItem) => {
    onChange((prev) => {
      const current = prev.catalogs || [];
      const remainingGroupMembers = current.filter(
        (r) =>
          r.type === shelf.type &&
          r.mergeGroup?.trim().toLowerCase() === shelf.name.trim().toLowerCase() &&
          makeCatalogItemKey(r.addonUrl, r.type, r.id) !== item.key,
      );

      return {
        ...prev,
        catalogs: current.map((rule) => {
          const ruleKey = makeCatalogItemKey(rule.addonUrl, rule.type, rule.id);
          if (ruleKey === item.key) {
            const next = {
              ...rule,
              name: cleanCatalogDisplayName(item.defaultName),
            };
            delete next.mergeGroup;
            return next;
          }
          // Se sobrou apenas 1 item no grupo original, desfaz o mergeGroup órfão preservando o nome da prateleira
          if (
            remainingGroupMembers.length === 1 &&
            rule.type === shelf.type &&
            rule.mergeGroup?.trim().toLowerCase() === shelf.name.trim().toLowerCase()
          ) {
            const next = { ...rule, name: shelf.name };
            delete next.mergeGroup;
            return next;
          }
          return rule;
        }),
      };
    });
  };

  const handleAssignItemToGroup = (item: DiscoveredCatalogItem, targetGroupName: string) => {
    const cleanGroup = targetGroupName.trim().slice(0, 60);
    onChange((prev) => {
      const current = prev.catalogs || [];
      const exists = current.some(
        (r) => makeCatalogItemKey(r.addonUrl, r.type, r.id) === item.key,
      );

      // Se o alvo já existe como prateleira individual ativa com esse nome, promove ela também para o mesmo mergeGroup
      let nextList = current.map((rule) => {
        const ruleKey = makeCatalogItemKey(rule.addonUrl, rule.type, rule.id);
        if (ruleKey === item.key) {
          const updated = { ...rule };
          if (cleanGroup) {
            updated.mergeGroup = cleanGroup;
          } else {
            delete updated.mergeGroup;
          }
          return updated;
        }
        if (
          cleanGroup &&
          rule.type === item.type &&
          !rule.mergeGroup &&
          rule.name.trim().toLowerCase() === cleanGroup.toLowerCase()
        ) {
          return { ...rule, mergeGroup: cleanGroup };
        }
        return rule;
      });

      if (!exists && nextList.length < 60) {
        nextList = [
          ...nextList,
          {
            addonUrl: item.addonUrl,
            type: item.type,
            id: item.id,
            name: cleanCatalogDisplayName(item.defaultName),
            mode: 'home',
            ...(cleanGroup ? { mergeGroup: cleanGroup } : {}),
          },
        ];
      }

      return { ...prev, catalogs: nextList };
    });
  };

  const handleSetCatalogMode = (
    item: DiscoveredCatalogItem,
    nextMode: 'disabled' | CatalogDisplayMode,
  ) => {
    onChange((prev) => {
      const current = prev.catalogs || [];
      const filtered = current.filter(
        (r) => makeCatalogItemKey(r.addonUrl, r.type, r.id) !== item.key,
      );
      if (nextMode === 'disabled') {
        return { ...prev, catalogs: filtered };
      }
      if (filtered.length >= 60) {
        return prev;
      }
      const existing = current.find(
        (r) => makeCatalogItemKey(r.addonUrl, r.type, r.id) === item.key,
      );
      const nextRule: CatalogRule = {
        addonUrl: item.addonUrl,
        type: item.type,
        id: item.id,
        name: existing?.name || cleanCatalogDisplayName(item.defaultName),
        mode: nextMode,
        ...(existing?.mergeGroup ? { mergeGroup: existing.mergeGroup } : {}),
      };
      return {
        ...prev,
        catalogs: [...filtered, nextRule],
      };
    });
  };

  const handleDisplayNameChange = (item: DiscoveredCatalogItem, rawName: string) => {
    const cleanName = rawName.slice(0, 60);
    onChange((prev) => {
      const current = prev.catalogs || [];
      return {
        ...prev,
        catalogs: current.map((rule) => {
          if (makeCatalogItemKey(rule.addonUrl, rule.type, rule.id) !== item.key) return rule;
          return {
            ...rule,
            name: cleanName || item.defaultName,
          };
        }),
      };
    });
  };

  const handleMergeGroupChange = (item: DiscoveredCatalogItem, rawGroup: string) => {
    const cleanGroup = rawGroup.slice(0, 60);
    onChange((prev) => {
      const current = prev.catalogs || [];
      return {
        ...prev,
        catalogs: current.map((rule) => {
          if (makeCatalogItemKey(rule.addonUrl, rule.type, rule.id) !== item.key) return rule;
          const next = { ...rule };
          if (cleanGroup.trim()) {
            next.mergeGroup = cleanGroup;
          } else {
            delete next.mergeGroup;
          }
          return next;
        }),
      };
    });
  };

  const handleDisableAll = () => {
    setSmartFeedback('');
    onChange((prev) => ({ ...prev, catalogs: [] }));
  };

  const toggleShelfExpand = (shelfId: string) => {
    setExpandedShelfIds((prev) => ({ ...prev, [shelfId]: !prev[shelfId] }));
  };

  return (
    <section
      id="catalogos"
      aria-labelledby="catalogs-heading"
      className="rounded-xl border border-white/[0.08] bg-[#10151F] p-5 sm:p-6"
    >
      {/* Cabeçalho da etapa + Alternador Prateleiras / Lista completa */}
      <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <h2 id="catalogs-heading" className="text-base font-semibold text-white">
            Prateleiras e Mesclagem Inteligente
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Agrupa catálogos equivalentes por tema, plataforma e conteúdo (mantendo listas distintas separadas, como Top 10 Netflix, Em Alta Netflix e Em Alta). Renomeie, separe ou edite qualquer item livremente.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-start">
          <div
            role="group"
            aria-label="Modo de visualização dos catálogos"
            className="flex items-center rounded-lg border border-white/[0.09] bg-[#0B0F17] p-0.5"
          >
            <button
              type="button"
              onClick={() => setViewMode('shelves')}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                viewMode === 'shelves'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Prateleiras</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('raw')}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                viewMode === 'raw'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <List className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Lista completa</span>
            </button>
          </div>

          {!defaultExpanded && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/[0.1] bg-[#0B0F17] px-2.5 text-xs text-slate-300 hover:text-white cursor-pointer"
              aria-label={expanded ? 'Recolher catálogos' : 'Expandir catálogos'}
            >
              {expanded ? (
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Barra principal de ação inteligente + resumo */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={discoveredList.length === 0 || scanning}
            onClick={() => void handleSmartScanAndMerge()}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            {scanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{scanning ? 'Analisando e mesclando...' : 'Mesclar e Organizar (Raio-X)'}</span>
          </button>

          <button
            type="button"
            disabled={discoveredList.length === 0 || scanning}
            onClick={() => applySmartOrganization(scanReport)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#161E2E] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-blue-500/40 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <GitMerge className="h-3.5 w-3.5 text-blue-400 shrink-0" aria-hidden="true" />
            <span>Auto-mesclar por nome</span>
          </button>

          {activeRulesCount > 0 && (
            <button
              type="button"
              onClick={handleDisableAll}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-400 hover:border-red-500/40 hover:text-red-300 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Desativar todos</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <label htmlFor="catalog-page-size" className="text-xs text-slate-400 whitespace-nowrap">
            Itens/linha:
          </label>
          <select
            id="catalog-page-size"
            value={pageSize}
            onChange={(e) => {
              const val = Number.parseInt(e.target.value, 10);
              onChange((prev) => ({
                ...prev,
                catalogPageSize: val === DEFAULT_CATALOG_PAGE_SIZE ? undefined : val,
              }));
            }}
            className="min-h-[38px] rounded-lg border border-white/[0.1] bg-[#0B0F17] px-2.5 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value={15}>15 (Ultra rápido)</option>
            <option value={20}>20 (Padrão)</option>
            <option value={30}>30 itens</option>
            <option value={40}>40 itens</option>
          </select>
        </div>
      </div>

      {/* Linha de métricas limpa (zero-pill) */}
      <div className="mt-3.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-400 tabular-nums">
        <span className="font-medium text-slate-200">
          {shelves.length} {shelves.length === 1 ? 'prateleira' : 'prateleiras'}
        </span>
        <span aria-hidden="true" className="text-slate-600">·</span>
        <span className={homeShelvesCount > 0 ? 'text-emerald-400 font-medium' : ''}>
          {homeShelvesCount} na Home
        </span>
        <span aria-hidden="true" className="text-slate-600">·</span>
        <span>{searchOnlyShelvesCount} só busca</span>
        <span aria-hidden="true" className="text-slate-600">·</span>
        <span>{mergedShelvesCount} mescladas</span>
        <span aria-hidden="true" className="text-slate-600">·</span>
        <span className="font-mono text-slate-500">{discoveredList.length} fontes descobertas</span>
      </div>

      {scanError && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs text-red-300"
        >
          {scanError}
        </p>
      )}

      {(smartFeedback || scanReport) && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-xs tabular-nums">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-300">
            <ScanSearch className="h-3.5 w-3.5 text-blue-400 shrink-0" aria-hidden="true" />
            {smartFeedback && <span className="text-emerald-300 font-medium">{smartFeedback}</span>}
            {scanReport && (
              <span className="text-slate-400">
                Raio-X ({scanReport.durationMs}ms): {scanReport.uniqueCount} únicos · {scanReport.duplicateCount} com alta sobreposição · {scanReport.deadCount} vazios/offline
              </span>
            )}
          </div>
        </div>
      )}

      {discoveredTvCatalogs.length > 0 && (
        <div className="mt-3.5 flex flex-col gap-2.5 rounded-lg border border-blue-500/25 bg-blue-500/[0.06] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-blue-200">
              <Tv className="h-3.5 w-3.5 text-blue-400 shrink-0" aria-hidden="true" />
              <span>
                {discoveredTvCatalogs.length}{' '}
                {discoveredTvCatalogs.length === 1
                  ? 'catálogo de TV desativado no Stremio e convertido para M3U'
                  : 'catálogos de TV desativados no Stremio e convertidos para M3U'}
              </span>
            </div>
            <p className="mt-1 truncate text-[11px] text-slate-400">
              {discoveredTvCatalogs
                .slice(0, 5)
                .map((item) => `${item.addonName} (${item.catalogName})`)
                .join(' · ')}
              {discoveredTvCatalogs.length > 5
                ? ` · +${discoveredTvCatalogs.length - 5} mais`
                : ''}
            </p>
          </div>
          {onGoToM3u && (
            <button
              type="button"
              onClick={onGoToM3u}
              className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-600/20 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-600 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Ver lista M3U</span>
            </button>
          )}
        </div>
      )}

      {expanded && (
        <div className="mt-4 space-y-4 border-t border-white/[0.07] pt-4">
          {discoveredList.length === 0 ? (
            <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#0B0F17] px-4 py-8 text-center">
              <p className="text-sm font-medium text-slate-300">
                {discoveredTvCatalogs.length > 0
                  ? 'Apenas catálogos de TV foram detectados nos addons atuais'
                  : 'Nenhum catálogo detectado nos addons atuais'}
              </p>
              <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
                {discoveredTvCatalogs.length > 0
                  ? 'Os catálogos de canais de TV foram desativados automaticamente no Stremio e convertidos para sua lista M3U na etapa Publicar & Testar.'
                  : 'Adicione addons que expõem catálogos (como MediaFusion, Cinemeta ou catálogos brasileiros) na etapa Fontes para organizar e mesclar automaticamente aqui.'}
              </p>
            </div>
          ) : (
            <>
              {/* Abas de filtro + Busca */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      { id: 'all', label: `Todas (${shelves.length})` },
                      { id: 'active', label: `Ativas (${activeShelvesCount})` },
                      { id: 'merged', label: `Mescladas (${mergedShelvesCount})` },
                      { id: 'inactive', label: `Desativadas (${inactiveShelvesCount})` },
                      ...(deadShelvesCount > 0
                        ? [{ id: 'dead' as const, label: `Offline (${deadShelvesCount})` }]
                        : []),
                    ] as Array<{ id: ShelfFilterTab; label: string }>
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilterTab(tab.id)}
                      className={`min-h-[34px] px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        filterTab === tab.id
                          ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filtrar prateleira, plataforma ou addon..."
                  aria-label="Filtrar catálogos"
                  className="min-h-[38px] w-full sm:w-64 rounded-lg border border-white/[0.1] bg-[#0B0F17] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>

              {/* MODO 1: PRATELEIRAS INTELIGENTES (Simplificado + Edição Manual Completa) */}
              {viewMode === 'shelves' ? (
                <div className="max-h-[480px] overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0F17]">
                  {filteredShelves.length === 0 ? (
                    <p className="px-4 py-8 text-center text-xs text-slate-500">
                      Nenhuma prateleira corresponde ao filtro selecionado.
                    </p>
                  ) : (
                    filteredShelves.map((shelf) => {
                      const typeLabel = TYPE_LABEL_MAP[shelf.type] || shelf.type;
                      const isExpanded = Boolean(expandedShelfIds[shelf.id]);
                      const isRenaming = renamingShelfId === shelf.id;
                      const sameTypeGroups = (existingGroupsByType.get(shelf.type) || []).filter(
                        (g) => g.toLowerCase() !== shelf.name.toLowerCase(),
                      );

                      // Amostra de títulos do primeiro item escaneado
                      const firstScanWithTitles = shelf.items
                        .map((i) => scanByKey.get(i.key))
                        .find((s) => s && s.sampleTitles.length > 0);

                      return (
                        <div key={shelf.id} className="p-3.5 sm:p-4">
                          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                            {/* Nome editável + Metadados */}
                            <div className="min-w-0 flex-1">
                              {isRenaming ? (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    handleCommitShelfRename(shelf);
                                  }}
                                  className="flex items-center gap-1.5"
                                >
                                  <input
                                    type="text"
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    maxLength={60}
                                    autoFocus
                                    aria-label={`Renomear prateleira ${shelf.name}`}
                                    className="min-w-0 flex-1 max-w-xs min-h-[34px] rounded-md border border-blue-500/60 bg-[#10151F] px-2.5 text-sm font-medium text-white focus:outline-none"
                                  />
                                  <button
                                    type="submit"
                                    aria-label="Salvar nome da prateleira"
                                    className="flex h-8 w-8 items-center justify-center rounded-md bg-blue-600 text-white hover:bg-blue-500 cursor-pointer"
                                  >
                                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setRenamingShelfId(null)}
                                    aria-label="Cancelar renomeação"
                                    className="flex h-8 w-8 items-center justify-center rounded-md border border-white/[0.1] text-slate-400 hover:text-white cursor-pointer"
                                  >
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </form>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`truncate text-sm font-semibold ${
                                      shelf.isDead
                                        ? 'text-slate-500 line-through'
                                        : shelf.isActive
                                          ? 'text-white'
                                          : 'text-slate-300'
                                    }`}
                                  >
                                    {shelf.name}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRenamingShelfId(shelf.id);
                                      setRenameDraft(shelf.name);
                                    }}
                                    aria-label={`Renomear ${shelf.name}`}
                                    title="Renomear prateleira"
                                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-white/[0.06] hover:text-slate-200 transition-colors cursor-pointer"
                                  >
                                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              )}

                              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400 tabular-nums">
                                <span>{typeLabel}</span>
                                <span aria-hidden="true" className="text-slate-600">·</span>
                                {shelf.items.length > 1 ? (
                                  <span className="inline-flex items-center gap-1 text-blue-300 font-medium">
                                    <GitMerge className="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span>{shelf.items.length} fontes mescladas</span>
                                  </span>
                                ) : (
                                  <span>{shelf.items[0].addonName}</span>
                                )}
                                {shelf.platformLabel && (
                                  <>
                                    <span aria-hidden="true" className="text-slate-600">·</span>
                                    <span className="text-slate-300">{shelf.platformLabel}</span>
                                  </>
                                )}
                                {shelf.mergeReason && (
                                  <>
                                    <span aria-hidden="true" className="text-slate-600">·</span>
                                    <span className="text-emerald-400/90">{shelf.mergeReason}</span>
                                  </>
                                )}
                                {shelf.isDead && (
                                  <>
                                    <span aria-hidden="true" className="text-slate-600">·</span>
                                    <span className="text-red-400">Vazio ou offline no Raio-X</span>
                                  </>
                                )}
                              </div>

                              {firstScanWithTitles && (
                                <p className="mt-1 truncate text-[11px] text-slate-500">
                                  Ex: {firstScanWithTitles.sampleTitles.join(', ')}
                                </p>
                              )}
                            </div>

                            {/* Controle rápido 3 estados + Expandir fontes */}
                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <div
                                role="group"
                                aria-label={`Onde exibir ${shelf.name}`}
                                className="flex items-center rounded-lg border border-white/[0.08] bg-[#10151F] p-0.5"
                              >
                                {(
                                  [
                                    { value: 'home', label: 'Na Home' },
                                    { value: 'search_only', label: 'Só Busca' },
                                    { value: 'disabled', label: 'Desligado' },
                                  ] as const
                                ).map((opt) => {
                                  const selected = shelf.mode === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      onClick={() => handleSetShelfMode(shelf, opt.value)}
                                      className={`min-h-[32px] rounded-md px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                                        selected
                                          ? opt.value === 'home'
                                            ? 'bg-emerald-500/20 text-emerald-300'
                                            : opt.value === 'search_only'
                                              ? 'bg-blue-500/20 text-blue-300'
                                              : 'bg-white/[0.08] text-slate-200'
                                          : 'text-slate-500 hover:text-slate-300'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>

                              <button
                                type="button"
                                onClick={() => toggleShelfExpand(shelf.id)}
                                aria-expanded={isExpanded}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/[0.08] bg-[#10151F] px-2.5 text-[11px] font-medium text-slate-300 hover:border-white/20 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                              >
                                <span>
                                  {shelf.items.length > 1
                                    ? `Fontes (${shelf.items.length})`
                                    : 'Editar'}
                                </span>
                                {isExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          </div>

                          {/* Gaveta expandida: Autonomia total por fonte (Separar, Mover/Mesclar grupo, Modo individual) */}
                          {isExpanded && (
                            <div className="mt-3.5 border-t border-white/[0.06] pt-3 space-y-2.5">
                              {shelf.items.map((item) => {
                                const scan = scanByKey.get(item.key);
                                const customDraft = customGroupDrafts[item.key] ?? '';

                                return (
                                  <div
                                    key={item.key}
                                    className="flex flex-col gap-2 py-2 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between border-b border-white/[0.04] last:border-b-0"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <p className="text-xs font-medium text-slate-200 truncate">
                                        {item.defaultName}
                                      </p>
                                      <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums truncate">
                                        <span>{item.addonName}</span>
                                        <span className="mx-1.5">·</span>
                                        <span className="font-mono">{item.id}</span>
                                        {scan && (
                                          <>
                                            <span className="mx-1.5">·</span>
                                            <span className="font-mono">{scan.latencyMs}ms</span>
                                            <span className="mx-1.5">·</span>
                                            <span>{scan.itemCount} itens</span>
                                          </>
                                        )}
                                      </p>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                                      {/* Mover / Mesclar com outra prateleira do mesmo tipo */}
                                      {sameTypeGroups.length > 0 && (
                                        <select
                                          aria-label={`Mover ${item.defaultName} para outra prateleira`}
                                          value=""
                                          onChange={(e) => {
                                            if (e.target.value) {
                                              handleAssignItemToGroup(item, e.target.value);
                                            }
                                          }}
                                          className="min-h-[32px] max-w-[175px] rounded-md border border-white/[0.1] bg-[#10151F] px-2 text-[11px] text-slate-300 focus:border-blue-500 focus:outline-none"
                                        >
                                          <option value="">Mesclar com...</option>
                                          {sameTypeGroups.map((groupName) => (
                                            <option key={groupName} value={groupName}>
                                              {groupName}
                                            </option>
                                          ))}
                                        </select>
                                      )}

                                      {/* Criar/digitar grupo manual */}
                                      <form
                                        onSubmit={(e) => {
                                          e.preventDefault();
                                          if (customDraft.trim()) {
                                            handleAssignItemToGroup(item, customDraft);
                                            setCustomGroupDrafts((prev) => ({
                                              ...prev,
                                              [item.key]: '',
                                            }));
                                          }
                                        }}
                                        className="flex items-center gap-1"
                                      >
                                        <input
                                          type="text"
                                          value={customDraft}
                                          onChange={(e) =>
                                            setCustomGroupDrafts((prev) => ({
                                              ...prev,
                                              [item.key]: e.target.value,
                                            }))
                                          }
                                          placeholder="Novo grupo..."
                                          aria-label={`Novo grupo manual para ${item.defaultName}`}
                                          className="min-h-[32px] w-28 rounded-md border border-white/[0.1] bg-[#10151F] px-2 text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                                        />
                                        {customDraft.trim() && (
                                          <button
                                            type="submit"
                                            className="min-h-[32px] rounded-md bg-blue-600 px-2 text-[11px] font-medium text-white hover:bg-blue-500 cursor-pointer"
                                          >
                                            OK
                                          </button>
                                        )}
                                      </form>

                                      {/* Separar da mesclagem (quando há 2+ fontes no grupo ativo) */}
                                      {shelf.isActive && shelf.items.length > 1 && (
                                        <button
                                          type="button"
                                          onClick={() => handleSplitSourceFromShelf(shelf, item)}
                                          title="Separar em prateleira própria"
                                          className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-white/[0.1] bg-[#10151F] px-2 text-[11px] text-slate-300 hover:border-amber-500/40 hover:text-amber-200 transition-colors whitespace-nowrap cursor-pointer"
                                        >
                                          <Unlink2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                                          <span>Separar</span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              ) : (
                /* MODO 2: LISTA COMPLETA (Controle granular por catálogo upstream) */
                <div className="max-h-[480px] overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0F17]">
                  {filteredRawItems.length === 0 ? (
                    <p className="px-4 py-8 text-center text-xs text-slate-500">
                      Nenhum catálogo corresponde ao filtro selecionado.
                    </p>
                  ) : (
                    filteredRawItems.map((item) => {
                      const scan = scanByKey.get(item.key);
                      const modeValue: 'disabled' | CatalogDisplayMode = item.rule
                        ? item.rule.mode
                        : 'disabled';
                      const typeLabel = TYPE_LABEL_MAP[item.type] || item.type;

                      return (
                        <div key={item.key} className="p-3.5 space-y-2">
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                {item.rule ? (
                                  <input
                                    type="text"
                                    value={item.rule.name}
                                    onChange={(e) => handleDisplayNameChange(item, e.target.value)}
                                    aria-label={`Nome exibido para ${item.defaultName}`}
                                    className="min-w-0 max-w-[260px] rounded border border-white/[0.1] bg-[#10151F] px-2 py-0.5 text-sm font-medium text-white focus:border-blue-500 focus:outline-none"
                                  />
                                ) : (
                                  <span className="text-sm font-medium text-slate-200 truncate">
                                    {item.defaultName}
                                  </span>
                                )}
                                <span className="text-[11px] text-slate-500">
                                  {typeLabel} · {item.addonName}
                                  {item.platformLabel ? ` · ${item.platformLabel}` : ''}
                                </span>
                              </div>

                              {scan && (
                                <p className="mt-1 text-[11px] tabular-nums text-slate-400">
                                  <span className="font-mono">{scan.latencyMs}ms</span>
                                  <span className="mx-1.5 text-slate-600">·</span>
                                  <span>{scan.itemCount} itens</span>
                                  <span className="mx-1.5 text-slate-600">·</span>
                                  {scan.recommendedAction === 'dead' ? (
                                    <span className="text-red-400">
                                      {scan.error ? `Falha (${scan.error})` : 'Catálogo vazio'}
                                    </span>
                                  ) : scan.duplicateOf ? (
                                    <span className="text-amber-300">
                                      {scan.duplicateOf.overlapPct}% igual a &ldquo;{scan.duplicateOf.name}&rdquo;
                                    </span>
                                  ) : (
                                    <span className="text-emerald-400">
                                      +{scan.exclusiveCount} exclusivos
                                    </span>
                                  )}
                                </p>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <select
                                aria-label={`Modo de exibição de ${item.defaultName}`}
                                value={modeValue}
                                onChange={(e) =>
                                  handleSetCatalogMode(
                                    item,
                                    e.target.value as 'disabled' | CatalogDisplayMode,
                                  )
                                }
                                className={`min-h-[34px] rounded-md border px-2.5 text-xs font-medium focus:border-blue-500 focus:outline-none ${
                                  modeValue === 'home'
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                                    : modeValue === 'search_only'
                                      ? 'border-blue-500/40 bg-blue-500/10 text-blue-200'
                                      : 'border-white/[0.1] bg-[#10151F] text-slate-400'
                                }`}
                              >
                                <option value="disabled">Desativado</option>
                                <option value="home">Na Home</option>
                                <option value="search_only">Apenas Busca</option>
                              </select>

                              {item.rule && (
                                <input
                                  type="text"
                                  value={item.rule.mergeGroup || ''}
                                  onChange={(e) => handleMergeGroupChange(item, e.target.value)}
                                  placeholder="Grupo de mesclagem..."
                                  aria-label={`Grupo de mesclagem de ${item.defaultName}`}
                                  className="min-h-[34px] w-36 rounded-md border border-white/[0.1] bg-[#10151F] px-2.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                                />
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <span>
                  Clique no lápis para renomear qualquer prateleira ou em &ldquo;Fontes / Editar&rdquo; para separar e mesclar manualmente.
                </span>
                <span className="font-mono tabular-nums">{activeRulesCount}/60 fontes ativas</span>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
};
