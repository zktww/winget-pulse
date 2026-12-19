import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { github } from '../../../tests/github';
import { CATALOG_CATEGORIES, CATALOG_PAGE_SIZE, catalogPageNumbers } from '../../shared/catalog.js';
import { guidePaths } from '../../shared/guides.js';
import {
  renderCoreSitemapXml, renderPackageShardSitemapXml, renderRobotsTxt, renderSeoHtml, renderSitemapIndexXml, renderSitemapText
} from '../seo.js';
import { getSitemapShardMeta, listCatalogPackages } from '../store.js';

beforeAll(() => { vi.stubGlobal('fetch', async (url: string) => github(url)); });
afterAll(() => { vi.unstubAllGlobals(); });

const origin = 'https://winget.zktww.cn';
const catalog = (query = '') => renderSeoHtml('/packages', new URLSearchParams(query));
function packageIds(html: string) {
  return Array.from(html.matchAll(/<a href="\/p\/([^"?]+)(?:\?lang=en)?"/g), m => decodeURIComponent(m[1]));
}

describe('catalog navigation and discovery', () => {
  it('advertises the direct text map independently of the XML index', async () => {
    const robots = renderRobotsTxt().split('\n');
    expect(robots).toContain('Sitemap: ' + origin + '/sitemap.xml');
    expect(robots).toContain('Sitemap: ' + origin + '/sitemap.txt');
    const urls = (await renderSitemapText()).trim().split('\n');
    expect(urls).toContain(origin + '/p/Git.Git');
    expect(urls).toContain(origin + '/guides/git-for-windows');
    expect(urls).toContain(origin + '/updates');
  });

  it('renders the same packages as the API on the first, second, tenth and last pages', async () => {
    const { totalPackages } = await getSitemapShardMeta();
    const last = Math.ceil(totalPackages / CATALOG_PAGE_SIZE);
    for (const page of new Set([1, 2, 10, last])) {
      const response = await catalog(`page=${page}`);
      if (page > last) {
        // Small CI fixtures may not have ten pages.
        expect(response.status).toBe(404);
        continue;
      }
      const { items } = await listCatalogPackages({
        limit: CATALOG_PAGE_SIZE, offset: (page - 1) * CATALOG_PAGE_SIZE
      });
      expect(response.status).toBe(200);
      expect(packageIds(response.html)).toEqual(items.map(pkg => pkg.id));
      expect(response.html).toContain(`rel="canonical" href="${origin}/packages${page === 1 ? '' : `?page=${page}`}"`);
      expect(response.html.includes('rel="prev"')).toBe(page > 1);
      expect(response.html.includes('rel="next"')).toBe(page < last);
      expect(response.html).not.toContain('noindex');
    }
    const overflow = await catalog(`page=${last + 1}`);
    expect(overflow.status).toBe(404);
    expect(overflow.html).toContain('noindex, follow');
    expect(packageIds(overflow.html)).toEqual([]);
  });

  it('links every category from home and gives each its own localized canonical', async () => {
    const { html: home } = await renderSeoHtml('/', new URLSearchParams());
    for (const category of CATALOG_CATEGORIES) {
      const path = `/packages?category=${category.id}`;
      expect(home).toContain(`href="${path}"`);
      const { html } = await catalog(`category=${category.id}&lang=en`);
      expect(html).toContain(`rel="canonical" href="${origin}${path}&amp;lang=en"`);
      expect(html).toContain(`hreflang="zh-CN" href="${origin}${path}"`);
      expect(html).not.toContain('noindex');
      const api = await listCatalogPackages({ category: category.id, limit: CATALOG_PAGE_SIZE });
      expect(packageIds(html)).toEqual(api.items.map(pkg => pkg.id));
      expect(html.includes('rel="next"')).toBe(api.total > CATALOG_PAGE_SIZE);
      const pastEnd = Math.ceil(api.total / CATALOG_PAGE_SIZE) + 1;
      expect((await catalog(`category=${category.id}&page=${pastEnd}`)).status).toBe(404);
    }
  });

  it('retains the category and locale on page links and hreflang, including page one', async () => {
    const { html } = await catalog('lang=en&page=2&category=other&utm_source=test');
    const root = '/packages?category=other';
    const page = `${root}&amp;page=2`;
    expect(html).toContain(`rel="canonical" href="${origin}${page}&amp;lang=en"`);
    expect(html).toContain(`hreflang="zh-CN" href="${origin}${page}"`);
    expect(html).toContain(`href="${root}&amp;lang=en" rel="prev"`);
    expect(html).toContain('Page 2');
    const api = await listCatalogPackages({ category: 'other', offset: CATALOG_PAGE_SIZE });
    expect(packageIds(html)).toEqual(api.items.map(pkg => pkg.id));
  });

  it('limits arbitrary filter combinations to the interactive UI', async () => {
    for (const filter of ['q=private-query', 'command=private-query', 'publisher=private-query', 'mode=unlisted', 'mode=inflight']) {
      const { status, html } = await catalog(`category=dev&${filter}&page=9000`);
      expect(status).toBe(200);
      expect(html).toContain('noindex, follow');
      expect(html).toContain(`rel="canonical" href="${origin}/packages?category=dev"`);
      expect(html).not.toContain('private-query');
      expect(packageIds(html)).toEqual([]);
    }
    for (const query of ['category=unknown', 'mode=unknown', 'page=1.5', 'page=-1', 'page=0', 'page=9007199254740992']) {
      const { status, html } = await catalog(query);
      expect(status).toBe(404);
      expect(html).toContain('noindex');
    }
  });

  it('provides short paths to hundreds of pages without skipping or exceeding boundaries', () => {
    const pages = new Map([[1, 0]]);
    for (const [page, depth] of pages) {
      for (const n of catalogPageNumbers(page, 709)) {
        if (!pages.has(n)) pages.set(n, depth + 1);
      }
    }
    expect([...pages.keys()].sort((a, b) => a - b)).toEqual(Array.from({ length: 709 }, (_, i) => i + 1));
    expect(Math.max(...pages.values())).toBeLessThan(15);
  });

  it('links alternate versions on package pages, retaining language and excluding the package itself', async () => {
    for (const [id, sibling] of [
      ['Python.Python.3.14', 'Python.Python.3.15'],
      ['OpenJS.NodeJS.LTS', 'OpenJS.NodeJS']
    ]) {
      const { html } = await renderSeoHtml(`/p/${id}`, new URLSearchParams('lang=en'));
      expect(html).toContain(`href="/p/${sibling}?lang=en"`);
      expect(html).not.toContain(`href="/p/${id}?lang=en"`);
    }
  });

  it('includes curated entry points in both sitemaps without attributing snapshot times to all packages', async () => {
    const xml = await renderCoreSitemapXml();
    const paths = (await renderSitemapText()).trim().split('\n');
    expect(paths.slice(0, 4)).toEqual(['/', '/queue', '/packages', '/pack'].map(p => origin + p));
    for (const path of ['/updates', ...guidePaths(), ...CATALOG_CATEGORIES.map(c => `/packages?category=${c.id}`)]) {
      expect(xml).toContain(`<loc>${origin}${path}</loc>`);
      expect(paths).toContain(origin + path);
    }
    expect(xml).toContain('/guides/git-for-windows</loc><lastmod>2026-12-13</lastmod>');
    expect(xml).not.toContain('/updates</loc><lastmod>');
    expect(xml).not.toContain('/pr/');
    expect(await renderSitemapIndexXml()).not.toContain('<lastmod>');
    const shard = await renderPackageShardSitemapXml(1);
    expect(shard).toContain(`<loc>${origin}/p/`);
    expect(shard).not.toContain('<lastmod>');
  });
});
