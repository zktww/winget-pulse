import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Check,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  Moon,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Sun,
  Terminal
} from 'lucide-react';
import type {
  OverviewResponse,
  PackageSummary,
  PrEstimatorResponse,
  UnifiedSearchResponse
} from '../shared/types';
import {
  copy as dict,
  formatDuration,
  formatRelativeAgo,
  type Locale
} from './i18n';
import { GitHubLabelChip, InflightStatusPill } from './components/StatusPill';
import { ThroughputChart } from './components/ThroughputChart';
import { PackageDetailModal } from './components/PackageDetailModal';
import { PackExportModal } from './components/PackExportModal';

type ViewTab = 'radar' | 'packages' | 'estimator';
type StageFilter = 'all' | 'validating' | 'moderator' | 'newpkg' | 'publishing' | 'blocked';

const PACK_STORAGE_KEY = 'winget_pulse_pack_v2';
const THEME_STORAGE_KEY = 'winget_pulse_theme';
const LOCALE_STORAGE_KEY = 'winget_pulse_locale';

export function App() {
  const [locale, setLocale] = useState<Locale>(() => {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    return saved === 'en' ? 'en' : 'zh';
  });

  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
  });

  const [activeTab, setActiveTab] = useState<ViewTab>('radar');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [syncingLive, setSyncingLive] = useState(false);

  // Omnibox state
  const [searchText, setSearchText] = useState('');
  const [searchResult, setSearchResult] = useState<UnifiedSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Radar table filter & pagination
  const [stageFilter, setStageFilter] = useState<StageFilter>('all');
  const [visibleQueueRows, setVisibleQueueRows] = useState(30);

  // Catalog explorer state
  const [pkgCategory, setPkgCategory] = useState<string>('all');
  const [pkgMode, setPkgMode] = useState<'all' | 'inflight' | 'unlisted'>('all');
  const [catalogItems, setCatalogItems] = useState<PackageSummary[]>([]);
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  // Estimator state
  const [estimatorInput, setEstimatorInput] = useState('');
  const [estimatorData, setEstimatorData] = useState<PrEstimatorResponse | null>(null);
  const [loadingEstimator, setLoadingEstimator] = useState(false);
  const [estimatorError, setEstimatorError] = useState<string | null>(null);

  // Modals & Pack state
  const [detailPkgId, setDetailPkgId] = useState<string | null>(null);
  const [packModalOpen, setPackModalOpen] = useState(false);
  const [selectedPack, setSelectedPack] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(PACK_STORAGE_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr.map(String));
      }
    } catch {
      // Ignore corrupt localStorage
    }
    return new Set();
  });

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const t = dict[locale];

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  }, [locale]);

  useEffect(() => {
    localStorage.setItem(PACK_STORAGE_KEY, JSON.stringify(Array.from(selectedPack)));
  }, [selectedPack]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2300);
  }, []);

  const handleCopy = useCallback(
    (text: string, customLabel?: string) => {
      navigator.clipboard?.writeText(text).catch(() => {});
      const prefix = customLabel ?? t.copiedToast;
      const preview = text.length > 40 ? `${text.slice(0, 40)}...` : text;
      showToast(`${prefix}: ${preview}`);
    },
    [showToast, t.copiedToast]
  );

  const fetchOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const res = await fetch('/api/overview');
      if (res.ok) {
        const data = (await res.json()) as OverviewResponse;
        setOverview(data);
      }
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview]);

  // Debounced Omnibox search
  useEffect(() => {
    const trimmed = searchText.trim();
    if (!trimmed) {
      setSearchResult(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}&limit=12`);
        if (res.ok && !cancelled) {
          setSearchResult((await res.json()) as UnifiedSearchResponse);
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchText]);

  // Fetch catalog packages whenever tab === 'packages' or category/mode changes
  const fetchCatalog = useCallback(
    async (offset = 0, append = false) => {
      setLoadingCatalog(true);
      try {
        const params = new URLSearchParams({
          category: pkgCategory,
          mode: pkgMode,
          limit: '24',
          offset: String(offset)
        });
        const res = await fetch(`/api/packages?${params.toString()}`);
        if (res.ok) {
          const data = (await res.json()) as { items: PackageSummary[]; total: number };
          setCatalogTotal(data.total);
          setCatalogItems((prev) => (append ? [...prev, ...data.items] : data.items));
        }
      } finally {
        setLoadingCatalog(false);
      }
    },
    [pkgCategory, pkgMode]
  );

  useEffect(() => {
    if (activeTab === 'packages') {
      fetchCatalog(0, false);
    }
  }, [activeTab, fetchCatalog]);

  // Estimator loader
  const loadPrDiagnosis = useCallback(async (prNumber: number) => {
    setEstimatorInput(String(prNumber));
    setLoadingEstimator(true);
    setEstimatorError(null);
    try {
      const res = await fetch(`/api/prs/${prNumber}`);
      if (!res.ok) {
        setEstimatorData(null);
        setEstimatorError(
          res.status === 404
            ? '未在活跃队列或近期合并记录中找到该 PR 编号'
            : `请求异常 (${res.status})`
        );
        return;
      }
      setEstimatorData((await res.json()) as PrEstimatorResponse);
    } finally {
      setLoadingEstimator(false);
    }
  }, []);

  // Auto-populate estimator with a real PR when switching to Estimator tab first time
  useEffect(() => {
    if (activeTab === 'estimator' && !estimatorData && !loadingEstimator && overview?.queueItems[0]) {
      loadPrDiagnosis(overview.queueItems[0].prNumber);
    }
  }, [activeTab, estimatorData, loadingEstimator, overview, loadPrDiagnosis]);

  // Global keyboard shortcuts (Cmd/Ctrl+K & Escape)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
      if (e.key === 'Escape') {
        if (detailPkgId) setDetailPkgId(null);
        else if (packModalOpen) setPackModalOpen(false);
        else if (searchText) setSearchText('');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [detailPkgId, packModalOpen, searchText]);

  const handleManualSync = async () => {
    setSyncingLive(true);
    try {
      const res = await fetch('/api/sync', { method: 'POST' });
      if (res.ok) {
        await fetchOverview();
        showToast(locale === 'zh' ? '已从 GitHub 同步最新队列快照' : 'Synced latest PR queue from GitHub');
      } else {
        showToast(locale === 'zh' ? '同步受限（生产环境需配置管理员密钥）' : 'Sync requires admin key');
      }
    } finally {
      setSyncingLive(false);
    }
  };

  const togglePack = useCallback((pkgId: string) => {
    setSelectedPack((prev) => {
      const next = new Set(prev);
      if (next.has(pkgId)) next.delete(pkgId);
      else next.add(pkgId);
      return next;
    });
  }, []);

  const jumpToDiagnose = useCallback(
    (prNum: number) => {
      setSearchText('');
      setActiveTab('estimator');
      loadPrDiagnosis(prNum);
    },
    [loadPrDiagnosis]
  );

  // Dynamic spotlight scenarios derived from real loaded queue
  const spotlightSamples = useMemo(() => {
    const list = overview?.queueItems ?? [];
    const fastUpdate = list.find((i) => i.stage === 'moderator' && i.lane === 'update' && i.publishedVersion);
    const newPkg = list.find((i) => i.lane === 'newpkg');
    const publishing = list.find((i) => i.stage === 'publishing');
    const blocked = list.find((i) => i.stage === 'blocked');
    return { fastUpdate, newPkg, publishing, blocked };
  }, [overview]);

  const filteredQueueItems = useMemo(() => {
    const items = overview?.queueItems ?? [];
    return items.filter((item) => {
      if (stageFilter === 'all') return true;
      if (stageFilter === 'newpkg') return item.lane === 'newpkg';
      return item.stage === stageFilter;
    });
  }, [overview, stageFilter]);

  const funnel = overview?.funnel;
  const velocity = overview?.velocity;
  const totalSegmented = Math.max(
    1,
    (funnel?.validating ?? 0) +
      (funnel?.moderator ?? 0) +
      (funnel?.publishing ?? 0) +
      (funnel?.blocked ?? 0)
  );

  return (
    <div className="min-h-screen pb-28">
      {/* Top Sticky App Shell */}
      <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)]/92 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-2.5">
          {/* Brand */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center shrink-0 shadow-xs">
              <Box className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 truncate">
              <span className="font-semibold tracking-tight text-sm sm:text-base">
                WinGet Pulse
              </span>
              <span className="hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-xs tint-success">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--success)] live-dot" />
                <span>{t.brandSub}</span>
              </span>
            </div>
          </div>

          {/* Primary Navigation */}
          <nav className="flex items-center gap-1 p-1 rounded-lg bg-[var(--card)] border border-[var(--border)] overflow-x-auto whitespace-nowrap">
            {(
              [
                ['radar', t.tabRadar],
                ['packages', t.tabPackages],
                ['estimator', t.tabEstimator]
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => {
                  setSearchText('');
                  setActiveTab(key);
                }}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === key
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Utility Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={handleManualSync}
              disabled={syncingLive}
              title={overview ? `Last sync: ${formatRelativeAgo(overview.syncedAt, locale)}` : ''}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] text-xs text-[var(--muted)] hover:text-[var(--fg)] transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingLive ? 'animate-spin' : ''}`} />
              <span className="hidden lg:inline">{syncingLive ? t.syncing : t.syncBtn}</span>
            </button>

            <button
              onClick={() => setLocale((l) => (l === 'zh' ? 'en' : 'zh'))}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] text-xs font-medium cursor-pointer"
              title="Switch Language"
            >
              <Globe className="w-3.5 h-3.5 text-[var(--muted)]" />
              <span>{locale === 'zh' ? 'EN' : '中'}</span>
            </button>

            <button
              onClick={() => setDark((d) => !d)}
              className="p-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
              title="Toggle Theme"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              onClick={() => {
                if (selectedPack.size === 0) {
                  setActiveTab('packages');
                  showToast(locale === 'zh' ? '请先在软件库勾选软件' : 'Select packages first');
                } else {
                  setPackModalOpen(true);
                }
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] text-xs font-medium cursor-pointer"
            >
              <ShoppingBag className="w-3.5 h-3.5 text-[var(--primary)]" />
              <span className="hidden sm:inline">{t.packBtn}</span>
              <span className="px-1.5 py-0.5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-mono text-xs leading-none">
                {selectedPack.size}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Hero Omnibox Section */}
      <section className="border-b border-[var(--border)] bg-[var(--subtle)]/55">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h1 className="text-base sm:text-lg font-semibold tracking-tight">{t.heroTitle}</h1>
              <p className="text-xs text-[var(--muted)] mt-0.5">{t.heroSub}</p>
            </div>
            <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--card)]">
                <span>{t.indexedCount}</span>
                <strong className="font-mono text-[var(--fg)] ml-0.5">
                  {overview ? overview.cdnMeta.totalPackages.toLocaleString() : '—'}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--card)]">
                <span>{t.openPrCount}</span>
                <strong className="font-mono text-[var(--primary)] ml-0.5">
                  {overview ? overview.funnel.totalOpen.toLocaleString() : '—'}
                </strong>
              </span>
            </div>
          </div>

          {/* Search Input */}
          <div className="relative">
            <div className="absolute inset-y-0 left-3.5 flex items-center pointer-events-none text-[var(--muted)]">
              {searching ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--primary)]" />
              ) : (
                <Search className="w-4 h-4" />
              )}
            </div>
            <input
              ref={searchInputRef}
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={t.omniboxPlaceholder}
              className="w-full pl-10 pr-24 py-2.5 rounded-xl bg-[var(--card)] border border-[var(--border-strong)] text-sm text-[var(--fg)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--primary)] transition-colors"
            />
            <div className="absolute inset-y-0 right-2.5 flex items-center gap-1.5">
              {searchText && (
                <button
                  onClick={() => setSearchText('')}
                  className="px-2 py-1 rounded text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                >
                  {t.clear}
                </button>
              )}
              <kbd className="hidden sm:inline-block px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--subtle)] font-mono text-xs text-[var(--muted)]">
                ⌘K
              </kbd>
            </div>
          </div>

          {/* Dynamic Quick-Jump Scenario Chips */}
          <div className="flex items-center gap-2 overflow-x-auto whitespace-nowrap pb-0.5 text-xs">
            <span className="text-[var(--muted)] shrink-0">{t.tryScenarios}</span>
            <button
              onClick={() => setSearchText('Obsidian.Obsidian')}
              className="px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] cursor-pointer"
            >
              📦 Obsidian
            </button>
            {spotlightSamples.fastUpdate && (
              <button
                onClick={() => setDetailPkgId(spotlightSamples.fastUpdate!.packageId)}
                className="px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] cursor-pointer"
              >
                ⚡ {spotlightSamples.fastUpdate.packageName ?? spotlightSamples.fastUpdate.packageId}{' '}
                <span className="text-[var(--muted)]">
                  (#{spotlightSamples.fastUpdate.queueRank} {locale === 'zh' ? '排队中' : 'queued'})
                </span>
              </button>
            )}
            {spotlightSamples.newPkg && (
              <button
                onClick={() => jumpToDiagnose(spotlightSamples.newPkg!.prNumber)}
                className="px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] cursor-pointer"
              >
                🌱 #{spotlightSamples.newPkg.prNumber}{' '}
                <span className="text-[var(--muted)]">(New-Package)</span>
              </button>
            )}
            {spotlightSamples.blocked && (
              <button
                onClick={() => jumpToDiagnose(spotlightSamples.blocked!.prNumber)}
                className="px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] cursor-pointer"
              >
                ⚠️ #{spotlightSamples.blocked.prNumber}{' '}
                <span className="text-[var(--muted)]">
                  ({locale === 'zh' ? '异常阻塞诊断' : 'Blocked PR'})
                </span>
              </button>
            )}
          </div>

          {/* Unified Search Results Panel */}
          {searchResult && searchText.trim() && (
            <div className="rounded-xl bg-[var(--card)] border border-[var(--border-strong)] p-3.5 sm:p-4 space-y-3 shadow-lg">
              <div className="flex items-center justify-between border-b border-[var(--border)] pb-2 text-xs">
                <span className="font-medium text-[var(--muted)]">
                  {locale === 'zh'
                    ? `匹配到 ${searchResult.packages.length} 个软件 · ${searchResult.prs.length} 条在途 PR`
                    : `Found ${searchResult.packages.length} packages · ${searchResult.prs.length} active PRs`}
                </span>
                <button
                  onClick={() => setSearchText('')}
                  className="text-[var(--primary)] hover:underline cursor-pointer"
                >
                  {t.closeSearch}
                </button>
              </div>

              {searchResult.packages.length === 0 && searchResult.prs.length === 0 ? (
                <div className="py-6 text-center text-xs text-[var(--muted)]">
                  {locale === 'zh'
                    ? '未在 source2.msix 索引库或活跃 PR 队列中找到匹配结果。'
                    : 'No matching package or open PR found.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {searchResult.packages.map((p) => (
                    <div
                      key={p.id}
                      onClick={() => setDetailPkgId(p.id)}
                      className="cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--subtle)]/65 hover:border-[var(--primary)] p-3 flex flex-col justify-between gap-2 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-sm truncate">{p.name}</span>
                            {p.latestVersion ? (
                              <span className="px-1.5 py-0.5 rounded text-xs font-mono border tint-muted">
                                v{p.latestVersion}
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded text-xs border tint-warning">
                                {t.unlistedBadge}
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-mono text-[var(--muted)] truncate">
                            {p.id}
                          </div>
                        </div>
                        <InflightStatusPill pr={p.inflight} locale={locale} showWhenIdle />
                      </div>
                      <div className="flex items-center justify-between pt-1.5 border-t border-[var(--border)] text-xs">
                        <span className="text-[var(--muted)] truncate">
                          {p.inflight
                            ? `PR #${p.inflight.prNumber} (@${p.inflight.author}) · ${formatDuration(p.inflight.estimatedWaitMinutes, locale)}`
                            : `${p.publisher}`}
                        </span>
                        <span className="text-[var(--primary)] shrink-0 ml-2">
                          {locale === 'zh' ? '详情 →' : 'Inspect →'}
                        </span>
                      </div>
                    </div>
                  ))}

                  {searchResult.intent !== 'package' &&
                    searchResult.prs.map((pr) => (
                      <div
                        key={pr.prNumber}
                        onClick={() => jumpToDiagnose(pr.prNumber)}
                        className="cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--subtle)]/65 hover:border-[var(--primary)] p-3 flex flex-col justify-between gap-2 transition-colors"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono text-xs font-semibold text-[var(--primary)]">
                              #{pr.prNumber} · @{pr.author}
                            </div>
                            <div className="font-medium text-sm truncate mt-0.5">{pr.title}</div>
                          </div>
                          <InflightStatusPill pr={pr} locale={locale} />
                        </div>
                        <div className="text-xs text-[var(--muted)] flex items-center justify-between pt-1 border-t border-[var(--border)]">
                          <span>{formatRelativeAgo(pr.createdAt, locale)}</span>
                          <span className="text-[var(--primary)]">{t.diagnoseBtn} →</span>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Main Views */}
      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        {loadingOverview && !overview ? (
          <div className="py-20 flex flex-col items-center justify-center gap-3 text-xs text-[var(--muted)]">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--primary)]" />
            <span>正在加载实时队列与包索引数据...</span>
          </div>
        ) : (
          <>
            {/* ==================== TAB 1: QUEUE RADAR ==================== */}
            {activeTab === 'radar' && overview && funnel && velocity && (
              <div className="space-y-6">
                {/* 4 KPI Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  <div className="rounded-xl bg-[var(--card)] border border-[var(--border)] p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                      <span>{t.kpiModTitle}</span>
                      <span className="px-2 py-0.5 rounded-full border tint-primary font-mono">
                        FIFO
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl font-bold font-mono tabular-nums">
                        {funnel.moderator}
                      </span>
                      <span className="text-xs text-[var(--muted)]">PRs</span>
                    </div>
                    <div className="text-xs text-[var(--muted)] flex items-center justify-between pt-1.5 border-t border-[var(--border)]">
                      <span>
                        {t.updateCountLabel}:{' '}
                        <strong className="text-[var(--fg)] font-mono">
                          {funnel.moderatorUpdate}
                        </strong>
                      </span>
                      <span>
                        {t.newPkgCountLabel}:{' '}
                        <strong className="text-[var(--fg)] font-mono">
                          {funnel.moderatorNewPkg}
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[var(--card)] border border-[var(--border)] p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                      <span>{t.kpiMergedTitle}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full border font-mono ${
                          velocity.netDelta24h <= 0 ? 'tint-success' : 'tint-warning'
                        }`}
                      >
                        {velocity.netDelta24h <= 0
                          ? `${velocity.netDelta24h} ${locale === 'zh' ? '净消化' : 'net'}`
                          : `+${velocity.netDelta24h} ${locale === 'zh' ? '新增' : 'net'}`}
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl font-bold font-mono tabular-nums text-[var(--success)]">
                        {velocity.merged24h}
                      </span>
                      <span className="text-xs text-[var(--muted)]">Merged</span>
                    </div>
                    <div className="text-xs text-[var(--muted)] flex items-center justify-between pt-1.5 border-t border-[var(--border)]">
                      <span>
                        {t.opened24hLabel}:{' '}
                        <strong className="text-[var(--fg)] font-mono">
                          {velocity.opened24h}
                        </strong>
                      </span>
                      <span>
                        {t.closed24hLabel}:{' '}
                        <strong className="text-[var(--fg)] font-mono">
                          {velocity.closedUnmerged24h}
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[var(--card)] border border-[var(--border)] p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                      <span>{t.kpiUpdateP50Title}</span>
                      <span className="px-2 py-0.5 rounded-full border tint-success">
                        {t.fastLane}
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <span className="text-2xl font-bold font-mono tabular-nums whitespace-nowrap">
                        {formatDuration(velocity.p50UpdateMinutes, locale).replace(/^约\s*|^~/, '')}
                      </span>
                      <span className="text-xs text-[var(--muted)] font-mono whitespace-nowrap">
                        (P90: {formatDuration(velocity.p90UpdateMinutes, locale)})
                      </span>
                    </div>
                    <div className="text-xs text-[var(--muted)] flex items-center justify-between gap-2 pt-1.5 border-t border-[var(--border)]">
                      <span className="truncate font-mono" title={overview.cdnMeta.sourceVersion}>
                        CDN {overview.cdnMeta.sourceVersion}
                      </span>
                      <span className="shrink-0">
                        {t.hourlyRateLabel}:{' '}
                        <strong className="text-[var(--fg)] font-mono">
                          ~{velocity.updateHourlyRate}/h
                        </strong>
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[var(--card)] border border-[var(--border)] p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                      <span>{t.kpiNewPkgP50Title}</span>
                      <span className="px-2 py-0.5 rounded-full border tint-warning">
                        {t.slowLane}
                      </span>
                    </div>
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <span className="text-2xl font-bold font-mono tabular-nums whitespace-nowrap">
                        {formatDuration(velocity.p50NewPkgMinutes, locale).replace(/^约\s*|^~/, '')}
                      </span>
                      <span className="text-xs text-[var(--muted)] font-mono whitespace-nowrap">
                        (P90: {formatDuration(velocity.p90NewPkgMinutes, locale)})
                      </span>
                    </div>
                    <div className="text-xs text-[var(--muted)] flex items-center justify-between pt-1.5 border-t border-[var(--border)]">
                      <span>{locale === 'zh' ? '含安全与归属复核' : 'Manual security audit'}</span>
                      <span>
                        {t.dailyNewPkgLabel}:{' '}
                        <strong className="text-[var(--fg)] font-mono">
                          {velocity.newPkgDailyRate}
                        </strong>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Funnel + 7-Day Chart */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-7 rounded-xl bg-[var(--card)] border border-[var(--border)] p-4 sm:p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold">{t.funnelTitle}</h2>
                        <p className="text-xs text-[var(--muted)]">{t.funnelSub}</p>
                      </div>
                      {stageFilter !== 'all' && (
                        <button
                          onClick={() => setStageFilter('all')}
                          className="text-xs text-[var(--primary)] hover:underline cursor-pointer"
                        >
                          {t.resetFilter}
                        </button>
                      )}
                    </div>

                    {/* Proportional Bar */}
                    <div className="h-3 w-full rounded-full overflow-hidden flex gap-0.5 bg-[var(--subtle)] p-0.5 border border-[var(--border)]">
                      <div
                        style={{
                          width: `${Math.max(3, (funnel.validating / totalSegmented) * 100)}%`,
                          background: 'var(--warning)'
                        }}
                        className="rounded-l-full"
                      />
                      <div
                        style={{
                          width: `${Math.max(5, (funnel.moderator / totalSegmented) * 100)}%`,
                          background: 'var(--primary)'
                        }}
                      />
                      <div
                        style={{
                          width: `${Math.max(3, (funnel.publishing / totalSegmented) * 100)}%`,
                          background: 'var(--success)'
                        }}
                      />
                      <div
                        style={{
                          width: `${Math.max(3, (funnel.blocked / totalSegmented) * 100)}%`,
                          background: 'var(--error)'
                        }}
                        className="rounded-r-full"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {(
                        [
                          [
                            'validating',
                            t.stageValidating,
                            t.stageValidatingDesc,
                            funnel.validating,
                            'var(--warning)'
                          ],
                          [
                            'moderator',
                            t.stageModerator,
                            t.stageModeratorDesc,
                            funnel.moderator,
                            'var(--primary)'
                          ],
                          [
                            'publishing',
                            t.stagePublishing,
                            t.stagePublishingDesc,
                            funnel.publishing,
                            'var(--success)'
                          ],
                          [
                            'blocked',
                            t.stageBlocked,
                            t.stageBlockedDesc,
                            funnel.blocked,
                            'var(--error)'
                          ]
                        ] as const
                      ).map(([key, title, desc, count, dotColor]) => (
                        <button
                          key={key}
                          onClick={() =>
                            setStageFilter((prev) => (prev === key ? 'all' : key))
                          }
                          className={`text-left p-3 rounded-xl border transition-all space-y-1 cursor-pointer ${
                            stageFilter === key
                              ? 'active-ring bg-[var(--subtle)]'
                              : 'border-[var(--border)] bg-[var(--subtle)]/50 hover:bg-[var(--subtle)]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{ background: dotColor }}
                              />
                              <span>{title}</span>
                            </span>
                            <span className="font-mono font-bold text-sm">{count}</span>
                          </div>
                          <p className="text-xs text-[var(--muted)]">{desc}</p>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 7-Day SVG Chart */}
                  <div className="lg:col-span-5 rounded-xl bg-[var(--card)] border border-[var(--border)] p-4 sm:p-5 flex flex-col justify-between space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold">{t.chartTitle}</h2>
                        <p className="text-xs text-[var(--muted)]">{t.chartSub}</p>
                      </div>
                      <div className="flex items-center gap-3 text-xs shrink-0">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded-xs bg-[var(--success)]" />
                          {t.legendMerged}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded-xs bg-[var(--primary)] opacity-75" />
                          {t.legendOpened}
                        </span>
                      </div>
                    </div>

                    <ThroughputChart series={overview.dailySeries} />

                    <div className="rounded-lg bg-[var(--subtle)] border border-[var(--border)] px-3 py-2 text-xs flex items-center justify-between">
                      <span className="text-[var(--muted)]">{t.weatherLabel}</span>
                      <span className="font-medium">
                        {velocity.weatherStatus === 'clear'
                          ? t.weatherClear
                          : velocity.weatherStatus === 'busy'
                            ? t.weatherBusy
                            : t.weatherCongested}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Live Queue Table */}
                <div className="rounded-xl bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                  <div className="p-4 border-b border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold">{t.tableTitle}</h2>
                      <p className="text-xs text-[var(--muted)]">{t.tableSub}</p>
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto whitespace-nowrap text-xs">
                      {(
                        [
                          ['all', `${t.pillAll} (${overview.queueItems.length})`],
                          ['moderator', `${t.pillMod} (${funnel.moderator})`],
                          ['newpkg', `${t.pillNewPkg} (${funnel.moderatorNewPkg})`],
                          ['publishing', `${t.pillPub} (${funnel.publishing})`],
                          ['blocked', `${t.pillBlocked} (${funnel.blocked})`]
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          onClick={() => {
                            setStageFilter(key);
                            setVisibleQueueRows(30);
                          }}
                          className={`px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                            stageFilter === key
                              ? 'tint-primary font-medium'
                              : 'border-[var(--border)] bg-[var(--subtle)] text-[var(--muted)] hover:text-[var(--fg)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[var(--border)] bg-[var(--subtle)]/70 text-xs text-[var(--muted)]">
                          <th className="py-2.5 px-4 font-medium">{t.colRank}</th>
                          <th className="py-2.5 px-4 font-medium">{t.colPkg}</th>
                          <th className="py-2.5 px-4 font-medium">{t.colPr}</th>
                          <th className="py-2.5 px-4 font-medium">{t.colLabels}</th>
                          <th className="py-2.5 px-4 font-medium">{t.colEta}</th>
                          <th className="py-2.5 px-4 font-medium text-right">{t.colAction}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)] text-xs sm:text-sm">
                        {filteredQueueItems.slice(0, visibleQueueRows).map((pr) => (
                          <tr
                            key={pr.prNumber}
                            onClick={() => setDetailPkgId(pr.packageId)}
                            className="hover:bg-[var(--subtle)]/60 cursor-pointer transition-colors"
                          >
                            <td className="py-3 px-4 whitespace-nowrap">
                              {pr.queueRank ? (
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded border font-mono font-semibold text-xs ${
                                    pr.lane === 'newpkg' ? 'tint-warning' : 'tint-primary'
                                  }`}
                                >
                                  #{pr.queueRank}
                                  <span className="opacity-70 ml-0.5">/{pr.laneTotal}</span>
                                </span>
                              ) : (
                                <span className="font-mono text-xs text-[var(--muted)]">—</span>
                              )}
                            </td>

                            <td className="py-3 px-4 max-w-xs">
                              <div className="font-medium text-sm truncate">
                                {pr.packageName ?? pr.packageId}
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5 font-mono text-xs">
                                {pr.publishedVersion ? (
                                  <>
                                    <span className="text-[var(--muted)]">
                                      {pr.publishedVersion}
                                    </span>
                                    <span className="text-[var(--muted)]">→</span>
                                    <span className="font-semibold">
                                      {pr.targetVersion ?? 'update'}
                                    </span>
                                  </>
                                ) : (
                                  <span className="px-1.5 py-0.5 rounded border tint-warning">
                                    {locale === 'zh' ? '首次收录' : 'New'}{' '}
                                    {pr.targetVersion ?? ''}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap">
                              <a
                                href={pr.htmlUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 font-mono text-xs font-medium text-[var(--primary)] hover:underline"
                              >
                                <span>#{pr.prNumber}</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                              <div className="text-xs text-[var(--muted)]">@{pr.author}</div>
                            </td>

                            <td className="py-3 px-4">
                              <div className="flex flex-wrap gap-1 max-w-xs">
                                {pr.labels.length > 0 ? (
                                  pr.labels.slice(0, 3).map((lb) => (
                                    <GitHubLabelChip key={lb} label={lb} />
                                  ))
                                ) : (
                                  <GitHubLabelChip label="Pipeline-Queued" />
                                )}
                                {pr.labels.length > 3 && (
                                  <span className="text-xs text-[var(--muted)] font-mono">
                                    +{pr.labels.length - 3}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="text-xs font-medium">
                                {formatDuration(pr.estimatedWaitMinutes, locale)}
                              </div>
                              <div className="text-xs text-[var(--muted)]">
                                {formatRelativeAgo(pr.createdAt, locale)}
                              </div>
                            </td>

                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  jumpToDiagnose(pr.prNumber);
                                }}
                                className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--subtle)] text-xs hover:border-[var(--primary)] transition-colors cursor-pointer"
                              >
                                {t.diagnoseBtn}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {filteredQueueItems.length > visibleQueueRows && (
                    <div className="p-3 border-t border-[var(--border)] text-center">
                      <button
                        onClick={() => setVisibleQueueRows((n) => n + 40)}
                        className="px-4 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--subtle)] text-xs font-medium hover:border-[var(--primary)] cursor-pointer"
                      >
                        {locale === 'zh'
                          ? `展开更多 (${visibleQueueRows} / ${filteredQueueItems.length})`
                          : `Show More (${visibleQueueRows} / ${filteredQueueItems.length})`}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ==================== TAB 2: EXPLORE PACKAGES ==================== */}
            {activeTab === 'packages' && (
              <div className="space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5 overflow-x-auto whitespace-nowrap text-xs pb-1 sm:pb-0">
                    {(
                      [
                        ['all', 'all', t.catAll],
                        ['dev', 'all', t.catDev],
                        ['productivity', 'all', t.catProd],
                        ['utility', 'all', t.catUtil],
                        ['media', 'all', t.catMedia],
                        ['all', 'inflight', t.catInflight],
                        ['all', 'unlisted', t.catUnlisted]
                      ] as const
                    ).map(([cat, mode, label]) => {
                      const isSelected = pkgCategory === cat && pkgMode === mode;
                      return (
                        <button
                          key={`${cat}-${mode}`}
                          onClick={() => {
                            setPkgCategory(cat);
                            setPkgMode(mode);
                          }}
                          className={`px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)] font-medium'
                              : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted)] hover:text-[var(--fg)]'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="text-xs text-[var(--muted)] font-mono">
                    {locale === 'zh'
                      ? `共匹配 ${catalogTotal.toLocaleString()} 个软件包`
                      : `${catalogTotal.toLocaleString()} packages matched`}
                  </div>
                </div>

                {loadingCatalog && catalogItems.length === 0 ? (
                  <div className="py-16 flex justify-center">
                    <Loader2 className="w-6 h-6 animate-spin text-[var(--primary)]" />
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      {catalogItems.map((p) => {
                        const inPack = selectedPack.has(p.id);
                        const initials = p.name.slice(0, 2).toUpperCase();
                        return (
                          <div
                            key={p.id}
                            onClick={() => setDetailPkgId(p.id)}
                            className="cursor-pointer rounded-xl bg-[var(--card)] border border-[var(--border)] hover:border-[var(--primary)] p-4 flex flex-col justify-between gap-3 transition-all"
                          >
                            <div className="space-y-2.5">
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className="w-9 h-9 rounded-lg bg-[var(--subtle)] border border-[var(--border)] flex items-center justify-center font-mono font-bold text-xs shrink-0">
                                    {initials}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-semibold text-sm truncate">{p.name}</div>
                                    <div className="text-xs font-mono text-[var(--muted)] truncate">
                                      {p.id}
                                    </div>
                                  </div>
                                </div>
                                {p.latestVersion ? (
                                  <span className="px-2 py-0.5 rounded border text-xs font-mono tint-muted shrink-0">
                                    v{p.latestVersion}
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded border text-xs tint-warning shrink-0">
                                    {t.unlistedBadge}
                                  </span>
                                )}
                              </div>

                              <div className="text-xs text-[var(--muted)] flex items-center justify-between gap-2">
                                <span className="truncate">{p.publisher}</span>
                                {p.moniker && (
                                  <span className="font-mono text-[var(--code-fg)] shrink-0">
                                    #{p.moniker}
                                  </span>
                                )}
                              </div>

                              <div>
                                <InflightStatusPill pr={p.inflight} locale={locale} showWhenIdle />
                              </div>
                            </div>

                            <div
                              className="pt-2.5 border-t border-[var(--border)] flex items-center justify-between gap-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {p.latestVersion ? (
                                <>
                                  <button
                                    onClick={() =>
                                      handleCopy(`winget install -e --id ${p.id}`)
                                    }
                                    className="px-2.5 py-1.5 rounded-lg bg-[var(--subtle)] border border-[var(--border)] hover:border-[var(--primary)] font-mono text-xs truncate flex-1 text-left cursor-pointer"
                                  >
                                    $ winget install {p.moniker ?? p.id}
                                  </button>
                                  <button
                                    onClick={() => togglePack(p.id)}
                                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium shrink-0 inline-flex items-center gap-1 transition-colors cursor-pointer ${
                                      inPack
                                        ? 'tint-primary'
                                        : 'border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)]'
                                    }`}
                                  >
                                    {inPack ? (
                                      <>
                                        <Check className="w-3 h-3" />
                                        <span>{t.inPack}</span>
                                      </>
                                    ) : (
                                      <>
                                        <Plus className="w-3 h-3" />
                                        <span>{t.addPack}</span>
                                      </>
                                    )}
                                  </button>
                                </>
                              ) : (
                                <button
                                  onClick={() => setDetailPkgId(p.id)}
                                  className="w-full px-2.5 py-1.5 rounded-lg border tint-warning text-xs font-medium text-center cursor-pointer"
                                >
                                  {locale === 'zh'
                                    ? '查看在途新包 PR 与本地测试安装命令 →'
                                    : 'View New-Package PR & local test command →'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {catalogItems.length < catalogTotal && (
                      <div className="pt-2 text-center">
                        <button
                          disabled={loadingCatalog}
                          onClick={() => fetchCatalog(catalogItems.length, true)}
                          className="px-5 py-2 rounded-xl border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] text-xs font-medium cursor-pointer disabled:opacity-50"
                        >
                          {loadingCatalog ? '...' : `${t.loadMore} (${catalogItems.length} / ${catalogTotal.toLocaleString()})`}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* ==================== TAB 3: PR ESTIMATOR ==================== */}
            {activeTab === 'estimator' && (
              <div className="rounded-xl bg-[var(--card)] border border-[var(--border)] p-4 sm:p-6 space-y-5">
                <div className="max-w-2xl space-y-1">
                  <h2 className="text-base font-semibold">{t.estTitle}</h2>
                  <p className="text-xs text-[var(--muted)]">{t.estSub}</p>
                </div>

                {/* PR Number Input Form */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const raw = estimatorInput.trim();
                    const urlMatch = raw.match(/\/pull\/(\d+)/i);
                    const cleaned = urlMatch ? Number(urlMatch[1]) : Number(raw.replace(/^#/, ''));
                    if (cleaned > 0) loadPrDiagnosis(cleaned);
                  }}
                  className="flex flex-wrap items-center gap-2 max-w-md"
                >
                  <input
                    type="text"
                    value={estimatorInput}
                    onChange={(e) => setEstimatorInput(e.target.value)}
                    placeholder={t.estPlaceholder}
                    className="flex-1 px-3.5 py-2 rounded-xl bg-[var(--subtle)] border border-[var(--border-strong)] font-mono text-sm focus:outline-none focus:border-[var(--primary)]"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer"
                  >
                    {t.estCheckBtn}
                  </button>
                </form>

                {/* Live Sample Chips */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-[var(--muted)]">
                    {locale === 'zh' ? '点击诊断当前真实在途 PR:' : 'Pick live queued PRs:'}
                  </span>
                  {[
                    spotlightSamples.fastUpdate,
                    spotlightSamples.newPkg,
                    spotlightSamples.publishing,
                    spotlightSamples.blocked
                  ]
                    .filter(Boolean)
                    .map((sample) => (
                      <button
                        key={sample!.prNumber}
                        onClick={() => loadPrDiagnosis(sample!.prNumber)}
                        className={`px-3 py-1.5 rounded-lg border font-mono cursor-pointer transition-colors ${
                          estimatorData?.pr.prNumber === sample!.prNumber
                            ? 'tint-primary font-semibold'
                            : 'border-[var(--border)] bg-[var(--subtle)] hover:border-[var(--primary)]'
                        }`}
                      >
                        #{sample!.prNumber} ({sample!.packageId.split('.').pop()})
                      </button>
                    ))}
                </div>

                {/* Diagnosis Output */}
                {loadingEstimator ? (
                  <div className="py-12 flex justify-center">
                    <Loader2 className="w-6 h-6 animate-spin text-[var(--primary)]" />
                  </div>
                ) : estimatorError ? (
                  <div className="rounded-xl border tint-error p-4 text-xs">{estimatorError}</div>
                ) : estimatorData ? (
                  <div className="rounded-xl bg-[var(--subtle)]/70 border border-[var(--border)] p-4 sm:p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={estimatorData.pr.htmlUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-mono text-sm font-bold text-[var(--primary)] hover:underline"
                          >
                            <span>#{estimatorData.pr.prNumber}</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                          <span className="font-semibold text-base">{estimatorData.pr.title}</span>
                        </div>
                        <div className="text-xs text-[var(--muted)] font-mono">
                          {estimatorData.pr.packageId} · @{estimatorData.pr.author} ·{' '}
                          {formatRelativeAgo(estimatorData.pr.createdAt, locale)}
                        </div>
                      </div>

                      <button
                        onClick={() => setDetailPkgId(estimatorData.pr.packageId)}
                        className="px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] text-xs font-medium cursor-pointer"
                      >
                        {locale === 'zh' ? '查看完整包详情页 →' : 'Open Package Detail →'}
                      </button>
                    </div>

                    {/* Visual Progress Bar */}
                    {(() => {
                      const pr = estimatorData.pr;
                      const pct = pr.queueRank
                        ? Math.max(
                            8,
                            Math.round(((pr.laneTotal - pr.queueRank + 1) / Math.max(1, pr.laneTotal)) * 100)
                          )
                        : pr.stage === 'publishing'
                          ? 95
                          : 22;
                      const barColor =
                        pr.stage === 'blocked'
                          ? 'var(--error)'
                          : pr.stage === 'publishing'
                            ? 'var(--success)'
                            : 'var(--primary)';

                      return (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-[var(--muted)]">
                              {pr.queueRank
                                ? locale === 'zh'
                                  ? `前方同轨道还有 ${estimatorData.aheadInLane} 个绿灯 PR (当前速率 ~${estimatorData.velocityPerHour}/h)`
                                  : `${estimatorData.aheadInLane} PRs ahead in lane (~${estimatorData.velocityPerHour}/h)`
                                : pr.stage}
                            </span>
                            <span className="font-mono font-semibold">
                              {formatDuration(pr.estimatedWaitMinutes, locale)}
                            </span>
                          </div>
                          <div className="h-2.5 w-full rounded-full bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                            <div
                              style={{ width: `${pct}%`, background: barColor }}
                              className="h-full rounded-full transition-all"
                            />
                          </div>
                        </div>
                      );
                    })()}

                    {/* Actionable Diagnosis */}
                    {estimatorData.pr.stage === 'blocked' ? (
                      <div className="rounded-xl border tint-error p-3.5 text-xs space-y-2">
                        <div className="font-semibold">
                          🛑 {estimatorData.pr.blockingReason ?? 'PR 当前处于阻塞挂起状态'}
                        </div>
                        {estimatorData.fixCommand && (
                          <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--card)] border border-[var(--border)] px-3 py-2 font-mono text-[var(--code-fg)]">
                            <span className="truncate">{estimatorData.fixCommand}</span>
                            <button
                              onClick={() => handleCopy(estimatorData.fixCommand!)}
                              className="inline-flex items-center gap-1 text-[var(--primary)] font-sans font-medium shrink-0 cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              <span>{locale === 'zh' ? '复制' : 'Copy'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    ) : estimatorData.pr.lane === 'newpkg' ? (
                      <div className="rounded-xl border tint-warning p-3.5 text-xs space-y-1">
                        <div className="font-semibold">
                          🌱{' '}
                          {locale === 'zh'
                            ? `位于 New-Package 独立人工严审通道 (#${estimatorData.pr.queueRank ?? '—'} / ${estimatorData.pr.laneTotal})`
                            : `In New-Package manual security audit lane (#${estimatorData.pr.queueRank ?? '—'} / ${estimatorData.pr.laneTotal})`}
                        </div>
                        <p className="opacity-90">
                          {locale === 'zh'
                            ? '首次提交的新包需要社区 Moderator 人工核验发布者数字签名、官网归属与沙箱卸载行为，排队周期显著长于常规版本更新，属正常现象。'
                            : 'Brand-new packages require manual publisher verification and sandbox security checks, taking longer than version updates.'}
                        </p>
                      </div>
                    ) : estimatorData.pr.stage === 'publishing' ? (
                      <div className="rounded-xl border tint-success p-3.5 text-xs space-y-1">
                        <div className="font-semibold">
                          🎉{' '}
                          {locale === 'zh'
                            ? '审核已通过！正在等待微软 CDN 刷入 source2.msix'
                            : 'Approved / Merged! Awaiting Microsoft CDN source2.msix publication'}
                        </div>
                        <p className="opacity-90">
                          {locale === 'zh'
                            ? 'Publish Pipeline 通常每 15~30 分钟打包一次全量 SQLite 索引，稍后执行 winget source update 即可拉取到该版本。'
                            : 'Run winget source update in 15~30 minutes once the CDN index refreshes.'}
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-xl border tint-primary p-3.5 text-xs space-y-1">
                        <div className="font-semibold">
                          ✅{' '}
                          {locale === 'zh'
                            ? '状态正常：已进入版本更新快车道或正在完成自动化测试'
                            : 'Healthy: Queued in version update fast lane'}
                        </div>
                        <p className="opacity-90">
                          {locale === 'zh'
                            ? '无需人工催单，Moderator 按绿灯通过先后顺序 (FIFO) 自动依次合并发布。'
                            : 'Moderators process green PRs oldest-first (FIFO). No further action required.'}
                        </p>
                      </div>
                    )}

                    {/* Local Test Command */}
                    <div className="rounded-lg bg-[var(--card)] border border-[var(--border)] p-3 flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0 font-mono text-[var(--muted)]">
                        <Terminal className="w-3.5 h-3.5 text-[var(--primary)] shrink-0" />
                        <span className="truncate">{estimatorData.localTestCommand}</span>
                      </div>
                      <button
                        onClick={() => handleCopy(estimatorData.localTestCommand)}
                        className="text-[var(--primary)] font-medium shrink-0 hover:underline cursor-pointer"
                      >
                        {locale === 'zh' ? '复制测试命令' : 'Copy'}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </>
        )}
      </main>

      {/* Persistent Floating Install Pack Bar */}
      {selectedPack.size > 0 && (
        <div className="fixed bottom-4 inset-x-4 z-30 max-w-3xl mx-auto rounded-2xl bg-[var(--card)] border border-[var(--primary)] px-4 py-3 shadow-xl flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-8 h-8 rounded-lg tint-primary border flex items-center justify-center font-mono font-bold text-xs shrink-0">
              {selectedPack.size}
            </span>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-medium truncate">{t.packBarTitle}</div>
              <div className="text-xs text-[var(--muted)] truncate font-mono">
                {Array.from(selectedPack).join(' · ')}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setSelectedPack(new Set())}
              className="px-2.5 py-1.5 rounded-lg text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
            >
              {t.clear}
            </button>
            <button
              onClick={() => setPackModalOpen(true)}
              className="px-3.5 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium shadow-xs hover:opacity-95 transition-opacity cursor-pointer"
            >
              {t.packGenerateBtn}
            </button>
          </div>
        </div>
      )}

      {/* Modals */}
      <PackageDetailModal
        packageId={detailPkgId}
        locale={locale}
        selectedPack={selectedPack}
        onTogglePack={togglePack}
        onCopy={handleCopy}
        onDiagnosePr={jumpToDiagnose}
        onClose={() => setDetailPkgId(null)}
      />

      <PackExportModal
        open={packModalOpen}
        locale={locale}
        selectedPack={selectedPack}
        onRemoveItem={togglePack}
        onCopy={handleCopy}
        onClose={() => setPackModalOpen(false)}
      />

      {/* Toast */}
      {toastMsg && (
        <div className="fixed top-16 right-4 z-50 px-3.5 py-2 rounded-lg bg-[var(--fg)] text-[var(--bg)] text-xs font-medium shadow-lg">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
