import { etaChecks } from './eta-browser.mjs';
import { entryFor } from './edge-routing.mjs';
import { discoveryChecks } from './discovery.mjs';
import { catalogChecks } from './catalog-browser.mjs';
import { sharingChecks } from './sharing.mjs';
import { searchChecks } from './search.mjs';
import { migrationChecks } from './migration.mjs';
import { checkTracking } from './tracking-browser.mjs';
import { releaseChecks } from './releases.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { github } from './github.ts';
import path from 'node:path';

// Route the production bundle to the real API with deterministic upstream responses.
process.env.VITEST = 'true';
process.env.PULSE_FIXTURE = '1';
process.env.GITHUB_TOKEN = 'offline';
const { app } = await import('../src/server/app.ts');
globalThis.fetch = async input => github(input);
const browser = await chromium.launch({
  channel: process.env.PULSE_USE_CHROME === '1' ? 'chrome' : undefined
});
try {
  const page = await browser.newPage();
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async text => { window.copied = text; } }
  }));
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.host !== 'localhost') return route.abort();
    if (url.pathname.startsWith('/api/') && req.method() === 'GET') {
      const res = await app.request(url.toString());
      return route.fulfill({status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer())});
    }
    if (req.resourceType() === 'document') {
      return route.fulfill({path: 'dist' + (entryFor(url, req.headers()) ?? '/app-shell.html')});
    }
    if (url.pathname.startsWith('/assets/')) {
      return route.fulfill({path: path.join('dist/assets', path.basename(url.pathname))});
    }
    return route.abort();
  });

  const key = 'wp-pack:v2';
  const saved = ['Obsidian.Obsidian', '7zip.7zip'];
  const stored = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  const overviewRequests = [];
  const countOverview = req => {
    if (new URL(req.url()).pathname === '/api/v2/overview') overviewRequests.push(req.url());
  };
  page.on('request', countOverview);
  const filtered = await page.goto('http://localhost/packages?publisher=Git&lang=en');
  assert.match(await filtered.text(), /data-pulse-shell="packages"/);
  await page.locator('[aria-busy="false"] h3').first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get('publisher'), 'Git');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  const single = await page.goto('http://localhost/pack?ids=Git.Git&lang=zh');
  assert.match(await single.text(), /data-pulse-shell="pack"/);
  await page.getByRole('button', {name:'Remove Git.Git'}).waitFor();
  assert.equal(await page.getByTitle('点击立即刷新数据').count(), 0);
  assert.deepEqual(overviewRequests, []);
  const restored = page.waitForRequest(req => new URL(req.url()).pathname === '/api/v2/overview');
  await page.locator('header a[href="/"]').first().click();
  await restored;
  await page.locator('header a[href="/packages"]').first().click();
  await page.locator('[aria-busy="false"] h3').first().waitFor();
  await page.locator('header a[href="/"]').first().click();
  await page.getByRole('region', {name:'常用软件与装机单'}).waitFor();
  assert.equal(overviewRequests.length, 1);
  page.off('request', countOverview);
  await page.goto('http://localhost/');
  await page.evaluate(([k, items]) => localStorage.setItem(k, JSON.stringify(items)), [key, saved]);
  await page.goto('http://localhost/pack?ids=Git.Git');
  const merge = page.getByRole('button', {name:'合并到我的清单'});
  await merge.waitFor();
  assert.deepEqual(await stored(), saved);
  await page.reload();
  await merge.waitFor();
  assert.deepEqual(await stored(), saved);
  await page.locator('summary').filter({hasText:'本机收藏夹'}).click();
  await page.getByLabel('清单名称', {exact:true}).fill('Office');
  await page.getByRole('button', {name:'保存当前副本'}).click();
  await page.getByRole('button', {name:'Office (1)'}).waitFor();
  assert.deepEqual(await stored(), saved);
  await merge.click();
  assert.deepEqual(await stored(), [...saved, 'Git.Git']);
  await page.goto('http://localhost/pack?ids=Git.Git');
  await page.getByRole('button', {name:'替换本机清单'}).click();
  assert.deepEqual(await stored(), ['Git.Git']);
  await page.getByRole('button', {name:'撤销上次保存'}).click();
  assert.deepEqual(await stored(), [...saved, 'Git.Git']);
  await page.goto('http://localhost/pack?ids=Obsidian.Obsidian');
  await page.locator('summary').filter({hasText:'本机收藏夹'}).click();
  await page.getByRole('button', {name:'Office (1)'}).click();
  await page.getByRole('button', {name:'Remove Git.Git'}).waitFor();
  assert.deepEqual(await stored(), [...saved, 'Git.Git']);
  await page.goto('http://localhost/pack?ids=Git.Git');
  await page.getByRole('button', {name:/导入 JSON/}).click();
  await page.locator('textarea').fill(JSON.stringify(Array.from({length:101}, (_,i) => 'Demo.App' + i)));
  await page.getByRole('button', {name:'解析并导入'}).click();
  await page.getByRole('button', {name:'#2 (1)'}).click();
  await page.getByRole('button', {name:'Remove Demo.App100'}).waitFor();
  assert.deepEqual(await stored(), [...saved, 'Git.Git']);
  await page.goto('http://localhost/pack?preset=ai-local');
  await merge.waitFor();
  assert.deepEqual(await stored(), [...saved, 'Git.Git']);
  await page.goto('http://localhost/');
  await page.getByRole('button', {name:/搜软件名/}).click();
  const input = page.locator('[role=dialog] input');
  await input.fill('Git.Git');
  await page.locator('[role=dialog]').getByText('Git.Git',{exact:false}).first().waitFor();
  await input.press('Escape');
  await input.waitFor({state:'hidden'});
  await page.goto('http://localhost/p/Git.Git');
  await page.getByRole('button', {name:/跟踪更新/}).click();
  await page.getByRole('button', {name:/已跟踪更新/}).waitFor();
  await page.goto('http://localhost/');
  await page.getByRole('heading',{name:'我的跟踪'}).waitFor();
  await page.getByRole('link',{name:'我的跟踪'}).first().click();
  await page.waitForURL('http://localhost/?view=following');
  await page.getByRole('heading',{name:'全部记录'}).waitFor();
  await page.goBack();
  await searchChecks(page);
  await page.goto('http://localhost/pack?lang=zh');
  await migrationChecks(page);
  await releaseChecks(page);
  await checkTracking(page);
  await catalogChecks(page);
  await sharingChecks(page);
  await discoveryChecks(page);
  await etaChecks(page);

  for (const [width,lang,theme] of [[360,'zh','light'],[390,'en','dark'],[660,'zh','dark'],[768,'zh','dark'],[1440,'en','light']]) {
    await page.setViewportSize({width,height:850});
    await page.evaluate(v => localStorage.setItem('wp-theme', v), theme);
    for (const route of ['/','/?view=following','/pack?ids=Git.Git','/packages','/queue','/guides','/guides/git-for-windows','/updates','/pr/482214','/p/Git.Git','/@tester']) {
      await page.goto(`http://localhost${route}${route.includes('?')?'&':'?'}lang=${lang}`);
      await page.locator('main').getByRole('heading').first().waitFor();
      await page.waitForTimeout(300);
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(scroll <= width, `Overflow: ${route} ${width} -> ${scroll}`);
    }
  }
  assert.deepEqual(errors, []);
  console.log('Passed pack, migration, search, release, follow, guides, feeds, sharing, ETA trends and 55 responsive page checks');
} finally {
  await browser.close();
}
