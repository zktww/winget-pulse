export type Locale = 'zh' | 'en';

export const copy = {
  zh: {
    brandSub: '实时同步',
    tabRadar: '队列雷达',
    tabPackages: '软件库检索',
    tabEstimator: '查我的 PR',
    packBtn: '装机清单',
    syncBtn: '刷新队列',
    syncing: '同步中...',
    heroTitle: '全量已发布软件检索 · 实时 PR 审核队列透视',
    heroSub: '打通微软官方 source2.msix 索引库与 microsoft/winget-pkgs 实时审核流',
    indexedCount: '已收录包',
    openPrCount: '活跃队列 PR',
    omniboxPlaceholder: '搜索软件名 / Package ID (如 Obsidian, 7zip) 或 PR 编号 (#494682) / 作者 (@pl4nty)...',
    clear: '清空',
    closeSearch: '收起搜索',
    tryScenarios: '快速体验真实数据:',
    kpiModTitle: '等待人工审核 (绿灯队列)',
    kpiMergedTitle: '近 24 小时审核通过',
    kpiUpdateP50Title: '版本更新中位耗时 (P50)',
    kpiNewPkgP50Title: '新包首次收录耗时 (P50)',
    fastLane: '快车道',
    slowLane: '人工严审',
    updateCountLabel: '老包更新',
    newPkgCountLabel: '新包首次',
    opened24hLabel: '同期新提',
    closed24hLabel: '未合并关闭',
    hourlyRateLabel: '每小时消化',
    dailyNewPkgLabel: '24h 通过新包',
    funnelTitle: 'winget-pkgs 实时闯关漏斗 (点击阶段过滤下方列表)',
    funnelSub: '基于官方 GitHub Labels 自动拆解全量在途 PR 当前所处卡点',
    resetFilter: '重置筛选',
    stageValidating: '1. Azure 自动验证中',
    stageValidatingDesc: '正在沙箱校验安装器哈希、SmartScreen 信誉与静默安装参数',
    stageModerator: '2. 等待 Moderator 审核',
    stageModeratorDesc: '已获 Validation-Completed 绿灯，按先进先出 (FIFO) 等待人工复核',
    stagePublishing: '3. 已批待发 & CDN 刷新',
    stagePublishingDesc: '已获 Moderator-Approved 或刚合并等待刷入 source2.msix',
    stageBlocked: '4. 异常拦截 / 待作者修复',
    stageBlockedDesc: 'SHA256 不匹配、404、CLA 未签或策略拦截，暂停计入审核队列',
    chartTitle: '近 7 日审核吞吐 vs 新增提交',
    chartSub: '绿柱高于蓝柱代表当日队列正在净消化',
    legendMerged: '已合并',
    legendOpened: '新提交',
    weatherLabel: '当前队列气象评级:',
    weatherClear: '🟢 畅通 · 审核吞吐健康',
    weatherBusy: '🟡 繁忙 · 排队量中等',
    weatherCongested: '🟠 拥堵 · 人工复核积压',
    tableTitle: '实时在途 PR 队列明细',
    tableSub: '点击任意行查看「线上已发布版本 + 在途 PR 流水线 + 清单详情」融合视图',
    pillAll: '全部在途',
    pillMod: '绿灯待审',
    pillNewPkg: '新包慢车道',
    pillPub: '已批 / 等CDN',
    pillBlocked: '异常阻塞',
    colRank: '同轨位次',
    colPkg: '软件与版本变更',
    colPr: 'PR & 提交者',
    colLabels: '当前状态标签',
    colEta: '已提交 / 预计剩余',
    colAction: '操作',
    diagnoseBtn: '算号诊断',
    catAll: '全部软件',
    catDev: '开发与终端',
    catProd: '效率与笔记',
    catUtil: '系统与网络',
    catMedia: '设计影音',
    catInflight: '⚡ 有在途新版',
    catUnlisted: '🌱 待收录新包',
    loadMore: '加载更多软件',
    addPack: '装机单',
    inPack: '已在清单',
    unlistedBadge: '尚未收录',
    noInflightBadge: '线上已最新',
    estTitle: 'PR 排队算号器 & 卡点自救诊断',
    estSub: '输入任意 PR 编号（如 #494682），根据所在快慢车道、FIFO 顺序与实时合并速率推算预计上线时间。',
    estPlaceholder: '输入 PR 编号，如 494682...',
    estCheckBtn: '立即诊断',
    packBarTitle: '已选批量装机软件清单',
    packGenerateBtn: '生成 .winget / .ps1 装机脚本 →',
    detailPublishedHeader: '线上正式版数据 (源自微软 CDN source2.msix & 官方 YAML)',
    detailInflightHeader: 'GitHub PR 队列与 CDN 同步状态',
    copiedToast: '已复制到剪贴板'
  },
  en: {
    brandSub: 'Live Sync',
    tabRadar: 'Queue Radar',
    tabPackages: 'Explore Packages',
    tabEstimator: 'My PR Check',
    packBtn: 'Install Pack',
    syncBtn: 'Sync Live',
    syncing: 'Syncing...',
    heroTitle: 'Full WinGet Catalog Search · Live PR Queue Telemetry',
    heroSub: 'Bridging Microsoft CDN source2.msix index with microsoft/winget-pkgs live moderation pipeline',
    indexedCount: 'Indexed Apps',
    openPrCount: 'Active PRs',
    omniboxPlaceholder: 'Search package name / ID (e.g. Obsidian, 7zip), PR (#494682), or author (@pl4nty)...',
    clear: 'Clear',
    closeSearch: 'Close',
    tryScenarios: 'Quick Live Jump:',
    kpiModTitle: 'Awaiting Moderator (Green)',
    kpiMergedTitle: 'Merged (Last 24h)',
    kpiUpdateP50Title: 'Version Update Wait (P50)',
    kpiNewPkgP50Title: 'New Package Wait (P50)',
    fastLane: 'Fast Lane',
    slowLane: 'Manual Audit',
    updateCountLabel: 'Updates',
    newPkgCountLabel: 'New Pkgs',
    opened24hLabel: 'Opened 24h',
    closed24hLabel: 'Closed Unmerged',
    hourlyRateLabel: 'Hourly Rate',
    dailyNewPkgLabel: '24h New Pkgs',
    funnelTitle: 'Live PR Validation & Moderation Funnel (Click to Filter)',
    funnelSub: 'Automatically classified from live microsoft/winget-pkgs status labels',
    resetFilter: 'Reset Filter',
    stageValidating: '1. Azure Pipeline Running',
    stageValidatingDesc: 'Sandbox installer SHA256 verification, SmartScreen reputation & silent install test',
    stageModerator: '2. Moderator Review Queue',
    stageModeratorDesc: 'Passed Validation-Completed green checks; queued oldest-first (FIFO)',
    stagePublishing: '3. Approved & CDN Sync',
    stagePublishingDesc: 'Moderator-Approved or recently merged awaiting source2.msix rebuild',
    stageBlocked: '4. Blocked / Author Action',
    stageBlockedDesc: 'Hash mismatch, 404 URL, missing CLA, or policy check holding back review',
    chartTitle: '7-Day Merge Throughput vs. Submissions',
    chartSub: 'Green taller than blue indicates net backlog reduction',
    legendMerged: 'Merged',
    legendOpened: 'Opened',
    weatherLabel: 'Queue Weather:',
    weatherClear: '🟢 Smooth · Healthy Throughput',
    weatherBusy: '🟡 Active · Moderate Queue',
    weatherCongested: '🟠 Heavy Backlog · Slower Reviews',
    tableTitle: 'Live In-Flight PR Queue',
    tableSub: 'Click any row to open the unified Published Package + Live PR Pipeline inspector',
    pillAll: 'All Active',
    pillMod: 'Green Queue',
    pillNewPkg: 'New-Package',
    pillPub: 'Approved / CDN',
    pillBlocked: 'Blocked',
    colRank: 'Lane Rank',
    colPkg: 'Package & Version Diff',
    colPr: 'PR & Author',
    colLabels: 'Live Labels',
    colEta: 'Age / Est. Remaining',
    colAction: 'Action',
    diagnoseBtn: 'Diagnose',
    catAll: 'All Packages',
    catDev: 'Dev & Terminal',
    catProd: 'Productivity',
    catUtil: 'System & Network',
    catMedia: 'Media & Design',
    catInflight: '⚡ In-Flight Updates',
    catUnlisted: '🌱 Unlisted New PRs',
    loadMore: 'Load More Packages',
    addPack: 'Pack',
    inPack: 'Selected',
    unlistedBadge: 'Unlisted',
    noInflightBadge: 'Up to Date',
    estTitle: 'PR Queue Position & Bottleneck Estimator',
    estSub: 'Enter any PR number to check its exact lane rank, merge velocity, and actionable fix commands.',
    estPlaceholder: 'Enter PR number, e.g. 494682...',
    estCheckBtn: 'Diagnose PR',
    packBarTitle: 'Selected Install Pack',
    packGenerateBtn: 'Export .winget / .ps1 Script →',
    detailPublishedHeader: 'Published Catalog Info (CDN source2.msix + Live YAML)',
    detailInflightHeader: 'Live GitHub PR Pipeline & CDN Status',
    copiedToast: 'Copied to clipboard'
  }
} as const;

export function formatDuration(minutes: number | null | undefined, locale: Locale): string {
  if (minutes === null || minutes === undefined) {
    return locale === 'zh' ? '等待修复' : 'Paused';
  }
  if (minutes <= 0) {
    return locale === 'zh' ? '已就绪' : 'Ready';
  }
  if (minutes < 60) {
    return locale === 'zh' ? `约 ${minutes} 分钟` : `~${minutes}m`;
  }
  const hours = minutes / 60;
  if (hours < 36) {
    const rounded = hours < 10 ? hours.toFixed(1) : Math.round(hours).toString();
    return locale === 'zh' ? `约 ${rounded} 小时` : `~${rounded}h`;
  }
  const days = (hours / 24).toFixed(1);
  return locale === 'zh' ? `约 ${days} 天` : `~${days}d`;
}

export function formatRelativeAgo(iso: string | null | undefined, locale: Locale): string {
  if (!iso) return '—';
  const diffMs = Math.max(0, Date.now() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return locale === 'zh' ? '刚刚' : 'just now';
  if (mins < 60) return locale === 'zh' ? `${mins} 分钟前` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return locale === 'zh' ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return locale === 'zh' ? `${days} 天前` : `${days}d ago`;
}
