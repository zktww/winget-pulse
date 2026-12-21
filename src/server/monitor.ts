import { fullCheckCount, fullChecks, type ProductionCheckSummary } from './production-probes.js';
import { monitorTiming } from './monitor-timing.js';

const minute = 60_000;
const hour = 60 * minute;
export interface MonitorReceipt extends ProductionCheckSummary {
  id: string;
  checkedAt: string;
  scheduledAt: string | null;
  statusCode: 200 | 503;
  eta: string;
  production: string;
  aborted: boolean;
}

export function complete(row: ProductionCheckSummary & { aborted: boolean }) {
  return !row.aborted && row.checked === fullCheckCount && !row.skipped.length;
}

export function passed(row: MonitorReceipt) {
  return complete(row) && row.statusCode === 200 && !row.failed.length;
}

const iso = (raw: unknown): raw is string => typeof raw === 'string' &&
  Number.isFinite(Date.parse(raw)) && new Date(raw).toISOString() === raw;
const validCount = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const validNames = (v: unknown): v is string[] => Array.isArray(v) && v.length <= fullCheckCount &&
  new Set(v).size === v.length && v.every(name => fullChecks.includes(name));

// Only accept the small set of fields we generate. Do not surface raw probe
// errors, endpoint responses, invocation IDs, or arbitrary stored properties.
export function parseReceipt(raw: unknown): MonitorReceipt | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, checkedAt, scheduledAt, statusCode, eta, production, checked, failed, skipped,
    retries, requests, bytes, durationMs, warning, aborted } = raw as MonitorReceipt;
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || !iso(checkedAt) ||
      !(scheduledAt === null || iso(scheduledAt)) || ![200, 503].includes(statusCode) ||
      !['fresh', 'warning', 'overdue', 'unavailable'].includes(eta) ||
      !['fresh', 'warning', 'overdue', 'unavailable'].includes(production) ||
      ![checked, retries, requests, bytes, durationMs].every(validCount) ||
      !validNames(failed) || !validNames(skipped) || typeof warning !== 'boolean' || typeof aborted !== 'boolean' ||
      checked + skipped.length > fullCheckCount || retries > fullCheckCount || failed.length > checked ||
      failed.some(name => skipped.includes(name))) return null;
  const receipt = { id, checkedAt, scheduledAt, statusCode, eta, production, checked, failed, skipped,
    retries, requests, bytes, durationMs, warning, aborted };
  return statusCode === 200 && !passed(receipt) ? null : receipt;
}

// Skip only when we can afford to lose the next delivery. From this
// quarter's start, allow two more quarters, 15 min of jitter and a
// 5 min function budget before the next pass.
export function coveredSlot(latest: MonitorReceipt | undefined, now: number) {
  if (!latest || !passed(latest)) return false;
  const last = Date.parse(latest.checkedAt);
  const quarter = 15 * minute;
  const start = Math.floor(now / quarter) * quarter;
  return last <= now && start + 3 * quarter + 5 * minute < last + hour;
}

export function publicReceipt({ id: _id, ...receipt }: MonitorReceipt) {
  return { ...receipt, fallback: null };
}

// Count actual completions. Neither a late delivery nor an eventual success
// can backfill a prior hour. Keep checked hours separate from green hours.
export function summarizeMonitor(records: MonitorReceipt[], now = Date.now(), enabled = true) {
  const until = Math.floor(now / hour) * hour;
  const rows = records.filter(r => Date.parse(r.checkedAt) <= now)
    .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
  const latest = rows[0];
  const lastSuccess = rows.find(passed)?.checkedAt ?? null;
  const first = rows.at(-1)?.checkedAt;
  const firstHour = first ? Math.floor(Date.parse(first) / hour) * hour : Infinity;
  const consecutiveFailures = lastSuccess ? rows.findIndex(passed) : rows.length;
  const checked = new Set<number>(), green = new Set<number>();
  for (const row of rows) {
    const bucket = Math.floor(Date.parse(row.checkedAt) / hour) * hour;
    if (complete(row)) checked.add(bucket);
    if (passed(row)) green.add(bucket);
  }
  const hourStatus = (start: number) => green.has(start) ? 'passed' : checked.has(start) ? 'failed'
    : start < firstHour ? 'unknown' : 'missing';

  function coverage(totalHours: number) {
    const from = until - totalHours * hour;
    let passedHours = 0, checkedHours = 0, unknownHours = 0;
    const missingHours: string[] = [];
    for (let start = from; start < until; start += hour) {
      const state = hourStatus(start);
      if (state === 'passed') passedHours++;
      if (state === 'passed' || state === 'failed') checkedHours++;
      if (state === 'unknown') unknownHours++;
      if (state === 'missing') missingHours.push(new Date(start).toISOString());
    }
    return { from: new Date(from).toISOString(), until: new Date(until).toISOString(),
      totalHours, checkedHours, passedHours, unknownHours, missingHours,
      checkedPercent: unknownHours ? null : Math.round(10_000 * checkedHours / totalHours) / 100,
      passedPercent: unknownHours ? null : Math.round(10_000 * passedHours / totalHours) / 100 };
  }

  const age = lastSuccess ? now - Date.parse(lastSuccess) : Infinity;
  const timing = monitorTiming(lastSuccess, consecutiveFailures, now);
  const status = !enabled ? 'disabled' : !latest ? 'unavailable'
    : consecutiveFailures >= 2 || !lastSuccess ? 'failed' : age >= hour ? 'overdue'
    : age >= 45 * minute || consecutiveFailures || latest.warning ? 'warning' : 'fresh';
  const recent = rows.filter(row => Date.parse(row.checkedAt) > now - 24 * hour);
  const usage24h = recent.reduce((totals, row) => ({
    runs: totals.runs + 1, requests: totals.requests + row.requests, bytes: totals.bytes + row.bytes,
    retries: totals.retries + row.retries, durationMs: totals.durationMs + row.durationMs
  }), { runs: 0, requests: 0, bytes: 0, retries: 0, durationMs: 0 });
  let last = now, longest = 0;
  for (const row of rows) {
    if (!passed(row)) continue;
    const time = Date.parse(row.checkedAt);
    longest = Math.max(longest, last - Math.max(time, now - 24 * hour));
    last = time;
    if (time <= now - 24 * hour) break;
  }

  // Count a visible initial failure streak even when no earlier pass exists.
  if (first) longest = Math.max(longest, last - Math.max(Date.parse(first), now - 24 * hour));

  return {
    ok: status === 'fresh' || status === 'warning', status, lastCheckedAt: latest?.checkedAt ?? null,
    lastSuccess, consecutiveFailures, previousHour: hourStatus(until - hour),
    currentHour: timing.passedThisHour ? 'passed' : checked.has(until) ? 'failed' : 'pending',
    needsRecovery: timing.needsRecovery, nextPassDueAt: timing.nextPassDueAt,
    maxSuccessGapSeconds24h: first ? Math.round(longest / 1000) : null,
    coverage24h: coverage(24), coverage7d: coverage(168), usage24h
  };
}
