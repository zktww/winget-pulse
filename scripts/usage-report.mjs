import { readFile } from 'node:fs/promises';
import { normalizeUiEvent } from '../src/shared/events.ts';

const format = '用法  pnpm usage:report [1-30] 或 pnpm usage:report --file <聚合 JSON 文件>';
const sources = { global: '全局', catalog: '软件库', queue: '队列', legacy: '未区分入口' };
const placements = { home_search: '首页搜索区', home: '首页推荐', pr: '审核页', package: '软件页' };
const destinations = { guide: '指南', updates: '更新', package: '软件', pack: '装机单', search: '搜索' };

export async function usageReport(args, { env = process.env, request = fetch, read = readFile } = {}) {
  if (args[0] === '--file' && args.length === 2) {
    let data;
    try { data = JSON.parse(await read(args[1], 'utf8')); }
    catch { throw new Error('无法读取聚合 JSON 文件。'); }
    return formatUsage(data);
  }
  const days = args[0] ?? '7';
  if (args.length > 1 || !/^(?:[1-9]|[12]\d|30)$/.test(days)) throw new Error(format);
  const key = env.PULSE_USAGE_KEY?.trim() || env.SYNC_ADMIN_KEY?.trim();
  if (!key) throw new Error('请设置 PULSE_USAGE_KEY 或 SYNC_ADMIN_KEY。');
  let response;
  try {
    response = await request('https://winget.zktww.cn/api/admin/usage?days=' + days, {
      headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(15000)
    });
  } catch { throw new Error('无法连接生产统计接口。'); }
  if (!response.ok) throw new Error('读取聚合统计失败，HTTP ' + response.status);
  return formatUsage(await response.json().catch(() => null));
}

export function formatUsage(data) {
  const invalid = () => { throw new Error('聚合统计的格式或计数无效。'); };
  if (!['instance', 'shared'].includes(data?.scope) || data.timezone !== 'Asia/Shanghai' ||
      !Array.isArray(data.days)) invalid();
  const dates = new Set();
  const events = new Map();
  const badges = new Map();
  function add(map, name, count) {
    const total = (map.get(name) ?? 0) + count;
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(total)) invalid();
    if (count) map.set(name, total);
  }
  for (const day of data.days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day?.date) || dates.has(day.date) ||
        !Array.isArray(day.ui) || !Array.isArray(day.badges)) invalid();
    dates.add(day.date);
    for (const row of day.ui) {
      const event = normalizeUiEvent(row);
      if (!event) invalid();
      const group = event.source ?? event.placement ?? event.action ?? 'legacy';
      add(events, event.event, row.count);
      add(events, event.event + '/' + group, row.count);
      if (event.detail_entry) add(events, 'detail/' + event.detail_entry + '/' + event.event, row.count);
      if (event.destination) add(events, group + '/' + event.destination, row.count);
    }
    for (const row of day.badges) {
      if (!['pr', 'pkg', 'compare'].includes(row?.kind) || typeof row.source !== 'string' ||
          !/^[a-z.-]{1,32}$/.test(row.source) || typeof row.target !== 'string' ||
          !row.target || row.target.length > 128 || /[\p{C}\s/?]/u.test(row.target)) invalid();
      const target = row.kind === 'pr' && /^\d+$/.test(row.target) ? '#' + row.target : row.target;
      add(badges, [row.source, row.kind, target].join(' · '), row.count);
    }
  }
  const count = name => events.get(name) ?? 0;
  const range = [...dates].sort();
  const from = Date.parse(data.since);
  if (!Number.isFinite(from)) invalid();
  const started = new Date(from).toLocaleString('zh-CN', { timeZone: data.timezone, hour12: false });
  const out = ['WinGet Pulse 使用统计 · 北京时间' + (range.length ? ' · ' + range[0] : '') +
    (range.length > 1 ? ' 至 ' + range.at(-1) : ''),
    data.scope === 'instance' ? `仅当前实例，${started} 启动。进程重启会清零，全站数据不完整。` : '跨实例汇总',
    '仅统计动作次数，无法据此计算独立访客或用户转化率。'];
  if (!events.size) out.push('暂无网页动作记录。');
  if ([...events.keys()].some(key => key.startsWith('detail/'))) {
    out.push('每次直达详情只标记首次成功复制命令或新增跟踪。标记已计入下方动作总数。');
  }
  const detailActions = key => {
    const at = action => count('detail/' + key + '/' + action);
    const installs = at('copy_install_cmd'), queries = at('copy_query_cmd');
    const pr = at('watch_target'), pkg = at('watch_package');
    if (!installs && !queries && !pr && !pkg) return [];
    return [`  直达详情后的首个动作 · 复制安装命令 ${installs} · 复制查询命令 ${queries} · 跟踪 PR ${pr} · 跟踪软件 ${pkg}`];
  };
  for (const [key, label] of Object.entries(placements)) {
    const views = count('discovery_view/' + key), clicks = count('discovery_click/' + key);
    const targets = Object.entries(destinations).filter(([id]) => count(key + '/' + id))
      .map(([id, title]) => title + ' ' + count(key + '/' + id));
    const actions = detailActions(key);
    if (views || clicks || actions.length) out.push(`${label} · 曝光 ${views} · 点击 ${clicks}`,
      ...targets.map(t => '  ' + t), ...actions);
  }
  for (const [key, label] of Object.entries(sources)) {
    const hits = count('search_query/' + key), misses = count('search_zero_result/' + key);
    const clicks = count('select_search_result/' + key);
    const actions = detailActions(key);
    if (hits || misses || clicks || actions.length) out.push(
      `${label}搜索 · 有结果 ${hits} · 零结果 ${misses} · 结果点击 ${clicks}`, ...actions);
  }
  if (events.size) out.push(
    `PR 直达 ${count('queue_pr_jump')} · 安装命令复制 ${count('copy_install_cmd')} · 查询命令复制（含待收录） ${count('copy_query_cmd')}`,
    `新增关注 · PR ${count('watch_target')} · 软件 ${count('watch_package')} · 其中首次标记 ${count('watch_first')}`,
    `更换目标 ${count('watch_retarget')} · 取消 PR 关注 ${count('unwatch_target')} · 取消软件关注 ${count('unwatch_package')}`,
    `关注后 7 天内跨日复访 ${count('watch_return_7d')} · 7 天内跨日操作 ${count('watch_action_7d')} · 分享回访 ${count('share_return_7d')}`,
    `载入预设 ${count('load_preset_pack')} · 复制装机命令 ${count('copy_pack_oneliner')}`,
    `装机单文件 · 下载 ${count('export_pack_file/download')} · 复制内容 ${count('export_pack_file/copy')} · 未区分 ${count('export_pack_file/legacy')}`
  );
  out.push('外部徽章请求 · 来源 · 类型 · 目标 · 次数');
  if (!badges.size) out.push('暂无外部徽章记录。');
  for (const [key, n] of [...badges].sort((a, b) => b[1] - a[1])) out.push(`  ${key} · ${n}`);
  return out.join('\n');
}

if (import.meta.main) {
  usageReport(process.argv.slice(2)).then(console.log).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
