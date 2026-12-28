import { waitUntil } from '@vercel/functions';
import { sharedStore, transaction } from './redis-rest.js';
import { normalizeUiEvent, type UiEvent } from '../shared/events.js';
import { isValidWinGetPackageId } from './classifier.js';
import type { BadgeKind } from './badge-telemetry.js';

type Badge = { kind: BadgeKind; source: string; target: string };
type Counter = UiEvent | Badge;
const DAY = 86_400_000;
const retention = 30;
const local = new Map<string, Map<string, number>>();
const expiredBuckets = new Map<string, number>();
const started = new Date().toISOString();
const dayOf = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const key = (date: string) => 'winget-pulse:usage:v1:' + date;

function count(row: Counter) {
  const now = Date.now();
  const day = dayOf(now);
  const store = sharedStore('usage');
  if (store) {
    // One atomic increment, no read-modify-write race across concurrent instances.
    // Refresh daily bucket EXPIRE once per 6h window to prevent D1 bucket-wide write amplification.
    for (const [d, until] of expiredBuckets) if (until <= now && d < day) expiredBuckets.delete(d);
    const refreshTtl = (expiredBuckets.get(day) ?? 0) <= now;
    if (refreshTtl) expiredBuckets.set(day, now + 6 * 3600_000);
    const commands: (string | number)[][] = [
      ['HINCRBY', key(day), JSON.stringify(row), 1],
      ...(refreshTtl ? [['EXPIRE', key(day), retention * 86400]] : [])
    ];
    const pending = transaction(store, commands).catch(() => {
      if (refreshTtl) expiredBuckets.delete(day);
      console.warn('pulse.usage.write_failed');
    });
    waitUntil(pending);
    return;
  }

  // Bounded fallback for local development and deployments without a database.
  const oldest = dayOf(now - (retention - 1) * DAY);
  for (const date of local.keys()) if (date < oldest) local.delete(date);
  const counters = local.get(day) ?? new Map<string, number>();
  local.set(day, counters);
  let field = JSON.stringify(row);
  if ('kind' in row && counters.size >= 512 && !counters.has(field)) {
    field = JSON.stringify({ ...row, target: 'other' });
  }
  counters.set(field, (counters.get(field) ?? 0) + 1);
}

function badgeRow({ kind, source, target }: Badge): Badge | null {
  if (typeof source !== 'string' || !/^[a-z.-]{1,32}$/.test(source) ||
      typeof target !== 'string' || !['pr', 'pkg', 'compare'].includes(kind)) return null;
  const accepted = kind === 'pr' ? /^[1-9]\d{0,9}$/.test(target)
    : /^[a-z0-9._+&-]+$/i.test(target) && isValidWinGetPackageId(target);
  return { kind, source, target: accepted ? target : 'other' };
}

export function recordUsage(value: Counter) {
  try {
    if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') return;
    const row = 'kind' in value ? badgeRow(value) : normalizeUiEvent(value);
    if (row) count(row);
  } catch {
    // Analytics must never take a badge or normal browsing off line.
    console.warn('pulse.usage.unavailable');
  }
}

function decodeDay(date: string, fields: unknown) {
  if (!Array.isArray(fields) || fields.length % 2) throw new Error('Invalid usage counters');
  const ui: (UiEvent & { count: number })[] = [];
  const badges: (Badge & { count: number })[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const row = JSON.parse(fields[i]);
    const count = Number(fields[i + 1]);
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid usage count');
    if (row?.kind) {
      const badge = badgeRow(row);
      if (badge) badges.push({ ...badge, count });
    } else {
      const event = normalizeUiEvent(row);
      if (event) ui.push({ ...event, count });
    }
  }
  return { date, ui, badges };
}

export async function usageReport(length: number) {
  const now = Date.now();
  const dates = Array.from({ length }, (_, i) => dayOf(now - (length - 1 - i) * DAY));
  const store = sharedStore('usage');
  const data = store
    ? await transaction(store, dates.map(day => ['HGETALL', key(day)]))
    : dates.map(date => [...(local.get(date) ?? [])].flat());
  return {
    scope: store ? 'shared' : 'instance', timezone: 'Asia/Shanghai',
    since: store ? dates[0] : started,
    days: dates.map((date, i) => decodeDay(date, data[i]))
  };
}
