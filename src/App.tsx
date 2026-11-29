import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccountProfilesBar } from './components/AccountProfilesBar.tsx';
import { AddonManager, type AddonProbeState } from './components/AddonManager.tsx';
import { CatalogManager } from './components/CatalogManager.tsx';
import { FilterSettings } from './components/FilterSettings.tsx';
import { LinkOutputPanel } from './components/LinkOutputPanel.tsx';
import { TopBar } from './components/TopBar.tsx';
import {
  WorkflowPipelineStrip,
  type PipelineNodeSummary,
} from './components/WorkflowPipelineStrip.tsx';
import {
  WorkflowSidebar,
  type WorkflowStepId,
  type WorkflowStepItem,
} from './components/WorkflowSidebar.tsx';
import {
  DEFAULT_CONFIG,
  decodeConfigBase64Url,
  encodeConfigBase64Url,
  type AddonEntry,
  type StreamHubConfig,
} from './core/config.ts';
import {
  appendDiscoveredCatalogRules,
  countResolvedCatalogShelves,
  type DiscoveredCatalogInput,
} from './core/catalogShared.ts';
import { loadLocalDraft, saveLocalDraft } from './core/localDraft.ts';
import type { ManifestProbeResult } from './core/probe.ts';
import { isTvCatalog } from './core/tvM3uShared.ts';
import { auth, googleProvider } from './firebase.ts';
import {
  deleteCloudProfile,
  ensureUserAccountDoc,
  fetchSingleProfile,
  loadUserTmdbSecret,
  saveCloudProfile,
  setDefaultCloudProfile,
  subscribeUserProfiles,
  type SavedProfile,
} from './services/profileService.ts';

interface InitialRouteState {
  encoded: string | null;
  profileIdFromUrl: string | null;
  config: StreamHubConfig;
  profileNameFromDraft?: string;
  loadedFromUrl: boolean;
}

function readInitialStateFromLocation(pathname: string): InitialRouteState {
  const profileMatch = pathname.match(/^\/p\/([^/]+)\/configure\/?$/);
  if (profileMatch && profileMatch[1]) {
    const draft = loadLocalDraft();
    return {
      encoded: null,
      profileIdFromUrl: profileMatch[1],
      config:
        draft.activeProfileId === profileMatch[1]
          ? draft.config
          : { ...DEFAULT_CONFIG, addons: [], resolutions: [...DEFAULT_CONFIG.resolutions] },
      profileNameFromDraft:
        draft.activeProfileId === profileMatch[1] ? draft.activeProfileName : undefined,
      loadedFromUrl: true,
    };
  }

  const base64Match = pathname.match(/^\/([^/]+)\/configure\/?$/);
  if (base64Match && base64Match[1] && base64Match[1] !== 'configure') {
    const rawSegment = base64Match[1];
    const decoded = decodeConfigBase64Url(rawSegment);
    return {
      encoded: rawSegment,
      profileIdFromUrl: null,
      config: decoded,
      loadedFromUrl: true,
    };
  }

  const draft = loadLocalDraft();
  return {
    encoded: null,
    profileIdFromUrl: draft.activeProfileId || null,
    config: draft.config,
    profileNameFromDraft: draft.activeProfileName,
    loadedFromUrl: false,
  };
}

export default function App() {
  const initialState = useMemo(
    () =>
      typeof window !== 'undefined'
        ? readInitialStateFromLocation(window.location.pathname)
        : {
            encoded: null,
            profileIdFromUrl: null,
            config: DEFAULT_CONFIG,
            loadedFromUrl: false,
          },
    [],
  );

  const [config, setConfig] = useState<StreamHubConfig>(initialState.config);
  const [activeStep, setActiveStep] = useState<WorkflowStepId>('addons');
  const [generatedEncoded, setGeneratedEncoded] = useState<string | null>(initialState.encoded);
  const [validationError, setValidationError] = useState('');
  const [probeMap, setProbeMap] = useState<Record<string, AddonProbeState>>({});
  const customNamedUrlsRef = useRef<Set<string>>(new Set());
  const catalogInitializedUrlsRef = useRef<Set<string>>(
    new Set(
      initialState.config.catalogs && initialState.config.catalogs.length > 0
        ? initialState.config.addons.map((a) => a.url)
        : [],
    ),
  );

  // Estado de Usuário & Perfis na Nuvem (Firebase Auth + Firestore)
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState('');
  const [profiles, setProfiles] = useState<SavedProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(
    initialState.profileIdFromUrl,
  );
  const [defaultProfileId, setDefaultProfileId] = useState<string | undefined>(undefined);
  const [profileNameInput, setProfileNameInput] = useState(
    initialState.profileNameFromDraft || 'Principal Nuvio + Stremio',
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState('');
  const [saveError, setSaveError] = useState('');
  const [userTmdbSecret, setUserTmdbSecret] = useState('');

  const applyProbeResults = useCallback((results: ManifestProbeResult[]) => {
    setProbeMap((prev) => {
      const next = { ...prev };
      for (const data of results) {
        next[data.url] = {
          status: data.active ? 'active' : 'inactive',
          manifestName: data.name,
          logo: data.logo,
          version: data.version,
          catalogs: data.catalogs ?? prev[data.url]?.catalogs,
          error: data.error,
          latencyMs: data.latencyMs,
        };
      }
      return next;
    });

    const activeByUrl = new Map<string, ManifestProbeResult>();
    const newlyDiscoveredCatalogs: DiscoveredCatalogInput[] = [];

    for (const item of results) {
      if (item.active && (item.name || item.logo)) {
        activeByUrl.set(item.url, item);
      }
      if (item.active && !catalogInitializedUrlsRef.current.has(item.url)) {
        catalogInitializedUrlsRef.current.add(item.url);
        for (const cat of item.catalogs || []) {
          newlyDiscoveredCatalogs.push({
            addonUrl: item.url,
            type: cat.type,
            id: cat.id,
            name: cat.name?.trim() || cat.id,
            searchRequired: cat.searchRequired,
          });
        }
      }
    }

    if (activeByUrl.size > 0 || newlyDiscoveredCatalogs.length > 0) {
      setConfig((prev) => {
        const nextAddons =
          activeByUrl.size > 0
            ? prev.addons.map((item) => {
                const hit = activeByUrl.get(item.url);
                if (!hit) return item;
                const shouldAdoptManifestName =
                  Boolean(hit.name) && !customNamedUrlsRef.current.has(item.url);
                return {
                  ...item,
                  name: shouldAdoptManifestName && hit.name ? hit.name : item.name,
                  logo: hit.logo || item.logo,
                };
              })
            : prev.addons;

        const nextCatalogs =
          newlyDiscoveredCatalogs.length > 0
            ? appendDiscoveredCatalogRules(prev.catalogs, newlyDiscoveredCatalogs)
            : prev.catalogs;

        return {
          ...prev,
          addons: nextAddons,
          ...(nextCatalogs && nextCatalogs.length > 0 ? { catalogs: nextCatalogs } : {}),
        };
      });
    }
  }, []);

  const probeAddonsBatch = useCallback(
    async (urls: string[], force = false) => {
      const cleanUrls = Array.from(new Set(urls.map((u) => u.trim()).filter(Boolean)));
      if (cleanUrls.length === 0) return;

      setProbeMap((prev) => {
        const next = { ...prev };
        for (const url of cleanUrls) {
          next[url] = {
            status: 'checking',
            manifestName: prev[url]?.manifestName,
            logo: prev[url]?.logo,
            version: prev[url]?.version,
            catalogs: prev[url]?.catalogs,
          };
        }
        return next;
      });

      try {
        const response = await fetch('/api/probe-manifests', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: cleanUrls, force }),
        });
        const payload = (await response.json()) as { results?: ManifestProbeResult[] };
        if (Array.isArray(payload.results)) {
          applyProbeResults(payload.results);
        }
      } catch {
        setProbeMap((prev) => {
          const next = { ...prev };
          for (const url of cleanUrls) {
            next[url] = { status: 'inactive', error: 'Falha na consulta' };
          }
          return next;
        });
      }
    },
    [applyProbeResults],
  );

  const probeAddon = useCallback(
    async (addonUrl: string, hasCustomName = false, force = false) => {
      if (hasCustomName) {
        customNamedUrlsRef.current.add(addonUrl);
      }

      setProbeMap((prev) => ({
        ...prev,
        [addonUrl]: {
          status: 'checking',
          manifestName: prev[addonUrl]?.manifestName,
          logo: prev[addonUrl]?.logo,
          version: prev[addonUrl]?.version,
          catalogs: prev[addonUrl]?.catalogs,
        },
      }));

      try {
        const response = await fetch(
          `/api/probe-manifest?url=${encodeURIComponent(addonUrl)}${force ? '&force=1' : ''}`,
        );
        const data = (await response.json()) as ManifestProbeResult;
        applyProbeResults([data]);
      } catch {
        setProbeMap((prev) => ({
          ...prev,
          [addonUrl]: {
            status: 'inactive',
            error: 'Falha na consulta',
          },
        }));
      }
    },
    [applyProbeResults],
  );

  // Persiste rascunho local instantaneamente para evitar perda entre recarregamentos
  useEffect(() => {
    saveLocalDraft(config, activeProfileId, profileNameInput);
  }, [config, activeProfileId, profileNameInput]);

  // Se acessou /p/:profileId/configure diretamente, carrega do Firestore
  useEffect(() => {
    if (!initialState.profileIdFromUrl || !initialState.loadedFromUrl) return;
    let cancelled = false;
    void fetchSingleProfile(initialState.profileIdFromUrl)
      .then((loaded) => {
        if (cancelled || !loaded) return;
        catalogInitializedUrlsRef.current = new Set(
          loaded.config.catalogs && loaded.config.catalogs.length > 0
            ? loaded.config.addons.map((a) => a.url)
            : [],
        );
        setConfig((prev) => ({
          ...loaded.config,
          tmdbApiKey: prev.tmdbApiKey || userTmdbSecret || '',
        }));
        setActiveProfileId(loaded.id);
        setProfileNameInput(loaded.name);
        void probeAddonsBatch(loaded.config.addons.map((a) => a.url));
      })
      .catch(() => {
        // Perfil inacessível ou inexistente
      });
    return () => {
      cancelled = true;
    };
  }, [initialState.loadedFromUrl, initialState.profileIdFromUrl, probeAddonsBatch, userTmdbSecret]);

  // Verifica status/imagem/nome dos addons iniciais em uma única requisição em lote
  useEffect(() => {
    if (initialState.config.addons.length > 0) {
      void probeAddonsBatch(initialState.config.addons.map((a) => a.url));
    }
  }, [initialState.config.addons, probeAddonsBatch]);

  // Sincronização Firebase Auth + Perfis Salvos
  useEffect(() => {
    let active = true;
    let unsubscribeProfiles: (() => void) | undefined;

    void getRedirectResult(auth)
      .then((result) => {
        if (active && result?.user) {
          setAuthError('');
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Não foi possível concluir o login com Google.',
        );
        setActiveStep('profiles');
      });

    const unsubscribeAuth = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthLoading(false);
      if (nextUser) {
        setAuthError('');
      }

      if (unsubscribeProfiles) {
        unsubscribeProfiles();
        unsubscribeProfiles = undefined;
      }

      if (!nextUser) {
        setProfiles([]);
        setDefaultProfileId(undefined);
        return;
      }

      try {
        const account = await ensureUserAccountDoc(nextUser);
        setDefaultProfileId(account.defaultProfileId);

        const savedTmdb = await loadUserTmdbSecret(nextUser.uid);
        if (savedTmdb) {
          setUserTmdbSecret(savedTmdb);
          setConfig((prev) => (prev.tmdbApiKey ? prev : { ...prev, tmdbApiKey: savedTmdb }));
        }

        let didAutoLoadDefault = false;
        unsubscribeProfiles = subscribeUserProfiles(
          nextUser.uid,
          (list) => {
            setProfiles(list);
            if (
              !didAutoLoadDefault &&
              !initialState.loadedFromUrl &&
              initialState.config.addons.length === 0 &&
              list.length > 0
            ) {
              didAutoLoadDefault = true;
              const target =
                list.find((p) => p.id === account.defaultProfileId) || list[0];
              catalogInitializedUrlsRef.current = new Set(
                target.config.catalogs && target.config.catalogs.length > 0
                  ? target.config.addons.map((a) => a.url)
                  : [],
              );
              setConfig({
                ...target.config,
                tmdbApiKey: savedTmdb || '',
              });
              setActiveProfileId(target.id);
              setProfileNameInput(target.name);
              void probeAddonsBatch(target.config.addons.map((a) => a.url));
            }
          },
          (err) => {
            setSaveError(err.message);
          },
        );
      } catch (err) {
        setAuthError(
          err instanceof Error ? err.message : 'Erro ao sincronizar conta com Firestore.',
        );
      }
    });

    return () => {
      active = false;
      unsubscribeAuth();
      if (unsubscribeProfiles) unsubscribeProfiles();
    };
  }, [initialState.config.addons.length, initialState.loadedFromUrl, probeAddonsBatch]);

  useEffect(() => {
    const handlePopState = () => {
      const parsed = readInitialStateFromLocation(window.location.pathname);
      setConfig(parsed.config);
      setGeneratedEncoded(parsed.encoded);
      setActiveProfileId(parsed.profileIdFromUrl);
      setValidationError('');
      if (parsed.config.addons.length > 0) {
        void probeAddonsBatch(parsed.config.addons.map((a) => a.url));
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [probeAddonsBatch]);

  const currentEncoded = useMemo(() => encodeConfigBase64Url(config), [config]);
  const isDirtySinceGenerate = Boolean(generatedEncoded && generatedEncoded !== currentEncoded);

  const activeSavedProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || null,
    [profiles, activeProfileId],
  );

  const hasUnsavedProfileChanges = useMemo(() => {
    if (!activeSavedProfile) return false;
    const savedEncoded = encodeConfigBase64Url({
      ...activeSavedProfile.config,
      tmdbApiKey: config.tmdbApiKey,
    });
    return savedEncoded !== currentEncoded || activeSavedProfile.name !== profileNameInput.trim();
  }, [activeSavedProfile, config.tmdbApiKey, currentEncoded, profileNameInput]);

  const handleSignIn = async () => {
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code =
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : undefined;

      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/operation-not-supported-in-this-environment'
      ) {
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirectErr) {
          setAuthError(
            redirectErr instanceof Error
              ? redirectErr.message
              : 'Não foi possível concluir o login com Google.',
          );
          setActiveStep('profiles');
          return;
        }
      }

      setAuthError(
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o login com Google.',
      );
      setActiveStep('profiles');
    }
  };

  const handleSignOut = async () => {
    setAuthError('');
    try {
      await signOut(auth);
      setSaveFeedback('');
      setSaveError('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Erro ao sair da conta.');
    }
  };

  const handleSaveProfile = async (asNew: boolean) => {
    if (!user) return;
    if (config.addons.length === 0) {
      setSaveError('Adicione pelo menos um addon antes de salvar um perfil.');
      return;
    }

    setSavingProfile(true);
    setSaveError('');
    setSaveFeedback('');

    try {
      const targetProfileId = asNew ? null : activeProfileId;
      const shouldSetDefault = !defaultProfileId || asNew === false;
      const savedId = await saveCloudProfile(
        user.uid,
        targetProfileId,
        profileNameInput || 'Principal Nuvio + Stremio',
        config,
        shouldSetDefault,
      );
      setActiveProfileId(savedId);
      if (shouldSetDefault) {
        setDefaultProfileId(savedId);
      }
      if (typeof window !== 'undefined') {
        window.history.replaceState(null, '', `/p/${savedId}/configure`);
      }
      setSaveFeedback(
        asNew
          ? 'Novo perfil salvo na nuvem com link permanente.'
          : 'Perfil atualizado na nuvem. O link no Nuvio/Stremio já reflete as alterações.',
      );
      window.setTimeout(() => setSaveFeedback(''), 4000);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Erro ao salvar perfil no Firestore.',
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSelectProfile = (profile: SavedProfile) => {
    setSaveError('');
    setSaveFeedback('');
    setValidationError('');
    setActiveProfileId(profile.id);
    setProfileNameInput(profile.name);
    catalogInitializedUrlsRef.current = new Set(
      profile.config.catalogs && profile.config.catalogs.length > 0
        ? profile.config.addons.map((a) => a.url)
        : [],
    );
    setConfig({
      ...profile.config,
      tmdbApiKey: config.tmdbApiKey || userTmdbSecret || '',
    });
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', `/p/${profile.id}/configure`);
    }
    void probeAddonsBatch(profile.config.addons.map((a) => a.url));
  };

  const handleSetDefaultProfile = async (profileId: string) => {
    if (!user) return;
    setSaveError('');
    try {
      await setDefaultCloudProfile(user.uid, profileId);
      setDefaultProfileId(profileId);
      setSaveFeedback('Perfil padrão atualizado.');
      window.setTimeout(() => setSaveFeedback(''), 3000);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Não foi possível definir o perfil padrão.',
      );
    }
  };

  const handleDeleteProfile = async (profile: SavedProfile) => {
    setSaveError('');
    try {
      await deleteCloudProfile(profile.id);
      if (activeProfileId === profile.id) {
        setActiveProfileId(null);
        setProfileNameInput('Novo Perfil');
        if (typeof window !== 'undefined') {
          window.history.replaceState(null, '', '/configure');
        }
      }
      setSaveFeedback(`Perfil "${profile.name}" excluído.`);
      window.setTimeout(() => setSaveFeedback(''), 3000);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Erro ao excluir perfil.',
      );
    }
  };

  const handleStartNewDraft = () => {
    setActiveProfileId(null);
    setProfileNameInput('Novo Perfil');
    setSaveFeedback('');
    setSaveError('');
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/configure');
    }
  };

  const handleAddAddon = (addon: AddonEntry, hasCustomName = false) => {
    setValidationError('');
    setConfig((prev) => ({
      ...prev,
      addons: [...prev.addons, addon],
    }));
    void probeAddon(addon.url, hasCustomName);
  };

  const handleUpdateAddon = (oldUrl: string, updated: AddonEntry, hasCustomName = false) => {
    setValidationError('');
    const urlChanged = oldUrl !== updated.url;
    const keepCustomName =
      hasCustomName || (!urlChanged && customNamedUrlsRef.current.has(oldUrl));

    if (urlChanged) {
      customNamedUrlsRef.current.delete(oldUrl);
      catalogInitializedUrlsRef.current.delete(oldUrl);
    }
    if (keepCustomName) {
      customNamedUrlsRef.current.add(updated.url);
    } else {
      customNamedUrlsRef.current.delete(updated.url);
    }

    setConfig((prev) => ({
      ...prev,
      addons: prev.addons.map((item) => (item.url === oldUrl ? updated : item)),
      catalogs: urlChanged && prev.catalogs
        ? prev.catalogs.map((cat) =>
            cat.addonUrl === oldUrl ? { ...cat, addonUrl: updated.url } : cat,
          )
        : prev.catalogs,
    }));

    if (urlChanged) {
      setProbeMap((prev) => {
        const next = { ...prev };
        delete next[oldUrl];
        return next;
      });
      void probeAddon(updated.url, keepCustomName, true);
    }
  };

  const handleRemoveAddon = (url: string) => {
    customNamedUrlsRef.current.delete(url);
    catalogInitializedUrlsRef.current.delete(url);
    setConfig((prev) => ({
      ...prev,
      addons: prev.addons.filter((item) => item.url !== url),
      catalogs: prev.catalogs?.filter((cat) => cat.addonUrl !== url),
    }));
    setProbeMap((prev) => {
      const next = { ...prev };
      delete next[url];
      return next;
    });
  };

  const handleRefreshAll = () => {
    void probeAddonsBatch(
      config.addons.map((a) => a.url),
      true,
    );
  };

  const handleGenerate = () => {
    setActiveStep('deploy');
    if (config.addons.length === 0) {
      setValidationError('Adicione pelo menos um addon upstream antes de gerar o link.');
      return;
    }

    setValidationError('');
    const encoded = encodeConfigBase64Url(config);
    setGeneratedEncoded(encoded);

    if (typeof window !== 'undefined' && !activeProfileId) {
      window.history.replaceState(null, '', `/${encoded}/configure`);
    }
  };

  const languageSummary =
    config.languageMode === 'only_ptbr'
      ? 'Apenas PT-BR'
      : config.languageMode === 'prioritize_ptbr'
        ? 'PT-BR prioritário'
        : 'Todos os idiomas';

  const activeAddonsCount = config.addons.filter(
    (addon) => probeMap[addon.url]?.status === 'active',
  ).length;
  const inactiveAddonsCount = config.addons.filter(
    (addon) => probeMap[addon.url]?.status === 'inactive',
  ).length;
  const checkingAddonsCount = config.addons.filter(
    (addon) => probeMap[addon.url]?.status === 'checking',
  ).length;

  const { discoveredCatalogsCount, detectedTvCatalogs } = useMemo(() => {
    const vodKeys = new Set<string>();
    const tvKeys = new Set<string>();
    const tvSources: Array<{ addonName: string; catalogName: string }> = [];

    for (const addon of config.addons) {
      for (const cat of probeMap[addon.url]?.catalogs || []) {
        const key = `${addon.url}::${cat.type}::${cat.id}`;
        if (isTvCatalog(cat.type, cat.id, cat.name)) {
          if (!tvKeys.has(key)) {
            tvKeys.add(key);
            tvSources.push({ addonName: addon.name, catalogName: cat.name || cat.id });
          }
        } else {
          vodKeys.add(key);
        }
      }
    }

    return {
      discoveredCatalogsCount: vodKeys.size,
      detectedTvCatalogs: tvSources,
    };
  }, [config.addons, probeMap]);

  const shelfCounts = useMemo(
    () => countResolvedCatalogShelves(config.catalogs),
    [config.catalogs],
  );
  const activeCatalogsCount = shelfCounts.totalShelves;
  const homeCatalogsCount = shelfCounts.homeShelves;

  const workflowSteps = useMemo<WorkflowStepItem[]>(() => {
    const addonSummary =
      config.addons.length === 0
        ? 'Nenhum conectado'
        : checkingAddonsCount > 0
          ? `${config.addons.length} verificando...`
          : inactiveAddonsCount > 0
            ? `${activeAddonsCount}/${config.addons.length} ativos`
            : `${config.addons.length} ${config.addons.length === 1 ? 'ativo' : 'ativos'}`;

    const tvSuffix =
      detectedTvCatalogs.length > 0 ? ` · ${detectedTvCatalogs.length} TV→M3U` : '';
    const catalogSummary =
      activeCatalogsCount > 0
        ? `${activeCatalogsCount} ${activeCatalogsCount === 1 ? 'prateleira' : 'prateleiras'} · ${homeCatalogsCount} Home${tvSuffix}`
        : discoveredCatalogsCount > 0
          ? `${discoveredCatalogsCount} descobertos${tvSuffix}`
          : detectedTvCatalogs.length > 0
            ? `${detectedTvCatalogs.length} TV→M3U`
            : 'Opcional';

    const profileSummary = !user
      ? 'Rascunho local'
      : activeSavedProfile
        ? hasUnsavedProfileChanges
          ? `${activeSavedProfile.name} · editado`
          : activeSavedProfile.name
        : `${profiles.length} ${profiles.length === 1 ? 'salvo' : 'salvos'}`;

    const deploySummary = activeProfileId
      ? hasUnsavedProfileChanges
        ? 'Perfil editado'
        : 'Link permanente'
      : generatedEncoded
        ? isDirtySinceGenerate
          ? 'Link desatualizado'
          : 'URL pronta'
        : 'Aguardando geração';

    return [
      {
        id: 'addons',
        index: '01',
        label: 'Fontes & Addons',
        shortLabel: 'Fontes',
        summary: addonSummary,
        completed: config.addons.length > 0 && inactiveAddonsCount === 0,
        warning: inactiveAddonsCount > 0,
      },
      {
        id: 'catalogs',
        index: '02',
        label: 'Catálogos',
        shortLabel: 'Catálogos',
        summary: catalogSummary,
        completed: activeCatalogsCount > 0,
      },
      {
        id: 'filters',
        index: '03',
        label: 'Filtros & Regras',
        shortLabel: 'Filtros',
        summary: `${config.resolutions.length} res · ${languageSummary}`,
        completed: config.resolutions.length > 0,
      },
      {
        id: 'profiles',
        index: '04',
        label: 'Perfis na Nuvem',
        shortLabel: 'Perfis',
        summary: profileSummary,
        completed: Boolean(activeSavedProfile && !hasUnsavedProfileChanges),
        warning: Boolean(activeSavedProfile && hasUnsavedProfileChanges),
      },
      {
        id: 'deploy',
        index: '05',
        label: 'Publicar & Testar',
        shortLabel: 'Publicar',
        summary: deploySummary,
        completed: Boolean(
          (activeProfileId && !hasUnsavedProfileChanges) ||
            (generatedEncoded && !isDirtySinceGenerate),
        ),
        warning: Boolean(
          (!activeProfileId && isDirtySinceGenerate) ||
            (activeProfileId && hasUnsavedProfileChanges),
        ),
      },
    ];
  }, [
    activeAddonsCount,
    activeCatalogsCount,
    activeProfileId,
    activeSavedProfile,
    checkingAddonsCount,
    config.addons.length,
    config.resolutions.length,
    detectedTvCatalogs.length,
    discoveredCatalogsCount,
    generatedEncoded,
    hasUnsavedProfileChanges,
    homeCatalogsCount,
    inactiveAddonsCount,
    isDirtySinceGenerate,
    languageSummary,
    profiles.length,
    user,
  ]);

  const pipelineNodes = useMemo<PipelineNodeSummary[]>(() => {
    return [
      {
        id: 'addons',
        title: '1. Fontes',
        primaryMetric: `${config.addons.length} ${config.addons.length === 1 ? 'addon' : 'addons'}`,
        secondaryMeta:
          config.addons.length === 0
            ? 'Adicione URLs upstream'
            : checkingAddonsCount > 0
              ? 'Verificando manifestos...'
              : `${activeAddonsCount} ${activeAddonsCount === 1 ? 'ativo' : 'ativos'}${inactiveAddonsCount > 0 ? ` · ${inactiveAddonsCount} ${inactiveAddonsCount === 1 ? 'inativo' : 'inativos'}` : ''}`,
        state:
          config.addons.length === 0
            ? 'idle'
            : inactiveAddonsCount > 0
              ? 'attention'
              : 'ready',
      },
      {
        id: 'catalogs',
        title: '2. Catálogos',
        primaryMetric:
          activeCatalogsCount > 0
            ? `${activeCatalogsCount} ${activeCatalogsCount === 1 ? 'prateleira' : 'prateleiras'}`
            : `${discoveredCatalogsCount} descobertos`,
        secondaryMeta:
          activeCatalogsCount > 0
            ? `${homeCatalogsCount} Home · ${discoveredCatalogsCount} fontes`
            : 'Edição e mesclagem manual',
        state: activeCatalogsCount > 0 ? 'ready' : 'idle',
      },
      {
        id: 'filters',
        title: '3. Filtros',
        primaryMetric: languageSummary,
        secondaryMeta: `${config.strictMetaMatch ? 'Strict Match' : 'Match livre'} · ${config.timeoutMs} ms`,
        state: config.resolutions.length > 0 ? 'ready' : 'attention',
      },
      {
        id: 'deploy',
        title: '4. Saída',
        primaryMetric: activeProfileId
          ? 'Link Permanente'
          : generatedEncoded
            ? 'URL Stateless'
            : 'Não gerado',
        secondaryMeta: activeProfileId
          ? hasUnsavedProfileChanges
            ? 'Alterações pendentes'
            : 'Sincronizado na nuvem'
          : generatedEncoded
            ? isDirtySinceGenerate
              ? 'Clique para atualizar'
              : 'Pronto para instalar'
            : 'Gere e teste ao vivo',
        state:
          (activeProfileId && !hasUnsavedProfileChanges) ||
          (generatedEncoded && !isDirtySinceGenerate)
            ? 'ready'
            : activeProfileId || generatedEncoded
              ? 'attention'
              : 'idle',
      },
    ];
  }, [
    activeAddonsCount,
    activeCatalogsCount,
    activeProfileId,
    checkingAddonsCount,
    config.addons.length,
    config.resolutions.length,
    config.strictMetaMatch,
    config.timeoutMs,
    discoveredCatalogsCount,
    generatedEncoded,
    hasUnsavedProfileChanges,
    homeCatalogsCount,
    inactiveAddonsCount,
    isDirtySinceGenerate,
    languageSummary,
  ]);

  const stageMeta: Record<WorkflowStepId, { title: string; subtitle: string }> = {
    addons: {
      title: 'Fontes & Addons Upstream',
      subtitle:
        'Conecte seus addons compatíveis com Stremio para validar disponibilidade, logos e catálogos expostos.',
    },
    catalogs: {
      title: 'Catálogos & Mesclagem Manual',
      subtitle:
        'Todos os catálogos dos seus addons aparecem diretamente aqui: renomeie, escolha Home/Busca/Off ou selecione para mesclar manualmente.',
    },
    filters: {
      title: 'Filtros e Motor Anti-Mismatch',
      subtitle:
        'Configure resoluções aceitas, prioridade PT-BR, validação via Cinemeta/TMDB e timeout por addon.',
    },
    profiles: {
      title: 'Perfis Salvos na Nuvem',
      subtitle:
        'Mantenha múltiplos perfis sincronizados na sua conta com link permanente para Nuvio e Stremio.',
    },
    deploy: {
      title: 'Publicar e Testar Pipeline',
      subtitle:
        'Copie sua URL final de instalação e execute uma consulta real para inspecionar latência e streams.',
    },
  };

  const currentStepIndex = workflowSteps.findIndex((s) => s.id === activeStep);
  const prevStep = currentStepIndex > 0 ? workflowSteps[currentStepIndex - 1] : null;
  const nextStep =
    currentStepIndex >= 0 && currentStepIndex < workflowSteps.length - 1
      ? workflowSteps[currentStepIndex + 1]
      : null;

  const activeStepItem = workflowSteps[currentStepIndex] || workflowSteps[0];
  const currentMeta = stageMeta[activeStep];

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[#090C12] text-slate-100">
      {/* Left Workflow Rail (Desktop) */}
      <WorkflowSidebar
        steps={workflowSteps}
        activeStep={activeStep}
        onSelectStep={setActiveStep}
        user={user}
        authLoading={authLoading}
        onSignIn={() => void handleSignIn()}
        onSignOut={() => void handleSignOut()}
        renderMode="rail"
      />

      {/* Right Workspace Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          stepTitle={activeStepItem.label}
          activeProfileName={activeSavedProfile?.name || (activeProfileId ? profileNameInput : null)}
          canQuickSaveProfile={Boolean(user && config.addons.length > 0)}
          savingProfile={savingProfile}
          hasUnsavedProfileChanges={hasUnsavedProfileChanges}
          onQuickSaveProfile={() => void handleSaveProfile(!activeProfileId)}
          onGenerateClick={handleGenerate}
        />

        {/* Mobile / Tablet Compact Horizontal Stepper */}
        <WorkflowSidebar
          steps={workflowSteps}
          activeStep={activeStep}
          onSelectStep={setActiveStep}
          user={user}
          authLoading={authLoading}
          onSignIn={() => void handleSignIn()}
          onSignOut={() => void handleSignOut()}
          renderMode="mobile"
        />

        {/* Workflow Canvas */}
        <main className="workflow-canvas-bg flex-1 px-4 py-5 sm:px-6 lg:px-8 lg:py-6">
          <div className="mx-auto w-full max-w-[1040px] space-y-5">
            {/* Contextual Stage Header */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div className="min-w-0">
                <p className="font-mono text-xs text-blue-400 tabular-nums">
                  Etapa {activeStepItem.index} de 05
                </p>
                <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-white sm:text-3xl [text-wrap:balance]">
                  {currentMeta.title}
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-400 max-w-2xl">
                  {currentMeta.subtitle}
                </p>
              </div>
            </div>

            {/* Interactive 4-Node Visual Pipeline Strip */}
            <WorkflowPipelineStrip
              nodes={pipelineNodes}
              activeStep={activeStep}
              onSelectStep={setActiveStep}
            />

            {/* Active Workflow Stage Surface */}
            <div>
              {activeStep === 'addons' && (
                <AddonManager
                  addons={config.addons}
                  probeMap={probeMap}
                  onAddAddon={handleAddAddon}
                  onUpdateAddon={handleUpdateAddon}
                  onRemoveAddon={handleRemoveAddon}
                  onRefreshAddon={(url) =>
                    void probeAddon(url, customNamedUrlsRef.current.has(url), true)
                  }
                  onRefreshAll={handleRefreshAll}
                />
              )}

              {activeStep === 'catalogs' && (
                <CatalogManager
                  addons={config.addons}
                  probeMap={probeMap}
                  config={config}
                  onChange={setConfig}
                  onGoToM3u={() => {
                    if (!activeProfileId && !generatedEncoded && config.addons.length > 0) {
                      handleGenerate();
                    } else {
                      setActiveStep('deploy');
                    }
                  }}
                />
              )}

              {activeStep === 'filters' && (
                <FilterSettings config={config} onChange={setConfig} />
              )}

              {activeStep === 'profiles' && (
                <AccountProfilesBar
                  user={user}
                  authLoading={authLoading}
                  authError={authError}
                  profiles={profiles}
                  activeProfileId={activeProfileId}
                  defaultProfileId={defaultProfileId}
                  profileNameInput={profileNameInput}
                  savingProfile={savingProfile}
                  saveFeedback={saveFeedback}
                  saveError={saveError}
                  hasAddons={config.addons.length > 0}
                  onProfileNameChange={setProfileNameInput}
                  onSignIn={() => void handleSignIn()}
                  onSignOut={() => void handleSignOut()}
                  onSaveProfile={(asNew) => void handleSaveProfile(asNew)}
                  onSelectProfile={handleSelectProfile}
                  onSetDefaultProfile={(id) => void handleSetDefaultProfile(id)}
                  onDeleteProfile={(profile) => void handleDeleteProfile(profile)}
                  onStartNewDraft={handleStartNewDraft}
                />
              )}

              {activeStep === 'deploy' && (
                <LinkOutputPanel
                  addons={config.addons}
                  encodedConfig={generatedEncoded}
                  activeProfileId={activeProfileId}
                  activeProfileName={activeSavedProfile?.name || profileNameInput}
                  hasAddons={config.addons.length > 0}
                  tvCatalogsCount={detectedTvCatalogs.length}
                  tvCatalogSources={detectedTvCatalogs}
                  validationError={validationError}
                  onGenerate={handleGenerate}
                  onGoToAddons={() => setActiveStep('addons')}
                  isDirtySinceGenerate={isDirtySinceGenerate}
                  hasUnsavedProfileChanges={hasUnsavedProfileChanges}
                />
              )}
            </div>

            {/* Workflow Step Footer Navigation */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-5">
              <div>
                {prevStep ? (
                  <button
                    type="button"
                    onClick={() => setActiveStep(prevStep.id)}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-white/[0.1] bg-[#10151F] px-4 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-white/20 hover:text-white whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  >
                    <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Voltar: {prevStep.shortLabel}</span>
                  </button>
                ) : (
                  <a
                    href="/manifest.json"
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs text-slate-500 hover:text-slate-300 transition-colors"
                  >
                    /manifest.json
                  </a>
                )}
              </div>

              <div className="flex items-center gap-3">
                {prevStep && (
                  <a
                    href="/manifest.json"
                    target="_blank"
                    rel="noreferrer"
                    className="hidden sm:inline font-mono text-xs text-slate-500 hover:text-slate-300 transition-colors"
                  >
                    /manifest.json
                  </a>
                )}

                {nextStep && (
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        nextStep.id === 'deploy' &&
                        config.addons.length > 0 &&
                        !generatedEncoded &&
                        !activeProfileId &&
                        detectedTvCatalogs.length === 0
                      ) {
                        handleGenerate();
                      } else {
                        setActiveStep(nextStep.id);
                      }
                    }}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                  >
                    <span>Próxima etapa: {nextStep.shortLabel}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
