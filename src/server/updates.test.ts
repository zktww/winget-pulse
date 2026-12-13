import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { github } from '../../tests/github.js';
import { GET } from '../../api/index.js';
import { renderUpdatesFeed, updateSample } from './updates.js';
import { renderSeoHtml, renderCoreSitemapXml } from './seo.js';
import { getPackagesBatch } from './store.js';
import { guidePaths, guides } from '../shared/guides.js';
import type { RecentMergedPrItem, UpdatesResponse } from '../shared/types.js';

const origin = 'https://winget.zktww.cn';
const now = Date.parse('2026-12-12T10:00:00Z');
const time = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
beforeAll(() => { vi.stubGlobal('fetch', async (url: string) => github(url)); });
afterAll(() => { vi.unstubAllGlobals(); });

function merge(prNumber: number, overrides: Partial<RecentMergedPrItem> = {}): RecentMergedPrItem {
  return { prNumber, packageId: 'Git.Git', targetVersion: '2.0', mergedAt: time(5), lane: 'update',
    title: 'private', author: 'test', waitMinutes: 20, htmlUrl: '', ...overrides };
}

const data: UpdatesResponse = { syncedAt: time(0), catalogUpdatedAt: time(15), status: 'fresh',
  ...updateSample([
    merge(1, { mergedAt: time(20) }), merge(2), merge(3, { targetVersion: '3.0' }),
    merge(4, { targetVersion: '1.0' }), merge(5, { lane: 'removal' }),
    merge(6, { packageId: 'Unknown.PRTitle' }), merge(7, { targetVersion: null }),
    merge(8, { packageId: 'Missing.App', lane: 'newpkg', mergedAt: time(90) }),
    merge(9, { mergedAt: time(8 * 1440), packageId: 'Old.App' }),
    merge(10, { packageId: 'Other.App', mergedAt: time(-10) }),
    merge(11, { packageId: 'Example.App', mergedAt: 'bad_date' }),
  ], [], id => id === 'Git.Git' ? { latest_version: '2.0', category: 'dev' } : undefined, now)
};

describe('recent updates and syndication', () => {
  it('deduplicates overlapping sources, rechecks exact versions and only uses the last seven days', () => {
    expect(data.items.map(p => [p.prNumber, p.publication])).toEqual([
      [2, 'published'], [3, 'pending'], [4, 'superseded'], [8, 'unconfirmed']
    ]);
    expect(data.items[0].category).toBe('dev');
    expect(JSON.stringify(data)).not.toContain('private');
  });
  for (const format of ['atom', 'rss'] as const) {
    it(`${format} exposes only exact matches, escapes XML and has stable IDs`, () => {
      const feed = renderUpdatesFeed(data, origin, format);
      expect(feed).toContain(origin + '/updates.' + format);
      expect(feed).toContain(origin + '/p/Git.Git?target=2.0');
      expect(feed).toContain('PR #2.');
      expect(feed).not.toMatch(/3\.0|Missing.App|private/);
      expect(feed).toContain(format === 'rss' ? new Date(time(5)).toUTCString() : time(5));
      const hostile = { ...data.items[0], publishedVersion: 'a&<b>', targetVersion: 'a&<b>' };
      const xml = renderUpdatesFeed({ ...data, items: [hostile] }, origin, format);
      expect(xml).toContain('a&amp;&lt;b&gt;');
      expect(xml).toContain('target=a%26%3Cb%3E');
      expect(xml).not.toContain('<b>');
    });

    it(`${format} works via production rewrite and supports conditional requests`, async () => {
      const url = origin + '/api/index?__path=updates.' + format;
      const res = await GET(new Request(url));
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain(`application/${format}+xml`);
      expect(await res.text()).toContain('<?xml');
      const tag = res.headers.get('etag');
      expect(tag).toBeTruthy();
      const cached = await GET(new Request(url, { headers: { 'If-None-Match': tag! } }));
      expect(cached.status).toBe(304);
    });
  }
  it('returns timestamps, scope and discovery links in both locales', async () => {
    const response = await GET(new Request(origin + '/api/updates'));
    expect(await response.json()).toMatchObject({ syncedAt: expect.any(String), catalogUpdatedAt: expect.any(String),
      items: [], reviewing: [] });
    for (const lang of ['en', 'zh']) {
      const { html, status } = await renderSeoHtml('/updates', new URLSearchParams({ lang }));
      expect(status).toBe(200);
      expect(html).toContain(lang === 'zh' ? '近七天' : 'last seven days');
      expect(html).toContain('application/rss+xml');
      expect(html).toContain('application/atom+xml');
    }
  });
});

describe('localized guides', () => {
  it('uses distinct catalog IDs with commands and correct guide links', async () => {
    const ids = new Set(guides.flatMap(g => g.choices.map(p => p.id)));
    if (process.env.PULSE_FIXTURE !== '1') {
      const packages = await getPackagesBatch([...ids]);
      expect(packages.filter(p => !p.latestVersion).map(p => p.id)).toEqual([]);
      expect(packages.length).toBe(ids.size);
    }
    const paths = guidePaths();
    expect(new Set(paths).size).toEqual(guides.length + 1);
    const xml = await renderCoreSitemapXml();
    for (const path of [...paths, '/updates']) {
      expect(xml).toContain(origin + path + '</loc>');
    }
  });
  it('links index, detail and catalog entries both ways, unknown slugs return noindex 404', async () => {
    for (const lang of ['en', 'zh']) {
      const suffix = lang === 'en' ? '?lang=en' : '';
      const render = (path: string) => renderSeoHtml(path, new URLSearchParams({ lang }));
      const index = await render('/guides');
      const slug = '/guides/git-for-windows';
      expect(index.html).toContain(`href="${slug}${suffix}"`);
      const { html, status } = await render(slug);
      expect(status).toBe(200);
      expect(html).toContain(`rel="canonical" href="${origin}${slug}${suffix}"`);
      expect(html).toContain(`href="/p/Git.Git${suffix}"`);
      expect(html).toContain('winget install -e --id Git.Git --source winget -v');
      expect(html).toContain('git status');
      expect((await render('/p/Git.Git')).html).toContain(`href="${slug}${suffix}"`);
      const unknown = await render('/guides/unknown');
      expect(unknown.status).toBe(404);
      expect(unknown.html).toContain('noindex');
    }
  });
});
