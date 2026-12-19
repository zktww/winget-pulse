import { findPresetPackByKey } from './presetPacks.js';
import { REFLECTION_BOT_RE } from './crawler.js';

const DEFAULT_ORIGIN = 'https://winget.zktww.cn';
const SAFE_PKG_PATH_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SAFE_GITHUB_HANDLE_RE = /^[A-Za-z0-9-]{1,39}$/;
const SAFE_ENUM_TOKEN_RE = /^[a-z0-9-]{1,24}$/i;
const EMAIL_PATTERN_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LOCAL_USER_PATH_RE = /[A-Za-z]:\\Users\\[^\s"'<>|]+/gi;

const FORBIDDEN_EVENT_PARAM_KEYS = new Set([
  'query_term',
  'search_term',
  'q',
  'query',
  'term',
  'content',
  'snippet_prefix',
  'title',
  'filename',
  'file_name',
  'inventory',
  'ids',
  'email'
]);

// GA4 gtag.js treats `source`, `medium`, and `campaign` on custom events as
// campaign-attribution overrides (`cs`/`cm`/`cn`), which would overwrite the
// visitor's real session source (e.g. `catalog / (not set)` under Unassigned).
const RESERVED_GA_ATTRIBUTION_KEY_MAP: Record<string, string> = {
  source: 'ui_source',
  medium: 'ui_medium',
  campaign: 'ui_campaign'
};

function isSafeAnalyticsPackageSegment(raw: string): boolean {
  const s = raw.trim();
  if (s.length < 3 || s.length > 128 || !s.includes('.')) return false;
  if (s.toLowerCase() === 'unknown.prtitle') return false;
  if (!SAFE_PKG_PATH_SEGMENT_RE.test(s)) return false;
  if (/^v?\d+(?:\.\d+)+(?:[-+_][A-Za-z0-9._-]+)?$/i.test(s)) return false;
  const segs = s.split('.');
  if (segs.length < 2 || segs.some((seg) => !seg)) return false;
  if ((s.match(/[A-Za-z]/g)?.length ?? 0) < 2) return false;
  if (/^\d+$/.test(segs[0]) && /^\d+$/.test(segs[1])) return false;
  return true;
}

export function scrubPotentialPiiText(raw: string): string {
  return raw
    .replace(EMAIL_PATTERN_RE, '[redacted]')
    .replace(LOCAL_USER_PATH_RE, '[redacted-path]');
}

export function sanitizeAnalyticsLocation(
  rawUrlOrPath: string,
  fallbackOrigin = DEFAULT_ORIGIN
): { pagePath: string; pageLocation: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrlOrPath || '/', fallbackOrigin);
  } catch {
    return { pagePath: '/', pageLocation: `${fallbackOrigin}/` };
  }

  const origin = fallbackOrigin;
  const cleanPathname = parsed.pathname.replace(/\/+$/, '') || '/';

  let safePathname = '/';
  if (
    cleanPathname === '/' ||
    cleanPathname === '/queue' ||
    cleanPathname === '/packages' ||
    cleanPathname === '/following' ||
    cleanPathname === '/updates' ||
    /^\/guides(?:\/[a-z0-9-]{1,48})?$/.test(cleanPathname) ||
    cleanPathname === '/pack'
  ) {
    safePathname = cleanPathname;
  } else if (cleanPathname.startsWith('/pr/')) {
    const rawNum = cleanPathname.slice(4);
    safePathname = /^\d{1,8}$/.test(rawNum) ? `/pr/${rawNum}` : '/pr/[redacted]';
  } else if (cleanPathname.startsWith('/@')) {
    let rawHandle = cleanPathname.slice(2);
    try {
      rawHandle = decodeURIComponent(rawHandle).trim();
    } catch {
      rawHandle = '';
    }
    safePathname = SAFE_GITHUB_HANDLE_RE.test(rawHandle) ? `/@${rawHandle}` : '/@[redacted]';
  } else if (cleanPathname.startsWith('/p/') || cleanPathname.startsWith('/pkg/')) {
    const prefixLen = cleanPathname.startsWith('/pkg/') ? 5 : 3;
    let rawPkg = cleanPathname.slice(prefixLen);
    try {
      rawPkg = decodeURIComponent(rawPkg).trim();
    } catch {
      rawPkg = '';
    }
    safePathname = isSafeAnalyticsPackageSegment(rawPkg)
      ? `/p/${encodeURIComponent(rawPkg)}`
      : '/p/[redacted]';
  } else {
    safePathname = '/[redacted]';
  }
  if (safePathname === '/' && parsed.searchParams.get('view') === 'following') {
    safePathname = '/following';
  }

  // Strictly allowlist bounded enum/pagination query parameters; strip free-text (?q=, ?title=, ?publisher=, ?command=, ?ids=, etc.)
  const safeParams = new URLSearchParams();
  const lang = parsed.searchParams.get('lang')?.toLowerCase();
  if (lang === 'en') {
    safeParams.set('lang', 'en');
  }

  const referral = parsed.searchParams.get('ref');
  if ((safePathname.startsWith('/p/') || safePathname.startsWith('/pr/')) && (referral === 'readme' || referral === 'release')) {
    safeParams.set('ref', referral);
  }
  if (safePathname === '/packages') {
    const category = parsed.searchParams.get('category') ?? '';
    if (category && category !== 'all' && SAFE_ENUM_TOKEN_RE.test(category)) {
      safeParams.set('category', category);
    }
    const mode = parsed.searchParams.get('mode') ?? '';
    if (mode && mode !== 'all' && SAFE_ENUM_TOKEN_RE.test(mode)) {
      safeParams.set('mode', mode);
    }
    const page = parsed.searchParams.get('page') ?? '';
    if (/^\d{1,5}$/.test(page) && Number(page) > 1) {
      safeParams.set('page', page);
    }
  } else if (safePathname === '/queue') {
    const filter = parsed.searchParams.get('filter') ?? '';
    if (filter && filter !== 'all' && SAFE_ENUM_TOKEN_RE.test(filter)) {
      safeParams.set('filter', filter);
    }
    const sort = parsed.searchParams.get('sort') ?? '';
    if (sort && sort !== 'rank' && SAFE_ENUM_TOKEN_RE.test(sort)) {
      safeParams.set('sort', sort);
    }
    const page = parsed.searchParams.get('page') ?? '';
    if (/^\d{1,5}$/.test(page) && Number(page) > 1) {
      safeParams.set('page', page);
    }
  } else if (safePathname === '/pack') {
    const presetRaw = parsed.searchParams.get('preset')?.trim();
    const matchedPreset = findPresetPackByKey(presetRaw);
    if (matchedPreset) {
      safeParams.set('preset', matchedPreset.key);
    }
    const mode = parsed.searchParams.get('mode');
    if (mode === 'upgrade') {
      safeParams.set('mode', 'upgrade');
    }
  }

  const qs = safeParams.toString();
  const pagePath = qs ? `${safePathname}?${qs}` : safePathname;
  return {
    pagePath,
    pageLocation: `${origin}${pagePath}`
  };
}

export function sanitizeAnalyticsTitle(
  rawTitle: string | undefined | null,
  sanitizedPagePath: string
): string {
  const isEn = /[?&]lang=en\b/i.test(sanitizedPagePath);
  if (
    sanitizedPagePath.startsWith('/p/[redacted]') ||
    sanitizedPagePath.startsWith('/@[redacted]') ||
    sanitizedPagePath.startsWith('/pr/[redacted]') ||
    sanitizedPagePath.startsWith('/[redacted]')
  ) {
    return 'WinGet Pulse';
  }

  // On /pack without a curated preset, never forward user-entered custom pack titles to third-party analytics
  if (
    (sanitizedPagePath === '/pack' || sanitizedPagePath.startsWith('/pack?')) &&
    !/[?&]preset=/i.test(sanitizedPagePath)
  ) {
    return isEn ? 'Install Pack — WinGet Pulse' : '批量装机清单 — WinGet Pulse';
  }

  const cleaned = scrubPotentialPiiText((rawTitle ?? '').trim());
  return cleaned || 'WinGet Pulse';
}

export function sanitizeAnalyticsEventParams(
  params?: Record<string, string | number | boolean>
): Record<string, string | number | boolean> {
  if (!params) return {};
  const safe: Record<string, string | number | boolean> = {};
  for (const [key, val] of Object.entries(params)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_EVENT_PARAM_KEYS.has(lower)) {
      continue;
    }
    const outKey = RESERVED_GA_ATTRIBUTION_KEY_MAP[lower] ?? key;
    if (outKey !== key && Object.prototype.hasOwnProperty.call(params, outKey)) {
      continue;
    }
    if (typeof val === 'string') {
      safe[outKey] = scrubPotentialPiiText(val).slice(0, 100);
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      safe[outKey] = val;
    }
  }
  return safe;
}

export const ANALYTICS_OPT_OUT = 'wp-analytics-disabled';
export const FIRST_WATCH = 'wp-first-watch:v1';
export const INTERNAL_VISIT = 'wp-internal-visit';
export const INTERNAL_HASH = '#internal';

// One set of signals for the cached inline GA bootstrap, React and /api/event.
// Keep image unfurlers in the separate badge counters, never in human actions.
export const CRAWLER_UA = new RegExp([
  REFLECTION_BOT_RE.source,
  'GPTBot|OAI-SearchBot|ChatGPT-User|Google-InspectionTool|ClaudeBot|PerplexityBot|Googlebot|bingbot',
  'Baiduspider|YandexBot|DuckDuckBot|Applebot|Bytespider|PetalBot|SemrushBot|AhrefsBot|MJ12bot',
  'vitest|node-fetch|undici|HeadlessChrome|Chrome-Lighthouse|PageSpeed Insights|Playwright|Puppeteer'
].join('|'), 'i');
export const EXCLUDED_VISITOR_UA = new RegExp(
  CRAWLER_UA.source + '|Discordbot|Slackbot|TelegramBot|Twitterbot|facebookexternalhit|LinkedInBot|github-camo', 'i');

export function allowAnalytics(host: string, automated: boolean, disabled: boolean, agent = '') {
  return host === 'winget.zktww.cn' && !automated && !disabled && !EXCLUDED_VISITOR_UA.test(agent);
}
