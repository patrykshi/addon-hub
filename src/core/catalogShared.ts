import type { CatalogDisplayMode, CatalogRule } from './config.ts';
import { isTvCatalog, isTvCatalogRule } from './tvM3uShared.ts';

export interface CatalogDuplicateMatch {
  addonUrl: string;
  type: string;
  id: string;
  name: string;
  overlapPct: number;
}

export interface CatalogOverlapPair {
  keyA: string;
  keyB: string;
  overlapPct: number;
}

export type CatalogRecommendedAction = 'keep_home' | 'duplicate' | 'dead';

export interface CatalogScanItemResult {
  addonUrl: string;
  addonName?: string;
  type: string;
  id: string;
  name: string;
  ok: boolean;
  latencyMs: number;
  error?: string;
  itemCount: number;
  exclusiveCount: number;
  sampleTitles: string[];
  clusterKey: string;
  duplicateOf?: CatalogDuplicateMatch;
  recommendedAction: CatalogRecommendedAction;
}

export interface CatalogScanReport {
  scannedAt: number;
  durationMs: number;
  totalScanned: number;
  uniqueCount: number;
  duplicateCount: number;
  deadCount: number;
  items: CatalogScanItemResult[];
  overlapPairs?: CatalogOverlapPair[];
}

export interface CatalogSemanticProfile {
  type: string;
  platform: string | null;
  platformLabel: string | null;
  intent: string | null;
  intentLabel: string | null;
  genre: string | null;
  genreLabel: string | null;
  customTokens: string[];
  clusterKey: string;
}

export interface SmartCatalogInput {
  key: string;
  addonUrl: string;
  addonName: string;
  type: string;
  id: string;
  defaultName: string;
  existingRule?: CatalogRule;
}

export interface SmartCatalogShelfProposal {
  id: string;
  type: string;
  suggestedName: string;
  items: SmartCatalogInput[];
  mergeReason?: string;
  platformLabel?: string | null;
  intentLabel?: string | null;
  genreLabel?: string | null;
  overlapPct?: number;
  isDead?: boolean;
}

const NOISE_WORDS = new Set([
  'br',
  'ptbr',
  'pt',
  'hd',
  'fhd',
  '4k',
  'uhd',
  '1080p',
  '720p',
  'dublado',
  'dublados',
  'legendado',
  'legendados',
  'dual',
  'audio',
  'addon',
  'catalog',
  'catalogo',
  'catalogos',
  'lista',
  'listas',
  'filmes',
  'filme',
  'movies',
  'movie',
  'series',
  'serie',
  'tv',
  'shows',
  'show',
  'v2',
  'v3',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'no',
  'na',
  'nos',
  'nas',
  'em',
  'os',
  'as',
  'e',
  'the',
  'of',
  'in',
  'on',
  'for',
  'and',
  'all',
  'todos',
  'todas',
  'by',
  'via',
  'stream',
  'streams',
  'plus',
]);

interface PatternRule {
  slug: string;
  label: string;
  patterns: RegExp[];
}

const PLATFORM_RULES: PatternRule[] = [
  { slug: 'netflix', label: 'Netflix', patterns: [/\b(netflix|nfx)\b/] },
  {
    slug: 'prime',
    label: 'Prime Video',
    patterns: [/\b(amazon\s*prime\s*video|amazon\s*prime|prime\s*video|amazon|prime)\b/],
  },
  {
    slug: 'disney',
    label: 'Disney+',
    patterns: [/\b(disney\s*plus|disneyplus|disney)\b/],
  },
  {
    slug: 'max',
    label: 'Max',
    patterns: [/\b(hbo\s*max|hbomax|hbo)\b/, /(^|\s)max(\s|$)/],
  },
  {
    slug: 'apple',
    label: 'Apple TV+',
    patterns: [/\b(apple\s*tv\s*plus|apple\s*tv|appletv|apple)\b/],
  },
  {
    slug: 'paramount',
    label: 'Paramount+',
    patterns: [/\b(paramount\s*plus|paramountplus|paramount)\b/],
  },
  { slug: 'globoplay', label: 'Globoplay', patterns: [/\b(globoplay|globo\s*play)\b/] },
  { slug: 'star', label: 'Star+', patterns: [/\b(star\s*plus|starplus)\b/] },
  { slug: 'crunchyroll', label: 'Crunchyroll', patterns: [/\bcrunchyroll\b/] },
  { slug: 'hulu', label: 'Hulu', patterns: [/\bhulu\b/] },
  { slug: 'peacock', label: 'Peacock', patterns: [/\bpeacock\b/] },
  { slug: 'mubi', label: 'MUBI', patterns: [/\bmubi\b/] },
  { slug: 'telecine', label: 'Telecine', patterns: [/\btelecine\b/] },
  { slug: 'claro', label: 'Claro TV+', patterns: [/\b(claro\s*tv|clarotv|claro\s*video)\b/] },
  { slug: 'discovery', label: 'Discovery+', patterns: [/\b(discovery\s*plus|discovery)\b/] },
  { slug: 'pluto', label: 'Pluto TV', patterns: [/\b(pluto\s*tv|plutotv)\b/] },
  { slug: 'viki', label: 'Rakuten Viki', patterns: [/\b(rakuten\s*viki|viki|rakuten)\b/] },
  { slug: 'starz', label: 'Starz', patterns: [/\bstarz\b/] },
  { slug: 'showtime', label: 'Showtime', patterns: [/\bshowtime\b/] },
  { slug: 'amc', label: 'AMC+', patterns: [/\b(amc\s*plus|amc)\b/] },
];

// Ordem importa: intenções mais específicas (top10, top_rated, upcoming, cinema) vêm antes das genéricas
const INTENT_RULES: PatternRule[] = [
  {
    slug: 'top10',
    label: 'Top 10',
    patterns: [/\b(top\s*10|top10|top\s*dez)\b/],
  },
  {
    slug: 'top_rated',
    label: 'Mais Bem Avaliados',
    patterns: [
      /\b(top\s*rated|best\s*rated|highest\s*rated|melhores\s*avaliados|mais\s*bem\s*avaliados|bem\s*avaliados|nota\s*alta|aclamados|top\s*250|imdb\s*top|melhores|best\s*of)\b/,
    ],
  },
  {
    slug: 'upcoming',
    label: 'Em Breve',
    patterns: [/\b(em\s*breve|upcoming|coming\s*soon|proximos\s*lancamentos|proximos|aguardados)\b/],
  },
  {
    slug: 'cinema',
    label: 'Nos Cinemas',
    patterns: [
      /\b(nos\s*cinemas|em\s*cartaz|now\s*playing|in\s*theaters|in\s*cinemas|box\s*office|bilheteria|cinemas?)\b/,
    ],
  },
  {
    slug: 'releases',
    label: 'Lançamentos',
    patterns: [
      /\b(lancamentos|lancamento|new\s*releases|releases|novidades|novos|estreias|estreia|recem\s*adicionados|recently\s*added|latest|recentes|chegou|adicionados\s*recentemente)\b/,
    ],
  },
  {
    slug: 'airing',
    label: 'No Ar',
    patterns: [/\b(no\s*ar|on\s*the\s*air|airing\s*today|airing|em\s*exibicao|novos\s*episodios|episodios\s*hoje)\b/],
  },
  {
    slug: 'originals',
    label: 'Originais',
    patterns: [/\b(originais|original|originals|exclusivos|exclusives)\b/],
  },
  {
    slug: 'award',
    label: 'Premiados',
    patterns: [/\b(oscar|oscars|premiados|awards|award\s*winners|vencedores)\b/],
  },
  {
    slug: 'classics',
    label: 'Clássicos',
    patterns: [/\b(classicos|classics|classic|retro|antigos)\b/],
  },
  {
    slug: 'trending',
    label: 'Em Alta',
    patterns: [
      /\b(em\s*alta|trending|tendencias|tendencia|alta\s*da\s*semana|alta\s*hoje|bombando|em\s*destaque|destaques|destaque|hot\s*now|viral)\b/,
    ],
  },
  {
    slug: 'popular',
    label: 'Populares',
    patterns: [
      /\b(mais\s*populares|populares|popular|mais\s*vistos|mais\s*assistidos|most\s*watched|most\s*popular|sucessos|famosos|hits)\b/,
    ],
  },
  {
    slug: 'top_list',
    label: 'Top',
    patterns: [/\b(top\s*\d+|ranking|\btop\b)\b/],
  },
];

const GENRE_RULES: PatternRule[] = [
  { slug: 'scifi', label: 'Ficção Científica', patterns: [/\b(ficcao\s*cientifica|sci\s*fi|scifi|ficcao)\b/] },
  { slug: 'action', label: 'Ação', patterns: [/\b(acao|action)\b/] },
  { slug: 'adventure', label: 'Aventura', patterns: [/\b(aventura|adventure)\b/] },
  { slug: 'comedy', label: 'Comédia', patterns: [/\b(comedia|comedy)\b/] },
  { slug: 'drama', label: 'Drama', patterns: [/\b(drama|dramas)\b/] },
  { slug: 'horror', label: 'Terror', patterns: [/\b(terror|horror)\b/] },
  { slug: 'thriller', label: 'Suspense', patterns: [/\b(suspense|thriller)\b/] },
  { slug: 'romance', label: 'Romance', patterns: [/\b(romance|romanticos|romantico)\b/] },
  { slug: 'animation', label: 'Animação', patterns: [/\b(animacao|animacoes|animation|desenhos)\b/] },
  { slug: 'anime', label: 'Animes', patterns: [/\b(animes|anime)\b/] },
  { slug: 'documentary', label: 'Documentários', patterns: [/\b(documentarios|documentario|documentary|docs)\b/] },
  { slug: 'crime', label: 'Crime', patterns: [/\b(crime|policial|policiais)\b/] },
  { slug: 'fantasy', label: 'Fantasia', patterns: [/\b(fantasia|fantasy)\b/] },
  { slug: 'family', label: 'Família', patterns: [/\b(familia|family)\b/] },
  { slug: 'kids', label: 'Infantil', patterns: [/\b(infantil|kids|criancas)\b/] },
  { slug: 'war', label: 'Guerra', patterns: [/\b(guerra|war)\b/] },
  { slug: 'western', label: 'Faroeste', patterns: [/\b(faroeste|western)\b/] },
  { slug: 'mystery', label: 'Mistério', patterns: [/\b(misterio|mystery)\b/] },
  { slug: 'musical', label: 'Musical', patterns: [/\b(musical|musica|music)\b/] },
  { slug: 'history', label: 'História', patterns: [/\b(historia|historico|history)\b/] },
  { slug: 'dorama', label: 'Doramas', patterns: [/\b(doramas|dorama|k\s*drama|kdrama|coreanos|korean)\b/] },
  { slug: 'tokusatsu', label: 'Tokusatsu', patterns: [/\b(tokusatsu|sentai|kamen\s*rider|ultraman)\b/] },
  { slug: 'brazilian', label: 'Nacionais', patterns: [/\b(nacionais|nacional|brasileiros|brasileiro|brazilian)\b/] },
  { slug: 'reality', label: 'Reality', patterns: [/\b(realities|reality)\b/] },
  { slug: 'sports', label: 'Esportes', patterns: [/\b(esportes|esporte|sports|sport)\b/] },
  { slug: 'standup', label: 'Stand-up', patterns: [/\b(stand\s*up|standup)\b/] },
];

export function stripAccents(input: string): string {
  return input.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function cleanCatalogDisplayName(rawName: string): string {
  const withoutEmoji = rawName
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ')
    .replace(/\((?:hd|fhd|4k|uhd|1080p|720p|br|pt-?br|dublado|legendado|dual)\)/gi, ' ')
    .replace(/\[(?:hd|fhd|4k|uhd|1080p|720p|br|pt-?br|dublado|legendado|dual)\]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return withoutEmoji || rawName.trim() || 'Catálogo';
}

function matchAndStripRule(
  text: string,
  rules: PatternRule[],
): { slug: string | null; label: string | null; remaining: string } {
  for (const rule of rules) {
    for (const pattern of rule.patterns) {
      if (pattern.test(text)) {
        const remaining = text.replace(new RegExp(pattern.source, 'g'), ' ').replace(/\s+/g, ' ').trim();
        return { slug: rule.slug, label: rule.label, remaining };
      }
    }
  }
  return { slug: null, label: null, remaining: text };
}

export function analyzeCatalogSemantics(type: string, name: string): CatalogSemanticProfile {
  const cleanType = stripAccents(type).toLowerCase().trim() || 'other';
  const normalizedText = stripAccents(name)
    .toLowerCase()
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/\+/g, ' plus ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const platformMatch = matchAndStripRule(normalizedText, PLATFORM_RULES);
  const intentMatch = matchAndStripRule(platformMatch.remaining, INTENT_RULES);
  const genreMatch = matchAndStripRule(intentMatch.remaining, GENRE_RULES);

  const customTokens = Array.from(
    new Set(
      genreMatch.remaining
        .split(/\s+/)
        .filter((token) => token.length > 0 && !NOISE_WORDS.has(token)),
    ),
  ).sort();

  const parts: string[] = [];
  if (platformMatch.slug) parts.push(`p:${platformMatch.slug}`);
  if (intentMatch.slug) parts.push(`i:${intentMatch.slug}`);
  if (genreMatch.slug) parts.push(`g:${genreMatch.slug}`);
  if (customTokens.length > 0) parts.push(`c:${customTokens.join('-')}`);

  const clusterKey = `${cleanType}:${parts.length > 0 ? parts.join('|') : 'geral'}`;

  return {
    type: cleanType,
    platform: platformMatch.slug,
    platformLabel: platformMatch.label,
    intent: intentMatch.slug,
    intentLabel: intentMatch.label,
    genre: genreMatch.slug,
    genreLabel: genreMatch.label,
    customTokens,
    clusterKey,
  };
}

export function normalizeCatalogClusterKey(type: string, name: string): string {
  return analyzeCatalogSemantics(type, name).clusterKey;
}

export function makeCatalogItemKey(addonUrl: string, type: string, id: string): string {
  return `${addonUrl}::${type}::${id}`;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areIntentsCloseSynonyms(a: string | null, b: string | null): boolean {
  return (a === 'popular' && b === 'trending') || (a === 'trending' && b === 'popular');
}

function buildSmartShelfName(
  semanticsList: CatalogSemanticProfile[],
  rawItems: SmartCatalogInput[],
): string {
  const first = semanticsList[0];
  const hasBothPopularAndTrending =
    semanticsList.some((s) => s.intent === 'popular') &&
    semanticsList.some((s) => s.intent === 'trending');

  const intentLabel = hasBothPopularAndTrending
    ? 'Populares e Em Alta'
    : first.intentLabel;

  const platformLabel = first.platformLabel;
  const genreLabel = first.genreLabel;
  const hasCustom = semanticsList.some((s) => s.customTokens.length > 0);

  if (!hasCustom && (intentLabel || platformLabel || genreLabel)) {
    const pieces: string[] = [];
    if (intentLabel) pieces.push(intentLabel);
    if (genreLabel) pieces.push(genreLabel);
    if (platformLabel) pieces.push(platformLabel);
    return pieces.join(' · ').slice(0, 60);
  }

  // Fallback para o nome original mais limpo e conciso
  const cleanedNames = rawItems
    .map((item) => cleanCatalogDisplayName(item.existingRule?.name || item.defaultName))
    .filter(Boolean);
  cleanedNames.sort((a, b) => a.length - b.length);
  return (cleanedNames[0] || 'Catálogo').slice(0, 60);
}

/**
 * Planejador Inteligente de Mesclagem de Catálogos:
 * - Respeita rigorosamente a fronteira de plataforma (ex: "Em Alta Netflix" != "Em Alta", "Netflix" != "Prime").
 * - Respeita intenções distintas (ex: "Top 10 Netflix" != "Em Alta Netflix", "Lançamentos" != "Populares").
 * - Nunca mescla dois catálogos do mesmo addon automaticamente por nome.
 * - Combina equivalentes cross-addon (ex: "Top 10 Netflix" + "Netflix Top 10", ou "Em Alta" + "Populares" quando nenhum addon separa os dois).
 * - Quando há relatório do Raio-X, também mescla listas com >= 75% de títulos idênticos (desde que não haja conflito de plataforma, gênero ou intenção explícita).
 */
export function buildSmartCatalogPlan(
  inputs: SmartCatalogInput[],
  scanReport?: CatalogScanReport | null,
): SmartCatalogShelfProposal[] {
  const scanByKey = new Map<string, CatalogScanItemResult>();
  const overlapLookup = new Map<string, number>();

  if (scanReport) {
    for (const item of scanReport.items) {
      scanByKey.set(makeCatalogItemKey(item.addonUrl, item.type, item.id), item);
    }
    if (scanReport.overlapPairs) {
      for (const pair of scanReport.overlapPairs) {
        overlapLookup.set(`${pair.keyA}|||${pair.keyB}`, pair.overlapPct);
        overlapLookup.set(`${pair.keyB}|||${pair.keyA}`, pair.overlapPct);
      }
    }
    // Compatibilidade caso overlapPairs não tenha sido preenchido mas duplicateOf exista
    for (const item of scanReport.items) {
      if (item.duplicateOf) {
        const keyA = makeCatalogItemKey(item.addonUrl, item.type, item.id);
        const keyB = makeCatalogItemKey(
          item.duplicateOf.addonUrl,
          item.duplicateOf.type,
          item.duplicateOf.id,
        );
        const prev = overlapLookup.get(`${keyA}|||${keyB}`) ?? 0;
        if (item.duplicateOf.overlapPct > prev) {
          overlapLookup.set(`${keyA}|||${keyB}`, item.duplicateOf.overlapPct);
          overlapLookup.set(`${keyB}|||${keyA}`, item.duplicateOf.overlapPct);
        }
      }
    }
  }

  const getOverlapPct = (keyA: string, keyB: string): number =>
    overlapLookup.get(`${keyA}|||${keyB}`) ?? 0;

  const liveEntries: Array<{ input: SmartCatalogInput; sem: CatalogSemanticProfile }> = [];
  const deadProposals: SmartCatalogShelfProposal[] = [];

  for (const input of inputs) {
    if (isTvCatalog(input.type, input.id, input.defaultName)) continue;
    const scan = scanByKey.get(input.key);
    const sem = analyzeCatalogSemantics(input.type, input.defaultName);
    if (scan && scan.recommendedAction === 'dead') {
      deadProposals.push({
        id: `dead::${input.key}`,
        type: input.type,
        suggestedName: cleanCatalogDisplayName(input.existingRule?.name || input.defaultName),
        items: [input],
        platformLabel: sem.platformLabel,
        intentLabel: sem.intentLabel,
        genreLabel: sem.genreLabel,
        isDead: true,
      });
      continue;
    }
    liveEntries.push({ input, sem });
  }

  // Detecta se algum addon separa explicitamente "popular" de "trending" no mesmo escopo (type + platform + genre)
  const addonScopeIntents = new Map<string, Set<string>>();
  for (const { input, sem } of liveEntries) {
    if (sem.intent === 'popular' || sem.intent === 'trending') {
      const scopeKey = `${input.addonUrl}::${sem.type}::${sem.platform || ''}::${sem.genre || ''}`;
      let set = addonScopeIntents.get(scopeKey);
      if (!set) {
        set = new Set<string>();
        addonScopeIntents.set(scopeKey, set);
      }
      set.add(sem.intent);
    }
  }

  const addonSplitsPopularTrending = (addonUrl: string, sem: CatalogSemanticProfile): boolean => {
    const scopeKey = `${addonUrl}::${sem.type}::${sem.platform || ''}::${sem.genre || ''}`;
    const intents = addonScopeIntents.get(scopeKey);
    return Boolean(intents && intents.has('popular') && intents.has('trending'));
  };

  interface WorkingCluster {
    entries: Array<{ input: SmartCatalogInput; sem: CatalogSemanticProfile }>;
    reasons: Set<string>;
    maxOverlapPct: number;
  }

  const clusters: WorkingCluster[] = [];

  const canMergeIntoCluster = (
    candidate: { input: SmartCatalogInput; sem: CatalogSemanticProfile },
    cluster: WorkingCluster,
  ): { match: boolean; reason?: string; overlapPct: number } => {
    const anchor = cluster.entries[0];

    // Mesmo tipo de mídia obrigatório (movie != series != anime)
    if (candidate.sem.type !== anchor.sem.type) {
      return { match: false, overlapPct: 0 };
    }

    // Nunca mesclar dois catálogos do mesmo addon automaticamente
    if (cluster.entries.some((e) => e.input.addonUrl === candidate.input.addonUrl)) {
      return { match: false, overlapPct: 0 };
    }

    // Fronteira rigorosa de plataforma: Netflix != Prime, Netflix != Geral
    if (candidate.sem.platform !== anchor.sem.platform) {
      return { match: false, overlapPct: 0 };
    }

    // Fronteira rigorosa de gênero: Terror != Comédia, Terror != Geral
    if (candidate.sem.genre !== anchor.sem.genre) {
      return { match: false, overlapPct: 0 };
    }

    const bestOverlap = cluster.entries.reduce(
      (max, existing) => Math.max(max, getOverlapPct(candidate.input.key, existing.input.key)),
      0,
    );

    const sameCustomTokens = arraysEqual(candidate.sem.customTokens, anchor.sem.customTokens);

    // 1. Assinatura semântica idêntica (ex: "Top 10 Netflix" + "Netflix Top 10", "Em Alta" + "Trending")
    if (
      candidate.sem.intent === anchor.sem.intent &&
      sameCustomTokens &&
      (candidate.sem.intent !== null ||
        candidate.sem.platform !== null ||
        candidate.sem.genre !== null ||
        candidate.sem.customTokens.length > 0)
    ) {
      return {
        match: true,
        reason: bestOverlap >= 40 ? `${bestOverlap}% títulos em comum` : 'Mesmo tema e plataforma',
        overlapPct: bestOverlap,
      };
    }

    // 2. Sinônimos próximos: "Populares" <-> "Em Alta" (desde que nenhum addon envolvido separe os dois)
    if (
      sameCustomTokens &&
      areIntentsCloseSynonyms(candidate.sem.intent, anchor.sem.intent) &&
      !addonSplitsPopularTrending(candidate.input.addonUrl, candidate.sem) &&
      !cluster.entries.some((e) => addonSplitsPopularTrending(e.input.addonUrl, e.sem))
    ) {
      return {
        match: true,
        reason:
          bestOverlap >= 40
            ? `${bestOverlap}% títulos em comum`
            : 'Sinônimos (Populares / Em Alta)',
        overlapPct: bestOverlap,
      };
    }

    // 3. Raio-X por conteúdo real (>= 75% de sobreposição) quando NÃO há conflito de intenção explícita
    // (ex: não fundir "Top 10 Netflix" com "Em Alta Netflix" se ambos tiverem intenções diferentes declaradas,
    // mas fundir nomes criativos/desconhecidos como "Destaques da Semana" + "Hits 2026" que entregam os mesmos filmes)
    const hasExplicitIntentConflict =
      candidate.sem.intent !== null &&
      anchor.sem.intent !== null &&
      candidate.sem.intent !== anchor.sem.intent &&
      !areIntentsCloseSynonyms(candidate.sem.intent, anchor.sem.intent);

    if (bestOverlap >= 75 && !hasExplicitIntentConflict) {
      return {
        match: true,
        reason: `${bestOverlap}% títulos em comum`,
        overlapPct: bestOverlap,
      };
    }

    return { match: false, overlapPct: 0 };
  };

  for (const entry of liveEntries) {
    let matched = false;
    for (const cluster of clusters) {
      const verdict = canMergeIntoCluster(entry, cluster);
      if (verdict.match) {
        cluster.entries.push(entry);
        if (verdict.reason) cluster.reasons.add(verdict.reason);
        cluster.maxOverlapPct = Math.max(cluster.maxOverlapPct, verdict.overlapPct);
        matched = true;
        break;
      }
    }
    if (!matched) {
      clusters.push({
        entries: [entry],
        reasons: new Set<string>(),
        maxOverlapPct: 0,
      });
    }
  }

  const liveProposals: SmartCatalogShelfProposal[] = clusters.map((cluster, idx) => {
    const items = cluster.entries.map((e) => e.input);
    const semanticsList = cluster.entries.map((e) => e.sem);
    const primarySem = semanticsList[0];
    const suggestedName = buildSmartShelfName(semanticsList, items);
    const reasonList = Array.from(cluster.reasons);

    return {
      id: `smart::${idx}::${primarySem.clusterKey}`,
      type: primarySem.type,
      suggestedName,
      items,
      ...(items.length > 1 && reasonList.length > 0 ? { mergeReason: reasonList[0] } : {}),
      platformLabel: primarySem.platformLabel,
      intentLabel: primarySem.intentLabel,
      genreLabel: primarySem.genreLabel,
      ...(cluster.maxOverlapPct > 0 ? { overlapPct: cluster.maxOverlapPct } : {}),
      isDead: false,
    };
  });

  return [...liveProposals, ...deadProposals];
}

/**
 * Converte um plano de prateleiras inteligentes diretamente em regras de CatalogRule
 * respeitando o limite de 60 regras da configuração.
 */
export function materializeSmartPlanToRules(
  plan: SmartCatalogShelfProposal[],
  defaultMode: CatalogDisplayMode = 'home',
): CatalogRule[] {
  const rules: CatalogRule[] = [];

  for (const shelf of plan) {
    if (shelf.isDead) continue;
    const isMerged = shelf.items.length > 1;
    for (const item of shelf.items) {
      if (rules.length >= 60) return rules;
      const mode: CatalogDisplayMode =
        item.existingRule?.mode === 'search_only' ? 'search_only' : defaultMode;

      rules.push({
        addonUrl: item.addonUrl,
        type: item.type,
        id: item.id,
        name: isMerged ? cleanCatalogDisplayName(item.defaultName) : shelf.suggestedName,
        mode,
        ...(isMerged ? { mergeGroup: shelf.suggestedName } : {}),
      });
    }
  }

  return rules;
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
