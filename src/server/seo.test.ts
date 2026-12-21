import { beforeAll, afterAll, vi } from 'vitest';
import { github } from '../../tests/github';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from './app.js';
import { renderCoreSitemapXml, renderSeoHtml, resetHtmlShellCacheForTests } from './seo.js';
import * as store from './store.js';
import { picks } from '../shared/discovery.js';
import { parseWingetImportText } from '../shared/packParser.js';
import { PRESET_PACKS } from '../shared/presetPacks.js';

function extractTagHrefs(html: string, regex: RegExp): string[] {
  const out: string[] = [];
  let match: RegExpExecArray | null;
  const globalRe = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  while ((match = globalRe.exec(html)) !== null) {
    out.push(match[1]);
  }
  return out;
}

function parseSeoSignals(html: string) {
  return {
    htmlLang: html.match(/<html\s+lang="([^"]+)"/i)?.[1] ?? null,
    canonicals: extractTagHrefs(html, /<link\s+rel="canonical"\s+href="([^"]+)"\s*\/?>/gi),
    hreflangZh: extractTagHrefs(
      html,
      /<link\s+rel="alternate"\s+hreflang="zh-CN"\s+href="([^"]+)"\s*\/?>/gi
    ),
    hreflangEn: extractTagHrefs(
      html,
      /<link\s+rel="alternate"\s+hreflang="en"\s+href="([^"]+)"\s*\/?>/gi
    ),
    hreflangDefault: extractTagHrefs(
      html,
      /<link\s+rel="alternate"\s+hreflang="x-default"\s+href="([^"]+)"\s*\/?>/gi
    ),
    ogUrls: extractTagHrefs(html, /<meta\s+property="og:url"\s+content="([^"]+)"\s*\/?>/gi),
    jsonLdCount: (html.match(/<script\s+type="application\/ld\+json">/gi) ?? []).length,
    gtagCount: (html.match(/googletagmanager\.com\/gtag\/js/gi) ?? []).length,
    h1s: extractTagHrefs(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)
  };
}

function structuredEntry(html: string, type: string) {
  const body = html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)?.[1];
  return JSON.parse(body!)['@graph'].find((entry: { '@type': string }) => entry['@type'] === type);
}

beforeAll(() => { vi.stubGlobal('fetch', async (url: string) => github(url)); });
afterAll(() => { vi.unstubAllGlobals(); });

describe('renderSeoHtml canonical & hreflang deduplication', () => {
  beforeEach(() => {
    process.env.GA_MEASUREMENT_ID = 'G-TEST000000';
    process.env.GSC_VERIFICATION_CODE = 'test-verification-token';
    resetHtmlShellCacheForTests();
  });

  it('emits a single detail canonical and matching zh/en/x-default hreflang on /p/Git.Git', async () => {
    const { html, status } = await renderSeoHtml('/p/Git.Git', new URLSearchParams());
    expect(status).toBe(200);

    const s = parseSeoSignals(html);
    expect(s.htmlLang).toBe('zh-CN');
    expect(s.canonicals).toEqual(['https://winget.zktww.cn/p/Git.Git']);
    expect(s.hreflangZh).toEqual(['https://winget.zktww.cn/p/Git.Git']);
    expect(s.hreflangEn).toEqual(['https://winget.zktww.cn/p/Git.Git?lang=en']);
    expect(s.hreflangDefault).toEqual(['https://winget.zktww.cn/p/Git.Git']);
    expect(s.ogUrls).toEqual(['https://winget.zktww.cn/p/Git.Git']);
    expect(s.jsonLdCount).toBe(1);
    expect(s.gtagCount).toBe(1);
    expect(s.h1s).toHaveLength(1);
    expect(s.h1s[0]).toContain('Git.Git');
    expect(html).not.toContain('opacity:0');
    expect(html).not.toContain('width:1px');
    expect(html).toContain('"applicationCategory":"DeveloperApplication"');
    expect(html).toContain('/p/');
  });

  it('emits self-referencing English canonical on /p/Git.Git?lang=en and consolidates ?lang=zh', async () => {
    const enRes = await renderSeoHtml('/p/Git.Git', new URLSearchParams('lang=en'));
    const enSignals = parseSeoSignals(enRes.html);
    expect(enSignals.htmlLang).toBe('en');
    expect(enSignals.canonicals).toEqual(['https://winget.zktww.cn/p/Git.Git?lang=en']);
    expect(enSignals.hreflangZh).toEqual(['https://winget.zktww.cn/p/Git.Git']);
    expect(enSignals.hreflangEn).toEqual(['https://winget.zktww.cn/p/Git.Git?lang=en']);
    expect(enSignals.hreflangDefault).toEqual(['https://winget.zktww.cn/p/Git.Git']);

    const zhRes = await renderSeoHtml('/p/Git.Git', new URLSearchParams('lang=zh'));
    const zhSignals = parseSeoSignals(zhRes.html);
    expect(zhSignals.htmlLang).toBe('zh-CN');
    expect(zhSignals.canonicals).toEqual(['https://winget.zktww.cn/p/Git.Git']);
  });

  it.each(['zh', 'en'])('links the visible guide shelf and package pages in %s', async lang => {
    const suffix = lang === 'en' ? '?lang=en' : '';
    const origin = 'https://winget.zktww.cn';
    const render = async (path: string) => (await renderSeoHtml(path, new URLSearchParams({ lang }))).html;
    const home = await render('/');
    const shelf = structuredEntry(home, 'ItemList');
    expect(shelf.itemListElement).toHaveLength(picks.length);
    for (const [i, { guide }] of picks.entries()) {
      const href = '/guides/' + guide[0] + suffix;
      expect(home).toContain(`<a href="${href}"`);
      expect(shelf.itemListElement[i]).toEqual({
        '@type': 'ListItem', position: i + 1, url: origin + href, name: guide[lang === 'en' ? 2 : 1]
      });
    }
    expect(home).not.toContain('"FAQPage"');
    const guide = await render('/guides/git-for-windows');
    const article = structuredEntry(guide, 'Article');
    expect(article.url).toBe(parseSeoSignals(guide).canonicals[0]);
    expect(article.about).toContainEqual(expect.objectContaining({ url: origin + '/p/Git.Git' + suffix }));
    const crumbs = structuredEntry(guide, 'BreadcrumbList').itemListElement;
    expect(crumbs.map((c: { item: string }) => c.item)).toEqual(
      ['/', '/guides', '/guides/git-for-windows'].map(path => origin + path + suffix)
    );
    const git = await render('/p/Git.Git');
    expect(structuredEntry(git, 'SoftwareApplication').url).toBe(parseSeoSignals(git).canonicals[0]);
    expect(git).toContain(`href="/guides/git-for-windows${suffix}"`);
  });

  it.each(['zh', 'en'])('submits package actions with GET instead of exposing arbitrary query URLs in %s', async lang => {
    const pkg = await store.getPackageSummaryFast('Git.Git');
    const spy = vi.spyOn(store, 'getPackageBadgeTarget').mockResolvedValueOnce({
      pkg: { ...pkg!, id: 'Example.A,B', publisher: 'A & B', tags: ['one "tag"'], commands: ['example'] },
      inflightPr: null
    });
    try {
      const { html } = await renderSeoHtml('/p/Git.Git', new URLSearchParams({ lang }));
      expect(html).not.toMatch(/<a\b[^>]*href="\/pack(?:ages)?\?[^"]*\b(?:q|publisher|command|ids?)=/);
      const forms = [...html.matchAll(/<form method="get" action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)];
      expect(forms).toHaveLength(3);
      for (const [, target, body] of forms) {
        expect(body.includes('name="lang" value="en"')).toBe(lang === 'en');
        if (target === '/pack') {
          // A comma inside one ID must survive submission as a single "id".
          expect(body).toContain('name="id" value="Example.A,B"');
        } else {
          expect(target).toBe('/packages');
          expect(body).toMatch(/name="(?:publisher|command)"/);
        }
      }
      expect(html).toContain('name="publisher" value="A &amp; B"');
      expect(html).toContain('name="command" value="example"');
      expect(html).toContain('name="q" value="one &quot;tag&quot;"');
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['zh', 'en'])('serves a private, noindex Following shell in %s without affecting Home', async lang => {
    const en = lang === 'en';
    const params = '&lang=' + lang + '&q=secret-query&ids=Sensitive.Example';
    for (const route of ['/&view=following', '/following']) {
      const res = await app.request('/api/seo?__route=' + route + params);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('cdn-cache-control')).toBe('no-store');
      const html = await res.text();
      const signals = parseSeoSignals(html);
      expect(signals.h1s).toEqual([en ? 'Following' : '我的跟踪']);
      expect(signals.canonicals).toEqual(['https://winget.zktww.cn/?view=following' + (en ? '&amp;lang=en' : '')]);
      expect(html).toContain('content="noindex, follow"');
      expect(html).toContain(en ? 'only in this browser' : '仅保存在此浏览器');
      expect(html).not.toMatch(/secret-query|Sensitive\.Example|hero-glow|FAQPage/);
    }
    const home = await app.request('/api/seo?__route=/&lang=' + lang);
    expect(home.headers.get('cdn-cache-control')).toContain('s-maxage');
    const html = await home.text();
    expect(html).toContain('hero-glow');
    expect(html).not.toContain('noindex');
  });

  it('emits a single detail canonical and matching hreflang set on /pr/482214', async () => {
    const { html, status } = await renderSeoHtml('/pr/482214', new URLSearchParams());
    expect(status).toBe(200);

    const s = parseSeoSignals(html);
    expect(s.canonicals).toEqual(['https://winget.zktww.cn/pr/482214']);
    expect(s.hreflangZh).toEqual(['https://winget.zktww.cn/pr/482214']);
    expect(s.hreflangEn).toEqual(['https://winget.zktww.cn/pr/482214?lang=en']);
    expect(s.hreflangDefault).toEqual(['https://winget.zktww.cn/pr/482214']);
    expect(s.ogUrls).toEqual(['https://winget.zktww.cn/pr/482214']);
    expect(s.jsonLdCount).toBe(1);
    expect(s.gtagCount).toBe(1);
  });

  it('emits clean single canonical & hreflang on /, /?lang=en, /queue, /packages, and /pack?ids=...', async () => {
    const homeEn = parseSeoSignals(
      (await renderSeoHtml('/', new URLSearchParams('lang=en'))).html
    );
    expect(homeEn.htmlLang).toBe('en');
    expect(homeEn.canonicals).toEqual(['https://winget.zktww.cn/?lang=en']);
    expect(homeEn.hreflangZh).toEqual(['https://winget.zktww.cn/']);
    expect(homeEn.hreflangEn).toEqual(['https://winget.zktww.cn/?lang=en']);

    const pack = parseSeoSignals(
      (await renderSeoHtml('/pack', new URLSearchParams('ids=Git.Git,Obsidian.Obsidian'))).html
    );
    expect(pack.canonicals).toEqual([
      'https://winget.zktww.cn/pack?ids=Git.Git%2CObsidian.Obsidian'
    ]);
    expect(pack.hreflangEn).toEqual([
      'https://winget.zktww.cn/pack?ids=Git.Git%2CObsidian.Obsidian&amp;lang=en'
    ]);
    expect(pack.jsonLdCount).toBe(1);

    const queueRes = await renderSeoHtml('/queue', new URLSearchParams());
    const queueSignals = parseSeoSignals(queueRes.html);
    expect(queueSignals.h1s).toEqual(['队列雷达']);
    expect(queueRes.html).toContain('<header class="sticky top-0 z-30 backdrop-blur-md"');
    expect(queueRes.html).toContain('skeleton');
  });

  it('serves dynamic 1200x630 PNG OG cards, permanent package badges, sanitized /pack.ps1, and winget export parser', async () => {
    const gitSeo = await renderSeoHtml('/p/Git.Git', new URLSearchParams());
    expect(gitSeo.html).toContain('content="https://winget.zktww.cn/og/pkg/Git.Git.png"');

    const pkgBadgeRes = await app.request('https://winget.zktww.cn/badge/pkg/Git.Git.svg');
    expect(pkgBadgeRes.status).toBe(200);
    expect(pkgBadgeRes.headers.get('content-type')).toContain('image/svg+xml');
    const badgeSvg = await pkgBadgeRes.text();
    expect(badgeSvg).toContain('winget');
    expect(badgeSvg).toMatch(/v\d+\.\d+/);

    const ogPngRes = await app.request('https://winget.zktww.cn/og/pkg/Git.Git.png');
    expect(ogPngRes.status).toBe(200);
    expect(ogPngRes.headers.get('content-type')).toBe('image/png');
    const pngBytes = Buffer.from(await ogPngRes.arrayBuffer());
    expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(pngBytes.byteLength).toBeGreaterThan(8000);

    const ps1Res = await app.request(
      'https://winget.zktww.cn/pack.ps1?ids=Git.Git,Obsidian.Obsidian,evil$injection;calc'
    );
    expect(ps1Res.status).toBe(200);
    const ps1Body = await ps1Res.text();
    expect(ps1Body).toContain("'Git.Git'");
    expect(ps1Body).toContain("'Obsidian.Obsidian'");
    expect(ps1Body).not.toContain('evil');
    expect(ps1Body).toContain('https://winget.zktww.cn/pack?ids=Git.Git%2CObsidian.Obsidian');

    const upgPs1Res = await app.request(
      'https://winget.zktww.cn/pack.ps1?ids=Git.Git&mode=upgrade&title=DevPack$inject;calc'
    );
    expect(upgPs1Res.status).toBe(200);
    const upgPs1Body = await upgPs1Res.text();
    expect(upgPs1Body).toContain('winget upgrade -e --id $pkg');
    expect(upgPs1Body).toContain('DevPackinjectcalc');
    expect(upgPs1Body).not.toContain('$inject');

    const packOgRes = await app.request(
      'https://winget.zktww.cn/og/pack.png?title=Frontend+Kit&ids=Git.Git,Obsidian.Obsidian&mode=upgrade'
    );
    expect(packOgRes.status).toBe(200);
    expect(packOgRes.headers.get('content-type')).toBe('image/png');
    const packPngBytes = Buffer.from(await packOgRes.arrayBuffer());
    expect(packPngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

    const pubCatalogRes = await app.request(
      'https://winget.zktww.cn/api/packages?publisher=Git&limit=6'
    );
    expect(pubCatalogRes.status).toBe(200);
    const pubCatalogJson = (await pubCatalogRes.json()) as {
      items: Array<{ publisher: string }>;
      total: number;
    };
    expect(pubCatalogJson.total).toBeGreaterThan(0);
    expect(pubCatalogJson.items.every((i) => i.publisher.toLowerCase() === 'git')).toBe(true);

    const imported = parseWingetImportText(
      JSON.stringify({
        Sources: [
          {
            Packages: [
              { PackageIdentifier: 'Git.Git' },
              { PackageIdentifier: 'Microsoft.VCLibs.140.00.UWPDesktop' },
              { PackageIdentifier: 'Microsoft.UI.Xaml.2.8' },
              { PackageIdentifier: 'Obsidian.Obsidian' }
            ]
          }
        ]
      })
    );
    expect(imported.ids).toEqual(['Git.Git', 'Obsidian.Obsidian']);
    expect(imported.skippedSystemCount).toBe(2);
  });

  it('supports exact CLI command filtering (/api/packages?command=git) and verifies all 9 curated scenario packs exist in catalog & sitemap', async () => {
    const cmdRes = await app.request('https://winget.zktww.cn/api/packages?command=git&limit=10');
    expect(cmdRes.status).toBe(200);
    const cmdJson = (await cmdRes.json()) as {
      items: Array<{ id: string; moniker: string | null; commands: string[] }>;
      total: number;
    };
    expect(cmdJson.total).toBeGreaterThan(0);
    expect(
      cmdJson.items.every(
        (pkg) =>
          pkg.commands.some((c) => c.replace(/\.exe$/i, '').toLowerCase() === 'git') ||
          (pkg.moniker ?? '').toLowerCase() === 'git'
      )
    ).toBe(true);

    // Portable CLI aliases stored in moniker (like ripgrep -> rg) also resolve via ?command=rg
    const rgRes = await app.request('https://winget.zktww.cn/api/packages?command=rg&limit=10');
    expect(rgRes.status).toBe(200);
    const rgJson = (await rgRes.json()) as { items: Array<{ id: string }>; total: number };
    expect(rgJson.items.some((i) => i.id.startsWith('BurntSushi.ripgrep'))).toBe(true);

    // Every curated scenario pack must have a dedicated SEO canonical URL & valid catalog package IDs
    const aiPackSeo = await renderSeoHtml('/pack', new URLSearchParams('preset=ai-local'));
    expect(aiPackSeo.status).toBe(200);
    const aiSignals = parseSeoSignals(aiPackSeo.html);
    expect(aiSignals.canonicals).toEqual(['https://winget.zktww.cn/pack?preset=ai-local']);
    expect(aiPackSeo.html).toContain('Ollama.Ollama');
    expect(aiPackSeo.html).not.toContain('noindex');

    const barePackSeo = await renderSeoHtml('/pack', new URLSearchParams());
    expect(barePackSeo.html).not.toContain('noindex');

    // Ad-hoc user pack URLs, unknown preset keys, and filtered queue queries stay crawl-budget safe (noindex)
    const adhocPackSeo = await renderSeoHtml('/pack', new URLSearchParams('ids=Git.Git,7zip.7zip'));
    expect(adhocPackSeo.html).toContain('content="noindex, follow"');
    const unknownPresetSeo = await renderSeoHtml('/pack', new URLSearchParams('preset=nonexistent-pack'));
    expect(unknownPresetSeo.html).toContain('content="noindex, follow"');
    const filteredQueueSeo = await renderSeoHtml('/queue', new URLSearchParams('filter=newpkg&page=3'));
    expect(filteredQueueSeo.html).toContain('content="noindex, follow"');

    const coreSitemap = await renderCoreSitemapXml();
    for (const preset of PRESET_PACKS) {
      expect(coreSitemap).toContain(`https://winget.zktww.cn/pack?preset=${preset.key}`);
    }

    const allPresetIds = Array.from(new Set(PRESET_PACKS.flatMap((p) => p.ids)));
    const batchRes = await app.request(
      `https://winget.zktww.cn/api/packages/batch?ids=${encodeURIComponent(allPresetIds.join(','))}`
    );
    expect(batchRes.status).toBe(200);
    const batchJson = (await batchRes.json()) as {
      items: Array<{ id: string; latestVersion: string | null }>;
    };
    const resolvedPublished = new Set(
      batchJson.items.filter((i) => Boolean(i.latestVersion)).map((i) => i.id.toLowerCase())
    );
    for (const expectedId of allPresetIds) {
      expect(resolvedPublished.has(expectedId.toLowerCase())).toBe(true);
    }
  });

  it('renders rich crawlable homepage & package detail SSR HTML while returning true HTTP 404 + noindex on non-existent packages', async () => {
    const homeRes = await renderSeoHtml('/', new URLSearchParams());
    expect(homeRes.status).toBe(200);
    expect(homeRes.html.length).toBeGreaterThan(5000);
    expect(homeRes.html).toContain('"/p/Git.Git"');
    expect(homeRes.html).toContain('"/p/Microsoft.VisualStudioCode"');
    expect(homeRes.html).toContain('"/pack?preset=ai-local"');
    expect(homeRes.html).toContain('"@type":"ItemList"');

    const gitDetail = await renderSeoHtml('/p/Git.Git', new URLSearchParams());
    expect(gitDetail.status).toBe(200);
    expect(gitDetail.html).toContain('name="publisher" value="Git"');
    expect(gitDetail.html).toContain('name="ids" value="Git.Git"');
    expect(gitDetail.html).toContain('winget upgrade -e --id Git.Git');
    expect(gitDetail.html).not.toContain('noindex');

    // Non-existent packages, sentinel Unknown.PRTitle & misparsed numeric version paths must return true 404 + noindex
    const bogusVer = await renderSeoHtml('/p/2.9.0.9', new URLSearchParams());
    expect(bogusVer.status).toBe(404);
    expect(bogusVer.html).toContain('content="noindex, follow"');

    const sentinelPkg = await renderSeoHtml('/p/Unknown.PRTitle', new URLSearchParams());
    expect(sentinelPkg.status).toBe(404);
    expect(sentinelPkg.html).toContain('content="noindex, follow"');

    const missingPkg = await renderSeoHtml(
      '/p/NonExistentPublisher.FakePackage99999',
      new URLSearchParams()
    );
    expect(missingPkg.status).toBe(404);
    expect(missingPkg.html).toContain('content="noindex, follow"');

    // SSR inline gtag config must never leak PII from /p/<email>, ?q=<email>, or ?title=<email>
    const emailSeo = await renderSeoHtml(
      '/p/fake.tester@example.com',
      new URLSearchParams('q=fake.tester@example.com')
    );
    expect(emailSeo.status).toBe(404);
    const gtagInline = emailSeo.html.match(/gtag\('config'[\s\S]*?<\/script>/)?.[0] ?? '';
    expect(gtagInline).toContain('/p/[redacted]');
    expect(gtagInline).not.toContain('fake.tester@example.com');

    const packTitleSeo = await renderSeoHtml(
      '/pack',
      new URLSearchParams('ids=Git.Git&title=fake.tester@example.com')
    );
    const packGtagInline = packTitleSeo.html.match(/gtag\('config'[\s\S]*?<\/script>/)?.[0] ?? '';
    expect(packGtagInline).not.toContain('fake.tester@example.com');

    // Invalid PR path returns true 404 + noindex
    const badPrSeo = await renderSeoHtml('/pr/0', new URLSearchParams());
    expect(badPrSeo.status).toBe(404);
    expect(badPrSeo.html).toContain('content="noindex, follow"');
  });

  it('ranks official Chinese & developer apps first via norm_names2, full tags, CLI command, and canonical ID weighting', async () => {
    const cases: Array<{ q: string; expectedTopPrefix: string }> = [
      { q: '微信', expectedTopPrefix: 'Tencent.WeChat' },
      { q: '飞书', expectedTopPrefix: 'ByteDance.Feishu' },
      { q: '钉钉', expectedTopPrefix: 'Alibaba.DingTalk.' },
      { q: '腾讯会议', expectedTopPrefix: 'Tencent.TencentMeeting' },
      { q: '网易云', expectedTopPrefix: 'NetEase.CloudMusic' },
      { q: '搜狗', expectedTopPrefix: 'Sogou.SogouInput' },
      { q: '7z', expectedTopPrefix: '7zip.7zip' },
      { q: 'claude', expectedTopPrefix: 'Anthropic.Claude' }
    ];

    for (const { q, expectedTopPrefix } of cases) {
      const res = await app.request(
        `https://winget.zktww.cn/api/search?q=${encodeURIComponent(q)}&limit=8`
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as { packages: Array<{ id: string }> };
      expect(json.packages.length, `query=${q}`).toBeGreaterThan(0);
      expect(
        json.packages[0].id.startsWith(expectedTopPrefix),
        `query="${q}" expected top package starting with "${expectedTopPrefix}", got "${json.packages[0].id}"`
      ).toBe(true);
    }

    const wtRes = await app.request('https://winget.zktww.cn/api/search?q=wt&limit=5');
    const wtJson = (await wtRes.json()) as { packages: Array<{ id: string }> };
    expect(wtJson.packages.slice(0, 3).some((p) => p.id === 'Microsoft.WindowsTerminal')).toBe(
      true
    );

    const vcRes = await app.request('https://winget.zktww.cn/api/search?q=vc%2B%2B&limit=8');
    const vcJson = (await vcRes.json()) as { packages: Array<{ id: string }> };
    expect(vcJson.packages.some((p) => /vcredist/i.test(p.id))).toBe(true);
  });
});
