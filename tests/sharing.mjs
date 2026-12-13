import assert from 'node:assert/strict';

export async function sharingChecks(page) {
  const pattern = '**/api/packages/Git.Git/upstream';
  const button = name => page.getByRole('button', { name, exact: true });
  const copy = async name => {
    await page.evaluate(() => { window.copied = ''; });
    await button(name).click();
    await page.waitForFunction(() => Boolean(window.copied));
    return page.evaluate(() => window.copied);
  };
  let state = 'newer';
  const handle = route => {
    if (state === 'error') return route.fulfill({ status: 503, json: { error: 'upstream_unavailable' } });
    const newer = state === 'newer';
    return route.fulfill({ json: {
      source: { id: 'Git.Git', repo: 'git-for-windows/git', url: 'https://github.com/git-for-windows/git/releases' },
      release: {
        tag: newer ? 'v2.57.0.windows.1' : 'v2.56.1.windows.2',
        version: newer ? '2.57.0' : '2.56.1.2',
        publishedAt: '2026-12-10T12:00:00Z', checkedAt: '2026-12-12T12:00:00Z'
      },
      catalogVersion: '2.56.1.2', catalogUpdatedAt: '2026-12-12T12:00:00Z',
      stale: state === 'stale', comparison: state === 'stale' ? 'unknown' : newer ? 'upstream-newer' : 'match'
    } });
  };
  await page.route(pattern, handle);
  try {
    await page.goto('http://localhost/p/Git.Git?lang=zh&ref=readme');
    const panel = page.getByRole('region', { name: '版本状态', exact: true });
    await panel.getByText('官方版本较新', { exact: true }).waitFor();
    assert.equal(await panel.getByRole('link', { name: /v2\.57\.0\.windows\.1/ }).getAttribute('href'),
      'https://github.com/git-for-windows/git/releases/tag/v2.57.0.windows.1');
    const readme = await copy('复制 README 片段');
    assert.match(readme, /\/badge\/pkg\/Git\.Git\.svg\)\]\(https:\/\/winget\.zktww\.cn\/p\/Git\.Git\?ref=readme\)/);
    assert.match(readme, /winget install -e --id Git\.Git --source winget\n/);
    const release = await copy('复制 Release 片段');
    assert.match(release, /\/p\/Git\.Git\?target=2\.56\.1\.2&ref=release\)/);
    assert.match(release, /winget install -e --id Git\.Git --source winget -v 2\.56\.1\.2/);
    assert.doesNotMatch(release, /2\.57\.0/);
    const compare = await copy('复制对比徽章');
    assert.match(compare, /\/badge\/compare\/Git\.Git\.svg/);
    assert.match(compare, /\/p\/Git\.Git\?ref=readme/);

    state = 'error';
    await page.reload();
    await panel.getByText('暂时无法获取官方版本').waitFor();
    await button('复制安装命令').waitFor();
    state = 'match';
    await panel.getByRole('button', { name: '重试', exact: true }).click();
    await panel.getByText('目录版本一致').waitFor();
    state = 'stale';
    await page.reload();
    await panel.getByText('上次查询结果，待重新核对').waitFor();
    assert.equal(await panel.getByText('目录版本一致').count(), 0);

    await page.goto('http://localhost/pr/482214?lang=zh');
    const pending = await copy('复制 Release 片段');
    const path = '/p/zktww.ChatGPTInstaller?target=1.0&pr=482214&ref=release';
    assert.ok(pending.includes(`(https://winget.zktww.cn${path})`));
    assert.match(pending, /winget show -e --id zktww\.ChatGPTInstaller --source winget --versions/);
    assert.doesNotMatch(pending, /winget install/);
    assert.equal(await button('复制对比徽章').count(), 0);
    await page.goto('http://localhost' + path);
    await button('复制查询命令').waitFor();
    assert.equal(await copy('复制 Release 片段'), pending);
    assert.equal(new URL(page.url()).searchParams.get('ref'), 'release');
  } finally {
    await page.unroute(pattern, handle);
  }
}
