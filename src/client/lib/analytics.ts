import { ALLOWED_UI_EVENTS, normalizeUiEvent, type SearchSource, type UiEvent } from '../../shared/events';
import {
  allowAnalytics, ANALYTICS_OPT_OUT, sanitizeAnalyticsEventParams,
  sanitizeAnalyticsLocation,
  sanitizeAnalyticsTitle
} from '../../shared/analyticsPrivacy';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    __WP_GA_ID__?: string;
  }
}

let initializedGaId: string | null = null;
let pendingConfig: Promise<string | null> | undefined;
let lastLocation = '';
const SHARE_VISIT = 'wp-share-visit:v1';
type ShareSource = 'readme' | 'release';
let sessionSource: ShareSource | undefined;
type EventParams = Record<string, string | number | boolean>;
// Children can report a visible section before the parent records its first route.
// Only GA waits for this page view. First-party events remain independent.
let earlyEvents: { name: string; params: EventParams }[] | undefined = [];

// Keep only an enum and a local clock. No persistent identifier, URL, package or PR number.
function recordShareVisit(location: string) {
  const ref = new URL(location).searchParams.get('ref');
  const source = ref === 'readme' || ref === 'release' ? ref : undefined;
  let returnSource: ShareSource | undefined;
  const now = Date.now();
  try {
    const storage = window.localStorage;
    const [firstSource, timestamp, counted] = (storage.getItem(SHARE_VISIT) ?? '').split('|');
    const first = Number(timestamp);
    const valid = (firstSource === 'readme' || firstSource === 'release') &&
      first > 0 && first <= now && now - first <= 7 * 86400_000;
    if (valid && !counted && new Date(first).toDateString() !== new Date(now).toDateString()) {
      storage.setItem(SHARE_VISIT, `${firstSource}|${first}|1`);
      returnSource = firstSource;
    } else if (source && !valid) {
      storage.setItem(SHARE_VISIT, `${source}|${now}`);
    } else if (!valid && firstSource) {
      storage.removeItem(SHARE_VISIT);
    }
  } catch { /* Optional local counters. */ }
  if (source) sessionSource = source;
  return { source, returnSource };
}

export function analyticsDisabled() {
  try { return window.localStorage.getItem(ANALYTICS_OPT_OUT) === '1'; }
  catch { return true; }
}

export function analyticsEnabled() {
  return typeof window !== 'undefined' &&
    allowAnalytics(window.location.hostname, !!window.navigator.webdriver, analyticsDisabled());
}

export function toggleAnalytics() {
  try {
    window.localStorage.setItem(ANALYTICS_OPT_OUT, analyticsDisabled() ? '0' : '1');
    if (analyticsDisabled()) {
      earlyEvents = undefined;
      sessionSource = undefined;
      window.localStorage.removeItem?.(SHARE_VISIT);
    }
    window.location.reload();
  } catch { /* Storage blocked. Keep analytics disabled. */ }
}

function buildCurrentSanitizedContext(pathnameOverride?: string, titleOverride?: string) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://winget.zktww.cn';
  const rawUrl =
    pathnameOverride ||
    (typeof window !== 'undefined' ? window.location.href : '/');
  const safeLoc = sanitizeAnalyticsLocation(rawUrl, origin);
  const safeTitle = sanitizeAnalyticsTitle(
    titleOverride ?? (/[?&]target=/.test(rawUrl) ? 'WinGet Pulse' : undefined)
      ?? (typeof document !== 'undefined' ? document.title : ''),
    safeLoc.pagePath
  );
  return {
    pagePath: safeLoc.pagePath,
    pageLocation: safeLoc.pageLocation,
    pageTitle: safeTitle
  };
}

function injectGtagScript(gaId: string): void {
  if (!gaId || typeof document === 'undefined') return;
  if (initializedGaId === gaId) return;
  initializedGaId = gaId;

  const ctx = buildCurrentSanitizedContext();

  if (!window.gtag) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer!.push(arguments);
    };
    window.gtag('js', new Date());
    window.gtag('set', {
      page_location: ctx.pageLocation,
      page_path: ctx.pagePath,
      page_title: ctx.pageTitle
    });
    window.gtag('config', gaId, {
      send_page_view: false,
      page_location: ctx.pageLocation,
      page_path: ctx.pagePath,
      page_title: ctx.pageTitle
    });
  } else {
    window.gtag('set', {
      page_location: ctx.pageLocation,
      page_path: ctx.pagePath,
      page_title: ctx.pageTitle
    });
  }

  const existing = document.querySelector(`script[src*="googletagmanager.com/gtag/js"]`);
  if (!existing) {
    const s = document.createElement('script');
    s.async = true;
    s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`;
    document.head.appendChild(s);
  }
}

export async function ensureAnalyticsReady(): Promise<string | null> {
  if (!analyticsEnabled()) return null;
  if (initializedGaId) return initializedGaId;

  const envId = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  ).env?.VITE_GA_MEASUREMENT_ID?.trim();
  const winId = window.__WP_GA_ID__?.trim();
  if (envId || winId) {
    const id = envId || winId!;
    injectGtagScript(id);
    return id;
  }

  // All callers share one in-flight config request, including React strict mode.
  pendingConfig ??= fetch('/api/config').then(async res => {
    if (!res.ok || !analyticsEnabled()) return null;
    const { gaMeasurementId: id } = await res.json() as { gaMeasurementId?: string };
    if (!analyticsEnabled()) return null;
    if (id) injectGtagScript(id);
    return id || null;
  }).catch(() => null).finally(() => { pendingConfig = undefined; });
  return pendingConfig;
}

export async function trackPageView(pathname: string, title?: string): Promise<void> {
  if (!analyticsEnabled()) return;
  const ctx = buildCurrentSanitizedContext(pathname, title);
  const gaId = await ensureAnalyticsReady();
  const queued = earlyEvents;
  earlyEvents = undefined;
  if (!analyticsEnabled() || lastLocation === ctx.pageLocation) return;
  const { source, returnSource } = recordShareVisit(ctx.pageLocation);
  if (!gaId || !window.gtag) {
    if (returnSource) sendFirstParty({ event: 'share_return_7d' });
    return;
  }
  const previous = lastLocation;
  lastLocation = ctx.pageLocation;
  window.gtag('set', {
    page_location: ctx.pageLocation,
    page_path: ctx.pagePath,
    page_title: ctx.pageTitle
  });
  window.gtag('event', 'page_view', {
    ...(source ? { share_source: source } : {}),
    ...(previous ? { page_referrer: previous } : {}),
    page_path: ctx.pagePath,
    page_location: ctx.pageLocation,
    page_title: ctx.pageTitle
  });
  if (returnSource) {
    sendFirstParty({ event: 'share_return_7d' });
    sendGaEvent('share_return_7d', { share_source: returnSource }, ctx);
  }
  queued?.forEach(({ name, params }) => sendGaEvent(name, params, ctx));
}

function sendFirstParty(event: UiEvent) {
  const body = JSON.stringify(event);
  try {
    if (navigator.sendBeacon?.('/api/event', new Blob([body], { type: 'application/json' }))) return;
  } catch { /* The browser can reject the beacon before queueing it. */ }
  try {
    void fetch('/api/event', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true
    }).catch(() => {});
  } catch { /* Never block the user's action on telemetry. */ }
}

function sendGaEvent(name: string, params: EventParams, ctx = buildCurrentSanitizedContext()) {
  if (!window.gtag || !lastLocation || !analyticsEnabled()) return;
  if (sessionSource && ['switch_version', 'copy_query_cmd', 'copy_install_cmd', 'open_upstream_release',
    'watch_first', 'watch_target', 'watch_package'].includes(name)) {
    params.share_source = sessionSource;
  }
  window.gtag('set', {
    page_location: ctx.pageLocation,
    page_path: ctx.pagePath,
    page_title: ctx.pageTitle
  });
  window.gtag('event', name, params);
}

export function trackEvent(eventName: string, params?: EventParams): void {
  if (!analyticsEnabled()) return;
  const firstParty = normalizeUiEvent({ ...params, event: eventName });
  if (!firstParty && ALLOWED_UI_EVENTS.has(eventName)) return;
  if (firstParty) sendFirstParty(firstParty);
  const safeParams = sanitizeAnalyticsEventParams(params);
  if (earlyEvents) {
    if (earlyEvents.length < 20) earlyEvents.push({ name: eventName, params: safeParams });
    return;
  }
  sendGaEvent(eventName, safeParams);
}

// Keep a single input in memory for this mounted search box. The debounced
// requests can repeat on pagination, retries or a locale/filter change.
export function createSearchTracker(source: SearchSource) {
  let active = '';
  let outcome: 'pending' | 'hit' | 'miss' | 'selected' = 'pending';
  const key = (raw: string) => raw.trim().toLowerCase();
  return {
    input(raw: string) {
      const next = key(raw);
      if (active === next) return;
      active = next;
      outcome = 'pending';
    },
    restore(raw: string) {
      // Following a link / restoring browser state is not typing a new query.
      if (key(raw) !== active) active = '';
    },
    result(raw: string, count: number, partial = false, intent?: 'package' | 'author' | 'pr_number') {
      if (active.length < 2 || key(raw) !== active || outcome !== 'pending' ||
          !Number.isSafeInteger(count) || count < 0 || (partial && !count)) return;
      outcome = count ? 'hit' : 'miss';
      trackEvent(count ? 'search_query' : 'search_zero_result', {
        source, result_count: count, query_length: Math.min(active.length, 64), ...(intent && { intent })
      });
    },
    select(raw: string, target: 'pkg' | 'pr' | 'author') {
      if (outcome === 'hit' && active && key(raw) === active) {
        outcome = 'selected';
        trackEvent('select_search_result', { source, target_kind: target });
      }
    }
  };
}
