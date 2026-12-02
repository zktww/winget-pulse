declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    __WP_GA_ID__?: string;
  }
}

let initializedGaId: string | null = null;
let configFetched = false;

function injectGtagScript(gaId: string): void {
  if (!gaId || typeof document === 'undefined') return;
  if (initializedGaId === gaId) return;
  initializedGaId = gaId;

  if (!window.gtag) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      window.dataLayer!.push(arguments);
    };
    window.gtag('js', new Date());
    window.gtag('config', gaId, { send_page_view: false });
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
  window.gtag('event', 'page_view', {
    page_path: pathname,
    page_location: window.location.href,
    page_title: title ?? document.title
  });
}

export function trackEvent(
  eventName: string,
  params?: Record<string, string | number | boolean>
): void {
  if (typeof window === 'undefined' || !window.gtag || !initializedGaId) return;
  window.gtag('event', eventName, params ?? {});
}
