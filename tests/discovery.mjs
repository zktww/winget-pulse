import assert from 'node:assert/strict';

export async function discoveryChecks(page) {
  await page.goto('http://localhost/?lang=zh');
  await page.locator('main a[href="/guides"]').first().click();
  await page.getByRole('searchbox', { name: '查找指南' }).fill('Git.Git');
  await page.locator('a[href="/guides/git-for-windows"]').click();
  await page.getByRole('button', { name: '复制安装命令' }).first().click();
  assert.match(await page.evaluate(() => window.copied), /^winget install -e --id Git\.Git --source winget -v /);
  await page.locator('main a[href="/p/Git.Git"]').click();
  await page.locator('main a[href="/guides/git-for-windows"]').waitFor();

  const sample = {
    status: 'stale', syncedAt: '2026-12-12T08:00:00Z', catalogUpdatedAt: '2026-12-12T07:30:00Z',
    reviewing: [], items: [
      { prNumber: 10, targetVersion: '2.56', packageId: 'Git.Git', lane: 'update',
        mergedAt: '2026-12-12T07:50:00Z', publication: 'published', category: 'dev', publishedVersion: '2.56' },
      { prNumber: 11, targetVersion: '1.0', packageId: 'Sample.NewApp', lane: 'newpkg',
        mergedAt: '2026-12-11T07:50:00Z', publication: 'unconfirmed', category: null, publishedVersion: null }
    ]
  };
  const route = '**/api/updates';
  await page.route(route, r => r.fulfill({ json: sample }));
  try {
    await page.locator('footer a[href="/updates"]').click();
    await page.getByText('上游延迟，显示旧快照').waitFor();
    await page.getByRole('button', { name: /等待确认/ }).click();
    assert.equal(await page.locator('main a[href^="/p/Git.Git"]').count(), 0);
    assert.equal(await page.locator('main a[href^="/p/Sample.NewApp"]').getAttribute('href'),
      '/p/Sample.NewApp?target=1.0&pr=11');
    await page.getByTitle('复制 RSS 地址').click();
    assert.equal(await page.evaluate(() => window.copied), 'http://localhost/updates.rss');
  } finally { await page.unroute(route); }
}
