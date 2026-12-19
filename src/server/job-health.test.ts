import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getEtaArchive } from './queue/eta-archive';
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
  vi.stubGlobal('fetch', vi.fn());
  archive(12);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  [35, 'fresh', 200], [36, 'warning', 200], [48, 'overdue', 503], [71, 'overdue', 503],
  [-1, 'unavailable', 503]
] as const)('reports the archive at age %s without queue IDs or raw durations', async (age, status, code) => {
  archive(age);
  const response = await jobHealthRoutes.request('/eta');
  expect(response.status).toBe(code);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ ok: code === 200, status, sampledAt: ago(age), samples: 2 });
  expect(fetch).not.toHaveBeenCalled();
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
    expect(await response.json()).toMatchObject({ ok: true, production: { ok: true, lastSuccess: ago(2) } });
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
