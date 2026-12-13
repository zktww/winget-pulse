import assert from 'node:assert/strict';
import { DAY_MS, newPackageEta } from '../src/shared/newPackageEta.ts';

export async function etaChecks(page) {
  const now = Date.now();
  const ago = n => new Date(now - n * DAY_MS).toISOString();
  const endpoint = '**/api/prs/482214*';
  const priorSize = page.viewportSize();
  let mode = 'history';
  let retries = 0;
  // Run the real API first and substitute deterministic observations only.
  await page.route(endpoint, async r => {
    const { app } = await import('../src/server/app.ts');
    const data = await (await app.request('/api/prs/482214')).json();
    const pr = { ...data.pr, createdAt: ago(26), checkedAt: ago(0), queueRank: 2200, laneTotal: 4793, rankSource: 'exact' };
    const sample = { syncedAt: ago(0), newPkgSamples: 23, p50NewPkgMinutes: 76616, stale: mode === 'stale' };
    const archive = { schema: 1, days: [], calibration: {
      merged: 60, closed: 3, open: 10, historicalErrorDays: 9, blendedErrorDays: 6
    } };
    for (let n = 20; n >= 1; n--) {
      if (n === 17) continue;
      const prs = Array.from({length: 2199 + n * 50}, (_, i) => i + 1);
      archive.days.push({ at: ago(n), prs: [...prs, pr.prNumber] });
    }
    if (mode === 'passed') pr.createdAt = ago(72);
    const retry = r.request().url().includes('eta=refresh');
    if (retry) retries++;
    const eta = newPackageEta(pr, sample, mode === 'trend' || retry ? archive : null, now);
    return r.fulfill({ json: { ...data, pr, aheadInLane: 2199, passedInLane: 2593, newPackageEta: eta,
      etaPending: mode === 'pending' && !retry } });
  });
  try {
    const open = lang => page.goto('http://localhost/pr/482214?lang=' + lang);
    const checkWidth = async () => assert(await page.evaluate(() =>
      document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await open('zh');
    const card = page.getByRole('region', { name: '历史耗时参考' });
    await card.getByText('约 27 天').waitFor();
    await card.getByText('可信度低').waitFor();
    await card.locator('summary').click();
    await card.getByText(/已等待 26.0 天/).waitFor();
    await page.getByText(/已观测 1 天/).waitFor();
    assert.equal(await page.getByRole('slider').count(), 0);
    mode = 'trend';
    await page.setViewportSize({ width: 360, height: 820 });
    await open('zh');
    await page.getByRole('region', { name: '合并时间估算' }).getByText('可信度中').waitFor();
    const trend = page.getByRole('region', { name: '排名趋势' });
    await trend.getByText('净前进 300 位').waitFor();
    const slider = trend.getByRole('slider');
    await slider.press('Home');
    assert.match(await slider.getAttribute('aria-valuetext'), /#2,500/);
    await slider.press('End');
    assert.match(await slider.getAttribute('aria-valuetext'), /#2,200/);
    const month = trend.getByRole('button', { name: '30 天' });
    await month.click();
    assert.equal(await month.getAttribute('aria-pressed'), 'true');
    await trend.getByText('净前进 1,000 位').waitFor();
    await checkWidth();
    await open('en');
    await page.getByRole('region', { name: 'Estimated merge' }).getByText('Medium confidence').waitFor();
    await page.getByRole('button', { name: '30 days' }).click();
    await checkWidth();
    mode = 'stale';
    await open('zh');
    await card.getByText('数据待刷新').waitFor();
    assert.equal(await card.locator('time').count(), 0);
    mode = 'passed';
    await card.getByRole('button', { name: '重新查询' }).click();
    await card.getByText('已超过中位耗时').waitFor();
    assert.equal(await card.locator('time').count(), 0);
    mode = 'pending';
    await open('zh');
    await card.getByText('约 27 天').waitFor();
    await trend.getByText('净前进 300 位').waitFor();
    assert.equal(retries, 1);
  } finally {
    await page.unroute(endpoint);
    await page.setViewportSize(priorSize);
  }
}
