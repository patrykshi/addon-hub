import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Copy, Download, ExternalLink, Play, RefreshCw, Tv } from 'lucide-react';
import type { AddonEntry } from '../core/config.ts';
import type { StremioStream } from '../core/matcher.ts';
import type { AddonFetchDiagnostic } from '../core/pipeline.ts';
import type { TvChannelProbeReport, TvM3uSummary } from '../core/tvM3uShared.ts';

interface LinkOutputPanelProps {
  addons?: AddonEntry[];
  encodedConfig: string | null;
  activeProfileId: string | null;
  activeProfileName?: string;
  hasAddons: boolean;
  tvCatalogsCount?: number;
  tvCatalogSources?: Array<{ addonName: string; catalogName: string }>;
  validationError: string;
  onGenerate: () => void;
  onGoToAddons?: () => void;
  isDirtySinceGenerate: boolean;
  hasUnsavedProfileChanges?: boolean;
}

interface DebugStreamResponse {
  durationMs: number;
  streams: StremioStream[];
  stats: {
    addonsQueried: number;
    addonsSucceeded: number;
    rawCount: number;
    finalCount: number;
    canonicalTitles: string[];
    canonicalYear?: number;
    addonResults?: AddonFetchDiagnostic[];
  };
  error?: string;
}

interface ServerInfoResponse {
  publicUrl?: string | null;
  lanUrls?: string[];
  port?: number;
}

export const LinkOutputPanel: React.FC<LinkOutputPanelProps> = ({
  addons = [],
  encodedConfig,
  activeProfileId,
  activeProfileName,
  hasAddons,
  tvCatalogsCount = 0,
  tvCatalogSources = [],
  validationError,
  onGenerate,
  onGoToAddons,
  isDirtySinceGenerate,
  hasUnsavedProfileChanges = false,
}) => {
  const [linkMode, setLinkMode] = useState<'profile' | 'stateless'>(
    activeProfileId ? 'profile' : 'stateless',
  );
  const [copied, setCopied] = useState(false);
  const [copiedM3u, setCopiedM3u] = useState(false);
  const [m3uProxyMode, setM3uProxyMode] = useState(false);
  const [tvSummaryLoading, setTvSummaryLoading] = useState(false);
  const [tvSummary, setTvSummary] = useState<TvM3uSummary | null>(null);
  const [tvSummaryError, setTvSummaryError] = useState('');
  const [tvProbeLoading, setTvProbeLoading] = useState(false);
  const [tvProbeReport, setTvProbeReport] = useState<TvChannelProbeReport | null>(null);
  const [tvProbeError, setTvProbeError] = useState('');
  const [tvProbeFilter, setTvProbeFilter] = useState<'all' | 'online' | 'offline'>('all');
  const [testType, setTestType] = useState<'movie' | 'series'>('movie');
  const [testId, setTestId] = useState('tt0137523');
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<DebugStreamResponse | null>(null);
  const [testError, setTestError] = useState('');
  const [serverInfo, setServerInfo] = useState<ServerInfoResponse | null>(null);
  const [selectedOrigin, setSelectedOrigin] = useState<string>('');

  useEffect(() => {
    if (activeProfileId) {
      setLinkMode('profile');
    } else {
      setLinkMode('stateless');
    }
  }, [activeProfileId]);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/server-info')
      .then((res) => (res.ok ? (res.json() as Promise<ServerInfoResponse>) : null))
      .then((data) => {
        if (cancelled || !data) return;
        setServerInfo(data);
        if (data.publicUrl) {
          setSelectedOrigin(data.publicUrl);
        }
      })
      .catch(() => {
        // Opcional em ambientes sem /api/server-info
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const browserOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const isLocalBrowser =
    typeof window !== 'undefined' &&
    /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);

  const originOptions = React.useMemo(() => {
    const options: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    const pushOption = (value: string, label: string) => {
      const clean = value.replace(/\/+$/, '');
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      options.push({ value: clean, label });
    };

    if (serverInfo?.publicUrl) {
      pushOption(serverInfo.publicUrl, `URL Pública (${serverInfo.publicUrl})`);
    }
    pushOption(
      browserOrigin,
      isLocalBrowser ? `Este PC (${browserOrigin})` : `Endereço atual (${browserOrigin})`,
    );
    if (isLocalBrowser && Array.isArray(serverInfo?.lanUrls)) {
      for (const lan of serverInfo.lanUrls) {
        pushOption(lan, `Rede local / TV (${lan})`);
      }
    }
    return options;
  }, [browserOrigin, isLocalBrowser, serverInfo]);

  const effectiveOrigin =
    selectedOrigin && originOptions.some((o) => o.value === selectedOrigin)
      ? selectedOrigin
      : originOptions[0]?.value || browserOrigin;

  const usingProfileLink = Boolean(activeProfileId) && linkMode === 'profile';

  const manifestHttpUrl = usingProfileLink && activeProfileId
    ? `${effectiveOrigin}/p/${activeProfileId}/manifest.json`
    : encodedConfig
      ? `${effectiveOrigin}/${encodedConfig}/manifest.json`
      : '';

  const manifestStremioUrl = manifestHttpUrl
    ? manifestHttpUrl.replace(/^https?:\/\//i, 'stremio://')
    : '';

  const editConfigureUrl = usingProfileLink && activeProfileId
    ? `/p/${activeProfileId}/configure`
    : encodedConfig
      ? `/${encodedConfig}/configure`
      : '';

  const m3uBaseUrl = usingProfileLink && activeProfileId
    ? `${effectiveOrigin}/p/${activeProfileId}/playlist.m3u`
    : encodedConfig
      ? `${effectiveOrigin}/${encodedConfig}/playlist.m3u`
      : '';

  const m3uHttpUrl = m3uBaseUrl
    ? m3uProxyMode
      ? `${m3uBaseUrl}?proxy=1`
      : m3uBaseUrl
    : '';

  const m3uDownloadUrl = m3uBaseUrl
    ? `${m3uBaseUrl}?download=1${m3uProxyMode ? '&proxy=1' : ''}`
    : '';

  const tvSummaryPath = usingProfileLink && activeProfileId
    ? `/p/${activeProfileId}/tv-summary.json`
    : encodedConfig
      ? `/${encodedConfig}/tv-summary.json`
      : '';

  const hasReadyOutput = Boolean(manifestHttpUrl);

  const copyTextWithFallback = async (value: string, onSuccess: () => void) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      onSuccess();
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      onSuccess();
    }
  };

  const handleCopy = async () => {
    await copyTextWithFallback(manifestHttpUrl, () => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    });
  };

  const handleCopyM3u = async () => {
    await copyTextWithFallback(m3uHttpUrl, () => {
      setCopiedM3u(true);
      window.setTimeout(() => setCopiedM3u(false), 2500);
    });
  };

  const addonsSignature = useMemo(
    () => addons.map((a) => `${a.url}|${a.name}`).join(';'),
    [addons],
  );

  const runTvChannelProbe = useCallback(
    async (force = false, signal?: AbortSignal) => {
      if (addons.length === 0) return;
      setTvProbeLoading(true);
      setTvProbeError('');
      try {
        const response = await fetch('/api/tv/probe-channels', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ addons, maxChannels: 24, force }),
          signal,
        });
        const data = (await response.json()) as TvChannelProbeReport & { error?: string };
        if (signal?.aborted) return;
        if (!response.ok || data.error) {
          setTvProbeError(data.error || 'Falha ao sondar canais de TV.');
        } else {
          setTvProbeReport(data);
        }
      } catch (err) {
        if (signal?.aborted) return;
        setTvProbeError(
          err instanceof Error ? err.message : 'Erro de rede ao sondar canais de TV.',
        );
      } finally {
        if (!signal?.aborted) {
          setTvProbeLoading(false);
        }
      }
    },
    [addons],
  );

  useEffect(() => {
    if (tvCatalogsCount <= 0 || addons.length === 0) {
      setTvProbeReport(null);
      setTvProbeError('');
      return;
    }
    const controller = new AbortController();
    void runTvChannelProbe(false, controller.signal);
    return () => {
      controller.abort();
    };
  }, [addons.length, addonsSignature, runTvChannelProbe, tvCatalogsCount]);

  const filteredProbedChannels = useMemo(() => {
    if (!tvProbeReport) return [];
    if (tvProbeFilter === 'all') return tvProbeReport.channels;
    return tvProbeReport.channels.filter((ch) => ch.status === tvProbeFilter);
  }, [tvProbeFilter, tvProbeReport]);

  const handleInspectTvChannels = async (forceRefresh = false) => {
    if (tvSummaryPath) {
      setTvSummaryLoading(true);
      setTvSummaryError('');
      try {
        const url = forceRefresh ? `${tvSummaryPath}?refresh=1` : tvSummaryPath;
        const response = await fetch(url);
        const data = (await response.json()) as TvM3uSummary & { error?: string };
        if (!response.ok || data.error) {
          setTvSummaryError(data.error || 'Falha ao consultar canais de TV.');
        } else {
          setTvSummary(data);
        }
      } catch (err) {
        setTvSummaryError(
          err instanceof Error ? err.message : 'Erro de rede ao consultar canais de TV.',
        );
      } finally {
        setTvSummaryLoading(false);
      }
    }
    if (addons.length > 0) {
      await runTvChannelProbe(forceRefresh);
    }
  };

  const renderTvProbeBlock = (heading: string, subtitle?: string) => (
    <div className="space-y-3 text-left">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Tv className="h-4 w-4 text-sky-400 shrink-0" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-white">{heading}</h3>
          </div>
          {subtitle && (
            <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>
          )}
        </div>

        <button
          type="button"
          disabled={tvProbeLoading}
          onClick={() => void runTvChannelProbe(true)}
          className="inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#161E2E] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500/40 hover:text-white disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 shrink-0 ${tvProbeLoading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{tvProbeLoading ? 'Sondando canais...' : 'Sondar novamente'}</span>
        </button>
      </div>

      {tvProbeError && (
        <p role="alert" className="text-xs text-rose-400">
          {tvProbeError}
        </p>
      )}

      {tvProbeLoading && !tvProbeReport && (
        <div className="flex items-center gap-2.5 rounded-lg border border-white/[0.07] bg-[#0B0F17] px-3.5 py-3 text-xs text-slate-300">
          <span className="h-2 w-2 rounded-full bg-blue-400 animate-pulse shrink-0" aria-hidden="true" />
          <span>Sondando disponibilidade dos canais de TV detectados no servidor...</span>
        </div>
      )}

      {tvProbeReport && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-400 tabular-nums">
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                {tvProbeReport.onlineCount} online
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-rose-300">
                <span className="h-2 w-2 rounded-full bg-rose-400" aria-hidden="true" />
                {tvProbeReport.offlineCount} offline
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span>
                {tvProbeReport.probedCount}
                {tvProbeReport.truncated ? ` de ${tvProbeReport.totalChannels}` : ''}{' '}
                {tvProbeReport.totalChannels === 1 ? 'canal' : 'canais'}
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="font-mono text-slate-500">{tvProbeReport.durationMs} ms</span>
            </div>

            {tvProbeReport.channels.length > 0 && (
              <div
                role="tablist"
                aria-label="Filtrar status dos canais de TV"
                className="inline-flex items-center gap-1"
              >
                {(
                  [
                    { id: 'all', label: `Todos (${tvProbeReport.probedCount})` },
                    { id: 'online', label: `Online (${tvProbeReport.onlineCount})` },
                    { id: 'offline', label: `Offline (${tvProbeReport.offlineCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={tvProbeFilter === tab.id}
                    onClick={() => setTvProbeFilter(tab.id)}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                      tvProbeFilter === tab.id
                        ? 'bg-blue-600 text-white'
                        : 'bg-[#0B0F17] text-slate-400 hover:text-slate-200 border border-white/[0.07]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {tvProbeReport.channels.length === 0 ? (
            <p className="rounded-lg border border-white/[0.07] bg-[#0B0F17] px-3.5 py-3 text-xs text-slate-400">
              Nenhum canal de TV retornou itens nesta sondagem.
            </p>
          ) : filteredProbedChannels.length === 0 ? (
            <p className="rounded-lg border border-white/[0.07] bg-[#0B0F17] px-3.5 py-3 text-xs text-slate-400">
              Nenhum canal neste filtro.
            </p>
          ) : (
            <ul
              aria-label="Status dos canais de TV detectados"
              className="max-h-60 overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.07] bg-[#0B0F17]"
            >
              {filteredProbedChannels.map((ch) => {
                const isOnline = ch.status === 'online';
                return (
                  <li
                    key={`${ch.addonIndex}::${ch.catalogType}::${ch.channelId}`}
                    className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-slate-100">{ch.name}</p>
                      <p className="truncate text-[11px] text-slate-500">
                        {ch.group} · {ch.addonName}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 tabular-nums">
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          isOnline ? 'bg-emerald-400' : 'bg-rose-400'
                        }`}
                        aria-hidden="true"
                      />
                      <span
                        className={`font-medium ${
                          isOnline ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {isOnline ? 'Online' : 'Offline'}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {isOnline
                          ? `${ch.latencyMs}ms`
                          : ch.error
                            ? `· ${ch.error}`
                            : `${ch.latencyMs}ms`}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {tvProbeReport.truncated && (
            <p className="text-[11px] text-slate-500 tabular-nums">
              Sondagem rápida limitada aos primeiros {tvProbeReport.probedCount} de{' '}
              {tvProbeReport.totalChannels} canais para resposta imediata; todos os{' '}
              {tvProbeReport.totalChannels} canais entram na lista M3U.
            </p>
          )}
        </div>
      )}
    </div>
  );

  const handleRunTest = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!hasReadyOutput) return;
    const trimmed = testId.trim();
    if (!trimmed) {
      setTestError('Informe um ID válido (ex: tt0137523 ou tt0903747:1:5).');
      return;
    }

    setTestLoading(true);
    setTestError('');
    setTestResult(null);

    try {
      const debugPath = usingProfileLink && activeProfileId
        ? `/p/${activeProfileId}/debug-stream/${encodeURIComponent(testType)}/${encodeURIComponent(trimmed)}.json`
        : `/${encodedConfig}/debug-stream/${encodeURIComponent(testType)}/${encodeURIComponent(trimmed)}.json`;

      const response = await fetch(debugPath);
      const data = (await response.json()) as DebugStreamResponse;
      if (!response.ok || data.error) {
        setTestError(data.error || 'Falha ao consultar o pipeline.');
      } else {
        setTestResult(data);
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Erro de rede ao testar pipeline.');
    } finally {
      setTestLoading(false);
    }
  };

  return (
    <section
      id="saida"
      aria-labelledby="output-heading"
      className="rounded-xl border border-white/[0.08] bg-[#10151F] p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.07] pb-4">
        <div>
          <h2 id="output-heading" className="text-base font-semibold text-white">
            Endereço do Manifesto &amp; Diagnóstico
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Alterne entre link permanente do perfil ou URL Stateless e execute um teste real de agregação.
          </p>
        </div>

        {activeProfileId && (
          <div className="flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#0B0F17] p-1 shrink-0">
            <button
              type="button"
              onClick={() => setLinkMode('profile')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                linkMode === 'profile'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Link Permanente
            </button>
            <button
              type="button"
              onClick={() => {
                setLinkMode('stateless');
                if (!encodedConfig && hasAddons) {
                  onGenerate();
                }
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                linkMode === 'stateless'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Stateless (Base64URL)
            </button>
          </div>
        )}
      </div>

      {validationError && (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs font-medium text-red-300"
        >
          {validationError}
        </p>
      )}

      {usingProfileLink && hasUnsavedProfileChanges && (
        <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          Você editou este perfil. Clique em &ldquo;Salvar Perfil&rdquo; no topo para sincronizar o link permanente com o Nuvio/Stremio.
        </p>
      )}

      {!usingProfileLink && encodedConfig && isDirtySinceGenerate && (
        <p className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          Você alterou opções após gerar o link. Clique em &ldquo;Atualizar Link Stateless&rdquo; para refletir as mudanças na URL.
        </p>
      )}

      {!hasReadyOutput ? (
        <div className="mt-5 space-y-5">
          {hasAddons && tvCatalogsCount > 0 && (
            <div className="border-b border-white/[0.07] pb-5">
              {renderTvProbeBlock(
                'Sondagem Rápida dos Canais de TV',
                'Verifique quais canais detectados estão online antes de gerar o link final e a lista M3U.',
              )}
            </div>
          )}

          <div className="py-4 text-center">
            <p className="text-sm font-medium text-slate-200">
              {hasAddons
                ? 'Pipeline pronto para gerar sua URL de instalação'
                : 'Adicione pelo menos 1 addon para gerar seu link'}
            </p>
            <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
              {hasAddons
                ? 'Gere uma URL Stateless agora mesmo ou salve um perfil na nuvem para obter um endereço permanente.'
                : 'Volte para a etapa Fontes & Addons para escolher presets rápidos ou colar URLs de manifest.json.'}
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              {hasAddons ? (
                <button
                  type="button"
                  onClick={onGenerate}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Gerar Link Stateless</span>
                </button>
              ) : (
                onGoToAddons && (
                  <button
                    type="button"
                    onClick={onGoToAddons}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-blue-500/40 bg-blue-600/15 px-5 py-2.5 text-sm font-medium text-blue-200 transition-colors hover:bg-blue-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 whitespace-nowrap cursor-pointer"
                  >
                    <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Ir para Fontes &amp; Addons</span>
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Coluna Esquerda: Link & Instalação */}
          <div className="space-y-4 lg:col-span-6">
            {(!usingProfileLink || !activeProfileId) && isDirtySinceGenerate && (
              <button
                type="button"
                onClick={onGenerate}
                className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 cursor-pointer"
              >
                <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Atualizar Link Stateless</span>
              </button>
            )}

            {originOptions.length > 1 && (
              <div>
                <label
                  htmlFor="manifest-base-origin"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Endereço base (PC, Rede Local ou URL Pública)
                </label>
                <select
                  id="manifest-base-origin"
                  value={effectiveOrigin}
                  onChange={(e) => setSelectedOrigin(e.target.value)}
                  className="w-full min-h-[42px] rounded-lg border border-white/[0.1] bg-[#0B0F17] px-3 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {originOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label
                htmlFor="generated-manifest-url"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                {usingProfileLink
                  ? `URL Permanente${activeProfileName ? ` · ${activeProfileName}` : ''}`
                  : 'URL do Manifesto (HTTP / Stateless)'}
              </label>
              <input
                id="generated-manifest-url"
                type="text"
                readOnly
                value={manifestHttpUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full min-h-[44px] rounded-lg border border-white/[0.1] bg-[#0B0F17] px-3.5 py-2 font-mono text-xs text-blue-300 focus:border-blue-500 focus:outline-none"
              />
              {usingProfileLink && (
                <p className="mt-1.5 text-xs text-slate-400">
                  Instale uma única vez no Nuvio/Stremio. Futuras edições neste perfil atualizam seus addons automaticamente.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={handleCopy}
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  copied
                    ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/[0.12] bg-[#161E2E] text-slate-100 hover:border-white/25 hover:bg-[#1C263B]'
                }`}
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>URL Copiada!</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Copiar URL</span>
                  </>
                )}
              </button>

              <a
                href={manifestStremioUrl}
                className="flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-500 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Instalar no Stremio</span>
              </a>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-white/[0.07] pt-3.5 text-xs text-slate-400">
              <a
                href={manifestHttpUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:text-white underline-offset-4 hover:underline"
              >
                Abrir manifest.json
              </a>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <a
                href={editConfigureUrl}
                className="hover:text-white underline-offset-4 hover:underline"
              >
                Link direto desta edição
              </a>
              {(!usingProfileLink || !activeProfileId) && !isDirtySinceGenerate && (
                <>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <button
                    type="button"
                    onClick={onGenerate}
                    className="text-blue-400 hover:text-blue-300 cursor-pointer"
                  >
                    Regerar URL
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Coluna Direita: Teste de Pipeline ao Vivo (flat divider, sem card-em-card) */}
          <div className="space-y-3 border-t border-white/[0.07] pt-5 lg:col-span-6 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Testar pipeline ao vivo
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Execute uma consulta real para inspecionar latência, status de cada addon e streams filtradas.
              </p>
            </div>

            <form onSubmit={handleRunTest} className="space-y-2.5">
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <select
                  aria-label="Tipo de mídia"
                  value={testType}
                  onChange={(e) => {
                    const next = e.target.value as 'movie' | 'series';
                    setTestType(next);
                    setTestId(next === 'movie' ? 'tt0137523' : 'tt0903747:1:5');
                  }}
                  className="min-h-[42px] rounded-lg border border-white/[0.1] bg-[#0B0F17] px-3 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  <option value="movie">Filme</option>
                  <option value="series">Série</option>
                </select>
                <input
                  type="text"
                  aria-label="ID IMDb para teste"
                  value={testId}
                  onChange={(e) => setTestId(e.target.value)}
                  placeholder="tt0137523"
                  className="min-w-0 flex-1 min-h-[42px] rounded-lg border border-white/[0.1] bg-[#0B0F17] px-3 font-mono text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={testLoading}
                  className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-blue-500/45 bg-blue-600/15 px-4 text-xs font-semibold text-blue-200 hover:bg-blue-600 hover:text-white disabled:opacity-60 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{testLoading ? 'Testando...' : 'Executar'}</span>
                </button>
              </div>
            </form>

            {testError && (
              <p role="alert" className="text-xs text-red-400">
                {testError}
              </p>
            )}

            {testResult && (
              <div className="space-y-2.5 text-xs pt-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-400 tabular-nums">
                  <span className="text-slate-200 font-medium">
                    {testResult.stats.addonsSucceeded}/{testResult.stats.addonsQueried} addons
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>
                    {testResult.stats.rawCount} brutas → {testResult.stats.finalCount} válidas
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span className="font-mono text-slate-300">{testResult.durationMs} ms</span>
                </div>

                {testResult.stats.canonicalTitles.length > 0 && (
                  <p className="text-slate-400 truncate">
                    Canônico: <span className="text-slate-200">{testResult.stats.canonicalTitles[0]}</span>
                    {testResult.stats.canonicalYear ? ` (${testResult.stats.canonicalYear})` : ''}
                  </p>
                )}

                {testResult.stats.addonResults && testResult.stats.addonResults.length > 0 && (
                  <ul className="max-h-32 overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.07] bg-[#0B0F17] px-3">
                    {testResult.stats.addonResults.map((item) => (
                      <li key={item.url} className="flex items-center justify-between gap-2 py-1.5 text-[11px]">
                        <span className="truncate text-slate-300">{item.name}</span>
                        <span className={`font-mono shrink-0 tabular-nums ${item.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                          {item.ok ? `${item.rawCount} · ${item.durationMs}ms` : item.error}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {testResult.streams.length === 0 ? (
                  <p className="text-slate-500">Nenhuma stream retornada pelos addons para este ID.</p>
                ) : (
                  <ul className="max-h-48 overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.07] bg-[#0B0F17]">
                    {testResult.streams.slice(0, 8).map((stream, idx) => (
                      <li key={idx} className="px-3 py-2">
                        <p className="font-medium text-slate-100">{stream.name}</p>
                        {stream.title && (
                          <p className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                            {stream.title.split('\n')[0]}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          {/* Lista M3U de Canais de TV (IPTV) — conversão automática dos addons de TV */}
          <div className="space-y-4 border-t border-white/[0.07] pt-5 lg:col-span-12">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Tv className="h-4 w-4 text-blue-400 shrink-0" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-white">
                    Lista M3U de Canais de TV (IPTV)
                  </h3>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  {tvCatalogsCount > 0 ? (
                    <>
                      <span className="font-medium text-emerald-300 tabular-nums">
                        {tvCatalogsCount}{' '}
                        {tvCatalogsCount === 1
                          ? 'catálogo de TV convertido'
                          : 'catálogos de TV convertidos'}
                      </span>
                      <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                      <span>Catálogos de TV desativados automaticamente no Stremio</span>
                      {tvCatalogSources.length > 0 && (
                        <>
                          <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                          <span className="text-slate-300">
                            {tvCatalogSources
                              .slice(0, 4)
                              .map((s) => `${s.addonName} (${s.catalogName})`)
                              .join(', ')}
                            {tvCatalogSources.length > 4
                              ? ` +${tvCatalogSources.length - 4}`
                              : ''}
                          </span>
                        </>
                      )}
                    </>
                  ) : (
                    'Qualquer addon com canais de TV tem o catálogo de TV desativado no Stremio e seus canais convertidos automaticamente nesta lista M3U.'
                  )}
                </p>
              </div>

              <button
                type="button"
                disabled={tvSummaryLoading}
                onClick={() => void handleInspectTvChannels(Boolean(tvSummary))}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#161E2E] px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500/40 hover:text-white disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 shrink-0 ${tvSummaryLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {tvSummaryLoading
                    ? 'Carregando canais...'
                    : tvSummary
                      ? 'Atualizar canais'
                      : 'Inspecionar canais'}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-end">
              <div className="lg:col-span-7">
                <label
                  htmlFor="generated-m3u-url"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  URL da Lista M3U (TiviMate, VLC, Kodi, IPTV Smarters)
                </label>
                <input
                  id="generated-m3u-url"
                  type="text"
                  readOnly
                  value={m3uHttpUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full min-h-[42px] rounded-lg border border-white/[0.1] bg-[#0B0F17] px-3.5 py-2 font-mono text-xs text-emerald-300 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5 lg:col-span-5">
                <button
                  type="button"
                  onClick={() => void handleCopyM3u()}
                  className={`flex min-h-[42px] items-center justify-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    copiedM3u
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                      : 'border-white/[0.12] bg-[#161E2E] text-slate-100 hover:border-white/25 hover:bg-[#1C263B]'
                  }`}
                >
                  {copiedM3u ? (
                    <>
                      <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>M3U Copiada!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Copiar URL M3U</span>
                    </>
                  )}
                </button>

                <a
                  href={m3uDownloadUrl}
                  download="streamhub-tv.m3u"
                  className="flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-white/[0.12] bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-blue-500/40 hover:text-white transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Baixar .m3u</span>
                </a>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-400 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={m3uProxyMode}
                onChange={(e) => setM3uProxyMode(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-white/20 bg-[#0B0F17] text-blue-600 focus:ring-blue-500"
              />
              <span>
                Modo proxy de cabeçalhos (<code className="font-mono text-slate-300">?proxy=1</code>) — ative apenas se um canal exigir Referer/User-Agent no player IPTV.
              </span>
            </label>

            {tvSummaryError && (
              <p role="alert" className="text-xs text-red-400">
                {tvSummaryError}
              </p>
            )}

            {tvSummary && (
              <div className="space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-400 tabular-nums">
                  <span className="font-medium text-slate-200">
                    {tvSummary.totalChannels}{' '}
                    {tvSummary.totalChannels === 1 ? 'canal na lista M3U' : 'canais na lista M3U'}
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>
                    {tvSummary.groups.length}{' '}
                    {tvSummary.groups.length === 1 ? 'grupo' : 'grupos'}
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span className="font-mono text-slate-300">{tvSummary.durationMs} ms</span>
                </div>

                {tvSummary.groups.length > 0 && (
                  <p className="text-[11px] text-slate-400 tabular-nums">
                    Grupos:{' '}
                    {tvSummary.groups
                      .slice(0, 8)
                      .map((g) => `${g.name} (${g.count})`)
                      .join(' · ')}
                    {tvSummary.groups.length > 8 ? ` · +${tvSummary.groups.length - 8} mais` : ''}
                  </p>
                )}
              </div>
            )}

            {(tvCatalogsCount > 0 || tvProbeReport || tvProbeLoading) && (
              <div className="border-t border-white/[0.06] pt-4">
                {renderTvProbeBlock('Status dos Canais de TV')}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
