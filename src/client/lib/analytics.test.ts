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
  const beacons = () => Promise.all(sendBeacon.mock.calls.map(async ([, body]) => JSON.parse(await body.text())));
  return { appendChild, fetcher, sendBeacon, calls, events, settings, location, beacons };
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

  it.each(['full', 'throws'])('retries a rejected beacon once via keepalive when sendBeacon %s', async mode => {
    const { fetcher, sendBeacon } = browser();
    sendBeacon.mockImplementationOnce(() => {
      if (mode === 'throws') throw new Error('Beacon unavailable');
      return false;
    });
    const { trackEvent } = await import('./analytics');
    trackEvent('discovery_click', { placement: 'pr', destination: 'guide', q: 'private' });
    trackEvent('discovery_view', { placement: 'home' });
    expect(sendBeacon).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith('/api/event', {
      method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'discovery_click', placement: 'pr', destination: 'guide' })
    });
  });

  it('starts GA with the route before share returns or child effects, even with SSR initialization', async () => {
    const { settings, beacons, appendChild } = browser();
    const gtag = vi.fn();
    window.gtag = gtag;
    window.__WP_GA_ID__ = measurementId;
    vi.spyOn(document, 'querySelector').mockReturnValue({} as Element);
    settings.set('wp-share-visit:v1', 'readme|' + (Date.now() - 86_400_000));
    const { trackEvent, trackPageView } = await import('./analytics');
    trackEvent('discovery_view', { placement: 'home_search' });
    expect(await beacons()).toEqual([{ event: 'discovery_view', placement: 'home_search' }]);
    expect(gtag).not.toHaveBeenCalled();
    await Promise.all([trackPageView('/'), trackPageView('/')]);
    const events = gtag.mock.calls.filter(([method]) => method === 'event');
    expect(events.map(([, name]) => name)).toEqual(['page_view', 'share_return_7d', 'discovery_view']);
    expect(events[1][2]).toEqual({ share_source: 'readme' });
    expect(gtag.mock.calls.some(([method]) => method === 'config')).toBe(false);
    expect(appendChild).not.toHaveBeenCalled();
    expect((await beacons())[1]).toEqual({ event: 'share_return_7d' });
  });

  it('keeps first-party return and discovery counts independent of GA availability', async () => {
    const { fetcher, settings, beacons } = browser();
    fetcher.mockResolvedValue(Response.json({ gaMeasurementId: null }));
    settings.set('wp-share-visit:v1', 'release|' + (Date.now() - 86_400_000));
    const { trackEvent, trackPageView } = await import('./analytics');
    await trackPageView('/');
    await trackPageView('/guides');
    trackEvent('discovery_click', { placement: 'home_search', destination: 'updates', title: 'private' });
    expect(await beacons()).toEqual([
      { event: 'share_return_7d' }, { event: 'discovery_click', placement: 'home_search', destination: 'updates' }
    ]);
    expect(window.dataLayer).toBeUndefined();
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

describe('search funnel', () => {
  it.each(['catalog', 'queue', 'global'] as const)('records the result and selection once per %s search', async source => {
    const { events, beacons, calls } = browser();
    const { createSearchTracker, trackPageView } = await import('./analytics');
    await trackPageView('/packages?q=private');
    const search = createSearchTracker(source);
    search.restore('linked');
    search.result('linked', 8);
    search.select('linked', 'pkg');
    search.input('p');
    search.result('p', 2);
    search.input('private');
    search.result('prior', 6);
    search.result('private', 0, true);
    expect(await beacons()).toEqual([]);
    search.result('private', 4);
    search.input(' PRIVATE ');
    search.result('PRIVATE', 10);
    search.restore('private');
    search.result('private', 10);
    search.select('prior', 'pkg');
    search.select('private', 'pr');
    search.select('private', 'pr');
    expect(events('search_query')).toEqual([{ ui_source: source, result_count: 4, query_length: 7 }]);
    expect(events('select_search_result')).toEqual([{ ui_source: source, target_kind: 'pr' }]);
    expect(await beacons()).toEqual([{ event: 'search_query', source }, { event: 'select_search_result', source }]);
    expect(JSON.stringify(calls())).not.toMatch(/linked|prior|private/i);
  });

  it('remaps reserved GA4 campaign keys (source/medium/campaign) and drops term/content so custom events never overwrite session attribution', async () => {
    const { events } = browser();
    window.__WP_GA_ID__ = measurementId;
    const { trackPageView, trackEvent } = await import('./analytics');
    await trackPageView('/pack');
    trackEvent('load_preset_pack', {
      preset_key: 'ai-local',
      count: 7,
      source: 'home',
      medium: 'shelf',
      campaign: 'featured',
      term: 'secret-term',
      content: 'secret-content'
    });
    expect(events('load_preset_pack')).toEqual([
      {
        preset_key: 'ai-local',
        count: 7,
        ui_source: 'home',
        ui_medium: 'shelf',
        ui_campaign: 'featured'
      }
    ]);
  });

  it('counts confirmed misses separately and ignores stale results after clearing or navigating', async () => {
    const { events, beacons } = browser();
    const { createSearchTracker, trackPageView } = await import('./analytics');
    await trackPageView('/queue');
    const search = createSearchTracker('queue');
    search.input('missing');
    search.result('missing', 0);
    search.result('missing', 0);
    search.select('missing', 'pr');
    search.input('');
    search.result('missing', 2);
    search.input('new');
    search.restore('other');
    search.result('new', 3);
    search.input('missing');
    search.result('missing', 1);
    expect(await beacons()).toEqual([
      { event: 'search_zero_result', source: 'queue' },
      { event: 'search_query', source: 'queue' }
    ]);
    expect(events('select_search_result')).toEqual([]);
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
