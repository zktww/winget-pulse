import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import type { MonitorReceipt } from './monitor.js';

const cache = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('@vercel/functions', () => ({ getCache: () => cache }));
const now = Date.parse('2026-12-21T02:45:00Z');
const prefix = 'winget-pulse:monitor:v1:production';
const retention = 8 * 86400;
const rest = vi.fn();
function receipt(index: number, ageMinutes = 0): MonitorReceipt {
  return {
    id: index.toString(16).padStart(24, '0'), checkedAt: new Date(now - ageMinutes * 60_000).toISOString(),
    scheduledAt: null, statusCode: 200, eta: 'fresh', production: 'fresh', checked: 10, retries: 0,
    requests: 19, bytes: 1000, durationMs: 100, warning: false, failed: [], skipped: [], aborted: false
  };
}
function redis() {
  vi.stubEnv('PULSE_MONITOR_REST_URL', 'https://monitor.example.org');
  vi.stubEnv('PULSE_MONITOR_REST_TOKEN', 'testing-token');
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.resetModules();
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('PULSE_MONITOR_REST_URL', undefined);
  vi.stubEnv('PULSE_MONITOR_REST_TOKEN', undefined);
  vi.stubEnv('PULSE_USAGE_REST_URL', 'https://counters.example.org');
  vi.stubEnv('PULSE_USAGE_REST_TOKEN', 'usage-only');
  vi.stubGlobal('fetch', rest);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it('uses runtime history and leases without contacting a usage-only endpoint', async () => {
  const { claimRun, saveReceipt, readHistory } = await import('./monitor-store.js');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const row = receipt(1);
  expect((await readHistory()).storage).toBe('runtime');
  expect(await claimRun(row.id)).toBe(true);
  expect(await claimRun('slot-1-initial')).toBe(true);
  await saveReceipt(row);
  expect(await readHistory()).toEqual({ storage: 'runtime', records: [row] });
  expect(rest).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

it.each(['PULSE_MONITOR_REST_URL', 'PULSE_MONITOR_REST_TOKEN'])(
  'reports missing %s without taking the usage credential', async key => {
    redis();
    vi.stubEnv(key, undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { readHistory } = await import('./monitor-store.js');
    expect((await readHistory()).storage).toBe('runtime');
    expect(rest).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('pulse.monitor.redis_read_failed');
  });

it('takes one Redis lease before probing and remembers completions across recent deployments', async () => {
  redis();
  const { claimRun, saveReceipt, readHistory } = await import('./monitor-store.js');
  const row = receipt(1);
  rest.mockResolvedValueOnce(Response.json([{ result: 'OK' }]))
    .mockResolvedValueOnce(Response.json([1, 0, 0, 1, 'OK'].map(result => ({ result }))))
    .mockResolvedValueOnce(Response.json([{ result: null }]))
    .mockResolvedValueOnce(Response.json([{ result: [JSON.stringify(row), 'bad', '{}'] }]));
  expect(await Promise.all([claimRun(row.id), claimRun(row.id)])).toEqual([true, false]);
  expect(rest).toHaveBeenCalledTimes(1);
  const [url, request] = rest.mock.calls[0];
  expect(url).toBe('https://monitor.example.org/multi-exec');
  expect(new Headers(request.headers).get('authorization')).toBe('Bearer testing-token');
  expect(request.redirect).toBe('error');
  expect(request.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(request.body)).toEqual([['SET', prefix + ':' + row.id, 'running', 'NX', 'EX', 300]]);
  const input = { ...row, extraneous: 'not-for-storage' };
  await saveReceipt(input);
  const commands = JSON.parse(rest.mock.calls[1][1].body);
  expect(JSON.parse(commands[0][3])).toEqual(row);
  expect(commands).toEqual([
    ['ZADD', prefix, now, expect.any(String)],
    ['ZREMRANGEBYSCORE', prefix, '-inf', now - retention * 1000],
    ['ZREMRANGEBYRANK', prefix, 0, -801],
    ['EXPIRE', prefix, retention],
    ['SET', prefix + ':' + row.id, 'done', 'EX', retention]
  ]);
  expect(await claimRun(receipt(2).id)).toBe(false);
  expect(await readHistory()).toEqual({ storage: 'redis', records: [row] });

  // Subsequent writes within 12h skip bucket-wide EXPIRE to avoid rewriting every sorted-set row in D1
  const second = receipt(2);
  rest.mockResolvedValueOnce(Response.json([1, 0, 0, 'OK'].map(result => ({ result }))));
  await saveReceipt(second);
  expect(JSON.parse(rest.mock.calls.at(-1)![1].body)).toEqual([
    ['ZADD', prefix, now, expect.any(String)],
    ['ZREMRANGEBYSCORE', prefix, '-inf', now - retention * 1000],
    ['ZREMRANGEBYRANK', prefix, 0, -801],
    ['SET', prefix + ':' + second.id, 'done', 'EX', retention]
  ]);
  expect(cache.get).not.toHaveBeenCalled();
  expect(cache.set).not.toHaveBeenCalled();
});

it('coalesces public reads briefly, preserves newer completions and ignores invalid, future and expired rows', async () => {
  const { readHistory, saveReceipt } = await import('./monitor-store.js');
  const old = receipt(1, 30);
  cache.get.mockResolvedValue([old, {}, null, receipt(3, -10), receipt(4, 8 * 1440)]);
  const [a, b] = await Promise.all([readHistory(), readHistory()]);
  expect(a).toEqual({ storage: 'runtime', records: [old] });
  expect(a).toEqual(b);
  expect(cache.get).toHaveBeenCalledTimes(1);
  const fresh = receipt(1);
  await saveReceipt(fresh);
  expect(cache.set).toHaveBeenCalledWith(prefix, expect.any(String), { ttl: retention });
  expect((await readHistory()).records).toEqual([fresh]);
  cache.get.mockResolvedValue([receipt(2, 10), old]);
  vi.advanceTimersByTime(15_001);
  expect((await readHistory()).records).toEqual([fresh, receipt(2, 10)]);
});

it('keeps a bounded history, separates preview from production and expires abandoned local leases', async () => {
  const { readHistory, saveReceipt, claimRun } = await import('./monitor-store.js');
  cache.get.mockResolvedValueOnce(Array.from({ length: 800 }, (_, i) => receipt(i + 1, i + 1)));
  const row = receipt(0);
  await saveReceipt(row);
  const history = await readHistory();
  expect(history.records).toHaveLength(800);
  expect(history.records.at(-1)).toEqual(receipt(799, 799));
  expect(await claimRun(row.id)).toBe(false);
  vi.stubEnv('VERCEL_ENV', 'preview');
  expect((await readHistory()).records).toEqual([]);
  expect(cache.get).toHaveBeenLastCalledWith('winget-pulse:monitor:v1:preview');
  expect(await claimRun(row.id)).toBe(true);
  expect(await claimRun(row.id)).toBe(false);
  vi.advanceTimersByTime(300_001);
  expect(await claimRun(row.id)).toBe(true);
});

it('keeps checking during Redis or runtime failures without sending credentials to invalid origins or logs', async () => {
  const { claimRun, saveReceipt, readHistory } = await import('./monitor-store.js');
  redis();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  rest.mockRejectedValue(new Error('testing-token'));
  cache.get.mockRejectedValue(new Error('testing-token'));
  const row = receipt(1);
  expect(await claimRun(row.id)).toBe(true);
  await saveReceipt(row);
  expect(rest).toHaveBeenCalledTimes(2);
  vi.stubEnv('PULSE_MONITOR_REST_URL', 'http://invalid.example.org');
  expect(await readHistory()).toEqual({ storage: 'local', records: [row] });
  expect(rest).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('testing-token');
  expect(cache.set).not.toHaveBeenCalled();
});

it('suppresses duplicate executions originating from another instance in the same runtime region', async () => {
  const { claimRun } = await import('./monitor-store.js');
  const row = receipt(3);
  cache.get.mockResolvedValueOnce(now + 10_000).mockResolvedValueOnce(null).mockResolvedValueOnce([row]);
  expect(await claimRun(receipt(2).id)).toBe(false);
  expect(await claimRun(row.id)).toBe(false);
  expect(cache.set).not.toHaveBeenCalled();
});

it('allows a stale runtime lease to expire and keeps concurrent writes in the same instance', async () => {
  const { claimRun, saveReceipt, readHistory } = await import('./monitor-store.js');
  cache.get.mockResolvedValueOnce(now - 1).mockResolvedValue([]);
  const fresh = receipt(1);
  const older = receipt(2, 5);
  expect(await claimRun(fresh.id)).toBe(true);
  expect(cache.set).toHaveBeenCalledWith(prefix + ':' + fresh.id, now + 300_000, { ttl: 300 });
  await Promise.all([saveReceipt(fresh), saveReceipt(older)]);
  expect(cache.set).toHaveBeenLastCalledWith(prefix, expect.any(String), { ttl: retention });
  expect((await readHistory()).records).toEqual([fresh, older]);
  // A cold instance must be able to read the packed entry independently.
  cache.get.mockResolvedValue(cache.set.mock.calls.at(-1)![1]);
  vi.resetModules();
  const cold = await import('./monitor-store.js');
  expect((await cold.readHistory()).records).toEqual([fresh, older]);
  vi.advanceTimersByTime(retention * 1000);
  expect((await cold.readHistory()).records).toEqual([]);
});

it('bounds compressed input and output and replaces a corrupt cache entry on the next write', async () => {
  const { saveReceipt, readHistory } = await import('./monitor-store.js');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const tooLong = ' '.repeat(512 * 1024 + 1);
  cache.get.mockResolvedValueOnce(tooLong).mockResolvedValueOnce(gzipSync(tooLong + '[]').toString('base64'))
    .mockResolvedValue('not valid gzip');
  expect((await readHistory()).records).toEqual([]);
  vi.advanceTimersByTime(15_001);
  expect((await readHistory()).records).toEqual([]);
  const fresh = receipt(9);
  await saveReceipt(fresh);
  expect(warn).toHaveBeenCalledTimes(3);
  cache.get.mockResolvedValue(cache.set.mock.calls[0][1]);
  vi.resetModules();
  const cold = await import('./monitor-store.js');
  expect((await cold.readHistory()).records).toEqual([fresh]);
});
