import { waitUntil } from '@vercel/functions';
import { normalizeUiEvent, type UiEvent } from '../shared/events.js';
import { isValidWinGetPackageId } from './classifier.js';
import type { BadgeKind } from './badge-telemetry.js';

type Badge = { kind: BadgeKind; source: string; target: string };
type Counter = UiEvent | Badge;
type Store = { url: string; token: string };
const DAY = 86_400_000;
const retention = 30;
const local = new Map<string, Map<string, number>>();
const started = new Date().toISOString();
const dayOf = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const key = (date: string) => 'winget-pulse:usage:v1:' + date;

// Optional shared counters. Never forward request headers or credentials to
// redirects. Deployment secrets are server-only and unrelated to GA.
function sharedStore(): Store | null {
  const url = process.env.PULSE_USAGE_REST_URL?.trim();
  const token = process.env.PULSE_USAGE_REST_TOKEN?.trim();
  if (!url && !token) return null;
  if (!url || !token) throw new Error('Incomplete usage configuration');
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new Error('Invalid usage endpoint');
  return { url: endpoint.origin, token };
}

async function transaction(store: Store, commands: (string | number)[][]) {
  const res = await fetch(store.url + '/multi-exec', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
    headers: { Authorization: 'Bearer ' + store.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands)
  });
  if (!res.ok) throw new Error('Usage storage unavailable');
  const results = await res.json();
  if (!Array.isArray(results) || results.length !== commands.length ||
      results.some(row => !row || row.error || row.result === undefined)) throw new Error('Incomplete usage response');
  return results.map(row => row.result as unknown);
}

function count(row: Counter) {
  const now = Date.now();
  const day = dayOf(now);
  const store = sharedStore();
  if (store) {
    // One atomic increment, no read-modify-write race across concurrent instances.
    // A failed reply might already represent a committed write. Never retry it.
    const pending = transaction(store, [
      ['HINCRBY', key(day), JSON.stringify(row), 1],
      ['EXPIRE', key(day), retention * 86400]
    ]).catch(() => console.warn('pulse.usage.write_failed'));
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
  const store = sharedStore();
  const data = store
    ? await transaction(store, dates.map(day => ['HGETALL', key(day)]))
    : dates.map(date => [...(local.get(date) ?? [])].flat());
  return {
    scope: store ? 'shared' : 'instance', timezone: 'Asia/Shanghai',
    since: store ? dates[0] : started,
    days: dates.map((date, i) => decodeDay(date, data[i]))
  };
}
