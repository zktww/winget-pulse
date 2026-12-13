# 验证与发布

在项目目录使用 `.nvmrc` 指定的版本和 pnpm 9.15.9。先执行 `pnpm install --frozen-lockfile`。

| 检查 | 方法 |
| --- | --- |
| 不依赖远程 API 的构建和回归 | `pnpm test:fixture` 使用 `tmp/test-data`，不会覆盖生产索引。测试模拟正常、部分缺失、超时、限流、上游失败和真实 404 |
| 浏览器 | 先运行上一步。已安装 Chrome 时运行 `PULSE_USE_CHROME=1 pnpm test:browser`。也可以运行 `pnpm exec playwright install --only-shell chromium` 和 `pnpm test:browser`。两种方式都使用独立浏览器配置和本地响应 |
| 真实目录 | `pnpm build` 下载微软索引，然后运行 `pnpm test` 和 `pnpm check:catalog`。显式过滤的系统组件单列计数 |
| Windows | `pwsh -File tests/pack-windows.ps1` 使用替身记录参数。真实安装与升级需另外在可回滚的 Windows 环境验收 |
| 部署预览 | 检查中文和英文页面、`/api/v2/overview`、`/pr/482214`、`/badge/pr/476977.svg`、`/sitemap.xml`、`/sitemap.txt` 和各 XML 分片。使用相同目录版本比对集合 |

## 版本、跟踪与迁移验收

- 搜索 `python 3.12`、`node lts`、`firefox` 和 `微信`，检查中英文首选结果、翻页去重、键盘选择和连续加入装机单。切换语言后使用完整 ID 应仍命中同一个包。
- 检查 `/p/Git.Git?target=2.56.1&pr=476977`。目标与目录值分开显示。只有明确匹配包 ID 的 PR 才能作为依据。目标仅来自链接时不直接生成该版本的安装命令。切到历史清单后，下载信息不得借用新版清单。
- 首页「最近合并」继续使用兼容字段 `justPublished`。每项的 `publishedVersion` 和 `publication` 由同一份目录补齐。只把 `published` 解释为该目标版与当前目录版一致。`catalogUpdatedAt` 取目录源文件的 Last-Modified，而非 PR 合并时间或访问时间。
- 在 `/?view=following` 检查第 13 个关注、旧记录升级、过期响应、分批重试、PR 改版与已读状态。PR 单批最多 12 个，包单批最多 100 个。已保存数据不因部分查询失败而被删除。
- 在 `/pack` 输入带版本的旧机 JSON，检查预览、合并、下载、重载与新机核对。旧机换机方案存在本浏览器，新机对比文件仅存于本页内存。只在真实 Windows 测试机上验证具体版本的可安装性，导出文件能回读不代表安装成功。

## 使用情况指标

第一方 `/api/event` 仅接收白名单事件名称。首次跟踪记 `watch_first`。同一浏览器在七天内跨自然日回访记一次 `watch_return_7d`。从变化卡复制本机核对命令或打开需要处理的 PR 记 `watch_change_action`，满足跨日和七天条件时另记一次 `watch_action_7d`。`watch_change_seen` 是面板进入视口的次数。以上均为行为信号。每日汇总不能直接给出精确的分群留存率。清理站点存储、设备切换和禁用统计都会影响计数。

## 预测评估

`GET /api/prs/{num}` 仅对处于人工审核阶段的新包附加 `newPackageEta`。旧的 `estimatedWaitMinutes`、`etaMinMinutes`、`etaMaxMinutes` 在此阶段继续为 `null`。已合并、已关闭、受阻或其他阶段沿用各自的进度信息。

- **历史参考**采用最近 7 天内新包从提交到合并的耗时中位数，减去此单已等待的时间。取 GitHub 新包合并搜索的前 100 条和最近关闭记录中已合并的新包，按 PR 编号去重，排除时间不明的记录。少于 5 个样本、快照过期或已等到中位耗时，均不显示剩余日期。中文日期使用北京时间，英文使用 UTC。这个值未考虑所有仍在等待的 PR，不是微软承诺，且不包括随后的目录同步时间。
- **每日排名**使用 `.github/workflows/eta-daily.yml`。主仓库 main 分支每天 02:23 UTC（北京时间 10:23）执行，支持手动运行。工作流只读遍历上游公开的首次收录请求，按提交时间排序，排除草稿、未完成验证、已经批准和阻塞项。分页总数不符时从头重试一次，再失败则沿用上一份成功记录。每个 UTC 日保留一次记录，不补造历史。图表以当天有效的实时精确排名补充或更新当天的点。
- **数据存取**由工作流使用内置令牌，权限为 `contents: read` 和 `actions: read`。每次从上次成功运行恢复 `pulse-eta-state-v1`，仅保存公开 PR 编号、观测时间、预测和结局。`pulse-eta-v1` 的 `history.json` 只含最近 30 天队列和聚合误差。API 优先使用 `ETA_HISTORY_TOKEN`，也可复用有本仓库 Actions 读取权限的 `GITHUB_TOKEN`。下载令牌不传给存储域名。归档未生成、无权限或最后一次采集超过 72 小时时，仍可提供历史参考。首次查询可返回 `etaPending`，客户端以 `?eta=refresh` 补查一次。
- **排名修正**需要精确名次，近 14 天内至少 7 个有效观测，跨越至少 5.5 天，最大缺口不超过 2.5 天。以名次净前进量除以实际间隔天数计算速度。原地不动、倒退或外推超过 180 天时只展示历史参考。候选模型取历史剩余时间与当前名次除以前进速度的平均值。
- **回测门槛**按近 90 天每个 PR 首次符合要求时的预测计算。先记录当时的两种预测，后续核实 GitHub 合并时间。离队不代表合并。只评估至少 14 天前开始观测的队列，未合并的记录参与完成比例，合并记录才参与绝对误差中位数。至少 30 个已合并 PR、完成比例至少 70%、混合预测比历史参考误差降低至少 10% 时才启用排名修正并标注中等可信度。至少 100 个合并、完成比例达到 85% 且混合误差中位数不超过 3 天时标为高。条件不再满足则退回低可信度的历史参考。上述门槛是工程选择，可信度不代表概率。
- **验收**使用 `pnpm test:fixture` 和 `pnpm test:browser` 检查样本门槛、过期、已超中位数、异步补查、图表日期和键盘交互。工作流第一次成功后核对 `/api/prs/482214` 或其他在审新包的 `rankHistory`。第二个观测日才能计算变化，首次完整的排名回测最早在第 21 个观测日开始，达标时间取决于实际合并情况。运行中断超过续算产物保留期后需重建基线。

`pnpm eta:daily` 会在本地用公开 GitHub API 生成 `tmp/eta-daily`，需要 `GITHUB_TOKEN`，不会上传文件。旧的 `pnpm eta:sample 482214` 和 `pnpm eta:report tmp/eta-observations.jsonl` 仅用于离线研究旧模型，与线上回测分开。

## 上线观察与回退

同类设备与语言比较首周的搜索延迟、零结果率、选择率、命令复制与导出次数。复制不是安装成功的证明。检查 `pulse.pr_sync`、`pulse.github.failure`、`pulse.catalog_sync` 的上游错误与采集间隔。保留原始搜索词和清单内容在客户端的隐私过滤。

异常时回退前端或 API 的对应构建。保留 `wp-pack:v2`、`wp-pack:v2:undo` 与 `wp-pack-library:v1`。不要清空浏览器存储。旧前端会直接覆盖链接接收者的清单，避免重新开放该路径。

## 发现、订阅与统计

- 打开 `/packages?page=2`、`/packages?category=dev&page=2&lang=en`，比对禁用 JavaScript 后的软件链接、规范网址和加载完成的结果。每页 24 个，越界返回 404。分页和分类可索引，任意查询组合设为 `noindex`。站点地图不使用整份快照日期代替每个包的修改日期。`robots.txt` 同时提供 XML 索引和独立文本地图，后者直接列出目录与指南链接。
- `/guides` 使用已审核的双语内容，软件版本从本次目录读取。若包暂时缺失，页面提供查询命令。真实目录测试会标出需要复审的 ID。
- `/updates` 按本地合并日期分组。`/api/updates` 从已有 GitHub 样本筛选近 7 天最多 200 条合并及 6 个在审版本。`/updates.rss` 和 `/updates.atom` 只返回其中精确匹配的软件包和版本，最多 60 条。按软件 ID 和版本去重，条目日期是合并时间。该样本不覆盖全部 WinGet 发布。没有可用快照时返回 503。
- `/api/packages/Git.Git/upstream` 只访问 `src/shared/upstream.ts` 中核实过安装清单的公开仓库。8 个映射均可独立核查来源。GitHub 查询超时 2 秒，正常缓存 15 分钟，失败后退避 1 分钟，最多沿用 24 小时历史结果并标注过期。未映射返回 404，无可用数据返回 503。版本无法可靠比较时显示待确认。
- 正式域名使用单次手动 `page_view`。在 GA4 数据流的增强型衡量中关闭历史记录事件触发的页面更改。验证同一次路由更新不会重复计数，`/?view=following` 记为虚拟路径 `/following`。本机退出开关在页脚，预览域名和自动浏览器不加载统计。外部嵌入只产生 `pulse.badge.external_embed` 聚合指标，不需要 Measurement Protocol 密钥。代理和缓存会影响请求量。
- 仅接受软件与 PR 分享链接上的 `ref=readme`、`ref=release`。在 GA4 以 `share_source` 对照到站、版本切换、命令复制和跟踪行为。该标签代表链接来源，无法证明实际引荐域名。首次带标签访问后的另一天且在七天内再次浏览，按本地存储窗口最多记录一次 `share_return_7d`。换机事件为 `migration_preview`、`migration_save`、`migration_export`、`migration_compare`，不携带文件名和清单内容。

## 生产巡检和增量提交

- 主仓库的 `production.yml` 每小时第 17 分钟 运行，另支持手动运行。检查健康、目录相对微软源的延迟、PR 样本时间、搜索命中、SSR 软件详情、徽章、地图索引与轮换分片。目录差值超过 60 分钟或 PR 快照超过 20 分钟时失败。`partial` 和未超过阈值的 `stale` 保留为状态提示。过期时概览和订阅至多等待进行中的刷新 900 毫秒，仍未取得新数据时返回原快照。网页在 12 秒后为相同的过期时间戳追加一次重试。巡检仅对失败项在 60 秒后复查，仍失败才标记工作流失败。
- `indexnow.yml` 每日 03:27 UTC 或手动在主仓库 main 运行。先读取已上线的 `/api/indexnow/manifest`。用 Actions 缓存恢复 `tmp/indexnow-baseline.json`，对比包 ID、目录版本、指南内容和预设内容。动态入口仅跟踪路径增删。清单缺失、不完整或时间回退会阻止提交。
- `pnpm seo:indexnow` 默认只读。显式 `pnpm seo:indexnow --submit` 才会建立或更新本地基线。首次或缓存失效只建立基线。之后先核对公开验证文件，再将变化网址按每批最多 10,000 条提交到一个 IndexNow 端点。所有批次返回 HTTP 200 或 202 后才保存新基线。202 表示等待验证，实际抓取和收录以搜索引擎报告为准。
