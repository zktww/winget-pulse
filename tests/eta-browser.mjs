import assert from 'node:assert/strict';
import { DAY_MS, newPackageEta } from '../src/shared/newPackageEta.ts';

export async function etaChecks(page) {
  const now = Date.now();
  const ago = n => new Date(now - n * DAY_MS).toISOString();
  const endpoint = '**/api/prs/482214*';
  const priorSize = page.viewportSize();
  let mode = 'history';
  let retries = 0;
  // The unconditional median is below the elapsed wait. The two conditional
  // ranges intentionally differ so a flash of the fallback is detectable.
  const week = [...Array(59).fill(25), ...Array.from({ length: 41 }, (_, i) => 41 + i)].map(n => n * 86400);
  const month = [...Array(80).fill(25 * 86400), ...Array.from({ length: 121 }, (_, i) => 42 * 86400 + i * 28800)];
  // Run the real API first and substitute deterministic observations only.
  await page.route(endpoint, async r => {
    const { app } = await import('../src/server/app.ts');
    const data = await (await app.request('/api/prs/482214')).json();
    const pr = { ...data.pr, createdAt: ago(26), checkedAt: ago(0), queueRank: 2200, laneTotal: 4793, rankSource: 'exact' };
    const sample = { syncedAt: ago(0), newPkgSamples: week.length, newPkgDurationsSeconds: week, stale: mode === 'stale' };
    const archive = {
      schema: 1, days: [], merges: { at: ago(1), durationsSeconds: month },
      calibration: { merged: 60, closed: 3, open: 10, historicalErrorDays: 9, blendedErrorDays: 6 },
      accuracy: { merged: 80, closed: 5, open: 12, hits: 44, medianErrorDays: 4.5 }
    };
    for (let n = 20; n >= 1; n--) {
      if (n === 17) continue;
      const prs = Array.from({ length: 2199 + n * 50 }, (_, i) => i + 1);
      archive.days.push({ at: ago(n), prs: [...prs, pr.prNumber] });
    }
    if (mode === 'passed') pr.createdAt = ago(90);
    if (mode === 'missed') archive.accuracy.hits = 0;
    if (mode === 'perfect') Object.assign(archive.accuracy, { hits: 80, medianErrorDays: 0 });
    const retry = r.request().url().includes('eta=refresh');
    if (retry) retries++;
    if (retry && mode === 'retry-failed') return r.fulfill({ status: 503 });
    const history = retry || ['trend', 'missed', 'perfect'].includes(mode) ? archive : null;
    const eta = newPackageEta(pr, sample, history, now);
    return r.fulfill({ json: { ...data, pr, aheadInLane: 2199, passedInLane: 2593, newPackageEta: eta,
      etaPending: ['pending', 'retry-failed'].includes(mode) && !retry } });
  });
  try {
    const open = lang => page.goto('http://localhost/pr/482214?lang=' + lang);
    const checkWidth = async () => assert(await page.evaluate(() =>
      document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await open('zh');
    const card = page.getByRole('region', { name: '历史耗时参考' });
    await card.getByText('约 25～45 天').waitFor();
    await card.getByText('可信度低').waitFor();
    await card.getByText(/排名仅记录 1 天，至少需 7 天/).waitFor();
    await card.getByText('近 7 天抽样 100 个已合并新包，41 个可比。').waitFor();
    assert.deepEqual(await card.locator('dt').allTextContents(), ['乐观', '中位', '保守']);
    assert.deepEqual(await card.locator('time').allTextContents(), ['25 天', '35 天', '45 天']);
    assert.deepEqual(await card.locator('time').evaluateAll(nodes => nodes.map(n => n.dateTime)), [ago(-25), ago(-35), ago(-45)]);
    await card.locator('summary').click();
    await card.getByText(/已等待 26.0 天/).waitFor();
    await card.getByText(/中间 50%/).waitFor();
    await card.getByText('暂无已合并新包的回测结果。').waitFor();
    await page.getByText(/已观测 1 天/).waitFor();
    assert.equal(await page.getByRole('slider').count(), 0);
    mode = 'trend';
    await page.setViewportSize({ width: 360, height: 820 });
    await open('zh');
    const blended = page.getByRole('region', { name: '合并时间估算' });
    await blended.getByText('可信度中').waitFor();
    await blended.getByText('约 30～50 天').waitFor();
    await blended.getByText('近 30 天合并的新包共 201 个，121 个可比。').waitFor();
    assert.deepEqual(await blended.locator('time').allTextContents(), ['30 天', '40 天', '50 天']);
    await blended.locator('summary').click();
    await blended.getByText(/区间命中率 55%（44\/80）.*绝对误差中位数 4.5 天/).waitFor();
    await blended.getByText(/12 个仍在等待，5 个已关闭/).waitFor();
    await checkWidth();
    const trend = page.getByRole('region', { name: '排名趋势' });
    await trend.getByText('净前进 300 位').waitFor();
    const slider = trend.getByRole('slider');
    await slider.press('Home');
    assert.match(await slider.getAttribute('aria-valuetext'), /#2,500/);
    await slider.press('End');
    assert.match(await slider.getAttribute('aria-valuetext'), /#2,200/);
    const monthButton = trend.getByRole('button', { name: '30 天' });
    await monthButton.click();
    assert.equal(await monthButton.getAttribute('aria-pressed'), 'true');
    await trend.getByText('净前进 1,000 位').waitFor();
    await checkWidth();
    await open('en');
    const english = page.getByRole('region', { name: 'Estimated merge' });
    await english.getByText('Medium confidence').waitFor();
    await english.getByText('About 30–50 days').waitFor();
    assert.deepEqual(await english.locator('dt').allTextContents(), ['Optimistic', 'Median', 'Conservative']);
    assert.deepEqual(await english.locator('time').allTextContents(), ['30 days', '40 days', '50 days']);
    await english.locator('summary').click();
    await english.getByText('In range 55% (44/80) · Median absolute error 4.5 days').waitFor();
    await page.getByRole('button', { name: '30 days' }).click();
    await checkWidth();
    mode = 'missed';
    await open('en');
    await english.locator('summary').click();
    await english.getByText(/In range 0% \(0\/80\)/).waitFor();
    mode = 'perfect';
    await open('zh');
    await blended.locator('summary').click();
    await blended.getByText(/区间命中率 100%.*绝对误差中位数 0.0 天/).waitFor();
    mode = 'stale';
    await open('zh');
    await card.getByText('数据待刷新').waitFor();
    assert.equal(await card.locator('time').count(), 0);
    mode = 'passed';
    await card.getByRole('button', { name: '重新查询' }).click();
    await card.getByText('样本不足').waitFor();
    await card.getByText(/0 个可比。至少需要/).waitFor();
    assert.equal(await card.locator('time').count(), 0);
    mode = 'pending';
    await open('zh');
    await card.getByRole('status').filter({ hasText: '正在核对历史样本…' }).waitFor();
    assert.equal(await page.getByText(/约 25～45 天/).count(), 0);
    assert.equal(await card.locator('time').count(), 0);
    assert.equal(await page.getByRole('button', { name: /保存 PNG/ }).isDisabled(), true);
    await trend.getByText('净前进 300 位').waitFor();
    await blended.getByText('约 30～50 天').waitFor();
    assert.equal(retries, 1);
    mode = 'retry-failed';
    await open('en');
    const fallback = page.getByRole('region', { name: 'Historical reference' });
    await fallback.getByText('Checking past merges…').waitFor();
    assert.equal(await page.getByText(/About 25–45 days/).count(), 0);
    await fallback.getByText('About 25–45 days').waitFor();
    await fallback.getByText(/sample of 100 new packages merged in the last 7 days/).waitFor();
    assert.equal(await page.getByRole('button', { name: /Save PNG/ }).isEnabled(), true);
    assert.equal(retries, 2);
  } finally {
    await page.unroute(endpoint);
    await page.setViewportSize(priorSize);
  }
}
