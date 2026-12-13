import { ALLOWED_UI_EVENTS } from '../../shared/events';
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

// Keep only an enum and a local clock. No persistent identifier, URL, package or PR number.
function recordShareVisit(location: string) {
  const ref = new URL(location).searchParams.get('ref');
  const source = ref === 'readme' || ref === 'release' ? ref : undefined;
  const now = Date.now();
  try {
    const storage = window.localStorage;
    const [firstSource, timestamp, counted] = (storage.getItem(SHARE_VISIT) ?? '').split('|');
    const first = Number(timestamp);
    const valid = (firstSource === 'readme' || firstSource === 'release') &&
      first > 0 && first <= now && now - first <= 7 * 86400_000;
    if (valid && !counted && new Date(first).toDateString() !== new Date(now).toDateString()) {
      storage.setItem(SHARE_VISIT, `${firstSource}|${first}|1`);
      trackEvent('share_return_7d', { share_source: firstSource });
    } else if (source && !valid) {
      storage.setItem(SHARE_VISIT, `${source}|${now}`);
    } else if (!valid && firstSource) {
      storage.removeItem(SHARE_VISIT);
    }
  } catch { /* Optional local counters. */ }
  if (source) sessionSource = source;
  return source;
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
  if (!analyticsEnabled() || !gaId || !window.gtag || lastLocation === ctx.pageLocation) return;
  const previous = lastLocation;
  lastLocation = ctx.pageLocation;
  window.gtag('set', {
    page_location: ctx.pageLocation,
    page_path: ctx.pagePath,
    page_title: ctx.pageTitle
  });
  const source = recordShareVisit(ctx.pageLocation);
  window.gtag('event', 'page_view', {
    ...(source ? { share_source: source } : {}),
    ...(previous ? { page_referrer: previous } : {}),
    page_path: ctx.pagePath,
    page_location: ctx.pageLocation,
    page_title: ctx.pageTitle
  });
}

export function trackEvent(
  eventName: string,
  params?: Record<string, string | number | boolean>
): void {
  if (!analyticsEnabled()) return;

  if (ALLOWED_UI_EVENTS.has(eventName) && typeof navigator !== 'undefined' && !navigator.webdriver) {
    try {
      const payload = JSON.stringify({ event: eventName });
      if (typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([payload], { type: 'application/json' });
        navigator.sendBeacon('/api/event', blob);
      } else {
        fetch('/api/event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true
        }).catch(() => {});
      }
    } catch {
      // Never block UI interaction
    }
  }

  const safeParams = sanitizeAnalyticsEventParams(params);
  if (sessionSource && ['switch_version', 'copy_query_cmd', 'copy_install_cmd', 'open_upstream_release',
    'watch_first', 'watch_target', 'watch_package'].includes(eventName)) {
    safeParams.share_source = sessionSource;
  }

  void (async () => {
    const gaId = initializedGaId ?? (await ensureAnalyticsReady());
    if (gaId && analyticsEnabled() && window.gtag) {
      const ctx = buildCurrentSanitizedContext();
      window.gtag('set', {
        page_location: ctx.pageLocation,
        page_path: ctx.pagePath,
        page_title: ctx.pageTitle
      });
      window.gtag('event', eventName, safeParams);
    }
  })();
}
