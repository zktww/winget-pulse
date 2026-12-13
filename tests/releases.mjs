import assert from 'node:assert/strict';

export async function releaseChecks(page) {
  const button = name => page.getByRole('button', { name, exact: true });
  const clipboard = () => page.evaluate(() => window.copied);
  const go = route => page.goto('http://localhost' + route);
  const key = 'wp-watched-prs:v1';
  await go('/p/zktww.ChatGPTInstaller?target=1.0&pr=482214');
  await button('跟踪 1.0').click();
  assert.equal(await page.evaluate(k => JSON.parse(localStorage.getItem(k))[0].requestedVersion, key), '1.0');
  await button('复制查询命令').click();
  assert.equal(await clipboard(), 'winget show -e --id zktww.ChatGPTInstaller --source winget --versions');
  assert.equal(await page.getByText(/gh pr checkout|winget install -e/).count(), 0);
  await button('复制版本链接').click();
  assert.equal(await clipboard(), page.url());
  await go('/p/zktww.ChatGPTInstaller?target=0.9&pr=482214');
  await page.getByText(/这条 PR 现在指向/).waitFor();
  await go('/p/Git.Git?target=99.0&pr=482214');
  await page.getByText(/暂无法确认此 PR/).waitFor();
  await button('复制安装命令').click();
  assert.match(await clipboard(), /^winget install -e --id Git\.Git --source winget -v 2\.56\.1\.2$/);
  await button('本机核对').click();
  await button('复制查询命令').click();
  assert.match(await clipboard(), /--versions$/);
  await button('指定版安装').click();
  await page.route('**/api/packages/Git.Git/versions', route => route.fulfill({
    json: { packageId: 'Git.Git', latestVersion: '2.56.1.2', versions: ['2.56.1.2', '2.50.0'] }
  }));
  await page.getByRole('button', { name:/切换版本/ }).click();
  await page.getByRole('button', { name:/2\.50\.0/ }).first().click();
  await button('复制安装命令').click();
  assert.match(await clipboard(), /-v 2\.50\.0$/);
  await button('复制版本链接').click();
  assert.equal(await clipboard(), 'http://localhost/p/Git.Git?target=2.50.0');
  await button('保存到换机助手').click();
  await page.waitForURL('http://localhost/pack');
  await page.getByLabel('Git.Git',{exact:true}).first().waitFor();
  assert.equal(page.url(), 'http://localhost/pack');
  const pinned = await page.evaluate(() => JSON.parse(localStorage.getItem('wp-migration:v1')));
  assert.equal(pinned.find(item => item.id === 'Git.Git').version, '2.50.0');
}
