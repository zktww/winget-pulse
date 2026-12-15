import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { usageReport } from './usage.js';
import { github } from '../../tests/github.js';

type Report = Awaited<ReturnType<typeof usageReport>>;

const { pending, metric } = vi.hoisted(() => ({ pending: [] as Promise<void>[], metric: vi.fn() }));
vi.mock('@vercel/functions', () => ({
  getCache: () => ({ get: async () => undefined, set: async () => {} }),
  waitUntil: (job: Promise<void>) => pending.push(job), metric
}));

beforeEach(() => {
  vi.resetModules();
  metric.mockClear();
  pending.length = 0;
  vi.useFakeTimers();
  vi.setSystemTime('2026-12-15T15:59:59Z');
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('PULSE_USAGE_KEY', 'reader');
  vi.stubEnv('PULSE_USAGE_REST_URL', undefined);
  vi.stubEnv('PULSE_USAGE_REST_TOKEN', undefined);
  vi.stubEnv('SYNC_ADMIN_KEY', undefined);
  vi.stubGlobal('fetch', async (url: string) => github(url));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const auth = { headers: { authorization: 'Bearer reader' } };
const endpoint = '/api/admin/usage';
const event = (body: unknown, site = 'same-origin') => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', 'sec-fetch-site': site }
});

it('keeps usage private, with independent read credentials and a bounded date window', async () => {
  const { app } = await import('./app');
  for (const url of [endpoint, endpoint + '?key=reader']) {
    const res = await app.request(url);
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toContain('no-store');
  }
  expect((await app.request('/api/sync', { ...auth, method: 'POST' })).status).toBe(401);
  for (const days of ['-2', '0', '3.5', '31', 'NaN']) {
    expect((await app.request(endpoint + '?days=' + days, auth)).status).toBe(400);
  }
  const res = await app.request(endpoint, auth);
  expect(res.headers.get('cdn-cache-control')).toBe('no-store');
  expect((await res.json() as Report).days).toHaveLength(7);
  vi.stubEnv('PULSE_USAGE_KEY', undefined);
  expect((await app.request(endpoint, auth)).status).toBe(401);
});

it('aggregates only approved dimensions, splitting by Beijing date, never by visitor', async () => {
  const { app } = await import('./app');
  const query = { event: 'search_query', source: 'catalog', q: 'private query', email: 'someone@example.net' };
  for (const payload of [query, query, { event: 'search_query', source: 'secret' }, { event: 'unknown' },
    { event: 'discovery_click', placement: 'pr', destination: 'pack', title: 'private' }]) {
    expect((await app.request('/api/event', event(payload))).status).toBe(204);
  }
  await app.request('/api/event', event(query, 'cross-site'));
  vi.advanceTimersByTime(2000);
  await app.request('/api/event', event({ event: 'watch_first' }));
  const data = await (await app.request(endpoint + '?days=2', auth)).json();
  expect(data).toMatchObject({ scope: 'instance', timezone: 'Asia/Shanghai', days: [
    { date: '2026-12-15', ui: [
      { event: 'search_query', source: 'catalog', count: 2 },
      { event: 'discovery_click', placement: 'pr', destination: 'pack', count: 1 }
    ] },
    { date: '2026-12-16', ui: [{ event: 'watch_first', count: 1 }] }
  ] });
  expect(JSON.stringify([data, metric.mock.calls])).not.toMatch(/secret|private|unknown|example.net/);
});

it('attributes only resolved public badge targets and excludes crawlers and site previews', async () => {
  const { app } = await import('./app');
  for (const agent of ['github-camo', 'Googlebot', 'GPTBot', 'Google-InspectionTool', 'OAI-SearchBot']) {
    await app.request('/badge/pkg/Git.Git.svg?label=secret', {
      headers: { 'user-agent': agent, referer: 'https://github.com/private/repo' }
    });
  }
  const { trackBadgeImpression } = await import('./badge-telemetry');
  trackBadgeImpression({ kind: 'pr', target: '482214', requestHeaders: new Headers({ 'User-Agent': 'github-camo' }) });
  const { days } = await (await app.request(endpoint + '?days=1', auth)).json() as Report;
  expect(days[0].ui).toEqual([]);
  expect(days[0].badges).toEqual([
    { kind: 'pkg', source: 'github-camo', target: 'Git.Git', count: 1 },
    { kind: 'pr', source: 'github-camo', target: '482214', count: 1 }
  ]);
});

function configureStorage() {
  vi.stubEnv('PULSE_USAGE_REST_URL', 'https://usage.example.org');
  vi.stubEnv('PULSE_USAGE_REST_TOKEN', 'private-token');
}

it('uses atomic daily counters with expiry and never sends arbitrary fields to the shared store', async () => {
  configureStorage();
  const { app } = await import('./app');
  const field = JSON.stringify({ event: 'copy_query_cmd' });
  const request = vi.fn().mockResolvedValueOnce(Response.json([{ result: 1 }, { result: 1 }]))
    .mockResolvedValueOnce(Response.json([{ result: [field, '7'] }]));
  vi.stubGlobal('fetch', request);
  await app.request('/api/event', event({ event: 'copy_query_cmd', q: 'private' }));
  await Promise.all(pending);
  expect(request.mock.calls[0][0]).toBe('https://usage.example.org/multi-exec');
  const options = request.mock.calls[0][1];
  expect(options.redirect).toBe('error');
  const bucket = 'winget-pulse:usage:v1:2026-12-15';
  expect(JSON.parse(options.body)).toEqual([['HINCRBY', bucket, field, 1], ['EXPIRE', bucket, 30 * 86400]]);
  const result = await (await app.request(endpoint + '?days=1', auth)).json();
  expect(result).toMatchObject({ scope: 'shared', days: [{ ui: [{ event: 'copy_query_cmd', count: 7 }] }] });
  expect(JSON.stringify(result)).not.toContain('private-token');
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual([['HGETALL', bucket]]);
});

it('reports unavailable storage instead of zero counts, without failing the visitor action or leaking errors', async () => {
  configureStorage();
  const { app } = await import('./app');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const request = vi.fn().mockRejectedValue(new Error('private-token'));
  vi.stubGlobal('fetch', request);
  expect((await app.request('/api/event', event({ event: 'watch_package' }))).status).toBe(204);
  await Promise.all(pending);
  const res = await app.request(endpoint + '?days=1', auth);
  expect(res.status).toBe(503);
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.stringify([await res.json(), warn.mock.calls])).not.toContain('private-token');
  vi.stubEnv('PULSE_USAGE_REST_URL', 'http://invalid.example.org');
  expect((await app.request(endpoint, auth)).status).toBe(503);
  expect(request).toHaveBeenCalledTimes(2);
});
