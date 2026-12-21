import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getEtaArchive } from './queue/eta-archive';
import { runProductionChecks } from './production-checks';
import { readHistory, saveReceipt, claimRun } from './monitor-store';
import type { MonitorReceipt } from './monitor';
import { jobHealthRoutes } from './job-health';

vi.mock('./queue/eta-archive', () => ({ getEtaArchive: vi.fn() }));
vi.mock('./cache', () => ({ cacheGet: vi.fn(), cacheSet: vi.fn() }));
vi.mock('./production-checks', () => ({ runProductionChecks: vi.fn() }));
vi.mock('./monitor-store', () => ({ readHistory: vi.fn(), saveReceipt: vi.fn(), claimRun: vi.fn() }));
const summary = { failed: [], skipped: [], requests: 19, bytes: 2000, checked: 10, retries: 0,
  durationMs: 1000, warning: false };
let rows: MonitorReceipt[];
const now = Date.parse('2026-12-19T12:00:00Z');
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
function archive(hours: number, durationsSeconds = [1, 2]) {
  const at = ago(hours);
  vi.mocked(getEtaArchive).mockResolvedValue({
    schema: 1, days: [{ at, prs: [123] }], merges: { at, durationsSeconds }, calibration: null
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv('CRON_SECRET', undefined);
  vi.stubGlobal('fetch', vi.fn());
  archive(12);
  rows = [];
  vi.mocked(readHistory).mockImplementation(async () => ({ records: rows, storage: 'runtime' }));
  vi.mocked(saveReceipt).mockImplementation(async row => { rows = [row, ...rows]; });
  vi.mocked(claimRun).mockResolvedValue(true);
  vi.mocked(runProductionChecks).mockResolvedValue(summary);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([
  [35, 'fresh', 200], [36, 'warning', 200], [48, 'overdue', 503], [71, 'overdue', 503],
  [-1, 'unavailable', 503]
] as const)('reports the archive at age %s without queue IDs or raw durations', async (age, status, code) => {
  archive(age);
  const response = await jobHealthRoutes.request('/eta');
  expect(response.status).toBe(code);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ ok: code === 200, status, sampledAt: ago(age), samples: 2,
    lastRun: null, collection: 'unknown', sampleDays: 1,
    missingUtcDates: age === 71 ? ['2026-12-17', '2026-12-18'] : age === 48 ? ['2026-12-18'] : [] });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  [16, 'sampled'], [13, 'reused'], [10, 'unknown']
] as const)('separates workflow timing from stored UTC coverage at %s hours', async (age, collection) => {
  const lastRun = { id: 80, event: 'schedule', startedAt: ago(age) };
  const at = ago(15);
  vi.mocked(getEtaArchive).mockResolvedValue({
    schema: 1, days: [144, 96, 72, 15].map(h => ({ at: ago(h), prs: [123] })),
    merges: { at, durationsSeconds: [400] }, calibration: null, sourceRun: lastRun
  });
  const body = await (await jobHealthRoutes.request('/eta')).json();
  expect(body).toEqual({ ok: true, status: 'fresh', samples: 1, sampledAt: at, lastRun, collection,
    sampleDays: 4, missingUtcDates: ['2026-12-14', '2026-12-17'] });
});

it('raises an alarm for a missing archive or one without merge samples', async () => {
  vi.mocked(getEtaArchive).mockResolvedValueOnce(null);
  expect((await jobHealthRoutes.request('/eta')).status).toBe(503);
  archive(12, []);
  expect((await jobHealthRoutes.request('/eta')).status).toBe(503);
});

const run = {
  event: 'schedule', path: '.github/workflows/production.yml', head_repository: { full_name: 'zktww/winget-pulse' },
  head_branch: 'main', conclusion: 'success', run_started_at: ago(2)
};
it('coalesces simultaneous heartbeat checks and does not pass request credentials to GitHub', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ workflow_runs: [run] }));
  const responses = await Promise.all([1, 2].map(() =>
    jobHealthRoutes.request('/jobs', { headers: { authorization: 'Bearer fake-secret' } })));
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = vi.mocked(fetch).mock.calls[0];
  expect(url).toContain('production.yml/runs?event=schedule&branch=main&status=success');
  expect(init?.redirect).toBe('error');
  expect(new Headers(init?.headers).has('authorization')).toBe(false);
  for (const response of responses) {
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, production: {
      ok: true, status: 'warning', lastSuccess: ago(2) }, lastCron: null });
  }
});

it.each([{ run_started_at: ago(12) }, { event: 'workflow_dispatch' }, { head_branch: 'other' },
  { conclusion: 'failure' }, { head_repository: { full_name: 'other/repo' } }, { run_started_at: ago(-1) }])
('fails on a stale or untrusted production check %j', async changes => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ workflow_runs: [{ ...run, ...changes }] }));
  expect((await jobHealthRoutes.request('/jobs')).status).toBe(503);
});

const cronHeaders = { 'user-agent': 'vercel-cron/1.0', authorization: 'Bearer monitor-test-key',
  'ce-id': 'execution-001', 'ce-vssscheduledat': ago(0) };

function configure() {
  vi.stubEnv('CRON_SECRET', 'monitor-test-key');
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json({ workflow_runs: [{ ...run, run_started_at: ago(1) }] }));
}

it.each([
  [undefined, cronHeaders, 503],
  ['monitor-test-key', { 'user-agent': 'vercel-cron/1.0' }, 401],
  ['monitor-test-key', { ...cronHeaders, authorization: 'Bearer monitor-test-bad' }, 401]
] as const)('rejects misconfigured or forged cron requests without running probes', async (secret, headers, code) => {
  vi.stubEnv('CRON_SECRET', secret);
  const response = await jobHealthRoutes.request('/jobs', { headers });
  expect(response.status).toBe(code);
  expect(fetch).not.toHaveBeenCalled();
  expect(claimRun).not.toHaveBeenCalled();
  expect(saveReceipt).not.toHaveBeenCalled();
  expect(runProductionChecks).not.toHaveBeenCalled();
});

it('keeps ordinary reads, HEAD and the passive heartbeat unable to launch a check', async () => {
  configure();
  const publicRead = await jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, 'user-agent': 'browser' } });
  expect(await publicRead.json()).toMatchObject({ ok: false, monitor: { status: 'unavailable' } });
  const head = await jobHealthRoutes.request('/jobs', { method: 'HEAD', headers: cronHeaders });
  expect(await head.text()).toBe('');
  expect((await jobHealthRoutes.request('/jobs', { method: 'POST', headers: cronHeaders })).status).toBe(404);
  const monitor = await jobHealthRoutes.request('/monitor', { headers: cronHeaders });
  expect(monitor.status).toBe(503);
  expect(monitor.headers.get('cdn-cache-control')).toBe('no-store');
  expect(runProductionChecks).not.toHaveBeenCalled();
  expect(saveReceipt).not.toHaveBeenCalled();
  expect(claimRun).not.toHaveBeenCalled();
});

it('runs a verified full check, coalesces repeat deliveries, and never advances a heartbeat on a skip', async () => {
  configure();
  vi.setSystemTime(now + 6 * 60_000);
  const firstPass = ago(-0.1);
  const first = await jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, host: 'other.example' } });
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ ok: true, lastCron: { ...summary,
    checkedAt: firstPass, scheduledAt: ago(0), eta: 'fresh', production: 'fresh', statusCode: 200 } });
  expect(runProductionChecks).toHaveBeenCalledWith({ scope: 'full', retry: true, signal: expect.any(AbortSignal) });
  expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).has('authorization')).toBe(false);
  expect(rows[0].id).toMatch(/^[a-f0-9]{24}$/);
  vi.setSystemTime(now + 15 * 60_000);
  const duplicate = await jobHealthRoutes.request('/jobs', { headers: cronHeaders });
  expect(await duplicate.json()).toMatchObject({ duplicate: true, lastCron: { checkedAt: firstPass } });
  const guard = await jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, 'ce-id': 'guard' } });
  expect(await guard.json()).toMatchObject({ covered: true, lastCron: { checkedAt: firstPass } });
  expect(runProductionChecks).toHaveBeenCalledOnce();
  expect(saveReceipt).toHaveBeenCalledOnce();
  const monitor = await jobHealthRoutes.request('/monitor');
  expect(monitor.status).toBe(200);
  const out = await monitor.text();
  expect(out).not.toContain('execution-001');
  expect(out).not.toContain('monitor-test-key');
  expect(out).not.toContain(rows[0].id);
  expect(JSON.parse(out)).toMatchObject({ ok: true, lastSuccess: firstPass, storage: 'runtime',
    currentHour: 'passed', nextPassDueAt: ago(-1.1), needsRecovery: false,
    usage24h: { runs: 1, requests: 19 }, history: [{ checked: 10 }] });
  vi.setSystemTime(now + 30 * 60_000);
  await jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, 'ce-id': 'next' } });
  expect(runProductionChecks).toHaveBeenCalledTimes(2);
  expect(saveReceipt).toHaveBeenCalledTimes(2);
  expect(rows[0].checkedAt).toBe(ago(-0.5));
});

it('takes an early spare and alerts once per GitHub delay, escalation and recovery', async () => {
  configure();
  const check = async (minutes: number, lag: number) => {
    vi.setSystemTime(now + minutes * 60_000);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ workflow_runs: [{ ...run,
      run_started_at: ago(lag - minutes / 60) }] }));
    const response = await jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, 'ce-id': 'run-' + minutes } });
    expect(response.status).toBe(200);
  };
  await check(0, 3);
  await check(15, 3);
  expect(runProductionChecks).toHaveBeenCalledTimes(2);
  expect(rows[0]).toMatchObject({ production: 'warning', checkedAt: ago(-0.25) });
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('pulse.monitor.github', 'warning');
  await check(30, 12);
  expect(console.warn).toHaveBeenCalledWith('pulse.monitor.github', 'overdue');
  await check(45, 1);
  expect(console.info).toHaveBeenCalledWith('pulse.monitor.github_recovered');
  expect(console.warn).toHaveBeenCalledTimes(2);
});

it('never treats an unfinished duplicate as a successful receipt', async () => {
  configure();
  vi.mocked(claimRun).mockResolvedValueOnce(false);
  const concurrent = await jobHealthRoutes.request('/jobs', { headers: cronHeaders });
  expect(concurrent.status).toBe(202);
  expect(runProductionChecks).not.toHaveBeenCalled();
  expect(saveReceipt).not.toHaveBeenCalled();
});

it('keeps GitHub failure distinct and still performs all probes', async () => {
  configure();
  vi.mocked(fetch).mockRejectedValue(new Error('temporarily unavailable'));
  const cron = await jobHealthRoutes.request('/jobs', { headers: cronHeaders });
  expect(await cron.json()).toMatchObject({ ok: true, lastCron: { production: 'unavailable', checked: 10 } });
  expect((await jobHealthRoutes.request('/jobs')).status).toBe(503);
  expect((await jobHealthRoutes.request('/monitor')).status).toBe(200);
  expect((await jobHealthRoutes.request('/eta')).status).toBe(200);
});

it('records failures, retries on the next delivery, alerts on repeat and logs recovery', async () => {
  configure();
  vi.mocked(runProductionChecks)
    .mockResolvedValueOnce({ ...summary, failed: ['sitemap'], retries: 1 })
    .mockResolvedValueOnce({ ...summary, skipped: ['staticRoutes'], checked: 9 });
  const check = (id: string) => jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, 'ce-id': id } });
  expect((await check('one')).status).toBe(503);
  expect((await check('one')).status).toBe(503);
  expect(runProductionChecks).toHaveBeenCalledOnce();
  vi.setSystemTime(now + 15 * 60_000);
  expect((await check('two')).status).toBe(503);
  const bad = await jobHealthRoutes.request('/monitor');
  expect(bad.status).toBe(503);
  expect(await bad.json()).toMatchObject({ status: 'failed', lastSuccess: null, consecutiveFailures: 2 });
  expect(console.error).toHaveBeenCalledWith('pulse.monitor.repeated_failure', expect.anything());
  vi.setSystemTime(now + 30 * 60_000);
  expect((await check('three')).status).toBe(200);
  expect(console.info).toHaveBeenCalledWith('pulse.monitor.recovered', expect.anything());
  expect(await (await jobHealthRoutes.request('/monitor')).json()).toMatchObject({
    status: 'fresh', consecutiveFailures: 0, lastSuccess: ago(-0.5), usage24h: { runs: 3, retries: 1 }
  });
});

it('records a safe failure on an unexpected runner exception without disclosing its message', async () => {
  configure();
  vi.mocked(runProductionChecks).mockRejectedValueOnce(new Error('private failure details'));
  const cron = await jobHealthRoutes.request('/jobs', { headers: cronHeaders });
  expect(cron.status).toBe(503);
  expect(rows[0]).toMatchObject({ aborted: true, statusCode: 503, checked: 0 });
  expect(await cron.text()).not.toContain('private failure details');
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private failure details');
});

function simulateLeases() {
  const leases = new Set<string>();
  vi.mocked(claimRun).mockImplementation(async id => {
    if (leases.has(id)) return false;
    leases.add(id);
    return true;
  });
}

it('coalesces simultaneous deliveries in one quarter hour', async () => {
  configure();
  simulateLeases();
  const responses = await Promise.all(['a', 'b'].map(id =>
    jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, 'ce-id': id } })));
  expect(responses.map(r => r.status).sort()).toEqual([200, 202]);
  expect(runProductionChecks).toHaveBeenCalledOnce();
  expect(saveReceipt).toHaveBeenCalledOnce();
});

it('keeps the next delivery available when a late primary is still in flight and fails', async () => {
  configure();
  simulateLeases();
  let failPrimary!: (reason: Error) => void;
  vi.mocked(runProductionChecks).mockReturnValueOnce(new Promise((_, reject) => { failPrimary = reject; }));
  vi.setSystemTime(now + 14 * 60_000);
  const delayed = jobHealthRoutes.request('/jobs', { headers: cronHeaders });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(runProductionChecks).toHaveBeenCalledOnce();
  const spare = await jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, 'ce-id': 'spare' } });
  expect(spare.status).toBe(200);
  failPrimary(new Error('failed late'));
  expect((await delayed).status).toBe(503);
  expect(runProductionChecks).toHaveBeenCalledTimes(2);
  expect(rows.some(r => r.statusCode === 200)).toBe(true);
});

it('allows a recovery immediately after a failed primary despite a live slot lease', async () => {
  configure();
  simulateLeases();
  vi.mocked(runProductionChecks).mockResolvedValueOnce({ ...summary, failed: ['sitemap'], retries: 1 });
  vi.setSystemTime(now + 14 * 60_000);
  const primary = await jobHealthRoutes.request('/jobs', { headers: cronHeaders });
  expect(primary.status).toBe(503);
  vi.setSystemTime(now + 15 * 60_000);
  const guard = await jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, 'ce-id': 'guard' } });
  expect(guard.status).toBe(200);
  expect(runProductionChecks).toHaveBeenCalledTimes(2);
  expect(rows[0]).toMatchObject({ statusCode: 200, checked: 10, checkedAt: ago(-0.25) });
});
