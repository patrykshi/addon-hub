import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, Copy, ExternalLink, Play, RefreshCw } from 'lucide-react';
import type { StremioStream } from '../core/matcher.ts';
import type { AddonFetchDiagnostic } from '../core/pipeline.ts';

interface LinkOutputPanelProps {
  encodedConfig: string | null;
  activeProfileId: string | null;
  activeProfileName?: string;
  hasAddons: boolean;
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
  encodedConfig,
  activeProfileId,
  activeProfileName,
  hasAddons,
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

  const hasReadyOutput = Boolean(manifestHttpUrl);

  const handleCopy = async () => {
    if (!manifestHttpUrl) return;
    try {
      await navigator.clipboard.writeText(manifestHttpUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = manifestHttpUrl;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    }
  };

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
        <div className="mt-5 py-6 text-center">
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
        </div>
      )}
    </section>
  );
};
