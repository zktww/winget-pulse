import assert from 'node:assert/strict';
import { formatUsage, usageReport } from '../scripts/usage-report.mjs';
const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');

const data = { scope: 'instance', timezone: 'Asia/Shanghai', since: '2026-12-13T16:19:11.000Z', days: [] };
const day = { date: '2026-12-15', badges: [{ kind: 'pr', source: 'github-camo', target: '482214', count: 7 }],
  ui: [
    { event: 'discovery_view', placement: 'pr', count: 10 },
    { event: 'discovery_click', placement: 'pr', destination: 'pack', count: 3 },
    { event: 'search_query', source: 'global', count: 3, query: 'private-text' },
    { event: 'search_zero_result', source: 'global', count: 2 },
    { event: 'select_search_result', source: 'global', count: 1 },
    { event: 'search_query', source: 'queue', count: 8 },
    { event: 'export_pack_file', action: 'download', count: 1 },
    { event: 'export_pack_file', action: 'copy', count: 2 },
    ...['watch_target', 'watch_first', 'watch_return_7d', 'copy_query_cmd', 'export_pack_file']
      .map(event => ({ event, count: 1 }))
  ] };

test('offline mode groups days, keeps separate denominators and omits arbitrary text', async () => {
  const sample = { ...data, days: [day, { ...day, date: '2026-12-14' }] };
  const report = await usageReport(['--file', 'local.json'], {
    env: {}, request: assert.fail, read: async () => JSON.stringify(sample)
  });
  for (const item of ['2026-12-14 至 2026-12-15', '当前实例', '不完整', '曝光 20 · 点击 6', '装机单 6',
    '全局搜索 · 有结果 6 · 零结果 4 · 结果点击 2', '队列搜索 · 有结果 16', 'PR 2 · 软件 0 · 其中首次标记 2',
    '跨日复访 2', '安装命令复制 0 · 查询命令复制（含待收录） 2', '装机单文件 · 下载 2 · 复制内容 4 · 未区分 2', 'github-camo · pr · #482214 · 14']) {
    assert.ok(report.includes(item), item);
  }
  assert.doesNotMatch(report, /private-text|%/);
  assert.match(report, /00:19:11/);
});

test('shows the first observed detail action under its entry without adding to totals or inferring a conversion rate', () => {
  const sample = { ...day, ui: [
    ...day.ui,
    { event: 'watch_target', detail_entry: 'global', count: 1 },
    { event: 'copy_install_cmd', detail_entry: 'home', count: 2 },
    { event: 'copy_install_cmd', count: 3 }
  ] };
  const text = formatUsage({ ...data, days: [sample] });
  // A result can be selected before midnight and acted on after midnight.
  assert.match(text, /首页推荐 · 曝光 0 · 点击 0\n  直达详情后的首个动作 · 复制安装命令 2/);
  assert.match(text, /全局搜索 .*结果点击 1\n  直达详情后的首个动作 .*跟踪 PR 1/);
  assert.match(text, /安装命令复制 5/);
  assert.match(text, /新增关注 · PR 2/);
  assert.doesNotMatch(text, /%/);
});

test('uses only the fixed production URL, rejects redirects, prefers read-only credentials', async () => {
  for (const days of [undefined, '1', '30']) {
    const env = { SYNC_ADMIN_KEY: 'admin-test', PULSE_USAGE_KEY: days && 'read-test' };
    const request = async (url, init) => {
      assert.equal(url, 'https://winget.zktww.cn/api/admin/usage?days=' + (days ?? 7));
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, days ? 'Bearer read-test' : 'Bearer admin-test');
      return Response.json({ ...data, scope: 'shared' });
    };
    const output = await usageReport(days ? [days] : [], { env, request });
    assert.match(output, /跨实例汇总[\s\S]*暂无网页动作记录/);
    assert.doesNotMatch(output, /-test|%/);
  }
});

test('invalid days and missing keys never trigger requests, failures omit response bodies and credentials', async () => {
  for (const args of [[], ['0'], ['31'], ['1.5'], ['--file'], ['7', 'https://example.test']]) {
    await assert.rejects(usageReport(args, { env: {}, request: assert.fail }), /用法|请设置/);
  }
  const env = { PULSE_USAGE_KEY: 'secret' };
  await assert.rejects(usageReport([], { env, request: async () => new Response('secret', { status: 403 }) }),
    { message: '读取聚合统计失败，HTTP 403' });
  await assert.rejects(usageReport([], { env, request: async () => { throw Error('secret'); } }),
    { message: '无法连接生产统计接口。' });
  for (const days of [[day, day], [{ ...day, ui: [{ event: 'watch_target', count: -1 }] }]]) {
    assert.throws(() => formatUsage({ ...data, days }), /无效/);
  }
});
