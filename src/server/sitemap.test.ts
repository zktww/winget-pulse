import { expect, it } from 'vitest';
import { app } from './app.js';
import { picks, suggestTopic } from '../shared/discovery.js';
import { guideFor } from '../shared/guides.js';
import { findPresetPackByKey } from '../shared/presetPacks.js';
import { buildSitemapSnapshot, coreSitemapPaths, renderCoreSitemapXml, renderSitemapIndexXml } from './sitemap.js';

function links(xml: string) {
  return Array.from(xml.matchAll(/<loc>(.*?)<\/loc>/g), m => m[1]);
}

it('publishes an index with two stable endpoints, without PRs, snapshots or dated builds', () => {
  const files = links(renderSitemapIndexXml()).map(link => new URL(link).pathname);
  expect(files).toEqual(['/sitemaps/core.xml', '/sitemaps/packages.xml']);
  const urls = links(renderCoreSitemapXml()).map(link => link.slice(new URL(link).origin.length));
  expect(urls).toEqual(coreSitemapPaths());
  expect(new Set(urls).size).toBe(51);
  expect(urls.some(p => p.startsWith('/pr/'))).toBe(false);
  expect(urls.filter(p => p.startsWith('/guides/'))).toHaveLength(31);
});

it('holds bucket membership across 107 insertions and correctly escapes package paths', () => {
  const ids = ['AT&T.Example', 'C++.Sample', ...Array.from({ length: 17356 }, (_, i) => 'Test.Pkg' + i)];
  const old = buildSitemapSnapshot(ids);
  const next = buildSitemapSnapshot([...Array.from({ length: 107 }, (_, i) => 'A.New' + i), ...ids]);
  expect(old.version).not.toBe(next.version);
  const all = links(old.render('packages.xml')!);
  expect(all[0]).toMatch(/AT%26T\.Example$/);
  expect(all[1]).toMatch(/C%2B%2B\.Sample$/);
  const buckets = [];
  for (let i = 1; i <= 4; i++) {
    const name = `packages-${i}.xml`;
    const before = links(old.render(name)!);
    expect(links(next.render(name)!).filter(url => !url.includes('/A.New'))).toEqual(before);
    buckets.push(...before);
  }
  expect(buckets.sort()).toEqual(all.sort());
  expect(old.render('packages-5.xml')).toBeNull();
  expect(() => buildSitemapSnapshot(['a.b', 'a.b'])).toThrow();
});

it('shares fingerprints across all runtime files and honors conditional requests', async () => {
  const res = await app.request('/sitemaps/packages.xml');
  const etag = res.headers.get('etag')!;
  const count = links(await res.text()).length;
  const version = res.headers.get('x-pulse-catalog');
  expect(version).toMatch(/^[0-9a-f]{16}$/);
  for (const path of ['/sitemap.txt', ...[1, 2, 3, 4].map(i => `/api/sitemaps/packages-${i}.xml`)]) {
    const other = await app.request(path);
    expect(other.status).toBe(200);
    expect(other.headers.get('x-pulse-catalog')).toBe(version);
    expect(other.headers.get('x-pulse-packages')).toBe(String(count));
    expect(other.headers.get('etag')).not.toBe(etag);
  }
  const cached = await app.request('/sitemaps/packages.xml', { headers: { 'if-none-match': etag } });
  expect(cached.status).toBe(304);
  expect(await cached.text()).toBe('');
  expect((await app.request('/sitemaps/packages-5.xml')).status).toBe(404);
});

it('keeps search and on-demand agents allowed while excluding bulk crawlers', async () => {
  const robots = await (await app.request('/robots.txt')).text();
  expect(robots).toContain('User-agent: GPTBot\nDisallow: /');
  expect(robots).toContain('User-agent: Reflectionbot\nDisallow: /');
  for (const name of ['OAI-SearchBot', 'ChatGPT-User', 'Googlebot', 'Bingbot']) {
    expect(robots).toContain(`User-agent: ${name}\nAllow: /`);
  }
});

it('links every recommended app to a real preset and guide', () => {
  expect(suggestTopic('zktww.ChatGPTInstaller')).toBe('ai-local');
  for (const pick of picks) {
    const preset = findPresetPackByKey(pick.key);
    expect(preset).toBeDefined();
    expect(guideFor(pick.guide[0])).toBeTruthy();
    for (const [id] of pick.apps) expect(preset?.ids).toContain(id);
  }
});
