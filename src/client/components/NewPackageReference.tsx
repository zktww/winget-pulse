import { MIN_MERGE_SAMPLES, MIN_RANK_DAYS, referenceText, type NewPackageEta } from '../../shared/newPackageEta';
import { formatRelativeAgo, type Locale } from '../i18n';

export function NewPackageReference({ eta, locale, onRetry }: {
  eta: NewPackageEta; locale: Locale; onRetry: () => void;
}) {
  const zh = locale === 'zh';
  const { label, value, date, confidence } = referenceText(eta, locale);
  const { samples, medianDays, elapsedDays, calibration, pacePerDay } = eta;
  const hybrid = eta.method === 'blended';
  const grade = eta.confidence === 'high' ? 'tint-ok' : eta.confidence === 'medium' ? 'tint-brand' : 'tint-warn';
  const explanation = eta.reason === 'past-median'
    ? (zh ? '你的等待时间已超过近期一半新包的合并耗时。排名仍会更新，暂时无法推算还要等多久。'
      : 'You have waited longer than half the recent sample. Rank can still change, but the median no longer gives a remaining duration.')
    : eta.reason === 'stale'
      ? (zh ? '排名或合并样本已过期，刷新后再估算。' : 'The rank or merge sample is stale. Refresh to check again.')
      : (zh ? `近 7 天可用样本 ${samples} 条，至少需要 ${MIN_MERGE_SAMPLES} 条。`
        : `${samples} usable merges in the last 7 days. At least ${MIN_MERGE_SAMPLES} are needed.`);
  return <section aria-label={label} className="rounded-3xl p-6 min-w-0 bg-[var(--s1)]">
    <div className="flex items-center justify-between flex-wrap gap-2 text-xs text-[var(--muted)]">
      <h2>{label}{date && (zh ? ' · 剩余时间' : ' · Time left')}</h2>
      {date && <span className={`rounded-full px-2 py-0.5 font-semibold ${grade}`}>
        {zh ? `可信度${confidence}` : `${confidence[0].toUpperCase() + confidence.slice(1)} confidence`}
      </span>}
    </div>
    <div className={`mt-1 font-bold leading-tight num ${date ? 'text-[34px] sm:text-[40px]' : 'text-2xl'}`}>{value}</div>
    {date ? <>
      <div className="mt-1 text-sm font-semibold">
        {zh ? '参考日期 ' : 'Around '}<time dateTime={eta.referenceAt!}>{date}</time>
        <span className="text-xs font-normal text-[var(--muted)]">{zh ? ' · 北京时间' : ' · UTC'}</span>
      </div>
      <p className="mt-2 text-xs leading-5 text-[var(--muted)]">
        {zh ? `近 7 天抽样 ${samples} 个已合并新包，耗时中位数 ${medianDays!.toFixed(1)} 天。`
          : `The median was ${medianDays!.toFixed(1)} days across ${samples} new packages merged in the last 7 days.`}
      </p>
    </> : <p className="mt-2 text-xs leading-5 text-[var(--muted)]">{explanation}
      {eta.reason === 'stale' && <button type="button" onClick={onRetry}
        className="ml-2 cursor-pointer text-[var(--brand)] font-semibold">{zh ? '重新查询' : 'Retry'}</button>}
    </p>}
    <details className="mt-2 text-xs leading-5 text-[var(--muted)]">
      <summary className="cursor-pointer text-[var(--brand)] font-semibold">{zh ? '如何估算' : 'How this works'}</summary>
      <div className="pt-2 space-y-1">
        {medianDays !== null && <p>{zh
          ? `历史中位耗时 ${medianDays.toFixed(1)} 天，已等待 ${elapsedDays.toFixed(1)} 天。两者之差是历史参考值。`
          : `The historical reference subtracts ${elapsedDays.toFixed(1)} days already waited from a median of ${medianDays.toFixed(1)} days.`}</p>}
        <p>{zh ? '时间从提交算到合并。审核顺序可能变化，合并后还需等待目录同步。'
          : 'Times run from submission to merge. Review order can change, and catalog sync takes additional time.'}</p>
        {pacePerDay !== null && <p>{zh ? `近两周观测期间平均每天前进 ${pacePerDay.toFixed(1)} 位。`
          : `Net movement averaged ${pacePerDay.toFixed(1)} places per day over the recent observations.`}</p>}
        <p>{hybrid
          ? zh ? '历史参考与按当前排名、前进速度推算的天数各占一半。' : 'The estimate equally weights the historical reference and rank divided by observed pace.'
          : zh ? `近两周至少要有 ${MIN_RANK_DAYS} 天有效排名、排名净前进且回测优于历史参考，才会结合排名估算。`
            : `Rank can influence the estimate after ${MIN_RANK_DAYS} observations in two weeks, positive movement and better backtest results.`}</p>
        {calibration?.merged && calibration.historicalErrorDays !== null && calibration.blendedErrorDays !== null
          ? <p>{zh
            ? `回测中已合并 ${calibration.merged} 个 PR。绝对误差中位数为历史参考 ${calibration.historicalErrorDays.toFixed(1)} 天、结合排名 ${calibration.blendedErrorDays.toFixed(1)} 天。`
            : `Median absolute error across ${calibration.merged} merged PRs was ${calibration.historicalErrorDays.toFixed(1)} days for history and ${calibration.blendedErrorDays.toFixed(1)} days with rank.`}</p> : null}
        {eta.sampledAt && <p>{zh ? '样本更新' : 'Sample updated'} · {formatRelativeAgo(eta.sampledAt, locale)}</p>}
      </div>
    </details>
  </section>;
}
