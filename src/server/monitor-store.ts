import { getCache } from '@vercel/functions';
import { gunzipSync, gzipSync } from 'node:zlib';
import { parseReceipt, type MonitorReceipt } from './monitor.js';
import { sharedStore, transaction } from './redis-rest.js';

const retention = 8 * 86400;
// At most 96 regular attempts per day, including every recovery slot.
const limit = 800;
const lease = 300;
const maxBytes = 512 * 1024;

type History = { records: MonitorReceipt[]; storage: 'redis' | 'runtime' | 'local' };
interface Bucket {
  key: string;
  records: MonitorReceipt[];
  leases: Map<string, number>;
  pending: Promise<void>;
  memo?: { until: number; value: Promise<History> };
  expiredUntil?: number;
}
const buckets = new Map<string, Bucket>();

function bucket(): Bucket {
  const key = 'winget-pulse:monitor:v1:' + (process.env.VERCEL_ENV || 'development');
  if (!buckets.has(key)) buckets.set(key, { key, records: [], leases: new Map(), pending: Promise.resolve() });
  return buckets.get(key)!;
}

// Keep newer local completions through stale reads and transient cache failures.
// The underlying cache may evict early. Only Redis provides atomic leases.
function merge(b: Bucket, rows: unknown[] = []) {
  const now = Date.now();
  const unique = new Map<string, MonitorReceipt>();
  for (const item of [...b.records, ...rows.slice(0, limit)]) {
    const row = parseReceipt(item);
    if (!row) continue;
    const time = Date.parse(row.checkedAt);
    if (!(time > now - retention * 1000 && time <= now)) continue;
    const prior = unique.get(row.id);
    if (!prior || prior.checkedAt < row.checkedAt) unique.set(row.id, row);
  }
  b.records = [...unique.values()].sort((a, b) => b.checkedAt.localeCompare(a.checkedAt)).slice(0, limit);
  return b.records;
}

// A corrupt value is replaceable on the next successful write. A failed
// network read below is different: don't overwrite a potentially valid entry.
function unpack(raw: unknown): unknown[] {
  if (raw == null) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.length <= maxBytes) {
    try {
      const decoded = gunzipSync(Buffer.from(raw, 'base64'), { maxOutputLength: maxBytes });
      const rows = JSON.parse(decoded.toString());
      if (Array.isArray(rows)) return rows;
    } catch {
      // Invalid encoding, malformed JSON or expanded size over the limit.
    }
  }
  console.warn('pulse.monitor.invalid_history');
  return [];
}

async function readRuntime(b: Bucket): Promise<History> {
  if (process.env.VERCEL_ENV) {
    try {
      const rows = unpack(await getCache().get(b.key));
      return { records: merge(b, rows), storage: 'runtime' };
    } catch {
      console.warn('pulse.monitor.cache_read_failed');
    }
  }
  return { records: merge(b), storage: 'local' };
}

async function load(b: Bucket): Promise<History> {
  try {
    const store = sharedStore('monitor');
    if (store) {
      const [rows] = await transaction(store, [['ZREVRANGE', b.key, 0, limit - 1]]);
      if (!Array.isArray(rows)) throw new Error('Invalid history');
      const parsed = rows.slice(0, limit).map(row => {
        try { return JSON.parse(row); } catch { return null; }
      });
      return { records: merge(b, parsed), storage: 'redis' };
    }
  } catch {
    console.warn('pulse.monitor.redis_read_failed');
  }
  return readRuntime(b);
}

// Coalesce public health reads without pinning a replica's history for hours.
export function readHistory(): Promise<History> {
  const b = bucket();
  const now = Date.now();
  if (!b.memo || b.memo.until <= now) b.memo = { until: now + 15_000, value: load(b) };
  return b.memo.value;
}

export async function claimRun(id: string): Promise<boolean> {
  const b = bucket();
  const now = Date.now();
  for (const [key, expiry] of b.leases) if (expiry <= now) b.leases.delete(key);
  if (b.leases.has(id) || b.records.some(row => row.id === id && Date.parse(row.checkedAt) > now - retention * 1000)) {
    return false;
  }
  b.leases.set(id, now + lease * 1000);
  const key = b.key + ':' + id;
  try {
    const store = sharedStore('monitor');
    if (store) {
      const [result] = await transaction(store, [['SET', key, 'running', 'NX', 'EX', lease]]);
      if (result === null) return false;
      if (result === 'OK') return true;
      throw new Error('Invalid lease');
    }
  } catch {
    console.warn('pulse.monitor.redis_lease_failed');
  }
  // Cache GET + SET is best effort. On a storage outage, prefer a duplicate
  // read-only check over losing an entire scheduled run.
  if (process.env.VERCEL_ENV) {
    try {
      const cache = getCache();
      const until = await cache.get(key);
      if (typeof until === 'number' && until > now) return false;
      if ((await readRuntime(b)).records.some(row => row.id === id)) return false;
      await cache.set(key, now + lease * 1000, { ttl: lease });
    } catch {
      console.warn('pulse.monitor.cache_lease_failed');
    }
  }
  return true;
}

async function persist(b: Bucket, receipt: MonitorReceipt) {
  try {
    const store = sharedStore('monitor');
    if (store) {
      const now = Date.now();
      // Sorted-set entries are already pruned on every write by ZREMRANGEBYSCORE/RANK.
      // Refresh bucket-level EXPIRE at most every 12h so D1-backed stores don't rewrite all ~600 rows every 15m.
      const refreshTtl = !b.expiredUntil || b.expiredUntil <= now;
      const commands: (string | number)[][] = [
        ['ZADD', b.key, Date.parse(receipt.checkedAt), JSON.stringify(receipt)],
        ['ZREMRANGEBYSCORE', b.key, '-inf', now - retention * 1000],
        ['ZREMRANGEBYRANK', b.key, 0, -limit - 1],
        ...(refreshTtl ? [['EXPIRE', b.key, retention]] : []),
        ['SET', b.key + ':' + receipt.id, 'done', 'EX', retention]
      ];
      await transaction(store, commands);
      if (refreshTtl) b.expiredUntil = now + 12 * 3600_000;
      return;
    }
  } catch {
    console.warn('pulse.monitor.redis_write_failed');
  }
  if ((await readRuntime(b)).storage === 'runtime') {
    try {
      // Runtime Cache bills in 8 KB units. Most fields repeat across runs.
      const data = Buffer.from(JSON.stringify(b.records));
      if (data.length > maxBytes) throw new Error('History too large');
      const packed = gzipSync(data).toString('base64');
      if (packed.length > maxBytes) throw new Error('Packed history too large');
      await getCache().set(b.key, packed, { ttl: retention });
    } catch {
      console.warn('pulse.monitor.cache_write_failed');
    }
  }
}

export async function saveReceipt(input: MonitorReceipt): Promise<void> {
  const receipt = parseReceipt(input);
  if (!receipt) {
    console.warn('pulse.monitor.invalid_receipt');
    return;
  }
  const b = bucket();
  merge(b, [receipt]);
  b.memo = undefined;
  // Serialize cache read/merge/write cycles within one instance.
  b.pending = b.pending.then(() => persist(b, receipt));
  await b.pending;
  b.memo = undefined;
}
