import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import axios, { type AxiosResponse } from 'axios';
import compression from 'compression';
import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  STREMIO_CLIENT_HEADERS,
  decodeConfigBase64Url,
  sanitizeConfig,
  type StreamHubConfig,
} from './src/core/config.ts';
import {
  buildCatalogExtraSegment,
  clearCatalogCache,
  fetchAggregatedCatalog,
} from './src/core/catalogs.ts';
import {
  buildManifest,
  clearPipelineResponseCache,
  runStreamPipeline,
} from './src/core/pipeline.ts';
import {
  fetchProfileConfigFromFirestore,
  globalProfileCache,
  isValidProfileId,
  type FirebaseClientConfig,
} from './src/core/profileStore.ts';
import { probeAddonManifest, probeManyAddonManifests } from './src/core/probe.ts';
import { sharedHttpAgent, sharedHttpsAgent } from './src/core/streamCache.ts';
import {
  clearTvM3uCache,
  collectTvChannelsForConfig,
  generateM3uPlaylistForConfig,
  probeTvChannelsForConfig,
  resolveLiveTvStream,
  rewriteHlsManifestUrls,
  verifyPublicDnsHost,
} from './src/core/tvM3u.ts';
import { decodeTvChannelId } from './src/core/tvM3uShared.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const DIST_DIR = path.resolve(__dirname, 'dist');
const isDevRunner =
  process.env.STREAMHUB_DEV === '1' ||
  process.env.npm_lifecycle_event === 'dev';
const IS_PROD =
  !isDevRunner &&
  (process.env.NODE_ENV === 'production' || existsSync(path.join(DIST_DIR, 'index.html')));

function normalizeBaseUrl(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(trimmed)) return null;
  return trimmed;
}

function getLocalLanUrls(port: number): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      const url = `http://${info.address}:${port}`;
      if (!seen.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    }
  }
  return urls;
}

function loadFirebaseConfig(): FirebaseClientConfig | null {
  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const envApiKey = process.env.FIREBASE_API_KEY?.trim();
  const envDatabaseId = process.env.FIREBASE_DATABASE_ID?.trim();
  if (envProjectId && envApiKey && envDatabaseId) {
    return {
      projectId: envProjectId,
      apiKey: envApiKey,
      firestoreDatabaseId: envDatabaseId,
    };
  }

  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (!existsSync(configPath)) return null;
    const raw = JSON.parse(readFileSync(configPath, 'utf-8')) as Partial<FirebaseClientConfig>;
    if (raw.projectId && raw.apiKey && raw.firestoreDatabaseId) {
      return {
        projectId: raw.projectId,
        apiKey: raw.apiKey,
        firestoreDatabaseId: raw.firestoreDatabaseId,
      };
    }
    return null;
  } catch {
    return null;
  }
}

const firebaseClientConfig = loadFirebaseConfig();

function setStremioJsonHeaders(res: Response): void {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Cache-Control', 'no-store');
}

function setM3uHeaders(res: Response, asDownload = false): void {
  res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `${asDownload ? 'attachment' : 'inline'}; filename="streamhub-tv.m3u"`,
  );
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Cache-Control', 'no-store');
}

function resolveRequestBaseOrigin(req: Request): string {
  const host = req.get('host')?.trim();
  if (host && !/[\r\n\s/\\]/.test(host)) {
    const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    const proto = req.protocol === 'https' || forwardedProto === 'https' ? 'https' : 'http';
    return `${proto}://${host}`;
  }
  return normalizeBaseUrl(process.env.PUBLIC_URL) || `http://localhost:${PORT}`;
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(compression());

  // CORS obrigatório para Stremio, Nuvio e chamadas externas
  app.use(
    cors({
      origin: '*',
      allowedHeaders: '*',
      methods: ['GET', 'POST', 'OPTIONS'],
    }),
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // =========================================================================
  // PRIORIDADE ABSOLUTA: Rotas JSON do Stremio & Nuvio (antes de Vite/Static)
  // =========================================================================

  const resolveEffectiveConfigParam = (param: unknown): string | undefined => {
    if (typeof param === 'string' && param.trim()) {
      return param.trim();
    }
    const envDefault = process.env.DEFAULT_USER_CONFIG?.trim();
    return envDefault || undefined;
  };

  // Rotas Permanentes por Perfil Salvo na Nuvem (/p/:profileId/*)
  app.get('/p/:profileId/manifest.json', async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const profileId = typeof req.params.profileId === 'string' ? req.params.profileId.trim() : '';
    let cfg = null;
    if (isValidProfileId(profileId)) {
      cfg = await fetchProfileConfigFromFirestore(profileId, firebaseClientConfig);
    }
    res.status(200).json(buildManifest(cfg ?? undefined));
  });

  const handleProfileCatalogRequest = async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const profileId = typeof req.params.profileId === 'string' ? req.params.profileId.trim() : '';
    const type = typeof req.params.type === 'string' ? req.params.type : '';
    const rawId = (typeof req.params.id === 'string' ? req.params.id : '').replace(/\.json$/i, '');
    const extraSegment = buildCatalogExtraSegment(
      typeof req.params.extra === 'string' ? req.params.extra : undefined,
      req.query as Record<string, unknown>,
    );

    if (!isValidProfileId(profileId) || !type || !rawId) {
      res.status(200).json({ metas: [] });
      return;
    }

    try {
      const cfg = await fetchProfileConfigFromFirestore(profileId, firebaseClientConfig);
      if (!cfg) {
        res.status(200).json({ metas: [] });
        return;
      }
      const metas = await fetchAggregatedCatalog(cfg, type, rawId, extraSegment);
      res.status(200).json({ metas });
    } catch (error) {
      console.error('[StreamHub Lite] Profile catalog error:', error);
      res.status(200).json({ metas: [] });
    }
  };

  app.get('/p/:profileId/catalog/:type/:id.json', handleProfileCatalogRequest);
  app.get('/p/:profileId/catalog/:type/:id/:extra.json', handleProfileCatalogRequest);

  const handleProfileStreamRequest = async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const profileId = typeof req.params.profileId === 'string' ? req.params.profileId.trim() : '';
    const type = typeof req.params.type === 'string' ? req.params.type : '';
    const rawId = (typeof req.params.id === 'string' ? req.params.id : '').replace(/\.json$/i, '');

    if (!isValidProfileId(profileId) || !type || !rawId) {
      res.status(200).json({ streams: [] });
      return;
    }

    try {
      const cfg = await fetchProfileConfigFromFirestore(profileId, firebaseClientConfig);
      if (!cfg) {
        res.status(200).json({ streams: [] });
        return;
      }
      const result = await runStreamPipeline(cfg, type, rawId);
      res.status(200).json({ streams: result.streams });
    } catch (error) {
      console.error('[StreamHub Lite] Profile pipeline error:', error);
      res.status(200).json({ streams: [] });
    }
  };

  app.get('/p/:profileId/stream/:type/:id.json', handleProfileStreamRequest);
  app.get('/p/:profileId/stream/:type/:id', handleProfileStreamRequest);

  app.get('/p/:profileId/debug-stream/:type/:id.json', async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const profileId = typeof req.params.profileId === 'string' ? req.params.profileId.trim() : '';
    const type = typeof req.params.type === 'string' ? req.params.type : 'movie';
    const rawId = (typeof req.params.id === 'string' ? req.params.id : '').replace(/\.json$/i, '');

    const startedAt = Date.now();
    if (!isValidProfileId(profileId)) {
      res.status(400).json({ durationMs: 0, error: 'ID de perfil inválido.' });
      return;
    }

    try {
      const cfg = await fetchProfileConfigFromFirestore(profileId, firebaseClientConfig);
      if (!cfg) {
        res.status(404).json({ durationMs: Date.now() - startedAt, error: 'Perfil salvo não encontrado.' });
        return;
      }
      const result = await runStreamPipeline(cfg, type, rawId);
      res.json({
        durationMs: Date.now() - startedAt,
        ...result,
      });
    } catch (error) {
      res.status(500).json({
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : 'Erro desconhecido ao processar pipeline.',
      });
    }
  });

  app.get(['/manifest.json', '/:config/manifest.json'], (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const effectiveConfig = resolveEffectiveConfigParam(req.params.config);
    const config = effectiveConfig ? decodeConfigBase64Url(effectiveConfig) : undefined;
    res.status(200).json(buildManifest(config));
  });

  const handleCatalogRequest = async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const effectiveConfig = resolveEffectiveConfigParam(req.params.config);
    const type = typeof req.params.type === 'string' ? req.params.type : '';
    const rawId = (typeof req.params.id === 'string' ? req.params.id : '').replace(/\.json$/i, '');
    const extraSegment = buildCatalogExtraSegment(
      typeof req.params.extra === 'string' ? req.params.extra : undefined,
      req.query as Record<string, unknown>,
    );

    if (!type || !rawId) {
      res.status(200).json({ metas: [] });
      return;
    }

    try {
      const config = decodeConfigBase64Url(effectiveConfig);
      const metas = await fetchAggregatedCatalog(config, type, rawId, extraSegment);
      res.status(200).json({ metas });
    } catch (error) {
      console.error('[StreamHub Lite] Catalog error:', error);
      res.status(200).json({ metas: [] });
    }
  };

  app.get('/catalog/:type/:id.json', handleCatalogRequest);
  app.get('/catalog/:type/:id/:extra.json', handleCatalogRequest);
  app.get('/:config/catalog/:type/:id.json', handleCatalogRequest);
  app.get('/:config/catalog/:type/:id/:extra.json', handleCatalogRequest);

  const handleStreamRequest = async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const effectiveConfig = resolveEffectiveConfigParam(req.params.config);
    const type = typeof req.params.type === 'string' ? req.params.type : '';
    const rawId = (typeof req.params.id === 'string' ? req.params.id : '').replace(/\.json$/i, '');

    if (!type || !rawId) {
      res.status(400).json({ streams: [], error: 'Parâmetros type e id são obrigatórios.' });
      return;
    }

    try {
      const config = decodeConfigBase64Url(effectiveConfig);
      const result = await runStreamPipeline(config, type, rawId);
      res.status(200).json({ streams: result.streams });
    } catch (error) {
      console.error('[StreamHub Lite] Pipeline error:', error);
      res.status(200).json({ streams: [] });
    }
  };

  app.get('/stream/:type/:id.json', handleStreamRequest);
  app.get('/:config/stream/:type/:id.json', handleStreamRequest);
  app.get('/stream/:type/:id', handleStreamRequest);
  app.get('/:config/stream/:type/:id', handleStreamRequest);

  // =========================================================================
  // Canais de TV -> Lista M3U Dinâmica & Playback sob Demanda
  // =========================================================================

  const resolveConfigAndPrefixFromReq = async (
    req: Request,
    mode: 'profile' | 'stateless',
  ): Promise<{ config: StreamHubConfig | null; routePrefix: string }> => {
    if (mode === 'profile') {
      const profileId = typeof req.params.profileId === 'string' ? req.params.profileId.trim() : '';
      if (!isValidProfileId(profileId)) {
        return { config: null, routePrefix: '' };
      }
      const cfg = await fetchProfileConfigFromFirestore(profileId, firebaseClientConfig);
      return { config: cfg, routePrefix: `/p/${profileId}` };
    }

    const effectiveConfig = resolveEffectiveConfigParam(req.params.config);
    const config = decodeConfigBase64Url(effectiveConfig);
    const routePrefix = typeof req.params.config === 'string' && req.params.config.trim()
      ? `/${req.params.config.trim()}`
      : '';
    return { config, routePrefix };
  };

  const createM3uPlaylistHandler = (mode: 'profile' | 'stateless') => async (req: Request, res: Response) => {
    const asDownload = req.query.download === '1' || req.query.download === 'true';
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const useProxy = req.query.proxy === '1' || req.query.proxy === 'true';
    setM3uHeaders(res, asDownload);

    try {
      const { config, routePrefix } = await resolveConfigAndPrefixFromReq(req, mode);
      if (!config) {
        res.status(200).send('#EXTM3U\n');
        return;
      }
      const baseOrigin = resolveRequestBaseOrigin(req);
      const { content } = await generateM3uPlaylistForConfig(config, baseOrigin, routePrefix, {
        forceRefresh,
        useProxy,
      });
      res.status(200).send(content);
    } catch (error) {
      console.error('[StreamHub Lite] M3U playlist error:', error);
      res.status(200).send('#EXTM3U\n');
    }
  };

  const createTvSummaryHandler = (mode: 'profile' | 'stateless') => async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    try {
      const { config, routePrefix } = await resolveConfigAndPrefixFromReq(req, mode);
      if (!config) {
        res.status(404).json({ error: 'Configuração ou perfil não encontrado.' });
        return;
      }
      const { summary } = await collectTvChannelsForConfig(config, routePrefix, forceRefresh);
      res.status(200).json(summary);
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Erro ao listar canais de TV.',
      });
    }
  };

  const createLiveTvPlayHandler = (mode: 'profile' | 'stateless') => async (req: Request, res: Response) => {
    const rawAddonIdx = typeof req.params.addonIndex === 'string' ? req.params.addonIndex : '';
    const addonIndex = Number.parseInt(rawAddonIdx, 10);
    const type = typeof req.params.type === 'string' ? req.params.type.trim() : 'tv';
    const encodedId = typeof req.params.encodedId === 'string' ? req.params.encodedId : '';
    const channelId = decodeTvChannelId(encodedId);
    const useProxy = req.query.proxy === '1' || req.query.proxy === 'true';
    const rawStreamIdx = typeof req.query.stream === 'string' ? Number.parseInt(req.query.stream, 10) : undefined;
    const preferredStreamIdx = Number.isInteger(rawStreamIdx) ? rawStreamIdx : undefined;

    if (!Number.isInteger(addonIndex) || addonIndex < 0 || !channelId || !type) {
      res.status(400).send('Canal inválido.');
      return;
    }

    try {
      const { config } = await resolveConfigAndPrefixFromReq(req, mode);
      if (!config || addonIndex >= config.addons.length) {
        res.status(404).send('Addon não encontrado na configuração.');
        return;
      }

      const addon = config.addons[addonIndex];
      const resolved = await resolveLiveTvStream(addon, type, channelId, preferredStreamIdx);
      if (!resolved) {
        res.status(404).send('Nenhum stream HTTP/HLS disponível para este canal.');
        return;
      }

      const isPublicSafe = await verifyPublicDnsHost(resolved.url);
      if (!isPublicSafe) {
        res.status(403).send('Endereço de stream bloqueado por segurança.');
        return;
      }

      const hasProxyHeaders = Boolean(
        resolved.proxyHeaders && Object.keys(resolved.proxyHeaders).length > 0,
      );
      if (!useProxy && !hasProxyHeaders && !resolved.notWebReady) {
        res.setHeader('Cache-Control', 'no-store');
        res.redirect(302, resolved.url);
        return;
      }

      const upstreamHeaders: Record<string, string> = {
        'User-Agent': STREMIO_CLIENT_HEADERS['User-Agent'],
        ...(resolved.proxyHeaders || {}),
      };
      if (typeof req.headers.range === 'string' && /^bytes=\d*-\d*$/i.test(req.headers.range.trim())) {
        upstreamHeaders.Range = req.headers.range.trim();
      }

      const controller = new AbortController();
      req.on('close', () => controller.abort());

      let currentTargetUrl = resolved.url;
      let upstreamRes: AxiosResponse<NodeJS.ReadableStream> | null = null;

      for (let hop = 0; hop <= 3; hop += 1) {
        const hopRes = await axios.get<NodeJS.ReadableStream>(currentTargetUrl, {
          headers: upstreamHeaders,
          responseType: 'stream',
          timeout: 20000,
          maxRedirects: 0,
          signal: controller.signal,
          httpAgent: sharedHttpAgent,
          httpsAgent: sharedHttpsAgent,
          validateStatus: (status) => status >= 200 && status < 400,
        });

        if (
          hopRes.status >= 300 &&
          hopRes.status < 400 &&
          typeof hopRes.headers.location === 'string' &&
          hopRes.headers.location.trim()
        ) {
          const hopStream = hopRes.data as NodeJS.ReadableStream & { destroy?: () => void };
          hopStream.destroy?.();
          if (hop === 3) {
            res.status(502).send('Muitos redirecionamentos no stream.');
            return;
          }
          const nextUrl = new URL(hopRes.headers.location.trim(), currentTargetUrl).toString();
          const nextSafe = await verifyPublicDnsHost(nextUrl);
          if (!nextSafe) {
            res.status(403).send('Redirecionamento bloqueado por segurança.');
            return;
          }
          currentTargetUrl = nextUrl;
          continue;
        }

        upstreamRes = hopRes;
        break;
      }

      if (!upstreamRes) {
        res.status(502).send('Falha ao abrir stream do canal.');
        return;
      }

      const finalUrl = currentTargetUrl;

      const contentType = String(upstreamRes.headers['content-type'] || '').toLowerCase();
      const isHlsPlaylist =
        contentType.includes('mpegurl') || /\.m3u8(\?|$)/i.test(finalUrl);

      if (isHlsPlaylist) {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        const maxPlaylistBytes = 2 * 1024 * 1024;
        const hlsStream = upstreamRes.data as NodeJS.ReadableStream & { destroy?: () => void };
        await new Promise<void>((resolvePromise, rejectPromise) => {
          hlsStream.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > maxPlaylistBytes) {
              hlsStream.destroy?.();
              rejectPromise(new Error('Playlist HLS excedeu o limite permitido.'));
              return;
            }
            chunks.push(chunk);
          });
          hlsStream.on('end', () => resolvePromise());
          hlsStream.on('error', (err: Error) => rejectPromise(err));
        });

        const rawText = Buffer.concat(chunks).toString('utf-8');
        const rewritten = rewriteHlsManifestUrls(rawText, finalUrl);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).send(rewritten);
        return;
      }

      res.status(upstreamRes.status);
      if (upstreamRes.headers['content-type']) {
        res.setHeader('Content-Type', String(upstreamRes.headers['content-type']));
      }
      if (upstreamRes.headers['content-length']) {
        res.setHeader('Content-Length', String(upstreamRes.headers['content-length']));
      }
      if (upstreamRes.headers['content-range']) {
        res.setHeader('Content-Range', String(upstreamRes.headers['content-range']));
      }
      res.setHeader('Cache-Control', 'no-store');
      upstreamRes.data.pipe(res);
    } catch (error) {
      if (!res.headersSent) {
        console.error('[StreamHub Lite] Live TV play error:', error);
        res.status(502).send('Falha ao resolver stream do canal.');
      }
    }
  };

  const handleProfileM3u = createM3uPlaylistHandler('profile');
  const handleStatelessM3u = createM3uPlaylistHandler('stateless');
  app.get(['/p/:profileId/playlist.m3u', '/p/:profileId/tv.m3u'], handleProfileM3u);
  app.get(['/playlist.m3u', '/tv.m3u', '/:config/playlist.m3u', '/:config/tv.m3u'], handleStatelessM3u);

  const handleProfileTvSummary = createTvSummaryHandler('profile');
  const handleStatelessTvSummary = createTvSummaryHandler('stateless');
  app.get('/p/:profileId/tv-summary.json', handleProfileTvSummary);
  app.get(['/tv-summary.json', '/:config/tv-summary.json'], handleStatelessTvSummary);

  const handleProfileTvPlay = createLiveTvPlayHandler('profile');
  const handleStatelessTvPlay = createLiveTvPlayHandler('stateless');
  app.get('/p/:profileId/tv/play/:addonIndex/:type/:encodedId', handleProfileTvPlay);
  app.get(
    ['/tv/play/:addonIndex/:type/:encodedId', '/:config/tv/play/:addonIndex/:type/:encodedId'],
    handleStatelessTvPlay,
  );

  app.get('/api/health', (_req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    res.json({ status: 'ok', service: 'streamhub-lite' });
  });

  app.get('/api/server-info', (_req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    res.json({
      port: PORT,
      mode: IS_PROD ? 'production' : 'development',
      publicUrl: normalizeBaseUrl(process.env.PUBLIC_URL),
      lanUrls: getLocalLanUrls(PORT),
      cloudProfilesEnabled: Boolean(firebaseClientConfig),
    });
  });

  app.get('/api/probe-manifest', async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    const force = req.query.force === '1' || req.query.force === 'true';
    if (!rawUrl.trim()) {
      res.status(400).json({ url: '', active: false, error: 'Parâmetro url é obrigatório.', latencyMs: 0 });
      return;
    }

    const result = await probeAddonManifest(rawUrl, 8500, force);
    res.json(result);
  });

  app.post('/api/probe-manifests', express.json({ limit: '64kb' }), async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      urls?: unknown;
      force?: unknown;
    };
    const urls = Array.isArray(body.urls)
      ? body.urls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      : [];
    const force = body.force === true;

    if (urls.length === 0) {
      res.json({ results: [] });
      return;
    }

    const results = await probeManyAddonManifests(urls, 8500, force);
    res.json({ results });
  });

  app.post('/api/tv/probe-channels', express.json({ limit: '64kb' }), async (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      addons?: unknown;
      maxChannels?: unknown;
      force?: unknown;
    };

    const sanitized = sanitizeConfig({ addons: body.addons });
    if (sanitized.addons.length === 0) {
      res.json({
        probedAt: Date.now(),
        durationMs: 0,
        totalChannels: 0,
        probedCount: 0,
        onlineCount: 0,
        offlineCount: 0,
        truncated: false,
        channels: [],
      });
      return;
    }

    const rawMax = typeof body.maxChannels === 'number' && Number.isFinite(body.maxChannels)
      ? Math.round(body.maxChannels)
      : 24;
    const maxChannels = Math.min(40, Math.max(1, rawMax));
    const forceRefresh = body.force === true;

    try {
      const report = await probeTvChannelsForConfig(sanitized, '', {
        maxChannels,
        forceRefresh,
      });
      res.status(200).json(report);
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Erro ao sondar canais de TV.',
      });
    }
  });

  app.post('/api/profile-cache/invalidate', express.json({ limit: '8kb' }), (req: Request, res: Response) => {
    setStremioJsonHeaders(res);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      profileId?: unknown;
    };
    if (typeof body.profileId === 'string' && isValidProfileId(body.profileId)) {
      globalProfileCache.invalidate(body.profileId);
      clearPipelineResponseCache();
      clearCatalogCache();
      clearTvM3uCache();
    }
    res.json({ ok: true });
  });

  app.get(
    ['/debug-stream/:type/:id.json', '/:config/debug-stream/:type/:id.json'],
    async (req: Request, res: Response) => {
      setStremioJsonHeaders(res);
      const effectiveConfig = resolveEffectiveConfigParam(req.params.config);
      const type = typeof req.params.type === 'string' ? req.params.type : 'movie';
      const rawId = (typeof req.params.id === 'string' ? req.params.id : '').replace(/\.json$/i, '');

      const startedAt = Date.now();
      try {
        const config = decodeConfigBase64Url(effectiveConfig);
        const result = await runStreamPipeline(config, type, rawId);
        res.json({
          durationMs: Date.now() - startedAt,
          ...result,
        });
      } catch (error) {
        res.status(500).json({
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : 'Erro desconhecido ao processar pipeline.',
        });
      }
    },
  );

  // Garante que nenhuma requisição .json caia no HTML do Vite/SPA (preserva imports JS de Vite como ?import)
  app.get(/\.json$/i, (req: Request, res: Response, next: NextFunction) => {
    if ('import' in req.query) {
      next();
      return;
    }
    setStremioJsonHeaders(res);
    res.status(404).json({ error: 'Rota JSON não encontrada.' });
  });

  // =========================================================================
  // Interface Web (/configure) — Vite em dev, dist/ estático em produção
  // =========================================================================

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'custom',
    });

    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
let lastInsertedStyle;
function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
function createHotContext() {
  return {
    data: {},
    accept() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return pathname + "?" + queryToInject + (search ? "&" + search.slice(1) : "") + (hash || "");
}
const BaseElement = globalThis.HTMLElement || class {};
class ErrorOverlay extends BaseElement {}
export { ErrorOverlay, createHotContext, injectQuery, removeStyle, updateStyle };
`);
    });

    app.use(vite.middlewares);

    app.get(['/', '/configure', '/p/:profileId/configure', '/:config/configure'], async (req: Request, res: Response, next: NextFunction) => {
      try {
        const templatePath = path.resolve(__dirname, 'index.html');
        const template = await fs.readFile(templatePath, 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').end(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } else {
    app.use(express.static(DIST_DIR, { index: false }));

    app.get(['/', '/configure', '/p/:profileId/configure', '/:config/configure'], (_req: Request, res: Response) => {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    const publicUrl = normalizeBaseUrl(process.env.PUBLIC_URL);
    const lanUrls = getLocalLanUrls(PORT);
    console.log(`[StreamHub Lite] Servidor ativo em http://localhost:${PORT}/configure (${IS_PROD ? 'production' : 'development'})`);
    if (lanUrls.length > 0) {
      console.log(`[StreamHub Lite] Rede local (TV/Celular): ${lanUrls.map((u) => `${u}/configure`).join(' | ')}`);
    }
    if (publicUrl) {
      console.log(`[StreamHub Lite] URL pública configurada: ${publicUrl}/configure`);
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[StreamHub Lite] Recebido ${signal}, encerrando servidor com segurança...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 4000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

createServer().catch((err) => {
  console.error('[StreamHub Lite] Falha ao iniciar servidor:', err);
  process.exit(1);
});
