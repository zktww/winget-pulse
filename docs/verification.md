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

新包预测仅用于离线研究。手动运行 `pnpm eta:sample 482214` 可查询指定 PR 并将当日观测写入 `tmp/eta-observations.jsonl`。对同一批 PR 定期重跑以补充最终结果。无排名、无有效基准或快照过期时不新增样本。没有启动任何定时任务。

`pnpm eta:report path/to/observations.jsonl` 读取本地每日样本，不自动采集、不上传。每行是一条预测，按 PR 编号和 UTC 日期去重。示例为虚构测试数据。

```json
{"pr":1,"lane":"newpkg","at":"2026-10-01T00:00:00Z","min":1440,"max":4320,"baseline":2160,"outcome":"merged","mergedAt":"2026-10-03T00:00:00Z"}
```

使用同一 UTC 时刻的排名，保留当时的模型上下界和同车道历史耗时中位数扣除已等待时间后的基准（下限为零），单位为分钟。后续仅补充结局，取值为 `open`、`blocked`、`closed` 或 `merged`。报告按车道和观测条数计算，仅已合并样本进入区间覆盖率、宽度和中位绝对误差。未完成样本和独立 PR 数须一并审阅。手工或独立离线记录不能等同于真实线上命中率。

## 上线观察与回退

同类设备与语言比较首周的搜索延迟、零结果率、选择率、命令复制与导出次数。复制不是安装成功的证明。检查 `pulse.pr_sync`、`pulse.github.failure`、`pulse.catalog_sync` 的上游错误与采集间隔。保留原始搜索词和清单内容在客户端的隐私过滤。

异常时回退前端或 API 的对应构建。保留 `wp-pack:v2`、`wp-pack:v2:undo` 与 `wp-pack-library:v1`。不要清空浏览器存储。旧前端会直接覆盖链接接收者的清单，避免重新开放该路径。
