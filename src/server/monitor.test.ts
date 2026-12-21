import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { coveredSlot, parseReceipt, summarizeMonitor, type MonitorReceipt } from './monitor.js';

const minute = 60_000;
const now = Date.parse('2026-12-21T12:00:00.000Z');
const ago = (m: number) => new Date(now - minute * m).toISOString();
function row(age: number, diff: Partial<MonitorReceipt> = {}): MonitorReceipt {
  return { id: Math.abs(age).toString(16).padStart(24, '0'), checkedAt: ago(age),
    statusCode: 200, scheduledAt: null, checked: 10, retries: 0, requests: 19,
    bytes: 1000, durationMs: 50, failed: [], skipped: [], aborted: false,
    eta: 'fresh', production: 'warning', warning: false, ...diff };
}
const fail = (age: number) => row(age, { failed: ['sitemap'], statusCode: 503 });

it('has exactly one GET schedule with two chances per half hour and a bounded function budget', () => {
  const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
  expect(config.crons).toBeUndefined();
  expect(config.schedules).toEqual({
    'production-checks': { path: '/api/health/jobs', requestMethod: 'GET', schedule: '*/15 * * * *' }
  });
  expect(config.functions['api/index.ts'].maxDuration).toBe(300);
  expect(config.rewrites).toContainEqual({ source: '/api/(.*)', destination: '/api/index?__path=$1' });
});

it.each([
  [44, 'fresh', true], [45, 'warning', true], [59, 'warning', true], [60, 'overdue', false]
])('checks freshness at the %i minute boundary', (age, status, ok) => {
  expect(summarizeMonitor([row(Number(age))], now)).toMatchObject({ status, ok });
});

it('reports consecutive failures and recovery independently of the last good check', () => {
  const records = [row(32), fail(21), fail(7)];
  expect(summarizeMonitor([records[0], records[1]], now)).toMatchObject({
    ok: true, status: 'warning', consecutiveFailures: 1, lastSuccess: ago(32) });
  expect(summarizeMonitor(records, now)).toMatchObject({
    ok: false, status: 'failed', consecutiveFailures: 2, lastSuccess: ago(32), lastCheckedAt: ago(7) });
  expect(summarizeMonitor([...records, row(0)], now)).toMatchObject({
    ok: true, status: 'fresh', consecutiveFailures: 0, lastSuccess: ago(0) });
  expect(summarizeMonitor([fail(1)], now)).toMatchObject({ status: 'failed', lastSuccess: null });
  expect(summarizeMonitor([], now)).toMatchObject({ status: 'unavailable', previousHour: 'unknown' });
  expect(summarizeMonitor([], now, false)).toMatchObject({ ok: false, status: 'disabled' });
});

it('does not count missing history as success, or backfill gaps from late deliveries', () => {
  const records = [row(121), row(120), row(115), fail(78),
    row(35, { checked: 9, skipped: ['staticRoutes'], statusCode: 503 }),
    row(5, { aborted: true, statusCode: 503 }), row(0, { scheduledAt: ago(15) }), row(-1)];
  expect(summarizeMonitor(records, now)).toMatchObject({
    lastSuccess: ago(0), previousHour: 'missing', maxSuccessGapSeconds24h: 115 * 60,
    coverage24h: { totalHours: 24, checkedHours: 2, passedHours: 2, unknownHours: 21,
      missingHours: [ago(60)], passedPercent: null },
    usage24h: { runs: 7, requests: 133, bytes: 7000, durationMs: 350 }
  });
  expect(summarizeMonitor([fail(30)], now).previousHour).toBe('failed');
});

it('counts distinct completed hours across seven days even with jitter and a lost primary delivery', () => {
  for (const dropFirst of [false, true]) {
    const history: MonitorReceipt[] = [];
    for (let i = 0; i < 168 * 4; i++) {
      if (dropFirst && i % 2 === 0) continue;
      const age = 168 * 60 - i * 15 - ((i * 7) % 15);
      if (!coveredSlot(history[0], now - age * minute)) history.unshift(row(age));
    }
    expect(history).toHaveLength(336);
    const report = summarizeMonitor(history, now);
    expect(report.coverage7d).toMatchObject({ totalHours: 168, checkedHours: 168, passedHours: 168,
      unknownHours: 0, checkedPercent: 100, passedPercent: 100, missingHours: [] });
    expect(report.maxSuccessGapSeconds24h).toBeLessThan(3600);
  }
});

it('separates checked, failed and missing hours and limits usage to the last rolling day', () => {
  const history = Array.from({ length: 24 }, (_, i) => row(i * 60 + 25));
  history[0] = fail(25);
  history.splice(1, 1);
  history.push(row(1440));
  expect(summarizeMonitor(history, now)).toMatchObject({
    coverage24h: { checkedHours: 23, passedHours: 22, checkedPercent: 95.83, passedPercent: 91.67,
      missingHours: [ago(120)] }, usage24h: { runs: 23 }
  });
});

it('strips extraneous properties and rejects inconsistent or malformed receipts', () => {
  const clean = row(0);
  expect(parseReceipt({ ...clean, private: 'not-for-export' })).toEqual(clean);
  for (const bad of [{ id: 'unexpected' }, { failed: ['unknown'] }, { checked: 9 },
    { failed: ['sitemap'] }, { skipped: ['search'] }, { aborted: true }, { bytes: -1 },
    { checkedAt: 'never' }, { retries: Infinity }, { scheduledAt: 123 }]) {
    expect(parseReceipt({ ...clean, ...bad })).toBeNull();
  }
  expect(parseReceipt(fail(1))).toEqual(fail(1));
});

it('includes a known initial outage in the longest interval without a pass', () => {
  const history = [fail(301), fail(121), fail(61)];
  expect(summarizeMonitor(history, now).maxSuccessGapSeconds24h).toBe(301 * 60);
  expect(summarizeMonitor([...history, row(1)], now).maxSuccessGapSeconds24h).toBe(300 * 60);
  expect(summarizeMonitor([], now).maxSuccessGapSeconds24h).toBeNull();
});
