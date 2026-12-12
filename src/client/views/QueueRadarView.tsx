import { useEffect, useMemo, useRef, useState } from 'react';
import type { OverviewResponse, PaginatedQueueResponse } from '../../shared/types';
import { formatDuration, formatEtaRange, formatRelativeAgo, type Locale } from '../i18n';
import { PaginationBar } from '../components/PaginationBar';
import { SpaLink } from '../components/SpaLink';
import { QueueRowBadge } from '../components/StatusPill';
import { buildHref, withLocaleParam, type RouteState } from '../lib/router';

interface QueueRadarViewProps {
  overview: OverviewResponse | null;
  loading: boolean;
  initialFilter?: string;
  initialSort?: string;
  initialQuery?: string;
  initialPage?: number;
  locale: Locale;
  onNavigate: (route: RouteState) => void;
}

type QueueFilter = 'all' | 'update' | 'newpkg' | 'validating' | 'publishing' | 'blocked';
type QueueSort = 'rank' | 'wait_desc' | 'newest';

const VALID_FILTERS: QueueFilter[] = ['all', 'update', 'newpkg', 'validating', 'publishing', 'blocked'];
const VALID_SORTS: QueueSort[] = ['rank', 'wait_desc', 'newest'];
const PER_PAGE = 20;

export function QueueRadarView({
  overview,
  loading,
  initialFilter,
  initialSort,
  initialQuery = '',
  initialPage = 1,
  locale,
  onNavigate
}: QueueRadarViewProps) {
  const [filter, setFilter] = useState<QueueFilter>(() =>
    VALID_FILTERS.includes(initialFilter as QueueFilter) ? (initialFilter as QueueFilter) : 'all'
  );
  const [sortBy, setSortBy] = useState<QueueSort>(() =>
    VALID_SORTS.includes(initialSort as QueueSort) ? (initialSort as QueueSort) : 'rank'
  );
  const [keyword, setKeyword] = useState(initialQuery);
  const [page, setPage] = useState(initialPage > 0 ? initialPage : 1);
  const [prJump, setPrJump] = useState('');
  const [hoveredSeg, setHoveredSeg] = useState<QueueFilter | null>(null);
  const [activeBarIdx, setActiveBarIdx] = useState<number | null>(null);

  const [queueData, setQueueData] = useState<PaginatedQueueResponse | null>(null);
  const [queueLoading, setQueueLoading] = useState(true);
  const tableTopRef = useRef<HTMLDivElement | null>(null);
  const overviewRef = useRef<OverviewResponse | null>(overview);
  overviewRef.current = overview;

  const applyFilter = (next: QueueFilter) => {
    setFilter(next);
    setPage(1);
  };

  // Sync state when browser Back/Forward restores /queue?...
  useEffect(() => {
    setFilter(
      VALID_FILTERS.includes(initialFilter as QueueFilter) ? (initialFilter as QueueFilter) : 'all'
    );
    setSortBy(
      VALID_SORTS.includes(initialSort as QueueSort) ? (initialSort as QueueSort) : 'rank'
    );
    setKeyword(initialQuery);
    setPage(initialPage > 0 ? initialPage : 1);
  }, [initialFilter, initialSort, initialQuery, initialPage]);

  // Mirror active filter, sort, search keyword & page to URL so refresh/share/Back preserve state
  useEffect(() => {
    const targetHref = withLocaleParam(
      buildHref({
        name: 'queue',
        filter: filter !== 'all' ? filter : undefined,
        sort: sortBy !== 'rank' ? sortBy : undefined,
        q: keyword.trim() || undefined,
        page: page > 1 ? page : undefined
      }),
      locale
    );
    const currentHref = `${window.location.pathname}${window.location.search}`;
    if (targetHref !== currentHref) {
      window.history.replaceState(null, '', targetHref);
    }
  }, [filter, sortBy, keyword, page, locale]);

  // Fetch server-backed paginated & full-repo searchable queue slice
  useEffect(() => {
    let cancelled = false;
    setQueueLoading(true);
    const trimmed = keyword.trim();

    const timer = window.setTimeout(
      async () => {
        try {
          const sp = new URLSearchParams({
            filter,
            sort: sortBy,
            q: trimmed,
            page: String(page),
            perPage: String(PER_PAGE)
          });
          const res = await fetch(`/api/queue?${sp.toString()}`);
          if (!res.ok) throw new Error('Queue fetch failed');
          const json = (await res.json()) as PaginatedQueueResponse;
          if (!cancelled) {
            setQueueData(json);
          }
        } catch {
          const fallbackOverview = overviewRef.current;
          if (!cancelled && fallbackOverview) {
            setQueueData({
              items: fallbackOverview.queueItems.slice(0, PER_PAGE),
              total: fallbackOverview.funnel.totalOpen,
              page: 1,
              perPage: PER_PAGE,
              totalPages: Math.max(1, Math.ceil(fallbackOverview.funnel.totalOpen / PER_PAGE))
            });
          }
        } finally {
          if (!cancelled) setQueueLoading(false);
        }
      },
      trimmed ? 240 : 0
    );

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [filter, sortBy, keyword, page]);

  const funnel = overview?.funnel;
  const totalOpen = Math.max(1, funnel?.totalOpen ?? 6380);
  const pendingCdnCount = funnel
    ? Math.max(
        0,
        funnel.validating +
          funnel.moderatorUpdate +
          funnel.moderatorNewPkg +
          funnel.publishing +
          funnel.blocked -
          funnel.totalOpen
      )
    : 0;

  const segPct = useMemo(() => {
    if (!funnel) {
      return { val: 7, upd: 1, np: 76, pub: 1, blk: 15 };
    }
    const raw = {
      val: Math.max(0.6, (funnel.validating / totalOpen) * 100),
      upd: Math.max(0.6, (funnel.moderatorUpdate / totalOpen) * 100),
      np: Math.max(5, (funnel.moderatorNewPkg / totalOpen) * 100),
      pub: Math.max(0.6, (funnel.publishing / totalOpen) * 100),
      blk: Math.max(1, (funnel.blocked / totalOpen) * 100)
    };
    const sum = raw.val + raw.upd + raw.np + raw.pub + raw.blk;
    return {
      val: (raw.val / sum) * 100,
      upd: (raw.upd / sum) * 100,
      np: (raw.np / sum) * 100,
      pub: (raw.pub / sum) * 100,
      blk: (raw.blk / sum) * 100
    };
  }, [funnel, totalOpen]);

  const maxBarValue = useMemo(() => {
    const pts = overview?.dailySeries ?? [];
    if (pts.length === 0) return 1000;
    const rawMax = Math.max(200, ...pts.flatMap((p) => [p.mergedCount, p.openedCount]));
    return Math.ceil(rawMax / 200) * 200;
  }, [overview?.dailySeries]);

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(prJump.replace(/[^0-9]/g, ''));
    if (Number.isInteger(num) && num > 0) {
      onNavigate({ name: 'pr', num });
    }
  };

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage);
    tableTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const net7d = overview?.velocity.netDelta7d ?? 0;
  const displayItems = queueData?.items ?? [];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      {/* Header + Quick PR Estimator Input */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">
            {locale === 'zh' ? '队列雷达' : 'Queue Radar'}
          </h1>
          <p className="text-[13px] mt-1" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? `microsoft/winget-pkgs 全部 ${(funnel?.totalOpen ?? 0).toLocaleString('en-US')} 个在审 PR${pendingCdnCount > 0 ? `（另含 ${pendingCdnCount} 个刚合并待刷 CDN）` : ''}的实时闯关分布与全量检索`
              : `Live pipeline breakdown across ${(funnel?.totalOpen ?? 0).toLocaleString('en-US')} open PRs${pendingCdnCount > 0 ? ` (+${pendingCdnCount} merged syncing to CDN)` : ''}`}
          </p>
        </div>

        <form onSubmit={handleJump} className="flex items-center gap-2">
          <input
            value={prJump}
            onChange={(e) => setPrJump(e.target.value)}
            placeholder={locale === 'zh' ? '输入 #PR 号直接算号…' : 'Enter #PR number…'}
            className="h-9 px-3.5 rounded-xl text-[13px] mono outline-none w-44 sm:w-48"
            style={{ background: 'var(--s1)', border: '1px solid var(--line)' }}
          />
          <button
            type="submit"
            className="h-9 px-3.5 rounded-xl text-[13px] font-semibold text-white cursor-pointer shrink-0"
            style={{ background: 'var(--brand)' }}
          >
            {locale === 'zh' ? '查进度' : 'Check'}
          </button>
        </form>
      </div>

      {/* 5-Segment Distribution Bar */}
      <div className="mt-6 rounded-3xl p-5 sm:p-6" style={{ background: 'var(--s1)' }}>
        {(() => {
          const segments: Array<{
            key: QueueFilter;
            widthPct: number;
            rawCount: number;
            color: string;
            labelZh: string;
            labelEn: string;
          }> = [
            {
              key: 'validating',
              widthPct: segPct.val,
              rawCount: funnel?.validating ?? 0,
              color: 'var(--warn)',
              labelZh: '自动验证中',
              labelEn: 'Validating CI'
            },
            {
              key: 'update',
              widthPct: segPct.upd,
              rawCount: funnel?.moderatorUpdate ?? 0,
              color: 'var(--brand-2)',
              labelZh: '更新待审 (快车道)',
              labelEn: 'Update Fast Lane'
            },
            {
              key: 'newpkg',
              widthPct: segPct.np,
              rawCount: funnel?.moderatorNewPkg ?? 0,
              color: 'var(--brand)',
              labelZh: '新包待审 (慢车道)',
              labelEn: 'New-Package Queue'
            },
            {
              key: 'publishing',
              widthPct: segPct.pub,
              rawCount: funnel?.publishing ?? 0,
              color: 'var(--ok)',
              labelZh: '已批待发',
              labelEn: 'Approved / Pending CDN'
            },
            {
              key: 'blocked',
              widthPct: segPct.blk,
              rawCount: funnel?.blocked ?? 0,
              color: 'var(--err)',
              labelZh: '需作者修复',
              labelEn: 'Needs Author Fix'
            }
          ];
          const activeSegObj = segments.find((s) => s.key === hoveredSeg) ?? null;

          return (
            <div className="relative" onMouseLeave={() => setHoveredSeg(null)}>
              {activeSegObj && funnel ? (
                <div
                  className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-xl px-3 py-1.5 text-[11px] backdrop-blur-md z-20 whitespace-nowrap flex items-center gap-2"
                  style={{
                    bottom: 'calc(100% + 8px)',
                    background: 'color-mix(in srgb, var(--s0) 96%, transparent)',
                    border: '1px solid var(--line)',
                    boxShadow: '0 10px 24px -8px rgba(5, 16, 38, 0.2)'
                  }}
                >
                  <span
                    className="w-2 h-2 rounded-full inline-block"
                    style={{ background: activeSegObj.color }}
                  />
                  <span className="font-medium">
                    {locale === 'zh' ? activeSegObj.labelZh : activeSegObj.labelEn}
                  </span>
                  <b className="mono num">{activeSegObj.rawCount.toLocaleString('en-US')}</b>
                  <span className="mono num" style={{ color: 'var(--muted)' }}>
                    ({((activeSegObj.rawCount / totalOpen) * 100).toFixed(1)}%)
                  </span>
                </div>
              ) : null}

              <div className="flex h-4 rounded-full overflow-hidden gap-0.5">
                {segments.map((seg) => {
                  const dimmed =
                    (hoveredSeg !== null && hoveredSeg !== seg.key) ||
                    (hoveredSeg === null && filter !== 'all' && filter !== seg.key);
                  return (
                    <button
                      key={seg.key}
                      type="button"
                      aria-label={`${locale === 'zh' ? seg.labelZh : seg.labelEn}: ${seg.rawCount}`}
                      onMouseEnter={() => setHoveredSeg(seg.key)}
                      onFocus={() => setHoveredSeg(seg.key)}
                      onClick={() => applyFilter(filter === seg.key ? 'all' : seg.key)}
                      className="h-full border-0 p-0 cursor-pointer transition-opacity duration-150 outline-none"
                      style={{
                        width: `${seg.widthPct}%`,
                        background: seg.color,
                        opacity: dimmed ? 0.36 : 1
                      }}
                    />
                  );
                })}
              </div>
            </div>
          );
        })()}

        <div className="mt-5 grid grid-cols-2 sm:grid-cols-5 gap-4 text-[12px]">
          <button
            type="button"
            onClick={() => applyFilter(filter === 'validating' ? 'all' : 'validating')}
            className="text-left rounded-2xl p-2.5 -m-2.5 card-hover cursor-pointer"
          >
            <span
              className="inline-block w-2 h-2 rounded-full mr-1.5"
              style={{ background: 'var(--warn)' }}
            />
            <span style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '自动验证中' : 'Validating CI'}
            </span>
            <div className="text-[22px] font-bold mono num mt-1">
              {loading && !funnel ? '—' : (funnel?.validating ?? 0).toLocaleString('en-US')}
            </div>
          </button>

          <button
            type="button"
            onClick={() => applyFilter(filter === 'update' ? 'all' : 'update')}
            className="text-left rounded-2xl p-2.5 -m-2.5 card-hover cursor-pointer"
          >
            <span
              className="inline-block w-2 h-2 rounded-full mr-1.5"
              style={{ background: 'var(--brand-2)' }}
            />
            <span style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '更新待审 (快车道)' : 'Update Queue'}
            </span>
            <div className="text-[22px] font-bold mono num mt-1">
              {loading && !funnel ? '—' : (funnel?.moderatorUpdate ?? 0).toLocaleString('en-US')}
            </div>
          </button>

          <button
            type="button"
            onClick={() => applyFilter(filter === 'newpkg' ? 'all' : 'newpkg')}
            className="text-left rounded-2xl p-2.5 -m-2.5 card-hover cursor-pointer"
          >
            <span
              className="inline-block w-2 h-2 rounded-full mr-1.5"
              style={{ background: 'var(--brand)' }}
            />
            <span style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '新包待审 (慢车道)' : 'New-Package Queue'}
            </span>
            <div className="text-[22px] font-bold mono num mt-1">
              {loading && !funnel ? '—' : (funnel?.moderatorNewPkg ?? 0).toLocaleString('en-US')}
            </div>
          </button>

          <button
            type="button"
            onClick={() => applyFilter(filter === 'publishing' ? 'all' : 'publishing')}
            className="text-left rounded-2xl p-2.5 -m-2.5 card-hover cursor-pointer"
          >
            <span
              className="inline-block w-2 h-2 rounded-full mr-1.5"
              style={{ background: 'var(--ok)' }}
            />
            <span style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '已批待发' : 'Approved / CDN'}
            </span>
            <div className="text-[22px] font-bold mono num mt-1">
              {loading && !funnel ? '—' : (funnel?.publishing ?? 0).toLocaleString('en-US')}
            </div>
          </button>

          <button
            type="button"
            onClick={() => applyFilter(filter === 'blocked' ? 'all' : 'blocked')}
            className="text-left rounded-2xl p-2.5 -m-2.5 card-hover cursor-pointer"
          >
            <span
              className="inline-block w-2 h-2 rounded-full mr-1.5"
              style={{ background: 'var(--err)' }}
            />
            <span style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '需作者修复' : 'Needs Author Fix'}
            </span>
            <div className="text-[22px] font-bold mono num mt-1">
              {loading && !funnel ? '—' : (funnel?.blocked ?? 0).toLocaleString('en-US')}
            </div>
          </button>
        </div>
      </div>

      {/* 7-Day Throughput Chart + Plain-Language Takeaways */}
      <div className="mt-6 grid md:grid-cols-3 gap-4">
        <div className="md:col-span-2 rounded-3xl p-5 sm:p-6" style={{ background: 'var(--s1)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <b className="text-[14px]">
              {locale === 'zh' ? '近 7 日：合并 vs 新提交' : 'Last 7 Days: Merged vs Opened'}
            </b>
            <div className="flex flex-wrap items-center gap-3 text-[12px]" style={{ color: 'var(--muted)' }}>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-xs inline-block"
                  style={{ background: 'var(--brand)' }}
                />
                {locale === 'zh' ? '已合并' : 'Merged'}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-xs inline-block"
                  style={{ background: 'color-mix(in srgb, var(--brand) 26%, transparent)' }}
                />
                {locale === 'zh' ? '新提交' : 'Opened'}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[11px]">
                <span
                  className="w-2.5 h-2.5 rounded-xs inline-block"
                  style={{
                    border: '1.5px dashed var(--brand)',
                    background: 'color-mix(in srgb, var(--brand) 16%, transparent)'
                  }}
                />
                {locale === 'zh' ? '今日统计中' : 'Today (live)'}
              </span>
            </div>
          </div>

          <div
            className="mt-2 select-none"
            onMouseLeave={() => setActiveBarIdx(null)}
          >
            <div className="flex items-start gap-2">
              {/* Quiet Y-Axis Scale Gutter */}
              <div
                className="w-8 sm:w-9 shrink-0 h-36 flex flex-col justify-between text-right pr-1 mono num text-[10px] leading-none"
                style={{ color: 'var(--muted)' }}
                aria-hidden="true"
              >
                <span>{maxBarValue.toLocaleString('en-US')}</span>
                <span>{Math.round(maxBarValue / 2).toLocaleString('en-US')}</span>
                <span>0</span>
              </div>

              {/* Plot Stage with Reference Gridlines & Interactive Columns */}
              <div className="flex-1 min-w-0">
                <div className="relative h-36">
                  {/* Horizontal Reference Lines */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0"
                    style={{ borderTop: '1px dashed var(--line)' }}
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-1/2"
                    style={{ borderTop: '1px dashed var(--line)' }}
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0"
                    style={{ borderBottom: '1px solid var(--line)' }}
                  />

                  <div className="relative z-10 flex items-end gap-1.5 sm:gap-2.5 h-full">
                    {(overview?.dailySeries ?? []).map((pt, idx, arr) => {
                      const mPct = Math.max(4, Math.round((pt.mergedCount / maxBarValue) * 100));
                      const oPct = Math.max(4, Math.round((pt.openedCount / maxBarValue) * 100));
                      const isLast = idx === arr.length - 1;
                      const isActive = activeBarIdx === idx;
                      const isDimmed = activeBarIdx !== null && !isActive;
                      const closedCnt = pt.closedUnmergedCount ?? 0;
                      const net =
                        typeof pt.netBacklogDelta === 'number'
                          ? pt.netBacklogDelta
                          : pt.openedCount - pt.mergedCount - closedCnt;

                      return (
                        <div
                          key={pt.date}
                          className="relative flex-1 h-full flex items-end min-w-0"
                        >
                          {/* Floating Glass Popover on Hover / Tap */}
                          {isActive ? (
                            <div
                              className="pointer-events-none absolute rounded-xl px-3 py-2 text-[11px] backdrop-blur-md z-30 whitespace-nowrap"
                              style={{
                                bottom: 'calc(100% + 6px)',
                                ...(idx <= 1
                                  ? { left: '0px' }
                                  : idx >= arr.length - 2
                                    ? { right: '0px' }
                                    : { left: '50%', transform: 'translateX(-50%)' }),
                                background: 'color-mix(in srgb, var(--s0) 96%, transparent)',
                                border: '1px solid var(--line)',
                                boxShadow: '0 12px 28px -8px rgba(5, 16, 38, 0.22)'
                              }}
                            >
                              <div className="flex items-center justify-between gap-3 mb-1">
                                <span className="font-semibold mono">
                                  {pt.date.slice(5)}
                                  {isLast ? (locale === 'zh' ? ' · 今天' : ' · Today') : ''}
                                </span>
                                <span
                                  className={`mono num px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                                    net > 0 ? 'tint-warn' : 'tint-ok'
                                  }`}
                                >
                                  {locale === 'zh' ? '积压 ' : 'Backlog '}
                                  {net > 0 ? `+${net}` : net}
                                </span>
                              </div>
                              <div className="space-y-0.5 mono num">
                                <div className="flex items-center justify-between gap-3">
                                  <span className="inline-flex items-center gap-1.5">
                                    <span
                                      className="w-2 h-2 rounded-xs inline-block"
                                      style={{ background: 'var(--brand)' }}
                                    />
                                    <span style={{ color: 'var(--muted)' }}>
                                      {locale === 'zh' ? '已合并' : 'Merged'}
                                    </span>
                                  </span>
                                  <span>
                                    <b>{pt.mergedCount.toLocaleString('en-US')}</b>
                                    {pt.mergedNewPkgCount > 0 ? (
                                      <span
                                        className="text-[10px] ml-1"
                                        style={{ color: 'var(--muted)' }}
                                      >
                                        ({locale === 'zh' ? `新包 ${pt.mergedNewPkgCount}` : `${pt.mergedNewPkgCount} new`})
                                      </span>
                                    ) : null}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-3">
                                  <span className="inline-flex items-center gap-1.5">
                                    <span
                                      className="w-2 h-2 rounded-xs inline-block"
                                      style={{
                                        background: 'color-mix(in srgb, var(--brand) 28%, transparent)'
                                      }}
                                    />
                                    <span style={{ color: 'var(--muted)' }}>
                                      {locale === 'zh' ? '新提交' : 'Opened'}
                                    </span>
                                  </span>
                                  <b>{pt.openedCount.toLocaleString('en-US')}</b>
                                </div>
                                <div className="flex items-center justify-between gap-3">
                                  <span className="inline-flex items-center gap-1.5">
                                    <span
                                      className="w-2 text-center inline-block leading-none"
                                      style={{ color: 'var(--muted)' }}
                                    >
                                      ×
                                    </span>
                                    <span style={{ color: 'var(--muted)' }}>
                                      {locale === 'zh' ? '未合关闭' : 'Closed'}
                                    </span>
                                  </span>
                                  <b>{closedCnt.toLocaleString('en-US')}</b>
                                </div>
                              </div>
                              {isLast ? (
                                <div
                                  className="mt-1.5 pt-1 text-[10px]"
                                  style={{ color: 'var(--muted)', borderTop: '1px dashed var(--line)' }}
                                >
                                  {(() => {
                                    const utcHrs = Math.max(
                                      0.5,
                                      Math.round(((Date.now() % 86400_000) / 3600_000) * 10) / 10
                                    );
                                    return locale === 'zh'
                                      ? `⏳ 今日进行中 · UTC 已过 ${utcHrs}h / 24h`
                                      : `⏳ In progress · ${utcHrs}h / 24h UTC`;
                                  })()}
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          <button
                            type="button"
                            aria-label={`${pt.date}: ${pt.mergedCount} merged, ${pt.openedCount} opened`}
                            onMouseEnter={() => setActiveBarIdx(idx)}
                            onFocus={() => setActiveBarIdx(idx)}
                            onClick={() => setActiveBarIdx((prev) => (prev === idx ? null : idx))}
                            className="w-full h-full flex items-end gap-1 px-1 rounded-t-lg border-0 cursor-pointer transition-all duration-150 outline-none"
                            style={{
                              background: isActive
                                ? 'color-mix(in srgb, var(--brand) 7%, transparent)'
                                : 'transparent',
                              opacity: isDimmed ? 0.45 : 1
                            }}
                          >
                            <div
                              className="flex-1 rounded-t-md transition-all duration-200 box-border"
                              style={
                                isLast
                                  ? {
                                      height: `${mPct}%`,
                                      background: 'color-mix(in srgb, var(--brand) 28%, transparent)',
                                      border: '1.5px dashed var(--brand)',
                                      borderBottom: 'none'
                                    }
                                  : { height: `${mPct}%`, background: 'var(--brand)' }
                              }
                            />
                            <div
                              className="flex-1 rounded-t-md transition-all duration-200 box-border"
                              style={
                                isLast
                                  ? {
                                      height: `${oPct}%`,
                                      background: 'color-mix(in srgb, var(--brand) 10%, transparent)',
                                      border: '1.5px dashed color-mix(in srgb, var(--brand) 52%, transparent)',
                                      borderBottom: 'none'
                                    }
                                  : {
                                      height: `${oPct}%`,
                                      background: 'color-mix(in srgb, var(--brand) 28%, transparent)'
                                    }
                              }
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Aligned Date Labels */}
                <div className="flex items-center gap-1.5 sm:gap-2.5 mt-2">
                  {(overview?.dailySeries ?? []).map((pt, idx, arr) => {
                    const isLast = idx === arr.length - 1;
                    const isActive = activeBarIdx === idx;
                    return (
                      <span
                        key={pt.date}
                        className="flex-1 text-center mono text-[10px] truncate transition-colors"
                        style={{
                          color: isActive ? 'var(--brand)' : isLast ? 'var(--ink)' : 'var(--muted)',
                          fontWeight: isActive ? 700 : 400
                        }}
                      >
                        {isLast ? (locale === 'zh' ? '今天*' : 'Today*') : pt.label}
                      </span>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-3xl p-5 sm:p-6 flex flex-col justify-between" style={{ background: 'var(--s1)' }}>
          <div>
            <b className="text-[14px]">
              {locale === 'zh' ? '一句话结论' : 'Plain-English Summary'}
            </b>
            <ul className="mt-3.5 space-y-3 text-[13px] leading-relaxed">
              <li>
                ⚡{' '}
                {locale === 'zh' ? (
                  (overview?.velocity.p50UpdateMinutes ?? 75) <= 240 ? (
                    <>
                      老包版本更新几乎<b>随到随审</b>，中位耗时{' '}
                      <b>{formatDuration(overview?.velocity.p50UpdateMinutes ?? 75, locale)}</b>。
                    </>
                  ) : (
                    <>
                      老包版本更新快车道当前仅{' '}
                      <b className="mono">{(funnel?.moderatorUpdate ?? 20).toLocaleString('en-US')}</b>{' '}
                      个在排，近期合并中位耗时{' '}
                      <b>{formatDuration(overview?.velocity.p50UpdateMinutes ?? 75, locale)}</b>。
                    </>
                  )
                ) : (
                  <>
                    Existing package updates merge quickly — median{' '}
                    <b>{formatDuration(overview?.velocity.p50UpdateMinutes ?? 75, locale)}</b>.
                  </>
                )}
              </li>
              <li>
                🌱{' '}
                {locale === 'zh' ? (
                  <>
                    新软件首次收录积压{' '}
                    <b className="mono">
                      {(funnel?.moderatorNewPkg ?? 4940).toLocaleString('en-US')}
                    </b>{' '}
                    个，近 7 天合并了 <b className="mono">{overview?.velocity.mergedNewPkg7d ?? 78}</b> 个。
                  </>
                ) : (
                  <>
                    New-package backlog stands at{' '}
                    <b className="mono">
                      {(funnel?.moderatorNewPkg ?? 4940).toLocaleString('en-US')}
                    </b>{' '}
                    ({overview?.velocity.mergedNewPkg7d ?? 78} merged in 7d).
                  </>
                )}
              </li>
              <li>
                📈{' '}
                {locale === 'zh' ? (
                  <>
                    近 7 日积压净变化{' '}
                    <b
                      className="mono"
                      style={{ color: net7d > 0 ? 'var(--warn)' : 'var(--ok)' }}
                    >
                      {net7d > 0 ? `+${net7d}` : net7d}
                    </b>
                    ，{net7d > 0 ? '总队列仍在小幅增长。' : '总队列正在净消化。'}
                  </>
                ) : (
                  <>
                    7-day net backlog change:{' '}
                    <b
                      className="mono"
                      style={{ color: net7d > 0 ? 'var(--warn)' : 'var(--ok)' }}
                    >
                      {net7d > 0 ? `+${net7d}` : net7d}
                    </b>
                    .
                  </>
                )}
              </li>
            </ul>
          </div>

          <button
            type="button"
            onClick={() => onNavigate({ name: 'pr', num: 482214 })}
            className="mt-5 text-left text-[12px] font-semibold cursor-pointer hover:underline"
            style={{ color: 'var(--brand)' }}
          >
            {locale === 'zh'
              ? '示例：查看 #482214 新包排队详情 →'
              : 'Example: Inspect PR #482214 →'}
          </button>
        </div>
      </div>

      {/* Live Full-Repo Searchable & Paginated Queue Table */}
      <div
        ref={tableTopRef}
        className="mt-6 rounded-3xl overflow-hidden"
        style={{ background: 'var(--s1)' }}
      >
        <div
          className="px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3"
          style={{ borderBottom: '1px solid var(--line)' }}
        >
          <div className="flex items-center gap-1.5 text-[12px] overflow-x-auto no-scrollbar max-w-full">
            {(
              [
                ['all', locale === 'zh' ? '全部' : 'All'],
                ['update', locale === 'zh' ? '⚡ 更新快车道' : '⚡ Fast Updates'],
                ['newpkg', locale === 'zh' ? '🌱 新包慢车道' : '🌱 New Packages'],
                ['validating', locale === 'zh' ? '⏳ 验证中' : '⏳ Validating'],
                ['publishing', locale === 'zh' ? '✓ 已批待发' : '✓ Approved'],
                ['blocked', locale === 'zh' ? '⚠ 需修复' : '⚠ Needs Fix']
              ] as const
            ).map(([key, label]) => {
              const active = filter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => applyFilter(key)}
                  className="px-3 py-1 rounded-full whitespace-nowrap font-medium cursor-pointer transition-colors"
                  style={{
                    background: active ? 'var(--brand)' : 'var(--s0)',
                    color: active ? '#FFFFFF' : 'var(--ink)'
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div
              className="relative flex-1 sm:w-56 flex items-center rounded-lg"
              style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
            >
              <input
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setPage(1);
                }}
                placeholder={
                  locale === 'zh'
                    ? '搜全量 PR：包名 / #PR / @作者…'
                    : 'Search all PRs, #num, @author…'
                }
                className="w-full h-8 pl-3 pr-7 text-[12px] bg-transparent outline-none"
              />
              {keyword ? (
                <button
                  type="button"
                  onClick={() => {
                    setKeyword('');
                    setPage(1);
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 text-[11px] opacity-60 hover:opacity-100 cursor-pointer"
                >
                  ✕
                </button>
              ) : null}
            </div>

            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as QueueSort);
                setPage(1);
              }}
              aria-label="Sort queue"
              className="h-8 px-2.5 rounded-lg text-[12px] outline-none cursor-pointer shrink-0"
              style={{ background: 'var(--s0)', border: '1px solid var(--line)', color: 'var(--ink)' }}
            >
              <option value="rank">{locale === 'zh' ? '按排队位次' : 'By Rank'}</option>
              <option value="wait_desc">{locale === 'zh' ? '等待最久优先' : 'Oldest First'}</option>
              <option value="newest">{locale === 'zh' ? '最新提交优先' : 'Newest First'}</option>
            </select>
          </div>
        </div>

        <div className={queueLoading && displayItems.length > 0 ? 'opacity-60 transition-opacity' : ''}>
          {queueLoading && displayItems.length === 0 ? (
            <div className="p-6 space-y-2.5">
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-12 rounded-xl skeleton" />
              ))}
            </div>
          ) : displayItems.length === 0 ? (
            <div className="py-12 text-center text-[13px]" style={{ color: 'var(--muted)' }}>
              {locale === 'zh'
                ? '没有找到匹配的在审 PR，请检查关键词或尝试直接输入 #PR 编号。'
                : 'No matching open PRs found in microsoft/winget-pkgs.'}
            </div>
          ) : (
            displayItems.map((item) => {
              const eta = formatEtaRange(item, locale);
              const verDiff =
                item.publishedVersion && item.targetVersion && item.publishedVersion !== item.targetVersion
                  ? `${item.publishedVersion} → ${item.targetVersion}`
                  : item.lane === 'newpkg'
                    ? `${locale === 'zh' ? '新包' : 'New'} ${item.targetVersion ?? ''}`
                    : item.targetVersion ?? item.title;

              return (
                <div
                  key={item.prNumber}
                  onClick={() => onNavigate({ name: 'pr', num: item.prNumber })}
                  className="px-4 sm:px-6 py-3.5 flex items-center gap-3 sm:gap-4 card-hover cursor-pointer"
                  style={{ borderBottom: '1px solid var(--line)' }}
                >
                  <QueueRowBadge pr={item} locale={locale} />

                  <SpaLink
                    to={{ name: 'pr', num: item.prNumber }}
                    locale={locale}
                    onNavigate={onNavigate}
                    stopPropagation
                    className="flex-1 min-w-0"
                  >
                    <b className="truncate block text-[14px]">
                      {item.packageName ?? item.packageId}
                    </b>
                    <span className="mono text-[12px] truncate block" style={{ color: 'var(--muted)' }}>
                      {verDiff}
                    </span>
                  </SpaLink>

                  <SpaLink
                    to={{ name: 'pr', num: item.prNumber }}
                    locale={locale}
                    onNavigate={onNavigate}
                    stopPropagation
                    className="hidden sm:block mono text-[12px] shrink-0"
                    style={{ color: 'var(--brand)' }}
                  >
                    #{item.prNumber}
                  </SpaLink>

                  <SpaLink
                    to={{ name: 'author', handle: item.author }}
                    locale={locale}
                    onNavigate={onNavigate}
                    stopPropagation
                    className="hidden md:block text-[12px] w-28 truncate text-left hover:underline cursor-pointer shrink-0"
                    style={{ color: 'var(--muted)' }}
                  >
                    @{item.author}
                  </SpaLink>

                  <div className="text-right shrink-0 w-20 sm:w-24">
                    <div className="mono text-[12px] font-medium">{eta.full}</div>
                    <div className="text-[11px] sm:hidden" style={{ color: 'var(--muted)' }}>
                      {formatRelativeAgo(item.createdAt, locale)}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Bottom Pagination Footer */}
        {queueData && queueData.total > 0 ? (
          <div className="px-4 sm:px-6 py-4">
            <PaginationBar
              page={queueData.page}
              totalPages={queueData.totalPages}
              totalItems={queueData.total}
              locale={locale}
              loading={queueLoading}
              note={
                filter !== 'all' && queueData.total > 1000
                  ? locale === 'zh'
                    ? 'GitHub 搜索接口最多翻阅前 1,000 条，可直接搜包名精准定位'
                    : 'GitHub Search caps at 1,000 items; type a keyword to narrow down'
                  : undefined
              }
              onPageChange={handlePageChange}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
