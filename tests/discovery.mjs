import assert from 'node:assert/strict';

export async function discoveryChecks(page) {
  await page.goto('http://localhost/?lang=zh');
  const quick = page.getByRole('navigation', { name:'快捷入口' });
  await quick.locator('a[href="/updates"]').waitFor();
  await quick.locator('a[href="/pack"]').waitFor();
  const shelf = page.getByRole('region', { name:'常用软件与装机单' });
  await shelf.locator('a[href="/p/7zip.7zip"]').waitFor();
  for (const [name, id, preset, guide] of [
    ['开发工具', 'Git.Git', 'fullstack-dev', 'git-for-windows'],
    ['影音创作', 'OBSProject.OBSStudio', 'design', 'screen-capture'],
    ['本地 AI', 'Ollama.Ollama', 'ai-local', 'python-minor']
  ]) {
    const topic = shelf.getByRole('button', { name });
    await topic.click();
    assert.equal(await topic.getAttribute('aria-pressed'), 'true');
    await shelf.locator(`a[href="/p/${id}"]`).waitFor();
    await shelf.locator(`a[href="/pack?preset=${preset}"]`).waitFor();
    await shelf.locator(`a[href="/guides/${guide}"]`).waitFor();
  }
  await quick.locator('a[href="/guides"]').click();
  await page.getByRole('searchbox', { name: '查找指南' }).fill('Git.Git');
  await page.locator('a[href="/guides/git-for-windows"]').click();
  await page.getByRole('button', { name: '复制安装命令' }).first().click();
  assert.match(await page.evaluate(() => window.copied), /^winget install -e --id Git\.Git --source winget -v /);
  await page.locator('main a[href="/p/Git.Git"]').click();
  await page.locator('main a[href="/guides/git-for-windows"]').waitFor();

  assert.equal(await page.getByRole('region', { name:'也可以看看' }).count(), 0);

  const savedPack = () => page.evaluate(() => localStorage.getItem('wp-pack:v2'));
  const original = await savedPack();
  await page.goto('http://localhost/pr/482214?lang=en');
  const pending = page.getByRole('region', { name:'Explore other apps' });
  await pending.locator('a[href="/p/Ollama.Ollama?lang=en"]').waitFor();
  await pending.locator('a[href="/guides/python-minor?lang=en"]').waitFor();
  await pending.locator('a[href="/pack?preset=ai-local&lang=en"]').click();
  await page.getByRole('button', {name:'Remove Ollama.Ollama'}).waitFor();
  assert.equal(await savedPack(), original);
  await page.goto('http://localhost/p/zktww.ChatGPTInstaller?target=1.0&pr=482214&lang=zh');
  const unlisted = page.getByRole('region', { name:'也可以看看' });
  await unlisted.locator('a[href="/p/ElementLabs.LMStudio"]').waitFor();
  assert.equal(await unlisted.locator('a[href*="zktww.ChatGPTInstaller"]').count(), 0);
  await page.getByRole('button', { name:'复制查询命令' }).waitFor();
  assert.equal(await page.getByRole('button', { name:'复制安装命令' }).count(), 0);
  await unlisted.locator('a[href="/packages"]').click();
  await page.waitForURL('http://localhost/packages');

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
