import { Analytics } from '@vercel/analytics/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  InflightPrItem,
  OverviewResponse,
  PrEstimatorResponse
} from '../shared/types';
import { BrandLockup } from './components/BrandLogo';
import { CommandPalette } from './components/CommandPalette';
import { PackDrawer } from './components/PackDrawer';
import { SpaLink } from './components/SpaLink';
import {
  detectBrowserDefaultLocale,
  formatRelativeAgo,
  type Locale
} from './i18n';
import { trackEvent, trackPageView } from './lib/analytics';
import { sanitizeAnalyticsLocation } from '../shared/analyticsPrivacy';
import { buildHref, getRoutePattern, useRouter, withLocaleParam } from './lib/router';
import { AuthorProfileView } from './views/AuthorProfileView';
import { HomeView, type WatchedPrEntry } from './views/HomeView';
import { PackageDetailView } from './views/PackageDetailView';
import { PackagesCatalogView } from './views/PackagesCatalogView';
import { PackPageView } from './views/PackPageView';
import { PrDetailView } from './views/PrDetailView';
import { QueueRadarView } from './views/QueueRadarView';

const PACK_STORAGE_KEY = 'wp-pack:v2';
const WATCH_STORAGE_KEY = 'wp-watched-prs:v1';

function readInitialDark(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

function readStoredPack(): string[] {
  try {
    const raw = localStorage.getItem(PACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function readWatchedPrs(): WatchedPrEntry[] {
  try {
    const raw = localStorage.getItem(WATCH_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mergeLivePrIntoWatched(entry: WatchedPrEntry, live: InflightPrItem): WatchedPrEntry {
  const preservedInitialRank = entry.initialRank ?? entry.lastRank ?? live.queueRank ?? null;
  const nextRank =
    live.stage === 'moderator' && live.queueRank === null && entry.lastRank !== null
      ? entry.lastRank
      : live.queueRank;
  const nextTotal =
    live.laneTotal > 0 ? live.laneTotal : (entry.laneTotal ?? null);
  const nextCdnSynced = Boolean(live.mergedAt && live.labels.includes('CDN-Synced'));

  const next: WatchedPrEntry = {
    prNumber: entry.prNumber,
    packageId:
      live.packageId && live.packageId !== 'Unknown.PRTitle' ? live.packageId : entry.packageId,
    targetVersion: live.targetVersion ?? entry.targetVersion,
    lastStage: live.stage,
    lastRank: nextRank,
    laneTotal: nextTotal,
    lane: live.lane,
    mergedAt: live.mergedAt ?? null,
    cdnSynced: nextCdnSynced,
    initialRank: preservedInitialRank
  };

  if (
    next.packageId === entry.packageId &&
    next.targetVersion === entry.targetVersion &&
    next.lastStage === entry.lastStage &&
    next.lastRank === entry.lastRank &&
    next.laneTotal === entry.laneTotal &&
    next.lane === entry.lane &&
    next.mergedAt === entry.mergedAt &&
    next.cdnSynced === entry.cdnSynced &&
    next.initialRank === entry.initialRank
  ) {
    return entry;
  }
  return next;
}

export function App() {
  const { route, navigate } = useRouter();
  const [dark, setDark] = useState<boolean>(readInitialDark);
  const [locale, setLocale] = useState<Locale>(detectBrowserDefaultLocale);

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [selectedPack, setSelectedPack] = useState<string[]>(readStoredPack);
  const [watchedPrs, setWatchedPrs] = useState<WatchedPrEntry[]>(readWatchedPrs);
  const watchedPrsRef = useRef<WatchedPrEntry[]>(watchedPrs);
  watchedPrsRef.current = watchedPrs;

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

  const refreshWatchedPrs = useCallback(async () => {
    const current = watchedPrsRef.current;
    if (current.length === 0) return;
    const nums = current.map((w) => w.prNumber).slice(0, 12);
    try {
      const res = await fetch(`/api/prs/batch?nums=${nums.join(',')}`);
      if (!res.ok) return;
      const json = (await res.json()) as { items?: InflightPrItem[] };
      const items = json.items ?? [];
      if (items.length === 0) return;
      const byNum = new Map<number, InflightPrItem>(items.map((i) => [i.prNumber, i]));
      setWatchedPrs((prev) => {
        let changed = false;
        const next = prev.map((entry) => {
          const live = byNum.get(entry.prNumber);
          if (!live) return entry;
          const merged = mergeLivePrIntoWatched(entry, live);
          if (merged !== entry) changed = true;
          return merged;
        });
        return changed ? next : prev;
      });
    } catch {
      // Keep last known watched PR snapshot if offline
    }
  }, []);

  const handleSyncWatchedPr = useCallback((live: InflightPrItem) => {
    setWatchedPrs((prev) => {
      let changed = false;
      const next = prev.map((entry) => {
        if (entry.prNumber !== live.prNumber) return entry;
        const merged = mergeLivePrIntoWatched(entry, live);
        if (merged !== entry) changed = true;
        return merged;
      });
      return changed ? next : prev;
    });
  }, []);

  const fetchOverview = useCallback(
    async (isManual = false) => {
      if (isManual) setRefreshing(true);
      try {
        const [res] = await Promise.all([
          fetch(isManual ? '/api/overview?refresh=1' : '/api/overview'),
          refreshWatchedPrs()
        ]);
        if (!res.ok) throw new Error('Overview failed');
        const json = (await res.json()) as OverviewResponse;
        setOverview(json);
      } catch {
        // Preserve last good snapshot if offline
      } finally {
        setOverviewLoading(false);
        if (isManual) setRefreshing(false);
      }
    },
    [refreshWatchedPrs]
  );

  useEffect(() => {
    fetchOverview(false);
    const id = window.setInterval(() => fetchOverview(false), 90_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshWatchedPrs();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [fetchOverview, refreshWatchedPrs]);

  useEffect(() => {
    try {
      localStorage.setItem(PACK_STORAGE_KEY, JSON.stringify(selectedPack));
    } catch {
      // Ignore
    }
  }, [selectedPack]);

  useEffect(() => {
    try {
      localStorage.setItem(WATCH_STORAGE_KEY, JSON.stringify(watchedPrs));
    } catch {
      // Ignore
    }
  }, [watchedPrs]);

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
          ? 'WinGet Pulse — 找 Windows 软件，看 WinGet 审核进度'
          : 'WinGet Pulse — Windows Package Catalog & Live PR Queue';
    } else if (route.name === 'queue') {
      document.title =
        locale === 'zh' ? '队列雷达 — WinGet Pulse' : 'Queue Radar — WinGet Pulse';
    } else if (route.name === 'packages') {
      document.title =
        locale === 'zh' ? '软件库 — WinGet Pulse' : 'Software Catalog — WinGet Pulse';
    } else if (route.name === 'pack') {
      document.title =
        locale === 'zh' ? '批量装机清单 — WinGet Pulse' : 'Install Pack — WinGet Pulse';
    }
    trackPageView(withLocaleParam(buildHref(route), locale), document.title);
  }, [route, locale]);

  const selectedPackSet = useMemo(() => new Set(selectedPack), [selectedPack]);
  const analyticsRoute = useMemo(() => getRoutePattern(route), [route]);

  const handleTogglePack = useCallback((id: string) => {
    setSelectedPack((prev) => {
      const removing = prev.includes(id);
      trackEvent(removing ? 'remove_from_pack' : 'add_to_pack', { package_id: id });
      return removing ? prev.filter((x) => x !== id) : [...prev, id];
    });
  }, []);

  const handleRemoveFromPack = useCallback((id: string) => {
    setSelectedPack((prev) => prev.filter((x) => x !== id));
  }, []);

  const handleReplacePack = useCallback((ids: string[]) => {
    setSelectedPack(Array.from(new Set(ids)));
  }, []);

  const handleToggleWatch = useCallback(
    (diag: PrEstimatorResponse) => {
      const pr = diag.pr;
      setWatchedPrs((prev) => {
        const exists = prev.some((w) => w.prNumber === pr.prNumber);
        if (exists) {
          showToast(
            locale === 'zh' ? `已取消关注 #${pr.prNumber}` : `Unwatched #${pr.prNumber}`
          );
          return prev.filter((w) => w.prNumber !== pr.prNumber);
        }
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
        }
        showToast(
          locale === 'zh'
            ? `已关注 #${pr.prNumber}，回访首页可一键查看最新位次`
            : `Watching #${pr.prNumber} on your home dashboard`
        );
        return [
          {
            prNumber: pr.prNumber,
            packageId: pr.packageId,
            targetVersion: pr.targetVersion,
            lastStage: pr.stage,
            lastRank: pr.queueRank,
            laneTotal: pr.laneTotal || null,
            lane: pr.lane,
            mergedAt: pr.mergedAt ?? null,
            cdnSynced: Boolean(pr.mergedAt && pr.labels.includes('CDN-Synced')),
            initialRank: pr.queueRank
          },
          ...prev
        ].slice(0, 12);
      });
    },
    [locale, showToast]
  );

  const openPalette = useCallback((initial = '') => {
    setPaletteInitialQuery(initial);
    setPaletteOpen(true);
  }, []);

  const navItems: Array<{
    key: 'home' | 'packages' | 'queue' | 'pack';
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
      to: { name: 'pack', ids: selectedPack }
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

          <nav className="hidden md:flex items-center gap-1 ml-3 text-[13px]">
            {navItems.map((item) => (
              <SpaLink
                key={item.key}
                to={item.to}
                locale={locale}
                onNavigate={navigate}
                className="px-3 py-1.5 rounded-lg cursor-pointer transition-colors"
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
            className="hidden sm:flex items-center gap-2 h-8 pl-3 pr-1.5 rounded-lg text-[12px] cursor-pointer"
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
            className="sm:hidden w-8 h-8 rounded-lg grid place-items-center text-[15px] cursor-pointer"
            style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}
          >
            ⌕
          </button>

          {/* Freshness Indicator (Click to refresh) */}
          <button
            type="button"
            onClick={() => {
              fetchOverview(true);
              showToast(locale === 'zh' ? '正在刷新实时队列数据…' : 'Refreshing live telemetry…');
            }}
            title={locale === 'zh' ? '点击立即刷新数据' : 'Click to refresh'}
            className="hidden lg:inline-flex items-center gap-1.5 text-[12px] cursor-pointer hover:opacity-80"
            style={{ color: 'var(--muted)' }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full live"
              style={{ background: 'var(--ok)' }}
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
                    ? '实时同步'
                    : 'Live'}
            </span>
          </button>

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
            className="hidden sm:inline-flex items-center h-8 px-3 rounded-lg text-[12px] font-semibold text-white cursor-pointer"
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
        {route.name === 'home' ? (
          <HomeView
            overview={overview}
            loading={overviewLoading}
            locale={locale}
            watchedPrs={watchedPrs}
            onOpenPalette={openPalette}
            onNavigate={navigate}
            onSelectPresetPack={(ids, presetKey) => {
              handleReplacePack(ids);
              navigate({ name: 'pack', ids, preset: presetKey });
            }}
            onToast={showToast}
          />
        ) : route.name === 'package' ? (
          <PackageDetailView
            packageId={route.id}
            locale={locale}
            selectedPackSet={selectedPackSet}
            onTogglePack={handleTogglePack}
            onNavigate={navigate}
            onToast={showToast}
          />
        ) : route.name === 'pr' ? (
          <PrDetailView
            prNumber={route.num}
            locale={locale}
            isWatched={watchedPrs.some((w) => w.prNumber === route.num)}
            onToggleWatch={handleToggleWatch}
            onSyncWatchedPr={handleSyncWatchedPr}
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
            onRemoveFromPack={handleRemoveFromPack}
            onNavigate={navigate}
            onOpenPalette={() => openPalette('')}
            onToast={showToast}
          />
        )}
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
        <div className="flex items-center gap-4 mono">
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
        <div className="grid grid-cols-4 h-14 text-[11px]">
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

          <button
            type="button"
            onClick={() => setPackDrawerOpen(true)}
            className="relative flex flex-col items-center justify-center gap-0.5 cursor-pointer"
            style={{
              color: route.name === 'pack' ? 'var(--brand)' : 'var(--muted)',
              fontWeight: route.name === 'pack' ? 600 : 500
            }}
          >
            <span className="text-[15px] leading-none">
              ▤{selectedPack.length > 0 ? ` (${selectedPack.length})` : ''}
            </span>
            <span>{locale === 'zh' ? '装机单' : 'Pack'}</span>
          </button>
        </div>
      </nav>

      {/* ============ COMMAND PALETTE (⌘K) ============ */}
      <CommandPalette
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
      <PackDrawer
        open={packDrawerOpen}
        locale={locale}
        selectedPack={selectedPack}
        onRemoveItem={handleRemoveFromPack}
        onLoadPreset={(ids) => {
          handleReplacePack(ids);
          showToast(locale === 'zh' ? '已载入装机模板' : 'Preset loaded');
        }}
        onClearAll={() => setSelectedPack([])}
        onNavigate={navigate}
        onToast={showToast}
        onClose={() => setPackDrawerOpen(false)}
      />

      {/* ============ TOAST ============ */}
      {toastMsg ? (
        <div
          role="status"
          className="fixed bottom-18 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl text-[13px] font-medium shadow-lg whitespace-nowrap"
          style={{ background: 'var(--ink)', color: 'var(--s0)' }}
        >
          {toastMsg}
        </div>
      ) : null}

      <Analytics
        framework="vite"
        route={analyticsRoute.route}
        path={analyticsRoute.path}
        beforeSend={(event) => {
          const safe = sanitizeAnalyticsLocation(event.url);
          return { ...event, url: safe.pageLocation };
        }}
      />
    </div>
  );
}

export default App;
