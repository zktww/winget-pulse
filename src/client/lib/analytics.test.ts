import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYTICS_OPT_OUT, sanitizeAnalyticsLocation } from '../../shared/analyticsPrivacy';

const production = 'https://winget.zktww.cn';
const measurementId = 'G-TESTGA';

function browser({ origin = production, webdriver = false, disabled = false, blocked = false } = {}) {
  const appendChild = vi.fn();
  const fetcher = vi.fn(async (_url: string, _options?: RequestInit) =>
    Response.json({ gaMeasurementId: measurementId }));
  const sendBeacon = vi.fn((_url: string, _body: Blob) => true);
  const navigator = { webdriver, sendBeacon };
  const settings = new Map([[ANALYTICS_OPT_OUT, disabled ? '1' : '0']]);
  const storage = {
    getItem(key: string) {
      if (blocked) throw new Error('Storage unavailable');
      return settings.get(key) ?? null;
    },
    setItem(key: string, value: string) { settings.set(key, value); },
    removeItem(key: string) { settings.delete(key); }
  };
  const location = Object.assign(new URL('/packages?q=private', origin), { reload: vi.fn() });
  vi.stubGlobal('window', { navigator, location, localStorage: storage });
  vi.stubGlobal('navigator', navigator);
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('document', {
    title: 'user@example.com', head: { appendChild },
    createElement: () => ({}), querySelector: () => null
  });
  // Read the actual gtag queue, including initialization before the GA script loads.
  const calls = () => (window.dataLayer ?? []).map(entry => Array.from(entry as ArrayLike<unknown>));
  const events = (name: string) => calls()
    .filter(([method, event]) => method === 'event' && event === name)
    .map(([, , payload]) => payload as Record<string, unknown>);
  return { appendChild, fetcher, sendBeacon, calls, events, settings, location };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_GA_MEASUREMENT_ID', '');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('browser analytics', () => {
  it('initializes once across Strict Mode effects, drops search-only changes and counts revisits', async () => {
    const { appendChild, fetcher, calls, events } = browser();
    const { trackPageView, ensureAnalyticsReady } = await import('./analytics');
    await Promise.all([ensureAnalyticsReady(), trackPageView('/packages?q=private'), trackPageView('/packages?q=private')]);
    await trackPageView('/packages?q=second-query');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith('/api/config');
    expect(appendChild).toHaveBeenCalledOnce();
    expect(appendChild).toHaveBeenCalledWith({
      async: true, src: `https://www.googletagmanager.com/gtag/js?id=${measurementId}`
    });
    expect(calls().filter(([method]) => method === 'config')).toEqual([
      ['config', measurementId, expect.objectContaining({ send_page_view: false })]
    ]);
    expect(events('page_view')).toHaveLength(1);
    await trackPageView('/?view=following&q=private');
    await trackPageView('/packages?q=third-query');
    const views = events('page_view');
    expect(views.map(view => view.page_path)).toEqual(['/packages', '/following', '/packages']);
    expect(views[0]).not.toHaveProperty('page_referrer');
    expect(views[1]).toMatchObject({ page_location: production + '/following', page_referrer: production + '/packages' });
    expect(views[2].page_referrer).toBe(production + '/following');
    expect(JSON.stringify(calls())).not.toMatch(/private|second-query|third-query|user@example\.com/);
  });

  it('sends only the allowed event name to the first-party beacon and filters GA parameters', async () => {
    const { sendBeacon, events, fetcher } = browser();
    window.__WP_GA_ID__ = measurementId;
    const { trackPageView, trackEvent } = await import('./analytics');
    await trackPageView('/p/Git.Git?ref=readme&target=2.56.1.2&pr=123');
    trackEvent('copy_release_snippet', { q: 'private', email: 'user@example.com', format: 'markdown' });
    trackEvent('not_an_allowed_beacon');
    expect(fetcher).not.toHaveBeenCalled();
    expect(events('page_view')[0].page_location).toBe(production + '/p/Git.Git?ref=readme');
    expect(events('copy_release_snippet')).toEqual([{ format: 'markdown' }]);
    expect(sendBeacon).toHaveBeenCalledOnce();
    const [url, payload] = sendBeacon.mock.calls[0];
    expect(url).toBe('/api/event');
    expect(JSON.parse(await payload.text())).toEqual({ event: 'copy_release_snippet' });
  });

  it('counts one next-day return per seven-day window and only attaches the source enum', async () => {
    const { events, settings } = browser();
    const { trackPageView, trackEvent, toggleAnalytics } = await import('./analytics');
    const now = vi.spyOn(Date, 'now').mockReturnValue(1800000000000);
    try {
      await trackPageView('/p/Git.Git?ref=release&target=private');
      await trackPageView('/packages');
      trackEvent('copy_query_cmd');
      expect(events('page_view')[0].share_source).toBe('release');
      expect(events('copy_query_cmd')).toEqual([{ share_source: 'release' }]);
      expect(events('share_return_7d')).toHaveLength(0);
      expect(settings.get('wp-share-visit:v1')).toBe('release|1800000000000');
      now.mockReturnValue(1800000000000 + 86400_000);
      await trackPageView('/');
      await trackPageView('/queue');
      expect(events('share_return_7d')).toEqual([{ share_source: 'release' }]);
      toggleAnalytics();
      expect(settings.has('wp-share-visit:v1')).toBe(false);
    } finally { now.mockRestore(); }
  });

  it('keeps the same minimal payload on the fetch fallback and stops it on opt-out', async () => {
    const { fetcher, settings } = browser();
    window.__WP_GA_ID__ = measurementId;
    Object.defineProperty(navigator, 'sendBeacon', { value: undefined });
    const { trackEvent, ensureAnalyticsReady } = await import('./analytics');
    await ensureAnalyticsReady();
    trackEvent('open_upstream_release', { query: 'private', package_id: 'Git.Git' });
    settings.set(ANALYTICS_OPT_OUT, '1');
    trackEvent('open_upstream_release');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith('/api/event', expect.objectContaining({
      keepalive: true, method: 'POST', body: JSON.stringify({ event: 'open_upstream_release' })
    }));
  });

  it.each([
    { origin: 'http://localhost:5173' }, { origin: 'http://127.0.0.1' },
    { origin: 'https://winget-pulse-preview.vercel.app' },
    { webdriver: true }, { disabled: true }, { blocked: true }
  ])('does not load scripts or send any events for %j', async options => {
    const { appendChild, fetcher, sendBeacon } = browser(options);
    const { ensureAnalyticsReady, trackPageView, trackEvent } = await import('./analytics');
    expect(await ensureAnalyticsReady()).toBeNull();
    window.__WP_GA_ID__ = measurementId;
    window.gtag = vi.fn();
    await trackPageView('/p/Git.Git');
    trackEvent('copy_readme_snippet');
    expect(window.gtag).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(appendChild).not.toHaveBeenCalled();
  });

  it('honors opt-out while configuration is in flight', async () => {
    const { fetcher, appendChild, sendBeacon, settings, location } = browser();
    const { trackPageView, trackEvent, toggleAnalytics } = await import('./analytics');
    const initial = trackPageView('/packages');
    toggleAnalytics();
    await initial;
    trackEvent('copy_badge_code');
    expect(settings.get(ANALYTICS_OPT_OUT)).toBe('1');
    expect(location.reload).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(appendChild).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(window.gtag).toBeUndefined();
  });

  it('rechecks opt-out after reading the configuration body', async () => {
    const { fetcher, settings, appendChild, events } = browser();
    const config = Response.json({ gaMeasurementId: measurementId });
    vi.spyOn(config, 'json').mockImplementationOnce(async () => {
      settings.set(ANALYTICS_OPT_OUT, '1');
      return { gaMeasurementId: measurementId };
    });
    fetcher.mockResolvedValueOnce(config);
    const { trackPageView } = await import('./analytics');
    await trackPageView('/p/Git.Git');
    expect(appendChild).not.toHaveBeenCalled();
    expect(events('page_view')).toHaveLength(0);
  });

  it('suppresses queued GA calls if a different tab opts out before dispatch', async () => {
    const { events, settings, sendBeacon } = browser();
    window.__WP_GA_ID__ = measurementId;
    const { trackPageView, trackEvent } = await import('./analytics');
    trackEvent('copy_readme_snippet');
    const initial = trackPageView('/p/Git.Git');
    settings.set(ANALYTICS_OPT_OUT, '1');
    await initial;
    expect(events('page_view')).toHaveLength(0);
    expect(events('copy_readme_snippet')).toHaveLength(0);
    // A subsequent click must not add a beacon to the one already sent before opt-out.
    trackEvent('copy_readme_snippet');
    expect(sendBeacon).toHaveBeenCalledOnce();
  });
});

describe('attribution allowlist', () => {
  it.each([
    ['/p/Git.Git?ref=readme&ids=private', '/p/Git.Git?ref=readme'],
    ['/pkg/Git.Git?target=private&ref=release', '/p/Git.Git?ref=release'],
    ['/pr/482214?ref=readme&lang=en', '/pr/482214?lang=en&ref=readme'],
    ['/pr/482214?ref=release#section', '/pr/482214?ref=release'],
    ['/pr/482214?ref=arbitrary', '/pr/482214'],
    ['/p/Git.Git?ref=readme-extra', '/p/Git.Git'],
    ['/packages?ref=release', '/packages'],
    ['//untrusted.test/private/path', '/[redacted]'],
    ['/pr/%zz', '/pr/[redacted]'],
    ['/?view=following&ref=readme', '/following'],
    ['/pack?ref=release', '/pack'],
    ['/guides/git-for-windows?ref=readme', '/guides/git-for-windows'],
    ['/@example?ref=release', '/@example']
  ])('sanitizes %s', (url, pagePath) => {
    expect(sanitizeAnalyticsLocation(url)).toEqual({ pagePath, pageLocation: production + pagePath });
  });
});
