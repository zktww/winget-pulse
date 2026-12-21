import type { EtaConfidence, InflightPrItem } from './types.js';

export const DAY_MS = 86_400_000;
export const ARCHIVE_MAX_AGE_MS = 3 * DAY_MS;
export const MIN_MERGE_SAMPLES = 5;
export const MIN_RANK_DAYS = 7;
export const MIN_RANK_SAMPLES = 30;
const HIGH_CONFIDENCE_SAMPLES = 100;

export interface RankPoint { at: string; rank: number }
export interface EtaCalibration {
  // The first eligible prediction only, one observation per independent PR.
  merged: number;
  open: number;
  closed: number;
  historicalErrorDays: number | null;
  blendedErrorDays: number | null;
}

export interface EtaAccuracy {
  merged: number;
  open: number;
  closed: number;
  hits: number;
  medianErrorDays: number | null;
}

export interface EtaArchive {
  schema: 1;
  days: { at: string; prs: number[] }[];
  calibration: EtaCalibration | null;
  // Older daily artifacts carry only rosters and the old model's calibration.
  merges?: { at: string; durationsSeconds: number[] };
  accuracy?: EtaAccuracy;
}

// Count stored UTC days only. Never infer missing days before collection
// started, or flag an in-progress UTC day as a missed sample.
export function etaCoverage(days: EtaArchive['days'], now = Date.now()) {
  const observed = new Set(days.map(d => Math.floor(Date.parse(d.at) / DAY_MS)));
  const today = Math.floor(now / DAY_MS);
  const first = Math.max(Math.min(...observed), today - 29);
  const missingUtcDates: string[] = [];
  for (let day = first; day < today; day++) {
    if (!observed.has(day)) missingUtcDates.push(new Date(day * DAY_MS).toISOString().slice(0, 10));
  }
  return { sampleDays: observed.size, missingUtcDates };
}

export interface NewPackageEta {
  method: 'historical' | 'blended' | 'unavailable';
  reason: 'stale' | 'sample' | null;
  confidence: EtaConfidence;
  remainingDays: number | null;
  referenceAt: string | null;
  optimisticDays: number | null;
  conservativeDays: number | null;
  optimisticAt: string | null;
  conservativeAt: string | null;
  medianDays: number | null;
  totalSamples: number;
  sampleWindowDays: 7 | 30;
  accuracy: EtaAccuracy | null;
  elapsedDays: number;
  samples: number;
  sampledAt: string | null;
  rankHistory: RankPoint[];
  pacePerDay: number | null;
  calibration: EtaCalibration | null;
}

function validDurations(values: unknown): values is number[] {
  return Array.isArray(values) && values.length <= 50_000 &&
    values.every((s, i) => Number.isSafeInteger(s) && s > 0 && s <= 2_147_483_647 && (!i || s >= values[i - 1]));
}

function validCounts(c: EtaCalibration | EtaAccuracy) {
  return [c.merged, c.open, c.closed].every(n => Number.isSafeInteger(n) && n >= 0);
}

function validError(merged: number, days: number | null) {
  return merged > 0 ? typeof days === 'number' && Number.isFinite(days) && days >= 0 : days === null;
}

export function parseEtaArchive(value: unknown, now = Date.now()): EtaArchive | null {
  const data = value as EtaArchive | null;
  if (data?.schema !== 1 || !Array.isArray(data.days) || !data.days.length || data.days.length > 30) return null;
  let last = 0;
  for (const day of data.days) {
    const time = Date.parse(day?.at);
    if (typeof day?.at !== 'string' || !Number.isFinite(time) || new Date(time).toISOString() !== day.at ||
        Math.floor(time / DAY_MS) <= Math.floor(last / DAY_MS) || time > now + 300_000 ||
        !Array.isArray(day.prs) || !day.prs.length || day.prs.length > 50_000 ||
        day.prs.some(n => !Number.isSafeInteger(n) || n < 1) || new Set(day.prs).size !== day.prs.length) return null;
    last = time;
  }
  if (now - last > ARCHIVE_MAX_AGE_MS) return null;
  const c = data.calibration;
  if (c !== null && (!c || !validCounts(c) || !validError(c.merged, c.historicalErrorDays) ||
      !validError(c.merged, c.blendedErrorDays))) return null;
  const { merges, accuracy } = data;
  if (merges !== undefined && (!merges || merges.at !== data.days.at(-1)!.at ||
      Date.parse(merges.at) > now || !validDurations(merges.durationsSeconds))) return null;
  if (accuracy !== undefined && (!merges || !accuracy || !validCounts(accuracy) ||
      !Number.isSafeInteger(accuracy.hits) || accuracy.hits < 0 || accuracy.hits > accuracy.merged ||
      !validError(accuracy.merged, accuracy.medianErrorDays))) return null;
  return data;
}

export function inNewPackageReview(pr: InflightPrItem) {
  return pr.lane === 'newpkg' && pr.stage === 'moderator' && !pr.mergedAt && !pr.publication && !pr.blockingReason;
}

// Only the last two weeks inform pace. A flat, reversed or discontinuous series
// is still useful in the chart but cannot be extrapolated into a date.
export function rankPace(points: RankPoint[], now: number): number | null {
  const recent = points.filter(p => Date.parse(p.at) > now - 14 * DAY_MS);
  if (recent.length < MIN_RANK_DAYS) return null;
  const first = recent[0];
  const last = recent[recent.length - 1];
  const span = (Date.parse(last.at) - Date.parse(first.at)) / DAY_MS;
  if (span < 5.5 || now - Date.parse(last.at) > 2 * DAY_MS || first.rank <= last.rank ||
    recent.some((p, i) => i && Date.parse(p.at) - Date.parse(recent[i - 1].at) > 2.5 * DAY_MS)) return null;
  return (first.rank - last.rank) / span;
}

// The sampler and the live page must evaluate exactly the same two candidates.
export function candidates(remaining: number, rank: number, pace: number | null) {
  if (!(remaining > 0 && rank >= 1 && pace && pace > 0)) return null;
  const projected = rank / pace;
  if (!Number.isFinite(projected) || projected > 180) return null;
  return { historical: remaining, blended: (remaining + projected) / 2 };
}

export function calibratedConfidence(c: EtaCalibration | null): EtaConfidence {
  if (!c || c.merged < MIN_RANK_SAMPLES || c.historicalErrorDays === null || c.blendedErrorDays === null ||
      c.historicalErrorDays <= 0 || c.blendedErrorDays > 0.9 * c.historicalErrorDays) return 'low';
  const completion = c.merged / (c.open + c.merged + c.closed);
  if (completion < 0.7) return 'low';
  return c.merged >= HIGH_CONFIDENCE_SAMPLES && completion >= 0.85 && c.blendedErrorDays <= 3 ? 'high' : 'medium';
}

type Sample = { syncedAt: string; newPkgSamples: number; newPkgDurationsSeconds?: number[]; stale: boolean };
type RemainingWindow = { samples: number; low: number; center: number; high: number };

// Durations are sorted once at collection. Find the first review that would
// still have been open at this age, then interpolate within that suffix only.
export function conditionalWindow(seconds: number[], elapsedMs: number) {
  let left = 0;
  let right = seconds.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (seconds[mid] * 1000 <= elapsedMs) left = mid + 1;
    else right = mid;
  }
  const samples = seconds.length - left;
  const remaining = (q: number) => {
    const i = left + q * (samples - 1);
    const lo = seconds[Math.floor(i)];
    const time = lo + (seconds[Math.ceil(i)] - lo) * (i % 1);
    return (time * 1000 - elapsedMs) / DAY_MS;
  };
  const window = samples >= MIN_MERGE_SAMPLES
    ? { samples, low: remaining(0.25), center: remaining(0.5), high: remaining(0.75) } : null;
  return { samples, window };
}

// Use the same decision and interval for archived forecasts and live requests.
// Moving the center preserves the absolute spread, except at the present time.
export function estimateWindow(window: RemainingWindow, rank: number | null, pace: number | null,
  calibration: EtaCalibration | null) {
  // A strong global result cannot compensate for a thin tail at this PR's age.
  const pair = rank === null || window.samples < MIN_RANK_SAMPLES ? null : candidates(window.center, rank, pace);
  const grade = calibratedConfidence(calibration);
  const confidence = grade === 'high' && window.samples < HIGH_CONFIDENCE_SAMPLES ? 'medium' : grade;
  if (!pair || confidence === 'low') {
    return { low: window.low, center: window.center, high: window.high, pair, method: 'historical' as const, confidence: 'low' as const };
  }
  const shift = pair.blended - window.center;
  return { low: Math.max(0, window.low + shift), center: pair.blended, high: window.high + shift,
    pair, method: 'blended' as const, confidence };
}

export function newPackageEta(pr: InflightPrItem, sample: Sample | null, archive: EtaArchive | null,
  now = Date.now()): NewPackageEta | undefined {
  if (!inNewPackageReview(pr)) return;
  const created = Date.parse(pr.createdAt);
  const elapsed = (now - created) / DAY_MS;
  if (!Number.isFinite(elapsed) || elapsed < 0) return;
  const checked = Date.parse(pr.checkedAt ?? '');
  const current = !pr.stale && Number.isFinite(checked) && checked >= created &&
    checked <= now + 60_000 && now - checked < 5 * 60_000;
  const exact = current && pr.rankSource === 'exact' && Number.isSafeInteger(pr.queueRank) &&
    pr.queueRank !== null && pr.queueRank > 0 && pr.queueRank <= pr.laneTotal;
  const points = new Map<string, RankPoint>();
  for (const { at, prs } of archive?.days ?? []) {
    if (Date.parse(at) < created || Date.parse(at) > now || Date.parse(at) <= now - 30 * DAY_MS) continue;
    const i = prs.indexOf(pr.prNumber);
    if (i >= 0) points.set(at.slice(0, 10), { at, rank: i + 1 });
  }
  if (exact) {
    const at = new Date(checked).toISOString();
    const day = at.slice(0, 10);
    if (!points.has(day) || points.get(day)!.at < at) points.set(day, { at, rank: pr.queueRank! });
  }
  const rankHistory = [...points.values()].sort((a, b) => a.at.localeCompare(b.at));
  const pace = rankPace(rankHistory, now);
  const merges = archive?.merges;
  // Never apply legacy calibration to a different model or to a partial sample.
  const calibration = merges ? archive?.calibration ?? null : null;
  const sampleTime = merges?.at ?? sample?.syncedAt ?? null;
  const sampleAge = now - Date.parse(sampleTime ?? '');
  const stale = merges ? !(sampleAge >= 0 && sampleAge <= ARCHIVE_MAX_AGE_MS)
    : sample && (sample.stale || !(sampleAge >= -60_000 && sampleAge < 300_000));
  const durations = merges?.durationsSeconds ?? sample?.newPkgDurationsSeconds;
  const valid = validDurations(durations) && (merges || durations.length === sample?.newPkgSamples);
  const { samples, window } = conditionalWindow(valid ? durations : [], now - created);
  const result: NewPackageEta = {
    method: 'unavailable', confidence: 'low', reason: null, remainingDays: null, referenceAt: null,
    optimisticDays: null, conservativeDays: null, optimisticAt: null, conservativeAt: null,
    medianDays: window ? elapsed + window.center : null, elapsedDays: elapsed,
    samples, totalSamples: valid ? durations.length : 0, sampleWindowDays: merges ? 30 : 7, sampledAt: sampleTime,
    rankHistory, pacePerDay: pace, calibration, accuracy: merges ? archive?.accuracy ?? null : null
  };
  if (!current || stale) return { ...result, reason: 'stale' };
  if (!window) return { ...result, reason: 'sample' };
  const estimate = estimateWindow(window, exact ? pr.queueRank : null, pace, calibration);
  const iso = (days: number) => new Date(now + Math.round(days * DAY_MS)).toISOString();
  return {
    ...result, method: estimate.method, confidence: estimate.confidence,
    remainingDays: estimate.center, referenceAt: iso(estimate.center),
    optimisticDays: estimate.low, optimisticAt: iso(estimate.low),
    conservativeDays: estimate.high, conservativeAt: iso(estimate.high)
  };
}

type Locale = 'zh' | 'en';

export function formatEtaDays(days: number, locale: Locale) {
  const n = Math.round(days);
  if (days < 1) return locale === 'zh' ? '不足 1 天' : 'Under 1 day';
  return locale === 'zh' ? `${n} 天` : `${n} day${n === 1 ? '' : 's'}`;
}

const dates = {
  zh: new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Shanghai' }),
  en: new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
};

export function formatEtaDate(iso: string, locale: Locale) {
  return dates[locale].format(Date.parse(iso));
}

function dateRange(start: string, end: string, locale: Locale) {
  const a = formatEtaDate(start, locale);
  const b = formatEtaDate(end, locale);
  if (a === b) return a;
  if (locale === 'en') return dates.en.formatRange(Date.parse(start), Date.parse(end)).replace(/\s*–\s*/g, '–');
  const year = a.split('年')[0] + '年';
  const month = a.split('月')[0] + '月';
  return a + '至' + (b.startsWith(month) ? b.slice(month.length) : b.startsWith(year) ? b.slice(year.length) : b);
}

export function referenceText(eta: NewPackageEta, locale: Locale, pending = false) {
  const zh = locale === 'zh';
  const label = eta.method === 'blended' ? (zh ? '合并时间估算' : 'Estimated merge')
    : (zh ? '历史耗时参考' : 'Historical reference');
  const confidence = zh ? { low: '低', medium: '中', high: '高' }[eta.confidence] : eta.confidence;
  if (pending) {
    return { label, confidence, value: zh ? '正在核对历史样本…' : 'Checking past merges…', date: null };
  }
  if (eta.remainingDays !== null && eta.referenceAt) {
    const lo = eta.optimisticDays ?? eta.remainingDays;
    const hi = eta.conservativeDays ?? eta.remainingDays;
    const first = lo < 1 ? '<1' : Math.round(lo);
    const last = Math.round(hi);
    const value = hi < 1 ? formatEtaDays(hi, locale)
      : first === last ? (zh ? '约 ' : 'About ') + formatEtaDays(hi, locale)
      : zh ? `约 ${first}～${last} 天` : `About ${first}–${last} days`;
    const date = dateRange(eta.optimisticAt ?? eta.referenceAt, eta.conservativeAt ?? eta.referenceAt, locale);
    return { label, confidence, value, date };
  }
  const value = eta.reason === 'stale' ? (zh ? '数据待刷新' : 'Awaiting refresh')
    : (zh ? '样本不足' : 'Too few samples');
  return { label, confidence, value, date: null };
}
