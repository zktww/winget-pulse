import type { EtaConfidence, InflightPrItem } from './types.js';

export const DAY_MS = 86_400_000;
export const ARCHIVE_MAX_AGE_MS = 3 * DAY_MS;
export const MIN_MERGE_SAMPLES = 5;
export const MIN_RANK_DAYS = 7;

export interface RankPoint { at: string; rank: number }
export interface EtaCalibration {
  // The first eligible prediction only, one observation per independent PR.
  merged: number;
  open: number;
  closed: number;
  historicalErrorDays: number | null;
  blendedErrorDays: number | null;
}

export interface EtaArchive {
  schema: 1;
  days: { at: string; prs: number[] }[];
  calibration: EtaCalibration | null;
}

export interface NewPackageEta {
  method: 'historical' | 'blended' | 'unavailable';
  reason: 'stale' | 'sample' | 'past-median' | null;
  confidence: EtaConfidence;
  remainingDays: number | null;
  referenceAt: string | null;
  medianDays: number | null;
  elapsedDays: number;
  samples: number;
  sampledAt: string | null;
  rankHistory: RankPoint[];
  pacePerDay: number | null;
  calibration: EtaCalibration | null;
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
  if (c !== null) {
    if (!c || ![c.merged, c.open, c.closed].every(n => Number.isSafeInteger(n) && n >= 0) ||
      ![c.historicalErrorDays, c.blendedErrorDays].every(n => c.merged > 0
        ? typeof n === 'number' && Number.isFinite(n) && n >= 0 : n === null)) return null;
  }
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
  if (!c || c.merged < 30 || c.historicalErrorDays === null || c.blendedErrorDays === null ||
      c.historicalErrorDays <= 0 || c.blendedErrorDays > 0.9 * c.historicalErrorDays) return 'low';
  const completion = c.merged / (c.open + c.merged + c.closed);
  if (completion < 0.7) return 'low';
  return c.merged >= 100 && completion >= 0.85 && c.blendedErrorDays <= 3 ? 'high' : 'medium';
}

type Sample = { syncedAt: string; newPkgSamples: number; p50NewPkgMinutes: number; stale: boolean };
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
  const calibration = archive?.calibration ?? null;
  const samples = sample?.newPkgSamples ?? 0;
  const median = (sample?.p50NewPkgMinutes ?? 0) / 1440;
  const valid = Number.isFinite(median) && median > 0 && Number.isSafeInteger(samples) && samples >= MIN_MERGE_SAMPLES;
  const result: NewPackageEta = {
    method: 'unavailable', confidence: 'low', reason: null, remainingDays: null, referenceAt: null,
    medianDays: valid ? median : null, elapsedDays: elapsed, samples, sampledAt: sample?.syncedAt ?? null,
    rankHistory, pacePerDay: pace, calibration
  };
  const sampleAge = now - Date.parse(sample?.syncedAt ?? '');
  if (!current || sample?.stale || (sample && !(sampleAge >= -60_000 && sampleAge < 300_000))) {
    return { ...result, reason: 'stale' };
  }
  if (!valid) return { ...result, reason: 'sample' };
  const historical = median - elapsed;
  if (historical <= 0) return { ...result, reason: 'past-median' };
  const forecasts = exact ? candidates(historical, pr.queueRank!, pace) : null;
  const confidence = calibratedConfidence(calibration);
  const usePace = forecasts && confidence !== 'low';
  const remainingDays = usePace ? forecasts.blended : historical;
  const target = now + remainingDays * DAY_MS;
  if (!Number.isFinite(new Date(target).getTime())) return { ...result, reason: 'sample' };
  return {
    ...result, method: usePace ? 'blended' : 'historical', remainingDays,
    confidence: usePace ? confidence : 'low', referenceAt: new Date(target).toISOString()
  };
}

export function referenceText(eta: NewPackageEta, locale: 'zh' | 'en') {
  const zh = locale === 'zh';
  const blended = eta.method === 'blended';
  const label = blended ? (zh ? '合并时间估算' : 'Estimated merge')
    : (zh ? '历史耗时参考' : 'Historical reference');
  const confidence = zh ? { low: '低', medium: '中', high: '高' }[eta.confidence] : eta.confidence;
  if (eta.remainingDays !== null && eta.referenceAt) {
    const n = Math.round(eta.remainingDays);
    const value = eta.remainingDays < 1 ? (zh ? '不足 1 天' : 'Under 1 day')
      : zh ? `约 ${n} 天` : `About ${n} day${n === 1 ? '' : 's'}`;
    const date = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
      year: 'numeric', month: zh ? 'long' : 'short', day: 'numeric',
      timeZone: zh ? 'Asia/Shanghai' : 'UTC'
    }).format(Date.parse(eta.referenceAt));
    return { label, confidence, value, date };
  }
  const value = eta.reason === 'past-median' ? (zh ? '已超过中位耗时' : 'Past the median')
    : eta.reason === 'stale' ? (zh ? '数据待刷新' : 'Awaiting refresh')
    : (zh ? '样本不足' : 'Too few samples');
  return { label, confidence, value, date: null };
}
