import { catalogTitle } from '../shared/catalog';
import { BookmarkCheck } from 'lucide-react';
import { PackageLibrary } from './components/PackageLibrary';
import { normalizeIds, PACK_LIMIT } from '../shared/packIds';
import { Analytics } from '@vercel/analytics/react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OverviewResponse } from '../shared/types';
import { BrandLockup } from './components/BrandLogo';
import { CommandPalette } from './components/CommandPalette';
import { SpaLink } from './components/SpaLink';
import {
  detectBrowserDefaultLocale,
  formatRelativeAgo,
  type Locale
} from './i18n';
import {
  analyticsDisabled, analyticsEnabled, endInternalVisit, isInternalVisit, toggleAnalytics, trackEvent, trackPageView
} from './lib/analytics';
import { sanitizeAnalyticsLocation } from '../shared/analyticsPrivacy';
import { buildHref, getRoutePattern, useRouter, withLocaleParam } from './lib/router';
import GuidesView from './views/GuidesView';
import { HomeView } from './views/HomeView';
import UpdatesView from './views/UpdatesView';
import { useWatchedPrs } from './lib/useWatchedPrs';

const PackDrawer = lazy(() => import('./components/PackDrawer').then(m => ({ default: m.PackDrawer })));
const AuthorProfileView = lazy(() => import('./views/AuthorProfileView').then(m => ({ default: m.AuthorProfileView })));
const PackageDetailView = lazy(() => import('./views/PackageDetailView').then(m => ({ default: m.PackageDetailView })));
const PackagesCatalogView = lazy(() => import('./views/PackagesCatalogView').then(m => ({ default: m.PackagesCatalogView })));
const PackPageView = lazy(() => import('./views/PackPageView').then(m => ({ default: m.PackPageView })));
const PrDetailView = lazy(() => import('./views/PrDetailView').then(m => ({ default: m.PrDetailView })));
const QueueRadarView = lazy(() => import('./views/QueueRadarView').then(m => ({ default: m.QueueRadarView })));

const PACK_STORAGE_KEY = 'wp-pack:v2';

function readInitialDark(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

function readStoredPack(key = PACK_STORAGE_KEY): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeIds(parsed.filter((x) => typeof x === 'string')).ids : [];
  } catch {
    return [];
  }
}

export function App() {
  const { route, navigate } = useRouter();
  const [dark, setDark] = useState<boolean>(readInitialDark);
  const [locale, setLocale] = useState<Locale>(detectBrowserDefaultLocale);

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [selectedPack, setSelectedPack] = useState<string[]>(readStoredPack);
  const [previousPack, setPreviousPack] = useState<string[] | null>(() => {
    try {
      return localStorage.getItem(PACK_STORAGE_KEY + ':undo') === null ? null : readStoredPack(PACK_STORAGE_KEY + ':undo');
    } catch { return null; }
  });
  const [trackingRefresh, setTrackingRefresh] = useState(0);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteInitialQuery, setPaletteInitialQuery] = useState('');
  const [packDrawerOpen, setPackDrawerOpen] = useState(false);

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2000);
  }, []);

  const toggleTheme = useCallback(() => {
    setDark((prev) => {
      const next = !prev;
      document.documentElement.classList.toggle('dark', next);
      try {
        localStorage.setItem('wp-theme', next ? 'dark' : 'light');
      } catch {
        // Ignore storage error
      }
      return next;
    });
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale((prev) => {
      const next: Locale = prev === 'zh' ? 'en' : 'zh';
      try {
        localStorage.setItem('wp-lang', next);
      } catch {
        // Ignore storage error
      }
      document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en';
      const synced = withLocaleParam(
        `${window.location.pathname}${window.location.search}`,
        next
      );
      if (synced !== `${window.location.pathname}${window.location.search}`) {
        window.history.replaceState(null, '', synced);
      }
      trackEvent('switch_locale', { locale: next });
      return next;
    });
  }, []);

  // Keep URL ?lang=en synchronized with active locale & browser Back/Forward
  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    const current = `${window.location.pathname}${window.location.search}`;
    const synced = withLocaleParam(current, locale);
    if (synced !== current) {
      window.history.replaceState(null, '', synced);
    }
  }, [locale]);

  useEffect(() => {
    const onPopLocale = () => {
      const qLang = new URLSearchParams(window.location.search).get('lang')?.toLowerCase();
      const next: Locale = qLang === 'en' ? 'en' : 'zh';
      setLocale(next);
    };
    window.addEventListener('popstate', onPopLocale);
    return () => window.removeEventListener('popstate', onPopLocale);
  }, []);

  const watches = useWatchedPrs(locale, showToast);
  const [syncFailed, setSyncFailed] = useState(false);
  const [staleRetriedStamp, setStaleRetriedStamp] = useState<string | null>(null);
  const lastFetch = useRef(0);
  const fetching = useRef(false);
  const fetchOverview = useCallback(
    async (isManual = false, silentStaleStamp?: string) => {
      if (fetching.current || document.visibilityState === 'hidden') return;
      fetching.current = true;
      if (lastFetch.current) setTrackingRefresh(n => n + 1);
      lastFetch.current = Date.now();
      if (isManual) setRefreshing(true);
      try {
        const res = await fetch(isManual ? '/api/v2/overview?refresh=1' : '/api/v2/overview', {
          signal: AbortSignal.timeout(12000)
        });
        if (!res.ok) throw new Error('Overview failed');
        const json = (await res.json()) as OverviewResponse;
        setOverview(json);
        setSyncFailed(false);
        if (json.status !== 'stale') {
          setStaleRetriedStamp(null);
        } else if (silentStaleStamp) {
          setStaleRetriedStamp(silentStaleStamp);
        }
      } catch {
        setSyncFailed(true);
      } finally {
        fetching.current = false;
        setOverviewLoading(false);
        if (isManual) setRefreshing(false);
      }
    },
    []
  );

  // Catalog and pack views load their own data. Don't start a second request
  // (and a recurring queue poll) on every filtered catalog or shared-pack URL.
  const needsOverview = route.name !== 'packages' && route.name !== 'pack';
  useEffect(() => {
    if (!needsOverview) return;
    let timer: number;
    const poll = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      // A short visit to the catalog should not reset the polling clock.
      const remaining = lastFetch.current + 90_000 - Date.now();
      if (remaining <= 0) void fetchOverview(false);
      timer = window.setTimeout(poll, remaining > 0 ? remaining : 90_000);
    };
    poll();
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [fetchOverview, needsOverview]);

  // A stale response may have started an asynchronous refresh. Retry once for this
  // timestamp instead of waiting for the next regular poll or repeatedly hitting GitHub.
  useEffect(() => {
    if (!needsOverview || overview?.status !== 'stale') return;
    const stamp = overview.syncedAt;
    const retry = window.setTimeout(() => void fetchOverview(false, stamp), 12_000);
    return () => window.clearTimeout(retry);
  }, [overview?.status, overview?.syncedAt, fetchOverview, needsOverview]);

  // Global ⌘K / Ctrl+K listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteInitialQuery('');
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Update document.title for top-level static routes
  useEffect(() => {
    if (route.name === 'home') {
      document.title =
        locale === 'zh'
          ? 'WinGet Pulse — 选对 Windows 软件，跟踪版本收录'
          : 'WinGet Pulse — Find Windows apps and track WinGet releases';
    } else if (route.name === 'following') {
      document.title = locale === 'zh' ? '我的跟踪 — WinGet Pulse' : 'Following — WinGet Pulse';
    } else if (route.name === 'queue') {
      document.title =
        locale === 'zh' ? '队列雷达 — WinGet Pulse' : 'Queue Radar — WinGet Pulse';
    } else if (route.name === 'packages') {
      document.title = catalogTitle(route.category, route.page, locale);
    } else if (route.name === 'updates') {
      document.title = locale === 'zh' ? '近期更新 — WinGet Pulse' : 'Recent updates — WinGet Pulse';
    } else if (route.name === 'guides' && !route.slug) {
      document.title = locale === 'zh' ? '选包指南 — WinGet Pulse' : 'Package guides — WinGet Pulse';
    } else if (route.name === 'pack') {
      document.title =
        locale === 'zh' ? '批量装机清单 — WinGet Pulse' : 'Install Pack — WinGet Pulse';
    }
    // Dynamic views set their titles after fetching. Never send the previous page's title.
    const path = window.location.pathname + window.location.search;
    const dynamic = ['package', 'pr', 'author'].includes(route.name) || (route.name === 'guides' && route.slug);
    const title = dynamic ? `${sanitizeAnalyticsLocation(path).pagePath.split('?')[0]} — WinGet Pulse` : document.title;
    void trackPageView(path, title);
  }, [route, locale]);

  const selectedPackSet = useMemo(() => new Set(selectedPack), [selectedPack]);
  const analyticsRoute = useMemo(() => getRoutePattern(route), [route]);

  const handleReplacePack = (ids: string[]): boolean => {
    const next = normalizeIds(ids);
    if (next.rejected || next.ids.length > PACK_LIMIT) {
      showToast(locale === 'zh' ? '请检查包 ID，每批最多 100 项' : 'Check IDs and keep each batch within 100 apps');
      return false;
    }
    if (JSON.stringify(selectedPack) === JSON.stringify(next.ids)) return true;
    try {
      localStorage.setItem(PACK_STORAGE_KEY + ':undo', JSON.stringify(selectedPack));
      localStorage.setItem(PACK_STORAGE_KEY, JSON.stringify(next.ids));
    } catch {
      showToast(locale === 'zh' ? '无法保存，请检查浏览器存储权限或先导出清单' : 'Storage unavailable. Export your draft before leaving.');
      return false;
    }
    setPreviousPack(selectedPack);
    setSelectedPack(next.ids);
    return true;
  };

  const handleRemoveFromPack = (id: string) => handleReplacePack(selectedPack.filter(x => x !== id));
  const handleTogglePack = (id: string) => {
    const removing = selectedPack.includes(id);
    if (removing ? handleRemoveFromPack(id) : handleReplacePack([...selectedPack, id])) {
      trackEvent(removing ? 'remove_from_pack' : 'add_to_pack', { package_id: id });
    }
  };

  const openPalette = useCallback((initial = '') => {
    setPaletteInitialQuery(initial);
    setPaletteOpen(true);
  }, []);

  const navItems: Array<{
    key: 'home' | 'packages' | 'queue' | 'pack' | 'following';
    label: string;
    active: boolean;
    to: Parameters<typeof navigate>[0];
  }> = [
    {
      key: 'home',
      label: locale === 'zh' ? '首页' : 'Home',
      active: route.name === 'home',
      to: { name: 'home' }
    },
    {
      key: 'packages',
      label: locale === 'zh' ? '软件库' : 'Software',
      active: route.name === 'packages' || route.name === 'package',
      to: { name: 'packages' }
    },
    {
      key: 'queue',
      label: locale === 'zh' ? '队列雷达' : 'Queue Radar',
      active: route.name === 'queue' || route.name === 'pr' || route.name === 'author',
      to: { name: 'queue' }
    },
    {
      key: 'pack',
      label: locale === 'zh' ? '装机清单' : 'Setup Pack',
      active: route.name === 'pack',
      to: { name: 'pack', ids: [] }
    },
    {
      key: 'following',
      label: locale === 'zh' ? '我的跟踪' : 'Following',
      active: route.name === 'following',
      to: { name: 'following' }
    }
  ];

  return (
    <div className="min-h-screen flex flex-col text-[14px] antialiased pb-20 md:pb-0">
      {/* ============ STICKY HEADER ============ */}
      <header
        className="sticky top-0 z-30 backdrop-blur-md"
        style={{
          background: 'color-mix(in srgb, var(--s0) 86%, transparent)',
          borderBottom: '1px solid var(--line)'
        }}
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-5 h-14 flex items-center gap-2.5 sm:gap-4">
          <SpaLink
            to={{ name: 'home' }}
            locale={locale}
            onNavigate={navigate}
            className="shrink-0 cursor-pointer"
          >
            <BrandLockup dark={dark} />
          </SpaLink>

          <nav className="hidden md:flex shrink-0 items-center gap-0.5 xl:ml-3 text-[13px]">
            {navItems.map((item) => (
              <SpaLink
                key={item.key}
                to={item.to}
                locale={locale}
                onNavigate={navigate}
                className="px-2 xl:px-3 py-1.5 rounded-lg cursor-pointer transition-colors"
                style={{
                  background: item.active ? 'var(--s1)' : 'transparent',
                  color: item.active ? 'var(--ink)' : 'var(--muted)',
                  fontWeight: item.active ? 600 : 500
                }}
              >
                {item.label}
              </SpaLink>
            ))}
          </nav>

          <div className="flex-1" />

          {/* Search Button (Desktop pill + Mobile icon) */}
          <button
            type="button"
            onClick={() => openPalette('')}
            className="hidden lg:flex shrink-0 items-center gap-2 h-8 pl-3 pr-1.5 rounded-lg text-[12px] cursor-pointer"
            style={{
              background: 'var(--s1)',
              color: 'var(--muted)',
              border: '1px solid var(--line)'
            }}
          >
            <span>{locale === 'zh' ? '搜索…' : 'Search…'}</span>
            <kbd
              className="mono px-1.5 py-0.5 rounded text-[11px]"
              style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
            >
              ⌘K
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => openPalette('')}
            aria-label="Search"
            className="lg:hidden shrink-0 w-8 h-8 rounded-lg grid place-items-center text-[15px] cursor-pointer"
            style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}
          >
            ⌕
          </button>

          {/* Freshness Indicator (Click to refresh) */}
          {needsOverview && <button
            type="button"
            onClick={() => {
              fetchOverview(true);
              showToast(locale === 'zh' ? '正在刷新实时队列数据…' : 'Refreshing live telemetry…');
            }}
            title={locale === 'zh' ? '点击立即刷新数据' : 'Click to refresh'}
            className="hidden xl:inline-flex items-center gap-1.5 text-[12px] cursor-pointer hover:opacity-80"
            style={{ color: 'var(--muted)' }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full live"
              style={{ background: syncFailed || overview?.status !== 'fresh' ? 'var(--warn)' : 'var(--ok)' }}
            />
            <span>
              {refreshing
                ? locale === 'zh'
                  ? '刷新中…'
                  : 'Syncing…'
                : overview
                  ? locale === 'zh'
                    ? `${formatRelativeAgo(overview.syncedAt, locale)}更新`
                    : `Synced ${formatRelativeAgo(overview.syncedAt, locale)}`
                  : locale === 'zh'
                    ? '刷新队列'
                    : 'Refresh'}
            </span>
          </button>}

          {/* Locale Toggle */}
          <button
            type="button"
            onClick={toggleLocale}
            aria-label="Switch language"
            className="h-8 px-2 rounded-lg text-[12px] font-semibold mono cursor-pointer"
            style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}
          >
            {locale === 'zh' ? 'EN' : '中'}
          </button>

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle theme"
            className="w-8 h-8 rounded-lg grid place-items-center cursor-pointer"
            style={{ border: '1px solid var(--line)' }}
          >
            <span>{dark ? '☀' : '☾'}</span>
          </button>

          {/* Install Pack Drawer Button */}
          <button
            type="button"
            onClick={() => setPackDrawerOpen(true)}
            className="hidden lg:inline-flex items-center h-8 px-3 rounded-lg text-[12px] font-semibold text-white cursor-pointer"
            style={{ background: 'var(--brand)' }}
          >
            <span>{locale === 'zh' ? '装机单' : 'Pack'}</span>
            {selectedPack.length > 0 ? (
              <span
                className="ml-1.5 mono px-1.5 rounded-full text-[11px]"
                style={{ background: 'rgba(255, 255, 255, 0.24)' }}
              >
                {selectedPack.length}
              </span>
            ) : null}
          </button>
        </div>
      </header>

      {/* ============ ROUTE CONTENT ============ */}
      <main className="flex-1">
        {needsOverview && (syncFailed ||
          overview?.status === 'partial' ||
          (overview?.status === 'stale' &&
            (staleRetriedStamp === overview.syncedAt ||
              Date.now() - (Date.parse(overview.syncedAt) || 0) >= 15 * 60_000))) && (
          <div role="status" className="tint-warn text-center text-[13px] py-2 px-4">
            {locale === 'zh' ? (overview ? '部分队列数据可能延迟' : '队列暂不可用，仍可搜索软件')
              : (overview ? 'Some queue data may be delayed' : 'Queue unavailable. Catalog search still works.')}
            {overview && ` · ${formatRelativeAgo(overview.syncedAt, locale)}`}
            <button className="ml-3 underline cursor-pointer" onClick={() => fetchOverview(true)}>{locale === 'zh' ? '重试' : 'Retry'}</button>
          </div>
        )}
        <Suspense fallback={<div role="status" className="skeleton max-w-5xl mx-auto h-44 mt-10 rounded-3xl" />}>
        {route.name === 'updates' ? (
          <UpdatesView locale={locale} onNavigate={navigate} refreshKey={trackingRefresh} />
        ) : route.name === 'guides' ? (
          <GuidesView key={route.slug} slug={route.slug} locale={locale} onNavigate={navigate} />
        ) : route.name === 'following' ? (
          <section className="py-6 sm:py-10">
            <div className="flex flex-wrap gap-3 items-center justify-between max-w-6xl mx-auto px-4 sm:px-5 mb-5">
              <h1 className="text-2xl font-bold">{locale === 'zh' ? '我的跟踪' : 'Following'}</h1>
              <button className="tint-brand px-4 py-2 cursor-pointer rounded-xl font-semibold"
                onClick={() => openPalette('')}>{locale === 'zh' ? '搜索软件或 PR' : 'Find apps or PRs'}</button>
            </div>
            <PackageLibrary dedicated watches={watches} refreshKey={trackingRefresh} locale={locale}
              onNavigate={navigate} catalogUpdatedAt={overview?.cdnMeta.lastModified} />
          </section>
        ) : route.name === 'home' ? (
          <HomeView
            overview={overview}
            loading={overviewLoading}
            locale={locale}
            watches={watches}
            trackingRefresh={trackingRefresh}
            packCount={selectedPack.length}
            onOpenPalette={openPalette}
            onNavigate={navigate}
            onSelectPresetPack={(ids, presetKey) => {
              navigate({ name: 'pack', ids, preset: presetKey });
            }}
            onToast={showToast}
          />
        ) : route.name === 'package' ? (
          <PackageDetailView
            key={buildHref(route)}
            packageId={route.id}
            watchedPrs={watches.entries}
            onToggleWatch={watches.toggle}
            target={route.target}
            pr={route.pr}
            locale={locale}
            selectedPackSet={selectedPackSet}
            onTogglePack={handleTogglePack}
            onNavigate={navigate}
            onToast={showToast}
          />
        ) : route.name === 'pr' ? (
          <PrDetailView
            key={route.num}
            prNumber={route.num}
            refreshKey={trackingRefresh}
            locale={locale}
            isWatched={watches.entries.some((w) => w.prNumber === route.num)}
            onToggleWatch={diag => watches.toggle(diag.pr)}
            onSyncWatchedPr={watches.sync}
            onNavigate={navigate}
            onToast={showToast}
          />
        ) : route.name === 'queue' ? (
          <QueueRadarView
            overview={overview}
            loading={overviewLoading}
            initialFilter={route.filter}
            initialSort={route.sort}
            initialQuery={route.q}
            initialPage={route.page}
            locale={locale}
            onNavigate={navigate}
          />
        ) : route.name === 'packages' ? (
          <PackagesCatalogView
            initialQuery={route.q}
            initialCategory={route.category}
            initialMode={route.mode}
            initialPublisher={route.publisher}
            initialCommand={route.command}
            initialPage={route.page}
            totalCatalogCount={overview?.cdnMeta.totalPackages}
            locale={locale}
            selectedPackSet={selectedPackSet}
            onTogglePack={handleTogglePack}
            onNavigate={navigate}
            onToast={showToast}
          />
        ) : route.name === 'author' ? (
          <AuthorProfileView
            key={route.handle}
            handle={route.handle}
            locale={locale}
            onNavigate={navigate}
            onToast={showToast}
          />
        ) : (
          <PackPageView
            urlIds={route.ids}
            urlTitle={route.title}
            urlMode={route.mode}
            urlPreset={route.preset}
            selectedPack={selectedPack}
            locale={locale}
            onReplacePack={handleReplacePack}
            previousPack={previousPack}
            rejected={route.rejected}
            onNavigate={navigate}
            onOpenPalette={() => openPalette('')}
            onToast={showToast}
          />
        )}
        </Suspense>
      </main>

      {/* ============ FOOTER ============ */}
      <footer
        className="max-w-6xl w-full mx-auto px-4 sm:px-5 py-8 flex flex-wrap items-center justify-between gap-3 text-[12px]"
        style={{ color: 'var(--muted)', borderTop: '1px solid var(--line)' }}
      >
        <span>
          <b style={{ color: 'var(--ink)' }}>WinGet</b> Pulse ·{' '}
          {locale === 'zh'
            ? '实时追踪 Windows Package Manager 软件库与审核队列'
            : 'Real-time Windows Package Manager Catalog & PR Pipeline'}
        </span>
        <div className="flex flex-wrap items-center gap-4">
          <SpaLink to={{ name: 'updates' }} locale={locale} onNavigate={navigate} className="hover:underline">
            {locale === 'zh' ? '近期更新' : 'Updates'}
          </SpaLink>
          <SpaLink to={{ name: 'guides' }} locale={locale} onNavigate={navigate} className="hover:underline">
            {locale === 'zh' ? '选包指南' : 'Guides'}
          </SpaLink>
          {window.location.hostname === 'winget.zktww.cn' && (isInternalVisit()
            ? <button type="button" className="cursor-pointer font-medium text-[var(--brand)] hover:underline"
                onClick={endInternalVisit}>
                {locale === 'zh' ? '内部访问，统计已暂停 · 退出' : 'Internal visit · Analytics paused · Exit'}
              </button>
            : <button type="button" onClick={toggleAnalytics} className="cursor-pointer hover:underline">{analyticsDisabled()
              ? (locale === 'zh' ? '允许本机访问统计' : 'Enable analytics on this device')
              : (locale === 'zh' ? '关闭本机访问统计' : 'Disable analytics on this device')}</button>)}
          <a
            href="https://github.com/zktww/winget-pulse"
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            GitHub ↗
          </a>
          <a
            href="https://github.com/microsoft/winget-pkgs/pulls"
            target="_blank"
            rel="noreferrer"
            className="hover:underline"
          >
            winget-pkgs ↗
          </a>
        </div>
      </footer>

      {/* ============ MOBILE H5 BOTTOM TAB BAR ============ */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 backdrop-blur-md pb-safe"
        style={{
          background: 'color-mix(in srgb, var(--s0) 92%, transparent)',
          borderTop: '1px solid var(--line)'
        }}
      >
        <div className="grid grid-cols-5 h-14 text-[11px]">
          <SpaLink
            to={{ name: 'home' }}
            locale={locale}
            onNavigate={navigate}
            className="flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            style={{
              color: route.name === 'home' ? 'var(--brand)' : 'var(--muted)',
              fontWeight: route.name === 'home' ? 600 : 500
            }}
          >
            <span className="text-[15px] leading-none">⌂</span>
            <span>{locale === 'zh' ? '首页' : 'Home'}</span>
          </SpaLink>

          <SpaLink
            to={{ name: 'packages' }}
            locale={locale}
            onNavigate={navigate}
            className="flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            style={{
              color:
                route.name === 'packages' || route.name === 'package'
                  ? 'var(--brand)'
                  : 'var(--muted)',
              fontWeight:
                route.name === 'packages' || route.name === 'package' ? 600 : 500
            }}
          >
            <span className="text-[15px] leading-none">⊞</span>
            <span>{locale === 'zh' ? '软件库' : 'Apps'}</span>
          </SpaLink>

          <SpaLink
            to={{ name: 'queue' }}
            locale={locale}
            onNavigate={navigate}
            className="flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            style={{
              color:
                route.name === 'queue' || route.name === 'pr' || route.name === 'author'
                  ? 'var(--brand)'
                  : 'var(--muted)',
              fontWeight:
                route.name === 'queue' || route.name === 'pr' || route.name === 'author'
                  ? 600
                  : 500
            }}
          >
            <span className="text-[15px] leading-none">∿</span>
            <span>{locale === 'zh' ? '队列雷达' : 'Queue'}</span>
          </SpaLink>

          <SpaLink to={{name:'pack', ids:[]}} locale={locale} onNavigate={navigate}
            className="flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            style={{color:route.name === 'pack' ? 'var(--brand)' : 'var(--muted)'}}>
            <span className="text-[15px] leading-none">▤{selectedPack.length ? ` (${selectedPack.length})` : ''}</span>
            <span>{locale === 'zh' ? '装机单' : 'Pack'}</span>
          </SpaLink>
          <SpaLink to={{name:'following'}} locale={locale} onNavigate={navigate}
            className="flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            style={{color:route.name === 'following' ? 'var(--brand)' : 'var(--muted)'}}>
            <BookmarkCheck size={15} aria-hidden />
            <span>{locale === 'zh' ? '我的跟踪' : 'Following'}</span>
          </SpaLink>
        </div>
      </nav>

      {/* ============ COMMAND PALETTE (⌘K) ============ */}
      <CommandPalette
        selectedPackSet={selectedPackSet}
        onTogglePack={handleTogglePack}
        open={paletteOpen}
        initialQuery={paletteInitialQuery}
        locale={locale}
        dark={dark}
        onClose={() => setPaletteOpen(false)}
        onNavigate={navigate}
        onToggleTheme={toggleTheme}
        onToggleLocale={toggleLocale}
        onOpenPackDrawer={() => setPackDrawerOpen(true)}
      />

      {/* ============ INSTALL PACK DRAWER ============ */}
      {packDrawerOpen && <Suspense fallback={null}><PackDrawer
        open={packDrawerOpen}
        locale={locale}
        selectedPack={selectedPack}
        onRemoveItem={handleRemoveFromPack}
        onLoadPreset={(ids) => {
          setPackDrawerOpen(false);
          navigate({ name: 'pack', ids });
        }}
        onClearAll={() => handleReplacePack([])}
        onNavigate={navigate}
        onToast={showToast}
        onClose={() => setPackDrawerOpen(false)}
      /></Suspense>}

      {/* ============ TOAST ============ */}
      {toastMsg ? (
        <div
          role="status"
          className="fixed bottom-18 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl text-[13px] font-medium shadow-lg max-w-[90vw]"
          style={{ background: 'var(--ink)', color: 'var(--s0)' }}
        >
          {toastMsg}
        </div>
      ) : null}

      {analyticsEnabled() && <Analytics
        framework="vite"
        route={analyticsRoute.route}
        path={analyticsRoute.path}
        beforeSend={(event) => {
          if (!analyticsEnabled()) return null;
          const safe = sanitizeAnalyticsLocation(event.url);
          return { ...event, url: safe.pageLocation };
        }}
      />}
    </div>
  );
}

export default App;
