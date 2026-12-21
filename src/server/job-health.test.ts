import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getEtaArchive } from './queue/eta-archive';
import { cacheGet, cacheSet } from './cache';
import { jobHealthRoutes } from './job-health';

vi.mock('./queue/eta-archive', () => ({ getEtaArchive: vi.fn() }));
vi.mock('./cache', () => ({ cacheGet: vi.fn(), cacheSet: vi.fn() }));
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

it('flags an unreachable scheduler on the independent check without blocking the main probe', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(fetch).mockRejectedValueOnce(new Error('connection failed'));
  const response = await jobHealthRoutes.request('/jobs', { headers: { 'user-agent': 'vercel-cron/1.0' } });
  expect(response.status).toBe(503);
  expect(log).toHaveBeenCalledTimes(1);
  expect((await jobHealthRoutes.request('/eta')).status).toBe(200);
});

const cronHeaders = { 'user-agent': 'vercel-cron/1.0', authorization: 'Bearer monitor-test-key' };
it.each([
  [undefined, cronHeaders], ['monitor-test-key', { 'user-agent': 'vercel-cron/1.0' }],
  ['monitor-test-key', { ...cronHeaders, authorization: 'Bearer monitor-test-bad' }],
  ['monitor-test-key', { ...cronHeaders, 'user-agent': 'browser' }]
] as const)('does not let unverified requests trigger backup checks or record a receipt', async (secret, headers) => {
  vi.stubEnv('CRON_SECRET', secret);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ workflow_runs: [run] }));
  const response = await jobHealthRoutes.request('/jobs', { headers });
  expect(response.status).toBe(200);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(cacheSet).toHaveBeenCalledTimes(1);
  expect(cacheSet).toHaveBeenCalledWith('jobs:production:last-success:v1', { lastSuccess: ago(2) }, 300);
});

it('records a verified fresh cron without making additional probes', async () => {
  vi.stubEnv('CRON_SECRET', 'monitor-test-key');
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ workflow_runs: [{ ...run, run_started_at: ago(1) }] }));
  const response = await jobHealthRoutes.request('/jobs', { headers: cronHeaders });
  const receipt = { checkedAt: ago(0), statusCode: 200, eta: 'fresh', production: 'fresh', fallback: null };
  expect(await response.json()).toMatchObject({ ok: true, lastCron: receipt });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(cacheSet).toHaveBeenCalledWith('jobs:vercel:last-check:v1', receipt, 48 * 3600);
  vi.mocked(cacheGet).mockImplementation(async key =>
    key === 'jobs:vercel:last-check:v1' ? receipt : { lastSuccess: ago(3) });
  const later = await jobHealthRoutes.request('/jobs');
  expect(await later.json()).toMatchObject({ production: { status: 'warning' }, lastCron: receipt });
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.mocked(cacheGet).mockReset();
});

it.each([[2, 'warning', 200], [12, 'overdue', 503]] as const)(
  'checks a fixed origin without masking the %sh delay or sending credentials', async (age, status, code) => {
    vi.stubEnv('CRON_SECRET', 'monitor-test-key');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ workflow_runs: [{ ...run, run_started_at: ago(age) }] }))
      .mockResolvedValueOnce(Response.json({ ok: true, service: 'winget-pulse' }))
      .mockResolvedValueOnce(new Response('<sitemapindex><sitemap><loc>https://winget.zktww.cn/sitemaps/core.xml</loc></sitemap>' +
        '<sitemap><loc>https://winget.zktww.cn/sitemaps/packages.xml</loc></sitemap></sitemapindex>'));
    const response = await jobHealthRoutes.request('/jobs', { headers: { ...cronHeaders, host: 'other.example' } });
    expect(response.status).toBe(code);
    expect(await response.json()).toMatchObject({ production: { status, lastSuccess: ago(age) },
      lastCron: { checkedAt: ago(0), statusCode: code, production: status, fallback: { health: true, sitemap: true } } });
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.slice(1).map(([url]) => url)).toEqual([
      'https://winget.zktww.cn/api/health', 'https://winget.zktww.cn/sitemap.xml'
    ]);
    for (const [, init] of calls) {
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
    }
    expect(code === 503 ? error : warn).toHaveBeenCalledTimes(1);
  });

it('fails the current cron on a fallback error without failing a subsequent public request', async () => {
  vi.stubEnv('CRON_SECRET', 'monitor-test-key');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ workflow_runs: [run] }))
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce(new Response('<html>SPA fallback</html>'));
  const response = await jobHealthRoutes.request('/jobs', { headers: cronHeaders });
  const receipt = { checkedAt: ago(0), statusCode: 503, eta: 'fresh', production: 'warning',
    fallback: { health: false, sitemap: false } };
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ ok: false, production: { ok: true, status: 'warning' }, lastCron: receipt });
  expect(cacheSet).toHaveBeenCalledWith('jobs:vercel:last-check:v1', receipt, 48 * 3600);
  expect(error).toHaveBeenCalledOnce();
  vi.mocked(cacheGet).mockResolvedValueOnce({ lastSuccess: ago(2) }).mockResolvedValueOnce(receipt);
  const later = await jobHealthRoutes.request('/jobs');
  expect(later.status).toBe(200);
  expect(await later.json()).toMatchObject({ ok: true, lastCron: receipt });
  expect(fetch).toHaveBeenCalledTimes(3);
});
