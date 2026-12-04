import { useMemo } from 'react';
import type { DailyThroughputPoint, OverviewResponse } from '../../shared/types';
import {
  formatDuration,
  formatRelativeAgo,
  PRESET_PACKS,
  type Locale
} from '../i18n';
import { CopyButton } from '../components/CopyButton';
import { AppAvatar } from '../components/AppAvatar';
import { SpaLink } from '../components/SpaLink';
import type { RouteState } from '../lib/router';

export interface WatchedPrEntry {
  prNumber: number;
  packageId: string;
  targetVersion: string | null;
  lastStage: string;
  lastRank: number | null;
}

interface HomeViewProps {
  overview: OverviewResponse | null;
  loading: boolean;
  locale: Locale;
  watchedPrs: WatchedPrEntry[];
  onOpenPalette: (initialQuery?: string) => void;
  onNavigate: (route: RouteState) => void;
  onSelectPresetPack: (ids: string[]) => void;
  onToast: (msg: string) => void;
}

function buildPulseSvgGeometry(series: DailyThroughputPoint[] | undefined): {
  linePath: string;
  areaPath: string;
  endY: number;
} {
  if (!series || series.length < 2) {
    const linePath =
      'M0 70 C 60 68, 110 40, 166 46 S 270 88, 333 84 S 430 30, 500 58 S 610 96, 666 72 S 780 18, 833 34 S 950 52, 1000 40';
    return {
      linePath,
      areaPath: `${linePath} L 1000 110 L 0 110 Z`,
      endY: 40
    };
  }

  // Plot daily merged throughput as a smooth spline across 0..1000 x 16..92
  const values = series.map((d) => d.mergedCount);
  const minV = Math.min(...values);
  const maxV = Math.max(...values, minV + 50);
  const span = Math.max(50, maxV - minV);

  const pts = values.map((v, i) => {
    const x = Math.round((i / (values.length - 1)) * 1000);
    const norm = (v - minV) / span;
    const y = Math.round(88 - norm * 66);
    return { x, y };
  });

  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx1 = Math.round(p0.x + (p1.x - p0.x) * 0.45);
    const cx2 = Math.round(p0.x + (p1.x - p0.x) * 0.55);
    d += ` C ${cx1} ${p0.y}, ${cx2} ${p1.y}, ${p1.x} ${p1.y}`;
  }

  const last = pts[pts.length - 1];
  return {
    linePath: d,
    areaPath: `${d} L 1000 110 L 0 110 Z`,
    endY: last.y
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
  const pulseGeo = useMemo(
    () => buildPulseSvgGeometry(overview?.dailySeries),
    [overview?.dailySeries]
  );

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
  const netDeltaText = netDelta24h >= 0 ? `+${netDelta24h}` : `${netDelta24h}`;

  const badgeMarkdown = `[![WinGet](https://winget.zktww.cn/badge/pr/482214.svg)](https://winget.zktww.cn/pr/482214)`;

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
            {watchedPrs.map((w) => (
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
                {w.lastRank ? (
                  <span className="mono text-[11px] tint-warn px-1.5 rounded">
                    #{w.lastRank.toLocaleString('en-US')}
                  </span>
                ) : null}
              </SpaLink>
            ))}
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
                <div className="text-[12px] mt-0.5" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh'
                    ? `同期新提交 ${(overview?.velocity.opened24h ?? 0).toLocaleString('en-US')} · 净变化 ${netDeltaText}`
                    : `Opened ${(overview?.velocity.opened24h ?? 0).toLocaleString('en-US')} · Net ${netDeltaText}`}
                </div>
              </div>
            </div>
          )}

          {/* Signature Pulse Line */}
          <svg
            viewBox="0 0 1000 110"
            className="w-full mt-5 sm:mt-6 h-[76px] sm:h-[90px]"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="wp-pg" x1="0" x2="1">
                <stop offset="0" stopColor="#155CE8" stopOpacity="0.28" />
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
              d={pulseGeo.linePath}
              fill="none"
              stroke="url(#wp-pg)"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <circle
              className="pulse-dot"
              cx="994"
              cy={pulseGeo.endY}
              r="4.5"
              fill="#318EFD"
            />
          </svg>

          <div
            className="flex justify-between text-[11px] mono mt-1"
            style={{ color: 'var(--muted)' }}
          >
            {overview?.dailySeries && overview.dailySeries.length >= 7 ? (
              <>
                <span>{overview.dailySeries[0].label}</span>
                <span>{overview.dailySeries[2].label}</span>
                <span>{overview.dailySeries[4].label}</span>
                <span>{locale === 'zh' ? '今天' : 'Today'}</span>
              </>
            ) : (
              <>
                <span>-6d</span>
                <span>-4d</span>
                <span>-2d</span>
                <span>{locale === 'zh' ? '今天' : 'Today'}</span>
              </>
            )}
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
              {locale === 'zh' ? '自定义生成 →' : 'Custom builder →'}
            </SpaLink>
          </div>

          <div className="space-y-2.5">
            {PRESET_PACKS.map((preset) => (
              <SpaLink
                key={preset.key}
                to={{ name: 'pack', ids: preset.ids }}
                locale={locale}
                onNavigate={() => onSelectPresetPack(preset.ids)}
                className="block w-full text-left rounded-2xl p-4 card-hover cursor-pointer"
                style={{ background: 'var(--s1)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <b className="text-[14px]">
                    {preset.emoji} {locale === 'zh' ? preset.titleZh : preset.titleEn}
                  </b>
                  <span className="text-[11px] mono shrink-0" style={{ color: 'var(--muted)' }}>
                    {locale === 'zh' ? preset.usesLabelZh : preset.usesLabelEn}
                  </span>
                </div>
                <div className="mt-2 text-[12px] mono truncate" style={{ color: 'var(--muted)' }}>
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
          <div className="flex-1">
            <div className="text-[12px] opacity-80 font-medium">
              {locale === 'zh' ? '给包作者与开源维护者' : 'For Package Authors & Maintainers'}
            </div>
            <h3 className="text-[22px] sm:text-[24px] font-bold tracking-[-0.02em] mt-1">
              {locale === 'zh'
                ? '把 WinGet 上线状态放进你的 README'
                : 'Embed Live WinGet Review Status in Your README'}
            </h3>
            <p className="text-[13px] opacity-90 mt-2 max-w-xl leading-relaxed">
              {locale === 'zh'
                ? 'PR 还在排队时自动显示实时位次（如 queued #3,375/4,941），合并刷入微软 CDN 后自动变为 published，用户一眼就知道能不能 winget install。'
                : 'Displays live queue rank while under review and automatically flips to published once synced to Microsoft CDN.'}
            </p>
            <div className="mt-3 text-[12px] opacity-85">
              {locale === 'zh'
                ? `平均更新过审仅需 ${formatDuration(overview?.velocity.p50UpdateMinutes ?? 75, locale)} · 支持任意 PR 编号`
                : `Median update wait: ${formatDuration(overview?.velocity.p50UpdateMinutes ?? 75, locale)}`}
            </div>
          </div>

          <div className="space-y-2.5 shrink-0 w-full md:w-auto">
            <div className="flex items-center gap-2">
              <img
                src="/badge/pr/482214.svg"
                alt="WinGet PR Status Badge"
                height={22}
                className="h-[22px] w-auto rounded"
              />
            </div>
            <div
              className="mono text-[11px] px-3 py-2 rounded-lg overflow-x-auto no-scrollbar max-w-full md:max-w-[340px]"
              style={{ background: 'rgba(5, 16, 38, 0.28)' }}
            >
              {badgeMarkdown}
            </div>
            <CopyButton
              text={badgeMarkdown}
              label={locale === 'zh' ? '复制徽章代码' : 'Copy Badge Markdown'}
              locale={locale}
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
