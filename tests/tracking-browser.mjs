import assert from 'node:assert/strict';

// Uses the existing offline browser and fixture API, overriding only the follow-list endpoints.
export async function checkTracking(page) {
  const watchKey = 'wp-watched-prs:v1';
  const libraryKey = 'wp-app-library:v1';
  const saved = await page.evaluate(keys => keys.map(key => [key, localStorage.getItem(key)]),
    [watchKey, libraryKey, 'wp-first-watch:v1', 'wp-first-watch:v1:return', 'wp-first-watch:v1:action']);
  const records = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), watchKey);
  const old = Array.from({ length: 12 }, (_, i) => ({
    prNumber: 100 + i, packageId: 'Sample.App' + i, targetVersion: '1.0', lastStage: 'moderator'
  }));
  const batches = [];
  let retry = false;
  const prs = '**/api/prs/batch?*';
  const packages = '**/api/packages/batch?*';
  const mockPrs = async route => {
    const nums = new URL(route.request().url()).searchParams.get('nums').split(',').map(Number);
    batches.push(nums);
    if (!retry && nums.includes(111)) return route.fulfill({ status: 503 });
    const items = nums.map(prNumber => {
      const pkg = old.find(item => item.prNumber === prNumber);
      return {
        prNumber, packageId: pkg?.packageId ?? 'zktww.ChatGPTInstaller', targetVersion: pkg ? '1.0' : '1.1',
        lane: 'newpkg', stage: prNumber === 101 ? 'blocked' : 'moderator',
        stale: !retry && prNumber === 101, queueRank: 4, mergedAt: null,
        checkedAt: new Date(Date.now() + 1000).toISOString()
      };
    });
    return route.fulfill({ json: { items } });
  };
  let packageChecks = 0;
  let catalogStamp = '2100-01-01T00:00:00Z';
  const mockPackages = route => {
    packageChecks++;
    return route.fulfill({ json: {
      catalogUpdatedAt: catalogStamp, items: [{ id: 'Git.Git', latestVersion: '2.0' }]
    }});
  };
  await page.route(prs, mockPrs);
  await page.route(packages, mockPackages);
  try {
    await page.evaluate(([wk, lk, list]) => {
      localStorage.setItem(wk, JSON.stringify(list));
      localStorage.setItem(lk, JSON.stringify([{ id: 'Git.Git', name: 'Git', version: '1.0', favorite: true }]));
    }, [watchKey, libraryKey, old]);
    await page.goto('http://localhost/pr/482214?lang=zh');
    await page.getByRole('button', { name: /关注|跟踪/ }).first().click();
    const watches = await records();
    assert.equal(watches.length, 13);
    assert.equal(watches[0].prNumber, 482214);
    assert.equal(watches.at(-1).prNumber, 111);

    await page.goto('http://localhost/?lang=zh');
    const following = page.locator('#following');
    await following.getByText('PR 目标已变更').waitFor();
    await following.getByText('目录版本变化').waitFor();
    await following.getByText(/部分查询失败/).waitFor();
    assert.ok(batches.some(nums => nums.length === 12) && batches.some(nums => nums.length === 1 && nums[0] === 111));
    const changes = await records();
    assert.equal(changes[0].requestedVersion, '1.0');
    assert.equal(changes[0].targetVersion, '1.1');
    assert.equal(changes.find(item => item.prNumber === 101).lastStage, 'moderator');
    await following.getByRole('button', { name: '改跟新目标' }).click();
    assert.equal((await records())[0].requestedVersion, '1.1');
    retry = true;
    await following.getByRole('button', { name: '重试' }).click();
    await following.getByText(/需要.*处理/).waitFor();
    await following.getByText(/部分查询失败/).waitFor({ state: 'hidden' });
    await following.getByRole('button', { name: '复制核对命令' }).click();
    assert.equal(await page.evaluate(() => window.copied), 'winget show -e --id Git.Git --source winget --versions');
    await following.getByRole('link', { name: /Git\.Git/ }).click();
    await page.getByRole('button', { name: /已跟踪更新/ }).waitFor();
    await page.goto('http://localhost/?lang=zh');
    await following.getByText('目录版本变化').waitFor();
    const mark = following.getByRole('button', { name: '标为已读' });
    assert.equal(await mark.count(), 2);
    await mark.first().click();
    await mark.first().click();
    await page.reload();
    await following.getByRole('button', { name: /查看全部/ }).click();
    await following.getByText('Sample.App11', { exact: true }).waitFor();
    assert.equal(await mark.count(), 0);
    assert.equal((await records()).length, 13);

    // Arriving overview metadata must not cause another package lookup.
    // If its snapshot is newer, show a warning until the explicit retry.
    await page.evaluate(key => localStorage.removeItem(key), watchKey);
    const { app } = await import('../src/server/app.ts');
    const overview = await (await app.request('/api/v2/overview')).json();
    overview.cdnMeta.lastModified = '2100-01-02T00:00:00Z';
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const overviewRoute = '**/api/v2/overview';
    const delayedOverview = async route => {
      await hold;
      return route.fulfill({ json: overview });
    };
    await page.route(overviewRoute, delayedOverview);
    try {
      packageChecks = 0;
      const checked = page.waitForResponse(res => res.url().includes('/api/packages/batch?'));
      await page.goto('http://localhost/?view=following&lang=zh');
      await checked;
      await following.getByText('跟踪更新', { exact: true }).waitFor();
      release();
      const warning = following.getByText(/部分查询失败/);
      await warning.waitFor();
      assert.equal(packageChecks, 1);
      catalogStamp = overview.cdnMeta.lastModified;
      await following.getByRole('button', { name: '重试' }).click();
      await warning.waitFor({ state: 'hidden' });
      assert.equal(packageChecks, 2);
    } finally {
      release();
      await page.unroute(overviewRoute, delayedOverview);
    }
  } finally {
    await page.unroute(prs, mockPrs);
    await page.unroute(packages, mockPackages);
    await page.evaluate(entries => {
      for (const [key, value] of entries) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
    }, saved);
  }
}
