import {
  formatEtaDate, formatEtaDays, MIN_MERGE_SAMPLES, MIN_RANK_DAYS, MIN_RANK_SAMPLES, referenceText, type NewPackageEta
} from '../../shared/newPackageEta';
import { formatRelativeAgo, type Locale } from '../i18n';

function Accuracy({ stats, locale }: { stats: NewPackageEta['accuracy']; locale: Locale }) {
  const zh = locale === 'zh';
  const rate = stats?.merged
    ? (stats.hits / stats.merged).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
    : null;
  return <div className="mt-3 pt-2 border-t border-[var(--line)] space-y-1">
    <h3 className="font-semibold text-[var(--ink)]">{zh ? '历史回测' : 'Past predictions'}</h3>
    {rate && stats && stats.medianErrorDays != null
      ? <p className="num text-[var(--ink)]">{zh
        ? `区间命中率 ${rate}（${stats.hits}/${stats.merged}） · 绝对误差中位数 ${stats.medianErrorDays.toFixed(1)} 天`
        : `In range ${rate} (${stats.hits}/${stats.merged}) · Median absolute error ${stats.medianErrorDays.toFixed(1)} days`}</p>
      : <p>{zh ? '暂无已合并新包的回测结果。' : 'No results for merged PRs yet.'}</p>}
    <p>{zh
      ? '统计近 90 天每个 PR 在每日采集中的首次估算，包含未按排名修正的记录。估算满 14 天且已合并才计分。仍在排队的 PR 可能让当前误差偏低。'
      : 'We score the first daily estimate per PR from the past 90 days, including unadjusted estimates. Only merged PRs with estimates at least 14 days old count. Excluding long, unfinished reviews may understate the error.'}</p>
    {stats && (stats.open > 0 || stats.closed > 0) && <p>{zh ? `未计入的 PR 中，${stats.open} 个仍在等待，${stats.closed} 个已关闭。`
      : `Excluded PRs · ${stats.open} open · ${stats.closed} closed without merging`}</p>}
  </div>;
}

export function NewPackageReference({ eta, locale, onRetry, pending }: {
  eta: NewPackageEta; locale: Locale; onRetry: () => void; pending?: boolean;
}) {
  const zh = locale === 'zh';
  const { label, value, date, confidence } = referenceText(eta, locale, pending);
  if (pending) return <section aria-label={label} className="rounded-3xl p-6 min-w-0 bg-[var(--s1)]">
    <h2 className="text-xs text-[var(--muted)]">{label}</h2>
    <p role="status" className="mt-1 font-bold text-xl">{value}</p>
    <div aria-hidden="true" className="mt-3 h-16 skeleton rounded-xl" />
  </section>;
  const { samples, totalSamples, sampleWindowDays, medianDays, elapsedDays, calibration, pacePerDay } = eta;
  const hybrid = eta.method === 'blended';
  const rankDays = eta.rankHistory.length;
  const grade = eta.confidence === 'high' ? 'tint-ok' : eta.confidence === 'medium' ? 'tint-brand' : 'tint-warn';
  const points = [
    { name: zh ? '乐观' : 'Optimistic', days: eta.optimisticDays, at: eta.optimisticAt },
    { name: zh ? '中位' : 'Median', days: eta.remainingDays, at: eta.referenceAt },
    { name: zh ? '保守' : 'Conservative', days: eta.conservativeDays, at: eta.conservativeAt }
  ];
  const source = sampleWindowDays === 30
    ? zh ? `近 30 天合并的新包共 ${totalSamples} 个，${samples} 个可比。`
      : `${samples} comparable PRs out of all ${totalSamples} new packages merged in the last 30 days.`
    : zh ? `近 7 天抽样 ${totalSamples} 个已合并新包，${samples} 个可比。`
      : `${samples} comparable PRs in a sample of ${totalSamples} new packages merged in the last 7 days.`;
  // A cached pre-range API response has neither a sample window nor endpoints.
  const needsRefresh = eta.reason === 'stale' || !sampleWindowDays;
  const explanation = needsRefresh
    ? (zh ? '请重新查询以获取最新区间。' : 'Refresh to check the latest estimate range.')
    : zh ? `${source}至少需要 ${MIN_MERGE_SAMPLES} 个可比样本。`
      : `${source} At least ${MIN_MERGE_SAMPLES} comparable PRs are needed.`;
  return <section aria-label={label} className="rounded-3xl p-6 min-w-0 bg-[var(--s1)]">
    <div className="flex items-center justify-between flex-wrap gap-2 text-xs text-[var(--muted)]">
      <h2>{label}{date && (zh ? ' · 剩余时间' : ' · Time left')}</h2>
      {date && <span className={`rounded-full px-2 py-0.5 font-semibold ${grade}`}>
        {zh ? `可信度${confidence}` : `${confidence[0].toUpperCase() + confidence.slice(1)} confidence`}
      </span>}
    </div>
    <div className={`mt-1 font-bold leading-tight num ${date ? 'text-[32px] sm:text-[38px]' : 'text-2xl'}`}>{value}</div>
    {date && sampleWindowDays ? <>
      <div className="mt-1 text-sm font-semibold">
        {zh ? '参考日期 ' : ''}{date}
        <span className="text-xs font-normal text-[var(--muted)]">{zh ? ' · 北京时间' : ' · UTC'}</span>
      </div>
      <dl className="my-3 grid grid-cols-3 text-center divide-x divide-[var(--line)]">
        {points.map(({ name, days, at }, i) => days != null && at && (
          <div key={name}>
            <dt className="text-xs text-[var(--muted)]">{name}</dt>
            <dd className={`mt-0.5 text-sm num font-semibold ${i === 1 ? 'text-[var(--brand)]' : ''}`}>
              <time dateTime={at} title={formatEtaDate(at, locale)}>{formatEtaDays(days, locale)}</time>
              <span className="sr-only"> · {formatEtaDate(at, locale)}</span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs leading-5 text-[var(--muted)]">{source}</p>
      {!hybrid && rankDays < MIN_RANK_DAYS && <p className="text-xs leading-5 text-[var(--muted)]">
        {zh ? `排名仅记录 ${rankDays} 天，至少需 ${MIN_RANK_DAYS} 天才能评估推进速度。`
          : `Rank recorded on ${rankDays} of the ${MIN_RANK_DAYS} days needed to measure pace.`}
      </p>}
    </> : <p className="mt-2 text-xs leading-5 text-[var(--muted)]">{explanation}
      {needsRefresh && <button type="button" onClick={onRetry}
        className="ml-2 cursor-pointer text-[var(--brand)] font-semibold">{zh ? '重新查询' : 'Retry'}</button>}
    </p>}
    {sampleWindowDays && <details className="mt-2 text-xs leading-5 text-[var(--muted)]">
      <summary className="cursor-pointer text-[var(--brand)] font-semibold">{zh ? '如何估算与回测' : 'Method and accuracy'}</summary>
      <div className="pt-2 space-y-1">
        <p>{zh
          ? `你已等待 ${elapsedDays.toFixed(1)} 天。我们只比较从提交到合并用时更长的新包，再扣除你已等待的时间。`
          : `You have waited ${elapsedDays.toFixed(1)} days. We take new packages that took longer than this to merge and subtract your wait from each duration.`}</p>
        {date && medianDays != null && <p>{zh
          ? `可比新包的总耗时中位数为 ${medianDays.toFixed(1)} 天。历史区间取剩余时间的中间 50%（第 25 至 75 百分位）。可信度针对中位估算。区间的实际命中率见回测。`
          : `The median total wait was ${medianDays.toFixed(1)} days. The historical range spans the middle 50% of remaining waits (25th to 75th percentiles). Confidence applies to the median. See past predictions for actual range coverage.`}</p>}
        {pacePerDay != null && <p>{zh ? `近两周观测期间平均每天前进 ${pacePerDay.toFixed(1)} 位。`
          : `Net movement averaged ${pacePerDay.toFixed(1)} places per day over the recent observations.`}</p>}
        <p>{hybrid
          ? zh ? '历史剩余时间中位数与按排名和前进速度推算的天数各占一半，区间两端随中位数一起移动。'
            : 'We average the historical median remaining wait and the current rank divided by daily progress. Both ends of the range shift with the median.'
          : zh ? `排名修正至少需要 ${MIN_RANK_SAMPLES} 个可比样本，近两周有 ${MIN_RANK_DAYS} 天以上有效排名且排名净前进，回测误差降低至少 10% 后才会启用。`
            : `Rank can influence the estimate with ${MIN_RANK_SAMPLES} comparable PRs, ${MIN_RANK_DAYS} observations in two weeks, positive movement and at least 10% lower backtest error.`}</p>
        <p>{zh ? '审核顺序可能变化，合并后还需等待目录同步。'
          : 'Review order can change, and catalog sync after merging takes additional time.'}</p>
        {eta.sampledAt && <p>{zh ? '样本更新' : 'Sample updated'} · {formatRelativeAgo(eta.sampledAt, locale)}</p>}
        <Accuracy stats={eta.accuracy} locale={locale} />
        {calibration?.merged && calibration.historicalErrorDays != null && calibration.blendedErrorDays != null
          ? <p>{zh
            ? `另对 ${calibration.merged} 个已合并 PR 比较排名修正效果。绝对误差中位数为历史参考 ${calibration.historicalErrorDays.toFixed(1)} 天、结合排名 ${calibration.blendedErrorDays.toFixed(1)} 天。`
            : `In a separate comparison of ${calibration.merged} merged PRs, median absolute error was ${calibration.historicalErrorDays.toFixed(1)} days for history and ${calibration.blendedErrorDays.toFixed(1)} days with rank.`}</p> : null}
      </div>
    </details>}
  </section>;
}
