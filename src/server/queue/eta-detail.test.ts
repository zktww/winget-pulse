import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { github, pull } from '../../../tests/github.js';
import type { PrEstimatorResponse } from '../../shared/types.js';
import { DAY_MS } from '../../shared/newPackageEta.js';

vi.mock('@vercel/functions', () => ({
  getCache: () => ({ get: async () => undefined, set: async () => {} }),
  waitUntil: () => {}, metric: () => {}
}));

const now = Date.parse('2026-12-13T15:37:09.678Z');
const at = (days: number) => new Date(now - days * DAY_MS).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.resetModules();
  vi.stubEnv('GITHUB_TOKEN', 'offline');
  vi.stubGlobal('fetch', async (url: string) => {
    const u = new URL(url);
    const q = u.searchParams.get('q') ?? '';
    if (q.includes('is:merged label:New-Package merged:>=')) {
      const items = Array.from({ length: 24 }, (_, n) => ({
        ...pull(501000 + n, 'Review.Example' + n), state: 'closed',
        created_at: at(42 + n), pull_request: { merged_at: at(0.5) }
      }));
      // Neither duplicates nor out-of-window or invalid timestamps are samples.
      return Response.json({ total_count: 355, items: [...items, items[0],
        { ...items[0], number: 801, pull_request: { merged_at: at(8) } },
        { ...items[0], number: 802, created_at: at(0) },
        { ...items[0], number: 803, pull_request: {} }] });
    }
    if (q.includes('created:<')) return Response.json({ total_count: 2199, items: [] });
    if (q.includes('is:open') && q.includes(' label:New-Package')) {
      return Response.json({ total_count: 4793, items: [] });
    }
    return github(url);
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('shows a historical reference without publishing a fabricated legacy window, including on cold start', async () => {
  const { app } = await import('../app.js');
  const d = await (await app.request('/api/prs/482214')).json() as PrEstimatorResponse;
  expect(d.pr).toMatchObject({ queueRank: 2200, etaMinMinutes: null, etaMaxMinutes: null, estimatedWaitMinutes: null });
  expect(d.newPackageEta).toMatchObject({ method: 'historical', medianDays: 53, samples: 24, confidence: 'low',
    rankHistory: [{ at: at(0), rank: 2200 }] });
  const page = await (await app.request('/api/seo?__route=/pr/482214')).text();
  expect(page).toContain('历史耗时参考');
  expect(page).toContain('约 27 天');
  expect(page).not.toContain('暂无预测');
  const en = await (await app.request('/api/seo?__route=/pr/482214&lang=en')).text();
  expect(en).toContain('Historical reference');
  expect(en).toContain('About 27 days');
  const md = await (await app.request('/api/seo?__route=/pr/482214.md')).text();
  expect(md).toContain('24 recent merges');
  expect(await (await app.request('/og/pr/482214.svg')).text()).toContain('历史耗时参考');
});

it('does not delay a PR page indefinitely for the optional rank archive', async () => {
  const loader = await import('./eta-archive.js');
  const hold = vi.spyOn(loader, 'getEtaArchive').mockImplementation(() => new Promise(() => {}));
  try {
    const { app } = await import('../app.js');
    const response = app.request('/api/prs/482214');
    await vi.advanceTimersByTimeAsync(900);
    const res = await response;
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ etaPending: true, newPackageEta: { method: 'historical' } });
  } finally { hold.mockRestore(); }
});
