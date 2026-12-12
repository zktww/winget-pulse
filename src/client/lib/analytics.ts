import {
  sanitizeAnalyticsEventParams,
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
let configFetched = false;

function buildCurrentSanitizedContext(pathnameOverride?: string, titleOverride?: string) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://winget.zktww.cn';
  const rawUrl =
    pathnameOverride ||
    (typeof window !== 'undefined' ? window.location.href : '/');
  const safeLoc = sanitizeAnalyticsLocation(rawUrl, origin);
  const safeTitle = sanitizeAnalyticsTitle(
    titleOverride ?? (typeof document !== 'undefined' ? document.title : ''),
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
  if (typeof window === 'undefined') return null;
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

  if (configFetched) return initializedGaId;
  configFetched = true;

  try {
    const res = await fetch('/api/config');
    if (res.ok) {
      const json = (await res.json()) as { gaMeasurementId?: string };
      if (json.gaMeasurementId) {
        injectGtagScript(json.gaMeasurementId);
        return json.gaMeasurementId;
      }
    }
  } catch {
    // Ignore network error
  }
  return null;
}

export async function trackPageView(pathname: string, title?: string): Promise<void> {
  const gaId = await ensureAnalyticsReady();
  if (!gaId || !window.gtag) return;
  const ctx = buildCurrentSanitizedContext(pathname, title);
  window.gtag('set', {
    page_location: ctx.pageLocation,
    page_path: ctx.pagePath,
    page_title: ctx.pageTitle
  });
  window.gtag('event', 'page_view', {
    page_path: ctx.pagePath,
    page_location: ctx.pageLocation,
    page_title: ctx.pageTitle
  });
}

const FIRST_PARTY_EVENTS = new Set([
  'search_query',
  'search_zero_result',
  'copy_install_cmd',
  'copy_badge_code',
  'copy_pack_oneliner',
  'download_installer',
  'switch_version',
  'load_preset_pack',
  'export_pack_file',
  'import_pack_file',
  'copy_maintainer_ci'
]);

export function trackEvent(
  eventName: string,
  params?: Record<string, string | number | boolean>
): void {
  if (typeof window === 'undefined') return;

  if (FIRST_PARTY_EVENTS.has(eventName) && typeof navigator !== 'undefined' && !navigator.webdriver) {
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

  void (async () => {
    const gaId = initializedGaId ?? (await ensureAnalyticsReady());
    if (gaId && window.gtag) {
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
