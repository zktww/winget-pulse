import { beforeEach, describe, expect, it } from 'vitest';
import { renderSeoHtml, resetHtmlShellCacheForTests } from './seo.js';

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
});
