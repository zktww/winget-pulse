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

`POST /api/event` 在同源页面上接收动作名称和有限的枚举值。浏览器不上传搜索原文、剪贴板内容、装机单、文件名或访客标识。关闭页面统计后不发出网页动作。发送失败时，只有 `sendBeacon` 明确未入队或抛出异常才尝试一次 `fetch`。接口的 204 表示请求已处理，不保证每个动作都被记录。

| 使用场景 | 统计方式 |
| --- | --- |
| 首页快捷入口、软件组合、在审 PR 和待收录软件 | 页面可见且区域进入视口至少 25% 时记一次 `discovery_view`，点击时按区域和去向记 `discovery_click`。流量小或同一次浏览多次点击时不推算用户点击率。 |
| 全局搜索、软件库和队列 | 主动输入至少 2 个字符后，每次查询记录有结果、确认无结果和首次选择。同一查询的重试、翻页、切换语言或打开分享链接不增加搜索数。按 PR 号直达单列。 |
| 待收录与已收录软件 | 比较查询命令复制、安装命令复制和版本切换。不要把未收录软件算作可安装的对象。 |
| 关注与复访 | 首次关注会同时记录 `watch_first` 和对应的新增关注，不能相加。更换目标、取消关注单列。七天内跨日回访或操作在本机去重。清理存储和更换设备会影响结果。 |
| 装机单 | 区分载入预设、复制单行命令、复制配置和下载文件。旧版未标记操作的导出单列。 |
| 外部徽章 | 仅按来源类别、徽章类型、已核实的公开 PR 号或软件标识归类，未匹配项归为 `other`。不发送到 GA4。代理和 CDN 会影响源站请求数，无法据此统计独立用户或挂载仓库。 |

### 区分内部访问与转化

- 在新标签页打开 [内部访问入口](https://winget.zktww.cn/#internal)。首次渲染就跳过 GA4、Vercel Analytics 与站内动作上报。网页会清理地址栏片段，并在本标签页保留设置。页脚可退出，原有本机长期关闭偏好不变。已经发出的请求不会被撤回。
- 从站内搜索或推荐直接打开软件或 PR 详情时，首次成功复制安装或查询命令、首次新增跟踪这几类动作中，只有最早的一次带有入口枚举 `detail_entry`。离开该详情后清除归因。它已计入原动作总数，不能重复相加或据此推算独立用户转化率。
- 声明为 Reflectionbot 的请求受 robots.txt 和服务端动态路由限制，事件接口返回 204，其他动态请求返回不可缓存的 403。正常搜索仍可抓取。静态资源和已有 CDN 缓存可能不经过服务端，UA 也可被更改。对比上线前后相同时段的函数调用、缓存命中及实际访问，无需将爬虫请求归为网页用户。
- 软件库按数据库快照复用最多 64 个公开目录页的原始行，额外筛选与搜索不进入该缓存。PR 数据按请求重新关联。`/api/packages` 对未知分类或模式、非法页大小和偏移返回 400。跟踪页首屏不含本地记录，禁止缓存和索引。

### 读取汇总

使用独立的 `PULSE_USAGE_KEY` 作为只读密钥。若未配置，则尝试已有的 `SYNC_ADMIN_KEY`。两个密钥都没有时不开放查询。凭证只通过 `Authorization: Bearer` 传递，不放在链接或前端变量里。

- `pnpm usage:report 7` 读取正式站最近七个北京时间自然日，包含今天。可查 1 至 30 天。`pnpm usage:report --file report.json` 支持本地读取接口导出的 JSON。
- `GET /api/admin/usage?days=7` 返回每日的 `ui` 和 `badges` 聚合计数。默认 `scope=instance` 只覆盖当前进程启动以来的动作，重启会清空。不要拿多个实例的局部数据估算全站。单日计数项达到 512 时，新徽章目标归入 `other`。
- 需要跨实例统计时，仅在生产服务端配置 `PULSE_USAGE_REST_URL` 与 `PULSE_USAGE_REST_TOKEN`，连接独立的 HTTPS Redis REST 服务。服务需支持 [事务端点](https://upstash.com/docs/redis/features/restapi)及 `HINCRBY`、`EXPIRE`、`HGETALL`。每个自然日一组计数，最后一次写入后 30 天自动过期。启用后 `scope=shared`，没有历史回填。读取失败返回 503，写入失败仅记错误标记，不重试计数，不阻塞网页或徽章。
- 页面首次浏览优先于跨日回访和首屏动作。验证手动 `page_view` 没有重复后，按相同日期对照 GA4 的来源、`session_start` 与浏览事件。后台唤醒不补发浏览。独立计数没有用户标识，仅适合比较动作量和入口趋势。

## 预测评估

`GET /api/prs/{num}` 仅对处于人工审核阶段的新包附加 `newPackageEta`。旧的 `estimatedWaitMinutes`、`etaMinMinutes`、`etaMaxMinutes` 在此阶段继续为 `null`。已合并、已关闭、受阻或其他阶段沿用各自的进度信息。

- **合并样本**由每日任务按 UTC 整秒查询过去 30 天（左开右闭）所有匹配 `New-Package` 的已合并 PR。以 GitHub `mergedAt` 与 `createdAt` 计算总耗时，不使用关闭时间或更新时间。每页 100 条，超过搜索上限时按时间递归二分。逐页核对总数、时间和 PR 编号，重复、缺页、查询错误或数量变化都中止本次发布，继续使用上次成功归档。全量指采集时 GitHub 搜索可见的匹配记录。
- **历史区间**只保留总耗时严格大于当前已等时间的记录，逐条减去已等时间，然后对剩余天数线性插值取 P25、P50、P75。少于 5 个可比样本或 PR 状态过期时不报日期。`samples` 为可比数，`totalSamples` 为本次窗口内收集的总数，`medianDays` 为可比记录的总耗时中位数。`optimisticDays`、`remainingDays`、`conservativeDays` 与对应的 `optimisticAt`、`referenceAt`、`conservativeAt` 表示区间两端及中位时间。中文使用北京时间，英文使用 UTC。区间仅描述历史合并记录的中间 50%，实际覆盖率需回测。它不含目录同步，不反映仍未合并 PR 的最终耗时。
- **每日排名**使用 `.github/workflows/eta-daily.yml`。主仓库 main 分支每天 02:23、14:23 UTC（北京时间 10:23、22:23）计划执行，支持手动运行。第一轮失败时第二轮可恢复，同一 UTC 日成功后复用原数据和采样时间。工作流只读遍历上游公开的首次收录请求，按提交时间排序，排除草稿、未完成验证、已经批准和阻塞项。分页期间检测到总数变化会立即中止当前扫描并从头重试（最多 6 次完整扫描，绝不拼接两次分页），仍变化则沿用上一份成功记录。每个 UTC 日保留一次记录，不补造历史。图表以当天有效的实时精确排名补充或更新当天的点。
- **不可读取的离队记录**仅当 GitHub 的 `NOT_FOUND` 明确指向该批请求中的单条 PR 且对应返回值为 null 时，将其记为 `unavailable`。保留首次预测，排除出两个回测分母，后续在评分窗口内继续核实。重新入队或恢复可读时用真实状态更新。其他错误、未解释的 null、队列与合并样本缺页仍会中止发布。逐条对比上次成功归档，仅新增不可读的编号触发 Actions 警告，恢复后再次失联会重新提醒。持续不可读的记录仍保留总数和最多十个编号，恢复到零时也会记录。
- **数据存取**由工作流使用内置令牌，权限为 `contents: read` 和 `actions: read`。从上次成功运行恢复 `pulse-eta-state-v1`，其中状态格式升级到 `schema: 2`。首次迁移保留旧队列，丢弃口径不同的单点预测，同日可以重新采集一次。对外 `pulse-eta-v1` 的 `history.json` 保持 `schema: 1`，只包含最近 30 天队列、排序后的合并用时（整秒）和聚合指标。API 不返回原始数组。下载使用 `ETA_HISTORY_TOKEN` 或有本仓库 Actions 读取权限的 `GITHUB_TOKEN`，令牌不传给存储域名。
- **降级**在归档缺失、无权限、超过 72 小时或只有旧版排名时使用近 7 天合并抽样。取搜索前 100 条和近期记录中能确认已合并的新包，按 PR 去重。页面标明来源和数量，继续计算条件分位数，禁用排名修正。有效 30 天样本不足时不改用小样本。首次查询可返回 `etaPending`，此时保留实时排名并暂缓显示区间。客户端以 `?eta=refresh` 补查一次，超时或失败时明确标注已有备用样本来源或不可用原因。
- **排名修正**需要 30 天数据、至少 30 个可比样本和精确名次。近 14 天内至少 7 个有效排名，跨度至少 5.5 天，最大缺口不超过 2.5 天。以名次净前进量除以实际间隔天数计算速度。停滞、倒退或外推超过 180 天时只展示历史参考。候选模型取历史剩余中位数与当前名次除以前进速度的均值。通过回测后才据此平移区间，下限最早为当前时刻。
- **回测口径**在每日采集时冻结每个 PR 的首次有效区间。另在首次可修正时同时冻结历史与混合两种候选值，两个时点可以不同。离队后查询真实结局，若合并发生在采集完成之前，丢弃晚于或等于合并时刻的估算。两类记录各自统计 14 至 90 天前的预测，同一 PR 在每组最多计一次。`accuracy` 给出已合并、未合并、已关闭数，区间命中数 `hits` 和中位预测绝对误差的中位数 `medianErrorDays`。命中按未取整的区间且含端点计算，分母仅为已合并数。未合并和关闭记录单列，未完成的长等待可能使已观察误差偏低。无结局时命中率和误差暂缺。
- **可信度**按 `calibration` 中同一时刻的候选预测比较。至少 30 个已合并 PR、完成比例至少 70%、混合估算的绝对误差中位数至少降低 10% 时启用排名修正并标注中等可信度。至少 100 个可比样本、100 个配对合并、完成比例达到 85% 且混合误差中位数不超过 3 天时标为高。未通过修正门槛时使用低可信度历史参考。完成比例以整组 PR 为分母。门槛是工程选择，可信度不代表某个 PR 落入区间的概率。
- **验收**使用 `pnpm test:fixture` 和 `pnpm test:browser` 检查采集完整性、条件分位数、过期、异步补查、跨年日期、历史回测和图表交互。首次成功运行后核对 `/api/prs/482214?eta=refresh` 或其他在审新包的 `sampleWindowDays`、`samples`、`totalSamples` 和 `rankHistory`。最早在首次区间采集满 14 天且有合并结果后才展示命中率。从零开始，排名配对回测最早在第 21 个观测日开始，能否启用取决于真实合并结果。

`pnpm eta:daily` 会在本地用公开 GitHub API 生成 `tmp/eta-daily`，需要 `GITHUB_TOKEN`，不会上传文件。旧的 `pnpm eta:sample 482214` 和 `pnpm eta:report tmp/eta-observations.jsonl` 仅用于离线研究旧模型，与线上回测分开。

## 上线观察与回退

同类设备与语言比较首周的搜索延迟、零结果率、选择率、命令复制与导出次数。复制不是安装成功的证明。检查 `pulse.pr_sync`、`pulse.github.failure`、`pulse.catalog_sync` 的上游错误与采集间隔。保留原始搜索词和清单内容在客户端的隐私过滤。

异常时回退前端或 API 的对应构建。保留 `wp-pack:v2`、`wp-pack:v2:undo` 与 `wp-pack-library:v1`。不要清空浏览器存储。旧前端会直接覆盖链接接收者的清单，避免重新开放该路径。

## 发现、订阅与统计

- 打开 `/packages?page=2`、`/packages?category=dev&page=2&lang=en`，比对禁用 JavaScript 后的软件链接、规范网址和加载完成的结果。每页 24 个，越界返回 404。分页和分类可索引，任意查询组合设为 `noindex`。站点地图不使用整份快照日期代替每个包的修改日期。`robots.txt` 同时提供 XML 索引和独立文本地图，后者直接列出目录与指南链接。
- `/guides` 使用已审核的双语内容，软件版本从本次目录读取。若包暂时缺失，页面提供查询命令。真实目录测试会标出需要复审的 ID。
- `/updates` 按本地合并日期分组。`/api/updates` 从已有 GitHub 样本筛选近 7 天最多 200 条合并及 6 个在审版本。`/updates.rss` 和 `/updates.atom` 只返回其中精确匹配的软件包和版本，最多 60 条。按软件 ID 和版本去重，条目日期是合并时间。该样本不覆盖全部 WinGet 发布。没有可用快照时返回 503。
- `/api/packages/Git.Git/upstream` 只访问 `src/shared/upstream.ts` 中核实过安装清单的公开仓库。8 个映射均可独立核查来源。GitHub 查询超时 2 秒，正常缓存 15 分钟，失败后退避 1 分钟，最多沿用 24 小时历史结果并标注过期。未映射返回 404，无可用数据返回 503。版本无法可靠比较时显示待确认。
- 正式域名使用单次手动 `page_view`。在 GA4 数据流的增强型衡量中关闭历史记录事件触发的页面更改。验证同一次路由更新不会重复计数，`/?view=following` 记为虚拟路径 `/following`。本机退出开关在页脚，预览域名和自动浏览器不加载统计。外部嵌入保留 `pulse.badge.external_embed` 聚合指标，并单独归类到徽章统计，不需要 Measurement Protocol 密钥。代理和缓存会影响请求量。
- 仅接受软件与 PR 分享链接上的 `ref=readme`、`ref=release`。在 GA4 以 `share_source` 对照到站、版本切换、命令复制和跟踪行为。该标签代表链接来源，无法证明实际引荐域名。首次带标签访问后的另一天且在七天内再次浏览，按本地存储窗口最多记录一次 `share_return_7d`。换机事件为 `migration_preview`、`migration_save`、`migration_export`、`migration_compare`，不携带文件名和清单内容。

## 站点地图与抓取

- 构建时生成 `dist/sitemap.xml`、`dist/sitemaps/core.xml` 和 `dist/robots.txt`。索引仅列出核心页与全量软件 XML。核心地图包含 4 个主页面、近期更新、指南列表、31 篇指南、5 个类别和 9 个装机预设，不依赖队列快照。只有确知编辑日期的入口写入 `lastmod`。维护内容时同步更新 `src/server/sitemap.ts` 中对应日期，未知则省略。
- `/sitemaps/packages.xml` 从同一份目录一次生成软件链接，`/sitemap.txt` 包含同一集合及核心链接。旧 `packages-1.xml` 到 `packages-4.xml` 仍按软件 ID 的稳定哈希分组，避免新增条目导致后续所有编号偏移。软件 XML 和 TXT 均附带 `X-Pulse-Catalog`（软件路径序列的 SHA-256 前 16 位）、`X-Pulse-Packages` 与 ETag。该摘要只表示 URL 集合及顺序。接近 50,000 条时需要改用带快照版本的多文件索引。参见 [Google 地图限制](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap)。
- 生产巡检比对 8 个文件的全部链接、目录摘要、跨片重复和缺失。首次检测到多个目录版本会用同一新查询参数再读一次整组，仍不一致才报告混版。不要只检查 URL 总数。
- `robots.txt` 请求 GPTBot 停止训练抓取，继续允许 Googlebot、Bingbot、OAI-SearchBot 和 ChatGPT-User。按 [OpenAI 各爬虫的独立设置](https://developers.openai.com/api/docs/bots/)区分训练与搜索。观察生效后的 CDN 请求和函数用量。爬虫规则不能强制拦截不遵守规范的请求。
- `/following` 临时重定向到 `/?view=following`，跟踪记录仍在浏览器本地。Google 实时测试通过与索引报告更新是两个独立结果，核对报告时保留数据截止日期。

## 参数页面和边缘限速

- `scripts/build-shells.mjs` 使用当次构建的前端资源生成两种语言的 `/packages` 和 `/pack` 入口。文件内只含公共信息，使用 `noindex, follow`。浏览器仍按网址加载软件结果或清单，不在这两类页面后台轮询队列总览。页面加载后的搜索与清单 API 仍会消耗资源。
- [Vercel 条件重写](https://vercel.com/docs/project-configuration/vercel-json)匹配带 `q`、`publisher` 或 `command` 的目录查询。带分类、分页或模式的请求仍由服务器校验。装机单仅分流普通单个 `ids`，保留命名、多软件、升级模式、预设、重复 `id` 和常见分享预览客户端的动态渲染。Markdown 请求优先。未列出的预览客户端访问单软件链接时可能显示通用分享卡。
- 部署后检查 `pnpm check:production` 的 `staticRoutes`，核实中英文入口标志、脚本和索引限制。上线过渡期间若线上仍是 3.4.1，会显示跳过，不能计为新路由验证成功。另在 Vercel 中确认这些 HTML 请求没有调用函数。按相同时段比较函数调用、活跃 CPU 和回源流量，保留普通搜索、分享与软件页的访问测试。
- `node scripts/edge-rate-limit.mjs` 仅输出一条[项目防火墙规则](https://vercel.com/docs/vercel-firewall/firewall-api)的 JSON。按生产域名、GET、路径和参数名称筛选，每个 IP 每 60 秒 60 次，四种参数共用阈值。默认仅记录超限。它不统计唯一参数数目，不会限制普通分类、预设、软件详情或 API。使用前核对[项目现有限额与价格](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)，避免占用已有规则或误伤共享网络。
- 发布代码不会改动线上防火墙。需要启用时，先检查目标项目的既有规则和未发布变动。可通过 [Vercel CLI](https://vercel.com/docs/cli/firewall) 用 `vercel firewall rules add --project winget-pulse --data "$(node scripts/edge-rate-limit.mjs)"` 添加观察规则草稿。核对差异并单独发布。按日志评估搜索引擎、共享出口与正常用户，确认无误后才考虑用 `node scripts/edge-rate-limit.mjs deny` 输出的配置更新同一条规则。发生误拦时将超限动作改回 `log` 或停用该条规则。

## 生产巡检和增量提交

- `GET /api/health/eta` 按最后真实采样时间 `sampledAt` 判断新鲜度。满 36 小时标记 `warning`，Actions 输出预警。满 48 小时、归档缺失或样本为空返回 503，复查失败则巡检报错。预警与线上 72 小时降级阈值分开。异常时健康探针可提前复核，每个实例至少间隔 45 秒。
- `lastRun` 来自当前归档对应的成功 Actions 运行，含运行号、触发类型和启动时间。若采样早于该次启动且在同一 UTC 日，`collection` 为 `reused`。本次启动后采样为 `sampled`，缺少可信时间或发生跨日异常时为 `unknown`。同日复用不会重置样本年龄。`sampleDays` 是归档保留的真实观测日数，`missingUtcDates` 只列近 30 个 UTC 日内自最早观测起至昨天的缺口。首日之前和尚未结束的今天不算漏采。
- 排查时先核对最近一次成功的 `eta-daily.yml` 日志和两个产物。如果当天尚未采集，修复故障后在 main 手动运行该工作流。确认 `pulse-eta-state-v1` 和 `pulse-eta-v1` 都生成，并比较健康接口的 `sampledAt` 与工作流日志。已存在的正常归档按实例最多缓存 30 分钟。不要用当前排名回填失败日。

### 每小时巡检

目标是每个 UTC 自然小时至少完成一次全检，并让两次成功之间的间隔短于 60 分钟。两者需分别验收。[Vercel 可能迟到或跳过投递](https://vercel.com/docs/schedules/concepts)，[GitHub 也可能延迟或丢弃定时任务](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)。连续漏投、超时、额度耗尽或站点故障都可能造成缺口。

| 调度 | 行为 |
| --- | --- |
| Vercel `production-checks` | 每 15 分钟调用一次 `GET /api/health/jobs`。仅在最新回执成功且还有足够时间容忍下次漏投时跳过。每天 96 次调度，实际全检次数取决于完成时间和故障情况 |
| GitHub `production.yml` | 计划每小时第 17、47 分钟从外部独立全检，实际时间以 Actions 为准。手工触发不刷新自动调度状态 |
| GitHub `monitor-heartbeat.yml` | 计划每小时第 37 分钟读取心跳，按实际到达时间决定是否提前从外部补查 10 项。心跳读取失败也会补查，保留原失败状态 |

Vercel 以实际到达时刻所属的 15 分钟窗口起点计算。假设下次漏投、再下一次投递抖动 15 分钟、函数用时 5 分钟，从窗口起点到下次完成预留 50 分钟。只有预计完成时间早于最近一次成功后 60 分钟，且最新回执通过，才返回 `covered`。例如 12:00 通过后，12:15 这次仍全检，以防 12:30 漏投且 12:45 那次跨小时完成。12:09 通过后，12:15 这次可跳过。

两个平台共用检查代码，检查失败时只等一分钟重试失败项一次。单次请求最多 15 秒。Vercel 探测预算 240 秒，函数上限 300 秒。只向固定公开地址发请求，不转发调用者凭据、不跟随重定向。全检不会调用自身或心跳接口。使用 `pnpm check:production` 复查生产，附加 `--basic` 仅查健康、预测、目录、PR 快照和搜索，附加 `--retry` 启用失败重试。本地执行不会写入生产回执。

#### 部署与验收

1. 只在 Vercel Production 设置 `CRON_SECRET`。保留 `vercel.json` 的 `requestMethod: GET`，同一部署移除旧 `crons`。查看[迁移说明](https://vercel.com/docs/schedules/migrate-from-cron-jobs)和[团队限额](https://vercel.com/docs/schedules/limits)。Hobby 目前有 15 分钟调度窗口。31 天计划执行 2,976 次，手动运行和同团队其他计划共用每账期 5,000 次额度，函数和流量另计。
2. 部署后在 Schedules 确认 `production-checks` 已启用且旧任务移除。用 Run Schedule 验证鉴权。若时间余量足够，返回 `covered` 并保留原时间。只有验证通过的 GET 可以发起检查，缺少配置返回 503，带定时任务标识但密钥错误返回 401。执行 ID 和每个 15 分钟窗口分别去重。前一窗口仍有慢请求时，后一窗口可以独立执行。重复投递并未完成时返回 202，禁止用此状态推断检查成功。
3. 用 `GET /api/health/monitor` 或 `node scripts/check-monitor.mjs` 检查真实完成时间。成功回执需满足 `checked=10`、`statusCode=200`、无跳过、失败或中止。接口显示最近 48 条回执。手动 Run Schedule 与自动投递都能留下已验证的回执。区分来源请看 [Schedules 执行历史](https://vercel.com/docs/schedules/manage#check-execution-history)。普通 GET、HEAD、GitHub 巡检或外部补查不会生成 Vercel 回执。
4. 在两个完整的自然小时后，逐小时核对 Vercel 自动执行记录与 `coverage24h`。7 天后核对 `coverage7d` 的 `checkedHours` 和 `passedHours` 是否均为 168。仅统计已结束的小时，以完成时刻归属，跨小时补查不回填。完整执行但失败计入执行覆盖，超时或跳过不计。历史起点前计入 `unknownHours`，未满窗口时百分比保持 `null`。`missingHours` 列出已有历史期间没有完整执行的小时。
5. 看 `currentHour` 区分本小时尚未完成、已完成但失败和已通过。`nextPassDueAt` 是上一次成功后的 60 分钟截止时间。看 `maxSuccessGapSeconds24h` 判断已知成功间隔是否达到一小时。`usage24h` 累计最近 24 小时全检的次数、探测请求数、完整读取的解压后正文大小、重试项数和耗时（含等待）。不含调度、回执存储或查询 GitHub 工作流的额外开销，不代表计费流量或 CPU 时间。

#### 告警与恢复

- `needsRecovery` 在没有成功记录、最新一次失败、距上次成功满 40 分钟、或本小时已过 25 分钟但仍未成功时为真。GitHub 心跳任务按自身时钟复核并触发补查。上一小时缺失或失败仍会提示，更早的缺口保留在 24 小时摘要。
- 心跳满 45 分钟未通过全检、最近一次失败或预测预警时返回 `warning`。满 60 分钟、连续两次失败、缺少成功回执或未启用时返回 503。Vercel 在执行时输出 `pulse.monitor.*` 日志，恢复时记录 `recovered`。GitHub 独立任务显示告警与摘要。两平台都可能延迟，可让独立站点监控直接轮询 `/api/health/monitor`，无需传密钥。
- 公开 `/api/health/jobs` 分别呈现 `eta`、`production`（GitHub 主分支定时全检）、`lastCron` 和 `monitor`。GitHub 自动全检距上次成功运行的启动时间满 2 小时预警，满 12 小时或无法核实返回 503。每次回执保留 GitHub 状态，Vercel 只在首次发现异常、状态改变和恢复时记录对应调度日志。未配置密钥时仅汇总 GitHub 与预测状态，专用心跳显示 `disabled`。Vercel 执行结果单独按本次全检判断，GitHub 延迟不会阻止其运行。
- 默认使用 [Vercel Runtime Cache](https://vercel.com/docs/runtime-cache) 压缩保留最近 8 天、最多 800 条记录。区域缓存可被提前清理，跨实例去重尽力而为。通过 `storage` 识别读取来源，历史中断应对照平台记录。
- 统计服务只需支持日计数，巡检不会借用 `PULSE_USAGE_REST_*`。需要 Redis 共享历史与原子去重时，在生产服务端同时设置 `PULSE_MONITOR_REST_URL` 和 `PULSE_MONITOR_REST_TOKEN`，确保允许 `/multi-exec`、`SET NX EX`、`ZADD`、`ZREVRANGE`、`ZREMRANGEBYSCORE`、`ZREMRANGEBYRANK` 和 `EXPIRE`。缺一项配置或存储故障时记录警告并回退到区域缓存或本实例。
- 升级前查看 `GET /api/health/monitor`。若原先为 `redis`，请将兼容的原存储地址和凭据显式配置到巡检变量，以沿用原键和历史。若原先为 `runtime`，两个巡检变量可同时留空。两种存储之间不会自动迁移历史。
- 回滚时同一次部署恢复原来的 `crons` 并移除 `schedules`，确认只有一个入口在执行。旧版本无 `/api/health/monitor`，需要同时回滚独立心跳工作流。

### GitHub 全检和增量提交

- 主仓库的 `production.yml` 计划每小时第 17、47 分钟运行，实际间隔取决于调度。检查健康、目录相对微软源的延迟、PR 样本时间、搜索命中、SSR 软件详情、徽章、静态分流、Googlebot 抓取权限、站点地图和兼容分片。目录差值超过 60 分钟或 PR 快照超过 20 分钟时失败。`partial` 和未超过阈值的 `stale` 保留为状态提示。过期时概览和订阅至多等待进行中的刷新 900 毫秒，仍未取得新数据时返回原快照。使用队列总览的页面在 12 秒后为相同的过期时间戳追加一次重试。巡检仅对失败项在 60 秒后复查，仍失败才标记工作流失败。
- `indexnow.yml` 每日 03:27 UTC 或手动在主仓库 main 运行。先读取已上线的 `/api/indexnow/manifest`。用 Actions 缓存恢复 `tmp/indexnow-baseline.json`，对比包 ID、目录版本、指南内容和预设内容。动态入口仅跟踪路径增删。清单缺失、不完整或时间回退会阻止提交。
- `pnpm seo:indexnow` 默认只读。显式 `pnpm seo:indexnow --submit` 才会建立或更新本地基线。首次或缓存失效只建立基线。之后先核对公开验证文件，再将变化网址按每批最多 10,000 条提交到一个 IndexNow 端点。所有批次返回 HTTP 200 或 202 后才保存新基线。202 表示等待验证，实际抓取和收录以搜索引擎报告为准。
