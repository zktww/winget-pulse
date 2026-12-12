import { useEffect, useMemo, useState } from 'react';
import type { DailyThroughputPoint, OverviewResponse, PrLane } from '../../shared/types';
import {
  formatDuration,
  formatRelativeAgo,
  PRESET_PACKS,
  type Locale
} from '../i18n';
import { CopyButton } from '../components/CopyButton';
import { AppAvatar } from '../components/AppAvatar';
import { SpaLink } from '../components/SpaLink';
import { trackEvent } from '../lib/analytics';
import type { RouteState } from '../lib/router';

export interface WatchedPrEntry {
  prNumber: number;
  packageId: string;
  targetVersion: string | null;
  lastStage: string;
  lastRank: number | null;
  laneTotal?: number | null;
  lane?: PrLane;
  mergedAt?: string | null;
  cdnSynced?: boolean;
  initialRank?: number | null;
}

interface HomeViewProps {
  overview: OverviewResponse | null;
  loading: boolean;
  locale: Locale;
  watchedPrs: WatchedPrEntry[];
  onOpenPalette: (initialQuery?: string) => void;
  onNavigate: (route: RouteState) => void;
  onSelectPresetPack: (ids: string[], presetKey?: string) => void;
  onToast: (msg: string) => void;
}

interface PulsePointGeo {
  x: number;
  y: number;
  xPct: number;
  yPct: number;
}

function buildPulseSvgGeometry(series: DailyThroughputPoint[] | undefined): {
  solidLinePath: string;
  partialLinePath: string;
  areaPath: string;
  endY: number;
  pts: PulsePointGeo[];
  peakVal: number;
  avgVal: number;
} {
  if (!series || series.length < 2) {
    const linePath =
      'M0 70 C 60 68, 110 40, 166 46 S 270 88, 333 84 S 430 30, 500 58 S 610 96, 666 72 S 780 18, 833 34 S 950 52, 1000 40';
    return {
      solidLinePath: linePath,
      partialLinePath: '',
      areaPath: `${linePath} L 1000 110 L 0 110 Z`,
      endY: 40,
      pts: [],
      peakVal: 0,
      avgVal: 0
    };
  }

  // Compute daily average over completed 24h days so partial "Today" never skews daily average downward
  const values = series.map((d) => d.mergedCount);
  const completedValues = values.length > 1 ? values.slice(0, -1) : values;
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const span = Math.max(40, maxV - minV);
  const completedSum = completedValues.reduce((acc, v) => acc + v, 0);

  const pts: PulsePointGeo[] = values.map((v, i) => {
    const x = Math.round(32 + (i / (values.length - 1)) * 936);
    const norm = (v - minV) / span;
    const y = Math.round(86 - norm * 64);
    return {
      x,
      y,
      xPct: Number((x / 10).toFixed(2)),
      yPct: Number(((y / 110) * 100).toFixed(2))
    };
  });

  let solidD = `M 0 ${pts[0].y} L ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 2; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx1 = Math.round(p0.x + (p1.x - p0.x) * 0.45);
    const cx2 = Math.round(p0.x + (p1.x - p0.x) * 0.55);
    solidD += ` C ${cx1} ${p0.y}, ${cx2} ${p1.y}, ${p1.x} ${p1.y}`;
  }

  const prev = pts[pts.length - 2];
  const last = pts[pts.length - 1];
  const lastCx1 = Math.round(prev.x + (last.x - prev.x) * 0.45);
  const lastCx2 = Math.round(prev.x + (last.x - prev.x) * 0.55);
  const partialSeg = ` C ${lastCx1} ${prev.y}, ${lastCx2} ${last.y}, ${last.x} ${last.y} L 1000 ${last.y}`;
  const partialLinePath = `M ${prev.x} ${prev.y}${partialSeg}`;
  const fullLine = `${solidD}${partialSeg}`;

  return {
    solidLinePath: solidD,
    partialLinePath,
    areaPath: `${fullLine} L 1000 110 L 0 110 Z`,
    endY: last.y,
    pts,
    peakVal: maxV,
    avgVal: Math.round(completedSum / completedValues.length)
  };
}

const HOT_CHIPS: Array<{ label: string; route: RouteState; mono?: boolean }> = [
  { label: 'Obsidian', route: { name: 'package', id: 'Obsidian.Obsidian' } },
  { label: 'VS Code', route: { name: 'package', id: 'Microsoft.VisualStudioCode' } },
  { label: 'PowerToys', route: { name: 'package', id: 'Microsoft.PowerToys' } },
  { label: '7-Zip', route: { name: 'package', id: '7zip.7zip' } },
  { label: 'Git', route: { name: 'package', id: 'Git.Git' } },
  { label: '#482214', route: { name: 'pr', num: 482214 }, mono: true }
];

export function HomeView({
  overview,
  loading,
  locale,
  watchedPrs,
  onOpenPalette,
  onNavigate,
  onSelectPresetPack,
  onToast
}: HomeViewProps) {
  const [activePulseIdx, setActivePulseIdx] = useState<number | null>(null);
  const pulseSeries = overview?.dailySeries ?? [];
  const pulseGeo = useMemo(() => buildPulseSvgGeometry(pulseSeries), [pulseSeries]);
  const activePulseDay =
    activePulseIdx !== null && pulseSeries[activePulseIdx] ? pulseSeries[activePulseIdx] : null;
  const activePulseGeoPt =
    activePulseIdx !== null && pulseGeo.pts[activePulseIdx] ? pulseGeo.pts[activePulseIdx] : null;

  const updateHoursStr = useMemo(() => {
    const mins = overview?.velocity.p50UpdateMinutes ?? 72;
    if (mins < 60) return { num: `≈${mins}`, unit: locale === 'zh' ? '分钟' : 'min' };
    const hrs = (mins / 60).toFixed(1).replace(/\.0$/, '');
    return { num: `≈${hrs}`, unit: locale === 'zh' ? '小时' : 'hrs' };
  }, [overview?.velocity.p50UpdateMinutes, locale]);

  const newPkgRangeStr = useMemo(() => {
    const minD = overview?.velocity.newPkgEtaMinDays ?? 9;
    const maxD = overview?.velocity.newPkgEtaMaxDays ?? 26;
    return `${minD}–${maxD}`;
  }, [overview?.velocity.newPkgEtaMinDays, overview?.velocity.newPkgEtaMaxDays]);

  const netDelta24h = overview?.velocity.netDelta24h ?? 0;
  const netDeltaText = netDelta24h > 0 ? `+${netDelta24h}` : `${netDelta24h}`;

  const [badgeMode, setBadgeMode] = useState<'pkg' | 'pr'>('pkg');
  const [badgeStyle, setBadgeStyle] = useState<'flat' | 'flat-square'>('flat');
  const [badgeInput, setBadgeInput] = useState<string>('');
  const [debouncedInput, setDebouncedInput] = useState<string>('');

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedInput(badgeInput), 300);
    return () => window.clearTimeout(t);
  }, [badgeInput]);

  const resolveBadgeSpec = (
    mode: 'pkg' | 'pr',
    raw: string,
    style: 'flat' | 'flat-square'
  ) => {
    const trimmed = raw.trim();
    const styleQs = style === 'flat-square' ? '?style=flat-square' : '';
    const prMatch = trimmed.match(/^#?(\d{3,7})$/);
    if (mode === 'pr' || prMatch) {
      const num = prMatch ? prMatch[1] : trimmed.replace(/[^0-9]/g, '') || '482214';
      return {
        kind: 'pr' as const,
        previewSrc: `/badge/pr/${num}.svg${styleQs}`,
        markdown: `[![WinGet](https://winget.zktww.cn/badge/pr/${num}.svg${styleQs})](https://winget.zktww.cn/pr/${num})`
      };
    }
    const pkgId = trimmed.replace(/[^A-Za-z0-9._+-]/g, '') || 'Git.Git';
    const enc = encodeURIComponent(pkgId);
    return {
      kind: 'pkg' as const,
      previewSrc: `/badge/pkg/${enc}.svg${styleQs}`,
      markdown: `[![WinGet](https://winget.zktww.cn/badge/pkg/${enc}.svg${styleQs})](https://winget.zktww.cn/p/${enc})`
    };
  };

  const instantBadge = resolveBadgeSpec(badgeMode, badgeInput, badgeStyle);
  const previewBadge = resolveBadgeSpec(badgeMode, debouncedInput, badgeStyle);

  return (
    <div>
      {/* ============ HERO ============ */}
      <section className="hero-glow">
        <div className="max-w-3xl mx-auto px-4 sm:px-5 pt-12 sm:pt-16 pb-9 sm:pb-11 text-center">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[12px] mb-5 sm:mb-6 tint-brand">
            <span
              className="w-1.5 h-1.5 rounded-full live"
              style={{ background: 'var(--brand)' }}
            />
            {overview ? (
              <span>
                {locale === 'zh' ? '正在追踪 ' : 'Tracking '}
                <b className="mono num">{overview.cdnMeta.totalPackages.toLocaleString('en-US')}</b>
                {locale === 'zh' ? ' 个软件 · ' : ' apps · '}
                <b className="mono num">{overview.funnel.totalOpen.toLocaleString('en-US')}</b>
                {locale === 'zh' ? ' 个在审 PR' : ' open PRs'}
              </span>
            ) : (
              <span>
                {locale === 'zh'
                  ? '正在同步微软官方 source2.msix 与 GitHub 审核流…'
                  : 'Syncing Microsoft CDN & GitHub PR pipeline…'}
              </span>
            )}
          </div>

          <h1 className="text-[32px] sm:text-[46px] font-bold leading-[1.14] tracking-[-0.03em]">
            {locale === 'zh' ? (
              <>
                找 Windows 软件，
                <br className="sm:hidden" />看{' '}
                <span style={{ color: 'var(--brand)' }}>WinGet</span> 审核进度。
              </>
            ) : (
              <>
                Find Windows Apps.
                <br className="sm:hidden" /> Track{' '}
                <span style={{ color: 'var(--brand)' }}>WinGet</span> Reviews.
              </>
            )}
          </h1>

          <p
            className="mt-3.5 sm:mt-4 text-[14px] sm:text-[15px] max-w-xl mx-auto"
            style={{ color: 'var(--muted)' }}
          >
            {locale === 'zh'
              ? '一键复制安装命令、生成可分享批量装机单，或输入 PR 号查看还要等多久。'
              : 'Copy winget install commands, build shareable DSC setup packs, or check your exact PR queue ETA.'}
          </p>

          {/* Search Trigger Bar */}
          <button
            type="button"
            onClick={() => onOpenPalette('')}
            className="mt-7 sm:mt-8 w-full flex items-center gap-3 h-13 sm:h-14 px-4 sm:px-5 rounded-2xl text-left text-[14px] sm:text-[15px] cursor-pointer transition-shadow"
            style={{
              background: 'var(--s0)',
              border: '1.5px solid var(--line)',
              boxShadow: '0 16px 40px -20px color-mix(in srgb, var(--brand) 55%, transparent)'
            }}
          >
            <span className="text-[18px] shrink-0" style={{ color: 'var(--brand)' }}>
              ⌕
            </span>
            <span className="flex-1 truncate" style={{ color: 'var(--muted)' }}>
              {locale === 'zh'
                ? '搜软件名、包 ID、PR 号 (#482214) 或 @用户名'
                : 'Search software, package ID, PR (#482214), or @author'}
            </span>
            <kbd
              className="hidden sm:inline-block mono px-2 py-1 rounded-md text-[12px] shrink-0"
              style={{ background: 'var(--s1)', color: 'var(--muted)' }}
            >
              ⌘K
            </kbd>
          </button>

          {/* Popular Quick Chips */}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[12px]">
            <span style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '热门：' : 'Popular:'}
            </span>
            {HOT_CHIPS.map((chip) => (
              <SpaLink
                key={chip.label}
                to={chip.route}
                locale={locale}
                onNavigate={onNavigate}
                className={`px-2.5 py-1 rounded-full card-hover cursor-pointer ${chip.mono ? 'mono' : ''}`}
                style={{ background: 'var(--s1)' }}
              >
                {chip.label}
              </SpaLink>
            ))}
            <SpaLink
              to={{ name: 'packages' }}
              locale={locale}
              onNavigate={onNavigate}
              className="px-2.5 py-1 rounded-full card-hover cursor-pointer font-medium"
              style={{ color: 'var(--brand)', background: 'var(--s1)' }}
            >
              {locale === 'zh' ? '全部软件库 →' : 'All Apps →'}
            </SpaLink>
          </div>
        </div>
      </section>

      {/* ============ WATCHED PRS (RETENTION STRIP) ============ */}
      {watchedPrs.length > 0 ? (
        <section className="max-w-6xl mx-auto px-4 sm:px-5 mb-5">
          <div
            className="rounded-2xl px-4 py-3 flex flex-wrap items-center gap-2.5 text-[12px]"
            style={{ background: 'var(--s1)' }}
          >
            <span className="font-semibold">
              🔔 {locale === 'zh' ? '我关注的 PR：' : 'Watched PRs:'}
            </span>
            {watchedPrs.map((w) => {
              const rankGain =
                typeof w.initialRank === 'number' &&
                typeof w.lastRank === 'number' &&
                w.initialRank > w.lastRank
                  ? w.initialRank - w.lastRank
                  : 0;
              return (
                <SpaLink
                  key={w.prNumber}
                  to={{ name: 'pr', num: w.prNumber }}
                  locale={locale}
                  onNavigate={onNavigate}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full card-hover cursor-pointer"
                  style={{ background: 'var(--s0)' }}
                >
                  <span className="mono font-semibold" style={{ color: 'var(--brand)' }}>
                    #{w.prNumber}
                  </span>
                  <span className="truncate max-w-[160px]">{w.packageId}</span>
                  {w.cdnSynced ? (
                    <span className="mono text-[11px] tint-ok px-1.5 rounded font-medium">
                      {locale === 'zh' ? '✓ 已上线' : '✓ Published'}
                    </span>
                  ) : w.lastStage === 'publishing' ? (
                    <span className="mono text-[11px] tint-ok px-1.5 rounded font-medium">
                      {locale === 'zh' ? '✓ 待发布' : '✓ Approved'}
                    </span>
                  ) : w.lastStage === 'blocked' ? (
                    <span className="mono text-[11px] tint-err px-1.5 rounded font-medium">
                      {locale === 'zh' ? '⚠ 需修复' : '⚠ Needs Fix'}
                    </span>
                  ) : w.lastStage === 'validating' ? (
                    <span className="mono text-[11px] tint-brand px-1.5 rounded font-medium">
                      {locale === 'zh' ? '⏳ 验证中' : '⏳ CI'}
                    </span>
                  ) : w.lastRank ? (
                    <>
                      <span
                        className={`mono text-[11px] ${
                          w.lane === 'update' ? 'tint-brand' : 'tint-warn'
                        } px-1.5 rounded`}
                      >
                        #{w.lastRank.toLocaleString('en-US')}
                        {w.laneTotal ? (
                          <span className="opacity-70">
                            /{w.laneTotal.toLocaleString('en-US')}
                          </span>
                        ) : null}
                      </span>
                      {rankGain > 0 ? (
                        <span
                          className="mono text-[10.5px] tint-ok px-1.5 rounded font-semibold"
                          title={
                            locale === 'zh'
                              ? `自关注起已前进 ${rankGain.toLocaleString('en-US')} 位`
                              : `Moved up ${rankGain.toLocaleString('en-US')} spots since watched`
                          }
                        >
                          ↑{rankGain.toLocaleString('en-US')}
                        </span>
                      ) : null}
                    </>
                  ) : null}
                </SpaLink>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* ============ ECOSYSTEM PULSE STRIP ============ */}
      <section className="max-w-6xl mx-auto px-4 sm:px-5">
        <div className="rounded-3xl p-5 sm:p-8" style={{ background: 'var(--s1)' }}>
          <div className="flex items-center justify-between gap-2 mb-5">
            <div className="flex items-center gap-2 text-[13px] font-semibold">
              <span
                className="w-2 h-2 rounded-full live"
                style={{ background: 'var(--ok)' }}
              />
              <span>{locale === 'zh' ? '生态脉搏' : 'Ecosystem Pulse'}</span>
              <span className="mono text-[11px] px-1.5 py-0.5 rounded tint-ok">LIVE</span>
            </div>
            <SpaLink
              to={{ name: 'queue' }}
              locale={locale}
              onNavigate={onNavigate}
              className="text-[12px] font-semibold cursor-pointer hover:underline"
              style={{ color: 'var(--brand)' }}
            >
              {locale === 'zh' ? '查看队列雷达 →' : 'Open Queue Radar →'}
            </SpaLink>
          </div>

          {loading && !overview ? (
            <div className="grid sm:grid-cols-3 gap-6">
              {[0, 1, 2].map((k) => (
                <div key={k} className="space-y-2">
                  <div className="h-3.5 w-28 rounded skeleton" />
                  <div className="h-9 w-36 rounded-lg skeleton" />
                  <div className="h-3.5 w-32 rounded skeleton" />
                </div>
              ))}
            </div>
          ) : (
            <div className="grid sm:grid-cols-3 gap-5 sm:gap-6">
              <div>
                <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh' ? '版本更新上线需要' : 'Version Update ETA'}
                </div>
                <div className="mt-1 text-[32px] sm:text-[36px] font-bold mono num leading-tight">
                  {updateHoursStr.num}
                  <span className="text-[15px] sm:text-[16px] font-medium ml-1 font-sans">
                    {updateHoursStr.unit}
                  </span>
                </div>
                <div className="text-[12px] mt-0.5" style={{ color: 'var(--ok)' }}>
                  ⚡{' '}
                  {locale === 'zh'
                    ? `快车道 · 仅 ${(overview?.funnel.moderatorUpdate ?? 18).toLocaleString('en-US')} 个在排`
                    : `Fast lane · ${(overview?.funnel.moderatorUpdate ?? 18).toLocaleString('en-US')} queued`}
                </div>
              </div>

              <div>
                <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh' ? '新软件首次收录需要' : 'New Package Inclusion'}
                </div>
                <div className="mt-1 text-[32px] sm:text-[36px] font-bold mono num leading-tight">
                  {newPkgRangeStr}
                  <span className="text-[15px] sm:text-[16px] font-medium ml-1 font-sans">
                    {locale === 'zh' ? '天' : 'days'}
                  </span>
                </div>
                <div className="text-[12px] mt-0.5" style={{ color: 'var(--warn)' }}>
                  🌱{' '}
                  {locale === 'zh'
                    ? `慢车道 · ${(overview?.funnel.moderatorNewPkg ?? 4940).toLocaleString('en-US')} 个在排`
                    : `Slow lane · ${(overview?.funnel.moderatorNewPkg ?? 4940).toLocaleString('en-US')} queued`}
                </div>
              </div>

              <div>
                <div className="text-[12px]" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh' ? '过去 24 小时合并' : 'Merged in Last 24h'}
                </div>
                <div className="mt-1 text-[32px] sm:text-[36px] font-bold mono num leading-tight">
                  {(overview?.velocity.merged24h ?? 0).toLocaleString('en-US')}
                  <span className="text-[15px] sm:text-[16px] font-medium ml-1 font-sans">
                    {locale === 'zh' ? '个' : 'PRs'}
                  </span>
                </div>
                <div className="text-[12px] mt-0.5 flex flex-wrap items-center gap-x-1.5" style={{ color: 'var(--muted)' }}>
                  <span>
                    {locale === 'zh'
                      ? `新提 ${(overview?.velocity.opened24h ?? 0).toLocaleString('en-US')} · 关闭 ${(overview?.velocity.closedUnmerged24h ?? 0).toLocaleString('en-US')} ·`
                      : `Opened ${(overview?.velocity.opened24h ?? 0).toLocaleString('en-US')} · Closed ${(overview?.velocity.closedUnmerged24h ?? 0).toLocaleString('en-US')} ·`}
                  </span>
                  <span
                    className="mono num font-medium"
                    style={{ color: netDelta24h > 0 ? 'var(--warn)' : 'var(--ok)' }}
                  >
                    {locale === 'zh' ? `积压 ${netDeltaText}` : `Backlog ${netDeltaText}`}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Interactive Signature Pulse Chart */}
          <div
            className="mt-5 sm:mt-6 pt-4"
            style={{ borderTop: '1px solid var(--line)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] mb-1.5">
              <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--muted)' }}>
                <span
                  className="w-2.5 h-0.5 rounded-full inline-block"
                  style={{ background: '#318EFD' }}
                />
                {locale === 'zh' ? '近 7 日每日合并趋势' : '7-Day Daily Merge Trend'}
              </span>
              {pulseGeo.peakVal > 0 ? (
                <span className="mono num" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh'
                    ? `峰值 ${pulseGeo.peakVal.toLocaleString('en-US')} · 满日均 ${pulseGeo.avgVal.toLocaleString('en-US')}/天 · 虚线=今日进行中`
                    : `Peak ${pulseGeo.peakVal.toLocaleString('en-US')} · Avg ${pulseGeo.avgVal.toLocaleString('en-US')}/d · Dashed = Today`}
                </span>
              ) : null}
            </div>

            <div
              className="relative h-[84px] sm:h-[96px] select-none"
              onMouseLeave={() => setActivePulseIdx(null)}
            >
              {/* Subtle reference lines */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-[20%]"
                style={{ borderTop: '1px dashed color-mix(in srgb, var(--line) 85%, transparent)' }}
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-[62%]"
                style={{ borderTop: '1px dashed color-mix(in srgb, var(--line) 85%, transparent)' }}
              />

              <svg
                viewBox="0 0 1000 110"
                className="w-full h-full"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="wp-pg" x1="0" x2="1">
                    <stop offset="0" stopColor="#155CE8" stopOpacity="0.34" />
                    <stop offset="1" stopColor="#318EFD" />
                  </linearGradient>
                  <linearGradient id="wp-pf" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0" stopColor="#318EFD" stopOpacity="0.22" />
                    <stop offset="1" stopColor="#318EFD" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path d={pulseGeo.areaPath} fill="url(#wp-pf)" />
                <path
                  className="pulse-path"
                  d={pulseGeo.solidLinePath}
                  fill="none"
                  stroke="url(#wp-pg)"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                {pulseGeo.partialLinePath ? (
                  <path
                    d={pulseGeo.partialLinePath}
                    fill="none"
                    stroke="#318EFD"
                    strokeWidth="2.8"
                    strokeDasharray="7 5"
                    strokeLinecap="round"
                    opacity="0.82"
                  />
                ) : null}
              </svg>

              {/* Crisp HTML nodes, crosshair & floating popover */}
              <div className="pointer-events-none absolute inset-0">
                {pulseGeo.pts.map((pt, idx) => {
                  const isLast = idx === pulseGeo.pts.length - 1;
                  const isActive = activePulseIdx === idx;
                  return (
                    <span
                      key={idx}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform duration-150 ${
                        isLast && activePulseIdx === null ? 'pulse-dot' : ''
                      }`}
                      style={{
                        left: `${pt.xPct}%`,
                        top: `${pt.yPct}%`,
                        width: isActive ? '11px' : isLast ? '8px' : '5.5px',
                        height: isActive ? '11px' : isLast ? '8px' : '5.5px',
                        background: isActive || isLast ? '#318EFD' : 'var(--s0)',
                        border: isActive ? '2px solid var(--s0)' : '1.5px solid #318EFD',
                        boxShadow: isActive
                          ? '0 0 0 4px color-mix(in srgb, var(--brand) 22%, transparent)'
                          : 'none',
                        zIndex: isActive ? 15 : 5
                      }}
                    />
                  );
                })}

                {activePulseDay && activePulseGeoPt ? (
                  <>
                    <div
                      className="absolute top-0 bottom-0 -translate-x-1/2"
                      style={{
                        left: `${activePulseGeoPt.xPct}%`,
                        borderLeft: '1px dashed color-mix(in srgb, var(--brand) 52%, transparent)'
                      }}
                    />
                    <div
                      className="absolute rounded-xl px-3 py-2 text-[11px] backdrop-blur-md z-20 whitespace-nowrap"
                      style={{
                        bottom: 'calc(100% + 6px)',
                        ...(activePulseIdx === 0
                          ? { left: '0px' }
                          : activePulseIdx === pulseSeries.length - 1
                            ? { right: '0px' }
                            : {
                                left: `${activePulseGeoPt.xPct}%`,
                                transform: 'translateX(-50%)'
                              }),
                        background: 'color-mix(in srgb, var(--s0) 95%, transparent)',
                        border: '1px solid var(--line)',
                        boxShadow: '0 12px 28px -8px rgba(5, 16, 38, 0.22)'
                      }}
                    >
                      <div className="flex items-center justify-between gap-3 mb-1">
                        <span className="font-semibold mono">
                          {activePulseDay.date.slice(5)}
                          {activePulseIdx === pulseSeries.length - 1
                            ? locale === 'zh'
                              ? ' · 今天'
                              : ' · Today'
                            : ''}
                        </span>
                        {(() => {
                          const closedCnt = activePulseDay.closedUnmergedCount ?? 0;
                          const net =
                            typeof activePulseDay.netBacklogDelta === 'number'
                              ? activePulseDay.netBacklogDelta
                              : activePulseDay.openedCount - activePulseDay.mergedCount - closedCnt;
                          return (
                            <span
                              className={`mono num px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                                net > 0 ? 'tint-warn' : 'tint-ok'
                              }`}
                            >
                              {locale === 'zh' ? '积压 ' : 'Backlog '}
                              {net > 0 ? `+${net}` : net}
                            </span>
                          );
                        })()}
                      </div>
                      <div className="flex items-center gap-2.5 mono num">
                        <span>
                          <span style={{ color: '#318EFD' }}>●</span>{' '}
                          <span style={{ color: 'var(--muted)' }}>
                            {locale === 'zh' ? '合并 ' : 'Merged '}
                          </span>
                          <b>{activePulseDay.mergedCount.toLocaleString('en-US')}</b>
                        </span>
                        <span>
                          <span style={{ color: 'var(--muted)' }}>○ </span>
                          <span style={{ color: 'var(--muted)' }}>
                            {locale === 'zh' ? '新提 ' : 'Opened '}
                          </span>
                          <b>{activePulseDay.openedCount.toLocaleString('en-US')}</b>
                        </span>
                        <span>
                          <span style={{ color: 'var(--muted)' }}>× </span>
                          <span style={{ color: 'var(--muted)' }}>
                            {locale === 'zh' ? '关闭 ' : 'Closed '}
                          </span>
                          <b>{(activePulseDay.closedUnmergedCount ?? 0).toLocaleString('en-US')}</b>
                        </span>
                      </div>
                      {activePulseIdx === pulseSeries.length - 1 ? (
                        <div className="mt-1 pt-1 text-[10px]" style={{ color: 'var(--muted)', borderTop: '1px dashed var(--line)' }}>
                          {(() => {
                            const utcHrs = Math.max(0.5, Math.round(((Date.now() % 86400_000) / 3600_000) * 10) / 10);
                            return locale === 'zh'
                              ? `⏳ 今日进行中 · UTC 00:00 起已统计 ${utcHrs}h / 24h`
                              : `⏳ In progress · ${utcHrs}h / 24h UTC elapsed`;
                          })()}
                        </div>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </div>

              {/* 7 full-height scrubbing columns (hover + mobile tap) */}
              {pulseSeries.length >= 2 ? (
                <div
                  className="absolute inset-0 grid z-10"
                  style={{ gridTemplateColumns: `repeat(${pulseSeries.length}, minmax(0, 1fr))` }}
                >
                  {pulseSeries.map((pt, idx) => (
                    <button
                      key={pt.date}
                      type="button"
                      aria-label={`${pt.date}: ${pt.mergedCount} merged, ${pt.openedCount} opened`}
                      onMouseEnter={() => setActivePulseIdx(idx)}
                      onFocus={() => setActivePulseIdx(idx)}
                      onClick={() => setActivePulseIdx((prev) => (prev === idx ? null : idx))}
                      className="h-full w-full cursor-crosshair bg-transparent border-0 p-0 outline-none"
                    />
                  ))}
                </div>
              ) : null}
            </div>

            <div
              className="grid text-[11px] mono mt-1.5"
              style={{
                gridTemplateColumns:
                  pulseSeries.length >= 2
                    ? `repeat(${pulseSeries.length}, minmax(0, 1fr))`
                    : 'repeat(4, minmax(0, 1fr))',
                color: 'var(--muted)'
              }}
            >
              {pulseSeries.length >= 2 ? (
                pulseSeries.map((pt, idx) => {
                  const isLast = idx === pulseSeries.length - 1;
                  const isActive = activePulseIdx === idx;
                  const hideOnMobile = !isActive && !isLast && idx % 2 === 1;
                  return (
                    <span
                      key={pt.date}
                      className={`${
                        idx === 0
                          ? 'text-left'
                          : isLast
                            ? 'text-right'
                            : 'text-center'
                      } ${hideOnMobile ? 'hidden sm:inline' : ''}`}
                      style={{
                        color: isActive ? 'var(--brand)' : isLast ? 'var(--ink)' : 'var(--muted)',
                        fontWeight: isActive ? 700 : 400
                      }}
                    >
                      {isLast ? (locale === 'zh' ? '今天 (实时)' : 'Today*') : pt.label}
                    </span>
                  );
                })
              ) : (
                <>
                  <span>-6d</span>
                  <span className="text-center">-4d</span>
                  <span className="text-center">-2d</span>
                  <span className="text-right">{locale === 'zh' ? '今天' : 'Today'}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ============ 3 LIVE DISCOVERY COLUMNS ============ */}
      <section className="max-w-6xl mx-auto px-4 sm:px-5 py-9 sm:py-10 grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Column 1: Just Published */}
        <div className="min-w-0">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[14px] font-semibold">
              {locale === 'zh' ? '刚刚上线' : 'Just Merged'}
            </h2>
            <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '实时合并流' : 'Live stream'}
            </span>
          </div>

          <div className="space-y-1.5">
            {loading && !overview
              ? [0, 1, 2, 3, 4].map((i) => <div key={i} className="h-10 rounded-xl skeleton" />)
              : (overview?.justPublished ?? []).slice(0, 6).map((item) => (
                  <SpaLink
                    key={item.prNumber}
                    to={{ name: 'package', id: item.packageId }}
                    locale={locale}
                    onNavigate={onNavigate}
                    className="w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl card-hover cursor-pointer text-left"
                    style={{ background: 'var(--s1)' }}
                  >
                    <span className="flex items-center gap-2.5 min-w-0 flex-1">
                      <AppAvatar
                        id={item.packageId}
                        name={item.packageName ?? item.packageId}
                        size="xs"
                      />
                      <span className="truncate min-w-0">
                        <b className="font-semibold">{item.packageName ?? item.packageId}</b>{' '}
                        {item.targetVersion ? (
                          <span className="mono text-[12px] ml-1" style={{ color: 'var(--muted)' }}>
                            {item.targetVersion}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className="text-[11px] shrink-0" style={{ color: 'var(--muted)' }}>
                      {formatRelativeAgo(item.mergedAt, locale)}
                    </span>
                  </SpaLink>
                ))}
          </div>
        </div>

        {/* Column 2: Newly Added Packages */}
        <div className="min-w-0">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[14px] font-semibold">
              {locale === 'zh' ? '新收录软件' : 'Newly Added'}
            </h2>
            <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
              {locale === 'zh'
                ? `近 7 日 ${overview?.velocity.mergedNewPkg7d ?? 78} 个`
                : `${overview?.velocity.mergedNewPkg7d ?? 78} this week`}
            </span>
          </div>

          <div className="space-y-1.5">
            {loading && !overview
              ? [0, 1, 2, 3, 4].map((i) => <div key={i} className="h-10 rounded-xl skeleton" />)
              : (overview?.newlyAdded ?? []).slice(0, 6).map((item) => (
                  <SpaLink
                    key={item.prNumber}
                    to={{ name: 'package', id: item.packageId }}
                    locale={locale}
                    onNavigate={onNavigate}
                    className="w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl card-hover cursor-pointer text-left"
                    style={{ background: 'var(--s1)' }}
                  >
                    <span className="flex items-center gap-2.5 min-w-0 flex-1">
                      <AppAvatar
                        id={item.packageId}
                        name={item.packageName ?? item.packageId}
                        size="xs"
                      />
                      <span className="truncate min-w-0">
                        <b className="font-semibold">{item.packageName ?? item.packageId}</b>{' '}
                        <span className="text-[12px] ml-1" style={{ color: 'var(--muted)' }}>
                          {item.publisher ?? item.author}
                        </span>
                      </span>
                    </span>
                    <span className="text-[11px] px-1.5 py-0.5 rounded tint-ok font-semibold shrink-0 mono">
                      NEW
                    </span>
                  </SpaLink>
                ))}
            {overview && overview.newlyAdded.length === 0 ? (
              <div
                className="rounded-xl p-4 text-[12px]"
                style={{ background: 'var(--s1)', color: 'var(--muted)' }}
              >
                {locale === 'zh'
                  ? `近 7 日共收录 ${overview.velocity.mergedNewPkg7d} 款新软件，点击前往软件库查看最新列表。`
                  : `${overview.velocity.mergedNewPkg7d} new packages added this week.`}
              </div>
            ) : null}
          </div>
        </div>

        {/* Column 3: Popular Install Packs */}
        <div className="min-w-0">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[14px] font-semibold">
              {locale === 'zh' ? '热门装机单' : 'Popular Setup Packs'}
            </h2>
            <SpaLink
              to={{ name: 'pack', ids: [] }}
              locale={locale}
              onNavigate={onNavigate}
              className="text-[11px] cursor-pointer hover:underline"
              style={{ color: 'var(--brand)' }}
            >
              {locale === 'zh'
                ? `全部 ${PRESET_PACKS.length} 套精选方案 →`
                : `All ${PRESET_PACKS.length} curated packs →`}
            </SpaLink>
          </div>

          <div className="space-y-2.5">
            {PRESET_PACKS.filter((p) => p.featured)
              .slice(0, 4)
              .map((preset) => (
                <SpaLink
                  key={preset.key}
                  to={{ name: 'pack', ids: preset.ids, preset: preset.key }}
                  locale={locale}
                  onNavigate={() => {
                    trackEvent('load_preset_pack', {
                      preset_key: preset.key,
                      count: preset.ids.length,
                      source: 'home_column'
                    });
                    onSelectPresetPack(preset.ids, preset.key);
                  }}
                  className="block w-full text-left rounded-2xl p-3.5 card-hover cursor-pointer"
                  style={{ background: 'var(--s1)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <b className="text-[13.5px] truncate">
                      {preset.emoji} {locale === 'zh' ? preset.titleZh : preset.titleEn}
                    </b>
                    <span className="text-[11px] mono shrink-0" style={{ color: 'var(--muted)' }}>
                      {locale === 'zh' ? preset.usesLabelZh : preset.usesLabelEn}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[11.5px] mono truncate" style={{ color: 'var(--muted)' }}>
                    {preset.summary}
                  </div>
                </SpaLink>
              ))}
          </div>
        </div>
      </section>

      {/* ============ AUTHOR BADGE CTA ============ */}
      <section className="max-w-6xl mx-auto px-4 sm:px-5 pb-12 sm:pb-16">
        <div
          className="rounded-3xl p-6 sm:p-8 flex flex-col md:flex-row md:items-center gap-6 sm:gap-8"
          style={{
            background: 'linear-gradient(120deg, #155CE8, #318EFD)',
            color: '#FFFFFF'
          }}
        >
          <div className="flex-1 min-w-0">
            <div className="text-[12px] opacity-80 font-medium">
              {locale === 'zh' ? '给包作者与开源维护者' : 'For Package Authors & Maintainers'}
            </div>
            <h3 className="text-[22px] sm:text-[24px] font-bold tracking-[-0.02em] mt-1">
              {locale === 'zh'
                ? '把 WinGet 实时版本与进度放进 README'
                : 'Embed Live WinGet Version & Queue Badges'}
            </h3>
            <p className="text-[13px] opacity-90 mt-2 max-w-xl leading-relaxed">
              {locale === 'zh'
                ? '主推「永久包徽章」：新包排队期自动显示实时位次，合并上架及后续每次发新版自动同步最新版本号，贴一次终身免改 README。'
                : 'Use a permanent package badge: displays live FIFO queue rank while pending review, then auto-updates with every new release on Microsoft CDN.'}
            </p>
            <div className="mt-3.5 flex flex-wrap items-center gap-2.5 text-[11.5px]">
              <button
                type="button"
                onClick={() => {
                  setBadgeMode('pkg');
                  setBadgeInput('Git.Git');
                  setDebouncedInput('Git.Git');
                }}
                className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl cursor-pointer transition-opacity hover:opacity-95"
                style={{ background: 'rgba(5, 16, 38, 0.24)' }}
                title={locale === 'zh' ? '点击填入已上架包示例' : 'Try published package example'}
              >
                <span className="opacity-85">
                  {locale === 'zh' ? '已上架态' : 'Published'}
                </span>
                <img
                  src="/badge/pkg/Git.Git.svg"
                  alt="winget Git.Git version badge"
                  height={20}
                  className="h-[20px] w-auto rounded"
                />
              </button>
              <button
                type="button"
                onClick={() => {
                  setBadgeMode('pkg');
                  setBadgeInput('zktww.ChatGPTInstaller');
                  setDebouncedInput('zktww.ChatGPTInstaller');
                }}
                className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl cursor-pointer transition-opacity hover:opacity-95"
                style={{ background: 'rgba(5, 16, 38, 0.24)' }}
                title={locale === 'zh' ? '点击填入排队新包示例' : 'Try queued new-package example'}
              >
                <span className="opacity-85">
                  {locale === 'zh' ? '新包排队态' : 'Queued'}
                </span>
                <img
                  src="/badge/pkg/zktww.ChatGPTInstaller.svg"
                  alt="winget pending package queue badge"
                  height={20}
                  className="h-[20px] w-auto rounded"
                />
              </button>
            </div>
            <div className="mt-2.5 text-[12px] opacity-85">
              {locale === 'zh'
                ? `平均版本更新过审仅需 ${formatDuration(overview?.velocity.p50UpdateMinutes ?? 75, locale)} · 同时支持永久包 ID 与单 PR 编号`
                : `Median update wait: ${formatDuration(overview?.velocity.p50UpdateMinutes ?? 75, locale)} · Supports Package ID & PR #`}
            </div>
          </div>

          <div
            className="space-y-2.5 shrink-0 w-full md:w-[390px] p-3.5 rounded-2xl"
            style={{ background: 'rgba(5, 16, 38, 0.2)' }}
          >
            {/* Mode Switcher */}
            <div
              className="grid grid-cols-2 gap-1 p-1 rounded-xl text-[12px] font-medium"
              style={{ background: 'rgba(5, 16, 38, 0.28)' }}
            >
              <button
                type="button"
                onClick={() => {
                  setBadgeMode('pkg');
                  if (/^#?\d+$/.test(badgeInput.trim())) {
                    setBadgeInput('zktww.ChatGPTInstaller');
                    setDebouncedInput('zktww.ChatGPTInstaller');
                  }
                }}
                className={`h-7 px-2.5 rounded-lg cursor-pointer transition-all ${
                  badgeMode === 'pkg'
                    ? 'bg-white text-[#155CE8] font-semibold shadow-xs'
                    : 'text-white/85 hover:text-white'
                }`}
              >
                {locale === 'zh' ? '永久包徽章 · 推荐' : 'Package Badge ★'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setBadgeMode('pr');
                  if (badgeInput.trim() && !/^#?\d+$/.test(badgeInput.trim())) {
                    setBadgeInput('482214');
                    setDebouncedInput('482214');
                  }
                }}
                className={`h-7 px-2.5 rounded-lg cursor-pointer transition-all ${
                  badgeMode === 'pr'
                    ? 'bg-white text-[#155CE8] font-semibold shadow-xs'
                    : 'text-white/85 hover:text-white'
                }`}
              >
                {locale === 'zh' ? '单 PR 排队徽章' : 'Single PR Badge'}
              </button>
            </div>

            {/* Custom Package ID / PR # Input + Live Preview */}
            <div className="flex items-center gap-2">
              <input
                value={badgeInput}
                onChange={(e) => setBadgeInput(e.target.value)}
                placeholder={
                  badgeMode === 'pkg'
                    ? locale === 'zh'
                      ? '输入包 ID，默认 Git.Git…'
                      : 'Package ID, e.g. Git.Git…'
                    : locale === 'zh'
                      ? '输入 PR 号，默认 482214…'
                      : 'PR #, e.g. 482214…'
                }
                aria-label={locale === 'zh' ? '徽章目标包 ID 或 PR 编号' : 'Badge Package ID or PR number'}
                className="flex-1 min-w-0 h-8 px-2.5 rounded-lg text-[12px] mono text-white placeholder:text-white/55 outline-none"
                style={{
                  background: 'rgba(5, 16, 38, 0.34)',
                  border: '1px solid rgba(255, 255, 255, 0.16)'
                }}
              />
              <img
                src={previewBadge.previewSrc}
                alt="WinGet Live Badge Preview"
                height={20}
                className={`h-[20px] w-auto shrink-0 ${
                  badgeStyle === 'flat-square' ? 'rounded-none' : 'rounded-[3px]'
                }`}
              />
            </div>

            {/* Badge Corner Style Toggle */}
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="opacity-80">
                {locale === 'zh' ? '徽章风格：' : 'Badge style:'}
              </span>
              <div
                className="inline-flex p-0.5 rounded-lg gap-0.5"
                style={{ background: 'rgba(5, 16, 38, 0.28)' }}
              >
                <button
                  type="button"
                  onClick={() => setBadgeStyle('flat')}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                    badgeStyle === 'flat'
                      ? 'bg-white text-[#155CE8] font-semibold'
                      : 'text-white/80 hover:text-white'
                  }`}
                >
                  {locale === 'zh' ? '圆角 Flat' : 'Flat'}
                </button>
                <button
                  type="button"
                  onClick={() => setBadgeStyle('flat-square')}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors ${
                    badgeStyle === 'flat-square'
                      ? 'bg-white text-[#155CE8] font-semibold'
                      : 'text-white/80 hover:text-white'
                  }`}
                >
                  {locale === 'zh' ? '直角 Flat-Square' : 'Flat-Square'}
                </button>
              </div>
            </div>

            <div
              className="mono text-[11px] px-3 py-2 rounded-lg overflow-x-auto no-scrollbar select-all"
              style={{ background: 'rgba(5, 16, 38, 0.34)' }}
            >
              {instantBadge.markdown}
            </div>
            <CopyButton
              text={instantBadge.markdown}
              label={
                badgeMode === 'pkg'
                  ? locale === 'zh'
                    ? '复制永久包徽章代码'
                    : 'Copy Package Badge Markdown'
                  : locale === 'zh'
                    ? '复制 PR 徽章代码'
                    : 'Copy PR Badge Markdown'
              }
              locale={locale}
              analyticsEvent="copy_badge_code"
              analyticsParams={{
                scope: badgeMode,
                format: 'markdown',
                style: badgeStyle,
                source: 'home_cta'
              }}
              onCopied={() =>
                onToast(locale === 'zh' ? 'README 徽章代码已复制' : 'Badge Markdown copied')
              }
              className="w-full h-9 px-4 rounded-xl text-[13px] font-semibold bg-white text-[#155CE8] hover:opacity-95"
            />
          </div>
        </div>
      </section>
    </div>
  );
}
