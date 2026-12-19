import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { github, pull } from '../../../tests/github.js';
import type { PrEstimatorResponse } from '../../shared/types.js';
import { DAY_MS, referenceText } from '../../shared/newPackageEta.js';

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
        created_at: new Date(now - (42 + n) * DAY_MS - 17_000).toISOString(), pull_request: { merged_at: at(0.5) }
      })).reverse();
      // One quick merge belongs in the overview but not in this PR's remaining duration.
      return Response.json({ total_count: 355, items: [...items, items[0],
        { ...items[0], number: 800, created_at: at(3) },
        { ...items[0], number: 801, pull_request: { merged_at: at(8) } },
        { ...items[0], number: 802, created_at: at(0) },
        { ...items[0], number: 803, closed_at: at(1), pull_request: { merged_at: null } },
        { ...items[0], number: 804, pull_request: { merged_at: at(-1) } },
        { ...items[0], number: 805, state: 'open' }] });
    }
    if (q.includes('created:<')) return Response.json({ total_count: 2199, items: [] });
    if (q.includes('is:open') && q.includes(' label:New-Package')) {
      return Response.json({ total_count: 4793, items: [] });
    }
    return github(url);
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('uses a conditional 7-day sample on cold start, retaining seconds and the legacy overview statistics', async () => {
  const { app } = await import('../app.js');
  const d = await (await app.request('/api/prs/482214')).json() as PrEstimatorResponse;
  expect(d.pr).toMatchObject({ queueRank: 2200, etaMinMinutes: null, etaMaxMinutes: null, estimatedWaitMinutes: null });
  expect(d.newPackageEta).toMatchObject({ method: 'historical', sampleWindowDays: 7,
    totalSamples: 25, samples: 24, confidence: 'low', referenceAt: '2027-01-09T12:01:55.000Z',
    rankHistory: [{ at: at(0), rank: 2200 }] });
  const eta = d.newPackageEta!;
  expect(eta.medianDays).toBeCloseTo(53 + 17 / 86400, 8);
  expect(eta.optimisticDays).toBeCloseTo(47.25 + 17 / 86400 - eta.elapsedDays, 8);
  expect(eta.conservativeDays).toBeCloseTo(58.75 + 17 / 86400 - eta.elapsedDays, 8);
  const overview = await (await app.request('/api/v2/overview')).json();
  expect(overview).toMatchObject({ velocity: { newPkgSamples: 25, p50NewPkgMinutes: 52.5 * 1440 } });
  expect(JSON.stringify([d, overview])).not.toMatch(/durationsSeconds/i);
  const page = await (await app.request('/api/seo?__route=/pr/482214')).text();
  expect(page).toContain('历史耗时参考');
  expect(page).toContain(referenceText(eta, 'zh').value);
  expect(page).not.toContain('暂无预测');
  const en = await (await app.request('/api/seo?__route=/pr/482214&lang=en')).text();
  expect(en).toContain('Historical reference');
  expect(en).toContain(referenceText(eta, 'en').value);
  const markdown = await app.request('/api/seo?__route=/pr/482214.md');
  expect(markdown.headers.get('cdn-cache-control')).toContain('s-maxage');
  const md = await markdown.text();
  expect(md).toContain(referenceText(eta, 'en').value);
  expect(md).toContain('24 of 25 comparable merges');
  const svg = await app.request('/og/pr/482214.svg');
  expect(svg.headers.get('cdn-cache-control')).toContain('s-maxage');
  expect(await svg.text()).toContain(referenceText(eta, 'zh').value);
});

it('uses the full 30-day distribution without waiting for a stalled live sample or exposing raw durations', async () => {
  const loader = await import('./eta-archive.js');
  const snapshot = await import('./snapshot.js');
  const accuracy = { merged: 10, open: 2, closed: 1, hits: 6, medianErrorDays: 2.5 };
  const archive = vi.spyOn(loader, 'getEtaArchive').mockResolvedValue({
    schema: 1, days: [{ at: at(1), prs: [482214] }], calibration: null, accuracy,
    merges: { at: at(1), durationsSeconds: [2, 5, 10, 30, 35, 40, 45, 50].map(days => days * 86400) }
  });
  const hold = vi.spyOn(snapshot, 'fetchLivePrSnapshot').mockImplementation(() => new Promise(() => {}));
  try {
    const { app } = await import('../app.js');
    const d = await (await app.request('/api/prs/482214')).json() as PrEstimatorResponse;
    expect(d.etaPending).toBeUndefined();
    expect(d.newPackageEta).toMatchObject({
      method: 'historical', sampleWindowDays: 30, totalSamples: 8, samples: 5,
      sampledAt: at(1), medianDays: 40, accuracy, referenceAt: '2026-12-27T12:01:38.000Z'
    });
    expect(JSON.stringify(d)).not.toMatch(/durationsSeconds/i);
    const page = await app.request('/api/seo?__route=/pr/482214&lang=en');
    expect(page.headers.get('cdn-cache-control')).toContain('s-maxage');
    const html = await page.text();
    expect(html).toContain(referenceText(d.newPackageEta!, 'en').value);
    expect(html).toContain('5/8 comparable merges');
  } finally {
    archive.mockRestore();
    hold.mockRestore();
  }
});

it('keeps a sparse 30-day cohort authoritative instead of silently switching to the 7-day fallback', async () => {
  const loader = await import('./eta-archive.js');
  const archive = vi.spyOn(loader, 'getEtaArchive').mockResolvedValue({
    schema: 1, days: [{ at: at(1), prs: [482214] }], calibration: null,
    merges: { at: at(1), durationsSeconds: [1, 2, 5, 10, 30, 35].map(days => days * 86400) }
  });
  try {
    const { app } = await import('../app.js');
    await app.request('/api/v2/overview');
    const d = await (await app.request('/api/prs/482214')).json() as PrEstimatorResponse;
    expect(d.newPackageEta).toMatchObject({
      method: 'unavailable', reason: 'sample', sampleWindowDays: 30, totalSamples: 6, samples: 2,
      optimisticAt: null, referenceAt: null, conservativeAt: null
    });
  } finally { archive.mockRestore(); }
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
    const data = await res.json() as PrEstimatorResponse;
    expect(data).toMatchObject({ etaPending: true, newPackageEta: { method: 'historical', sampleWindowDays: 7 } });
    for (const lang of ['zh', 'en'] as const) {
      const request = app.request('/api/seo?__route=/pr/482214&lang=' + lang);
      await vi.advanceTimersByTimeAsync(350);
      const page = await request;
      expect(page.status).toBe(200);
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(page.headers.get('cdn-cache-control')).toBe('no-store');
      const html = await page.text();
      expect(html).toContain('#2,200/4,793');
      expect(html).toContain(lang === 'zh' ? '正在核对历史样本' : 'Checking past merges');
      expect(html).not.toContain(referenceText(data.newPackageEta!, lang).value);
      expect(html).not.toContain('24/25');
    }
    const markdown = app.request('/api/seo?__route=/pr/482214.md');
    const svg = app.request('/og/pr/482214.svg');
    await vi.advanceTimersByTimeAsync(550);
    const mdText = await (await markdown).text();
    expect(mdText).toContain('Checking past merges');
    expect(mdText).not.toContain(referenceText(data.newPackageEta!, 'en').value);
    expect(mdText).not.toContain('comparable merges');
    const svgText = await (await svg).text();
    expect(svgText).toContain('正在核对历史样本');
    expect(svgText).not.toContain(referenceText(data.newPackageEta!, 'zh').value);

    // PNG encodes text as pixels. Verify the reference passed to the renderer.
    const format = vi.spyOn(await import('../../shared/newPackageEta.js'), 'referenceText');
    try {
      const png = app.request('/og/pr/482214.png');
      await vi.advanceTimersByTimeAsync(550);
      for (const response of await Promise.all([markdown, svg, png])) {
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('cdn-cache-control')).toBe('no-store');
      }
      expect(format).toHaveBeenCalledWith(expect.objectContaining({ sampleWindowDays: 7 }), 'en', true);
      expect((await png).headers.get('content-type')).toBe('image/png');
    } finally { format.mockRestore(); }
  } finally { hold.mockRestore(); }
});
