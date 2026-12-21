import { expect, it } from 'vitest';
import { destinationFor } from './edge-routing.mjs';
import { parameterRateLimit } from '../scripts/edge-rate-limit.mjs';
import { renderSeoHtml } from '../src/server/seo.ts';

const resolve = (path, headers) => destinationFor(new URL(path, 'https://winget.zktww.cn'), headers);
const ssr = path => '/api/index?__path=seo&__route=' + path.split('?')[0];

it('limits only parameterized GET pages, starting with an observation-only WAF rule', () => {
  const rule = parameterRateLimit();
  expect(rule.action.mitigate.rateLimit).toEqual({
    algo: 'fixed_window', keys: ['ip'], window: 60, limit: 60, action: 'log'
  });
  expect(parameterRateLimit('deny').action.mitigate.rateLimit.action).toBe('deny');
  expect(() => parameterRateLimit('unknown')).toThrow();
  const matches = path => {
    const url = new URL(path, 'https://winget.zktww.cn');
    const request = { host: url.host, path: url.pathname, method: 'GET' };
    return rule.conditionGroup.some(g => g.conditions.every(c => c.op === 'ex'
      ? c.type === 'query' && url.searchParams.has(c.key) : c.op === 'eq' && request[c.type] === c.value));
  };
  for (const path of ['/pack?ids=Git.Git', '/packages?q=git', '/packages?publisher=Git', '/packages?command=git']) {
    expect(matches(path)).toBe(true);
  }
  for (const path of ['/p/Git.Git', '/packages?category=dev', '/pack?preset=ai-local', '/packages?page=2',
    '/api/packages?q=git', '/pack.ps1?ids=Git.Git', '/sitemap.xml', 'https://preview.example.com/packages?q=git']) {
    expect(matches(path)).toBe(false);
  }
});

it.each(['zh', 'en'])('sends simple filters and single-package opens to static %s HTML', async lang => {
  for (const query of ['q=minecraft-ss', 'publisher=Ky3', 'command=git', 'q=%E5%B7%A5%E5%85%B7']) {
    expect(resolve('/packages?' + query + '&lang=' + lang)).toBe('/packages-' + lang + '.html');
  }
  expect(resolve('/pack?lang=' + lang + '&ids=Quora.Poe')).toBe('/pack-' + lang + '.html');
  for (const page of ['packages', 'pack']) {
    const { html } = await renderSeoHtml('/' + page, new URLSearchParams({ lang }), true);
    expect(html).toContain('data-pulse-shell="' + page + '"');
    expect(html).toContain('name="robots" content="noindex, follow"');
    expect(html).toContain('<html lang="' + (lang === 'en' ? 'en' : 'zh-CN') + '"');
    expect(html).toContain('rel="canonical" href="https://winget.zktww.cn/' + page + (lang === 'en' ? '?lang=en' : '') + '"');
    expect(html).not.toContain('SoftwareApplication');
  }
});

it('preserves indexable pages, status checks, rich previews, multi-app shares and Markdown', () => {
  for (const route of [
    '/packages', '/packages?category=dev', '/packages?q=', '/packages?publisher=%20', '/packages?page=2',
    '/packages?mode=inflight&q=git', '/packages?page=0&q=git', '/packages?category=bad&q=git',
    '/pack', '/pack?preset=ai-local', '/pack?ids=Git.Git&title=Test', '/pack?mode=upgrade&ids=Git.Git',
    '/pack?ids=Git.Git%2C7zip.7zip', '/pack?id=Foo.Bar&id=Git.Git', '/pack?ids=Git.Git&id=Example.Tool'
  ]) expect(resolve(route), route).toBe(ssr(route));
  for (const route of ['/pack?ids=Git.Git', '/packages?q=git']) {
    expect(resolve(route, { accept: 'text/markdown, text/plain' })).toBe(ssr(route));
  }
  expect(resolve('/pack?ids=Git.Git', { 'user-agent': 'Slackbot-LinkExpanding 1.0' })).toBe(ssr('/pack'));
  expect(resolve('/pack?ids=Git.Git')).toBe('/pack-zh.html');
  expect(resolve('/packages?q=git')).toBe('/packages-zh.html');
});
