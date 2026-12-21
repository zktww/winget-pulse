<div align="center">
  <br />
  <a href="https://winget.zktww.cn">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg" />
      <img alt="WinGet Pulse" src="./docs/assets/logo-light.svg" height="60" />
    </picture>
  </a>

  <h3>选对 Windows 软件，跟踪版本收录。</h3>

  <p>
    全量 <b>Windows Package Manager</b> 软件库检索、可分享 <code>.winget</code> 批量装机单生成器，<br />
    以及 <code>microsoft/winget-pkgs</code> 实时 PR 排队雷达 —— 基于 Vercel Fluid Compute 与内存级 <code>node:sqlite</code> 零外部数据库驱动。
  </p>

  <p>
    <a href="https://winget.zktww.cn">
      <img src="https://img.shields.io/badge/线上站点-winget.zktww.cn-155CE8?style=flat-square&logo=windows&logoColor=white" alt="线上站点" />
    </a>
    <a href="https://winget.zktww.cn/pr/482214">
      <img src="https://winget.zktww.cn/badge/pr/482214.svg?style=flat-square" alt="PR #482214 实时状态徽章" />
    </a>
    <img src="https://img.shields.io/badge/Node.js-26_LTS_(node%3Asqlite)-0E9F6E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 26" />
    <img src="https://img.shields.io/badge/技术栈-React_19_·_Hono_·_Tailwind_v4-051026?style=flat-square" alt="Tech Stack" />
    <img src="https://img.shields.io/badge/部署-Vercel_Fluid_Compute-000000?style=flat-square&logo=vercel" alt="Vercel Fluid Compute" />
  </p>

  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong> · <a href="https://winget.zktww.cn/?lang=zh">立即体验 ↗</a> · <a href="https://winget.zktww.cn/queue?lang=zh">队列雷达 ↗</a> · <a href="https://winget.zktww.cn/pr/482214?lang=zh">示例 PR (#482214) ↗</a>
  </p>
</div>

<br />

<p align="center">
  <a href="https://winget.zktww.cn/?lang=zh">
    <img src="./docs/assets/shot-home-zh.png" alt="WinGet Pulse 2.0 搜索优先首页与生态脉搏折线" width="100%" />
  </a>
</p>

---

## ✨ 为什么做 WinGet Pulse？

WinGet Pulse 对照微软 WinGet 目录和 [winget-pkgs 的审核记录](https://github.com/microsoft/winget-pkgs/pulls)。查到一个包后，可以核对版本、跟踪指定提交，或为下一台电脑准备安装清单。

- **选择版本**　试试 `python 3.12`、`node lts`、`firefox esr` 或 `微信`。搜索面板和软件库优先显示明确指定的包 ID、分支与语言。可直接复制指定版本的命令，或连续加入装机单。
- **跟踪收录**　软件页分别展示目录版本和关联 PR 的目标版本。点击「跟踪更新」关注整个包，或跟踪指定提交。打开「我的跟踪」确认目标变化、查看需要处理的 PR、复制本机核对命令。记录保存在当前浏览器，支持主动标为已读。
- **换机助手**　在装机清单页导入 `winget export -o apps.json --include-versions` 生成的文件。逐项保留指定版本、跟随最新版或跳过。下载还原 JSON，复制到新电脑并运行 `winget import -i winget-restore.json`。再导入新电脑导出的清单，可检查遗漏和版本差异。普通装机单跟随最新版本，只有换机 JSON 保存锁定版本。
- **发现常用软件**　首页可直接进入选包指南、近期更新和装机单，按新机、开发、本地 AI 或影音用途预览组合。预览不会覆盖已保存的清单。
- 📡 **审核队列与发布状态** — 分开展示新包与版本更新。新包详情页从近 30 天的合并记录中筛选等待时间更长的 PR，展示剩余时间的乐观、中位和保守参考、可比样本数及 7 天和 30 天排名趋势。回测公开区间命中率与误差，确认误差下降后才按排名推进速度修正。
- 🛠️ **清晰直白的卡点自救指引** — 自动识别 `Error-Hash-Mismatch`、`Validation-404-Error`、`Needs-CLA` 等阻塞标签：绿灯排队直接提示 `✅ 你不需要做任何事`，异常拦截则一键生成 `komac` / `winget validate` 修复命令。
- 📦 **可分享 `.winget` DSC 批量装机单** — 支持导出微软新一代声明式 `WinGet Configuration (.winget)`、`PowerShell (.ps1)` 与 `CMD (.bat)` 脚本，并可一键生成免登录分享链接（`/pack?ids=...`）。
- 🏷️ **README 动态状态徽章 + 全站独立 SEO 路由** — 提供自动更新的 SVG 徽章（`/badge/pr/:num.svg`）与 `1200×630` PNG 分享卡；`/p/:packageId` 页面均由服务端直出独立 `<title>`、`<meta>` 与 `SoftwareApplication` JSON-LD 结构化数据。

---

## 🖼️ 核心界面一览

| PR 排队进度与合并参考（`/pr/482214`） | 深色模式队列雷达（`/queue`） |
| :---: | :---: |
| ![PR 进度详情页](./docs/assets/shot-pr-zh.png) | ![深色模式队列雷达](./docs/assets/shot-queue-dark-zh.png) |

<details>
<summary><b>展开查看：软件详情页与历史版本过审时间线（<code>/p/Obsidian.Obsidian</code>）</b></summary>
<br />
<p align="center">
  <img src="./docs/assets/shot-package-zh.png" alt="Obsidian 软件详情页" width="100%" />
</p>
</details>

---

## 🏷️ 在你的仓库嵌入 WinGet 状态徽章

如果你向 `microsoft/winget-pkgs` 提交了软件包或新版本 PR，可以把下方 Markdown 粘贴到项目 `README.md` 中。排队期间实时展示同轨位次，合并刷入微软全球 CDN 后自动变为绿色 **`published`**：

```markdown
[![WinGet](https://winget.zktww.cn/badge/pr/482214.svg)](https://winget.zktww.cn/pr/482214?ref=readme)
```

| 审核阶段 | 徽章展示样式 |
| :--- | :--- |
| **新包慢车道排队中** | 琥珀色 `winget │ queued #3,367/4,945` |
| **版本更新快车道** | 品牌蓝 `winget │ update #2/28` |
| **Azure 沙箱验证中** | 天空蓝 `winget │ validating CI` |
| **已合并并同步至微软 CDN** | 翠绿色 `winget │ published v1.3.0` |
| **存在阻塞待作者修复** | 警示红 `winget │ needs fix` |

---

## 🏗️ 零外部数据库架构

全站部署于 **Vercel Fluid Compute (Node.js 26 LTS)**，无需外部 Postgres / Redis 即可实现低延迟检索与后台自动热更新：

```mermaid
flowchart LR
    CDN["微软官方 CDN\nsource2.msix (~4.1 MB)"] -->|"构建预热 +\n每 15 分钟 ETag 热检测"| SQLite[("Node 26 node:sqlite\n:memory: + FTS5")]
    GH["GitHub API\nmicrosoft/winget-pkgs"] -->|"GraphQL 聚合计数 +\nREST 精确算号"| Cache["Vercel Runtime Cache\n+ waitUntil() 异步刷新"]
    GHRaw["raw.githubusercontent.com\n官方 YAML 清单"] -->|"按需懒加载 + 24h 缓存"| Cache
    SQLite --> Hono["Hono 服务端\nSSR Meta · JSON API · SVG"]
    Cache --> Hono
    Hono --> SPA["React 19 + Tailwind v4\n搜索 · 队列雷达 · ⌘K · 装机单"]
```

1. **构建期预热（`scripts/prepare-catalog.mjs`）**：构建时下载最新 `source2.msix`，通过 `fflate` 纯内存解压 `Public/index.db`，构建带 FTS5 索引的 `data/catalog.sqlite` 随 Function 打包，冷启动反序列化至内存仅需 `< 10ms`。
2. **运行期无感热替换（`src/server/store.ts`）**：每 15 分钟通过 `@vercel/functions` 的 `waitUntil()` 异步检查微软 CDN `ETag`；一旦上游索引更新，在内存构建新库并原子切换指针，全程零停机、零磁盘写入。
3. **高弹性配额保护与可观测性**：配置 `GITHUB_TOKEN` 时仅用 1 次 GraphQL 请求聚合全量漏斗与近 7 日吞吐曲线；未配置 Token 时自动降级为低频 REST 采样与交叉索引缓存，并通过 `metric()` 上报同步耗时与接口指标。

---

## 🧭 页面路由与接口一览

| 路由 / 接口 | 类型 | 说明 |
| :--- | :---: | :--- |
| `/` | 页面 | 搜索优先首页、生态脉搏折线、最近合并与目录收录状态、热门装机单 |
| `/guides`、`/guides/:slug` | 页面 | 31 篇中英文选包指南，按用途比较目录版本，核对命令后复制 |
| `/updates`、`/api/updates` | 页面 / JSON | 近 7 天合并样本、收录状态、审核中版本及快照时间 |
| `/updates.rss`、`/updates.atom` | XML | 仅订阅目标版本与目录一致的合并记录，日期取 PR 合并时间 |
| `/api/packages/:id/upstream`、`/badge/compare/:id.svg` | JSON / SVG | 已核实来源的软件包与 GitHub 最新正式版对比 |
| `/p/:packageId` | 页面 | 软件详情页、一键复制安装命令、架构/SHA256、历史过审耗时条、相关推荐 |
| `/pr/:number` | 页面 | PR 5 步闯关进度条、同轨排名来源、发布状态、修复命令、PNG 分享卡导出 |
| `/queue` | 页面 | 全量在审 PR 分布条、近 7 日合并 vs 新提交柱图、一句话结论与多维筛选列表 |
| `/packages` | 页面 | 分页分类探索、在途新版与待收录新包过滤 |
| `/@:username` | 页面 | 贡献者个人 PR 合集页（展示在审 PR 与近期已合并记录样本） |
| `/pack?ids=...` | 页面 | 免存储可分享装机单页面，支持 `.winget` DSC / `.ps1` / `.bat` 导出 |
| `/badge/pr/:num.svg` | `SVG` | 实时 PR 状态徽章，外部嵌入仅做服务端聚合计数 |
| `/sitemap.xml` | `XML` | 静态索引，包含 51 个稳定入口及从单份目录快照生成的全量软件地图 |

---

## 🚀 本地开发与部署

### 版本链接与数据验证

- 软件永久链接使用 `/p/Git.Git`。需要说明某次发布时使用 `/p/Git.Git?target=2.56.1&pr=476977`。链接参数只定位对比目标，打开链接不会跟踪、安装或覆盖本机清单。PR 合并后仍需目录确认。目录仅提供观测到的版本，历史版本是否可用请在 Windows 终端用 `winget show -e --id Git.Git --source winget --versions` 核对。
- `/?view=following` 显示本浏览器的全部跟踪。无需登录，不发送后台通知。清除站点数据会清空本机记录和换机方案。

- 装机单分享和预设默认进入预览。手动合并或替换后可撤销，收藏夹仅保存在当前浏览器。单批最多 100 个 ID，超过上限可逐批导出。含逗号的 ID 使用重复的 `id=` 参数，仍支持旧链接 `ids=Git.Git,7zip.7zip`。
- `/api/v2/overview` 和 `/api/overview` 提供快照状态与采集时间。`partial` 表示部分统计缺失，`stale` 表示沿用上次快照，未知数值为 `null`。GitHub 不可用且没有快照时返回不可缓存的 503。客户端应能处理缺失值。
- `inflight` 和 `unlisted` 只覆盖当前 PR 快照。分页总数是实际可浏览的软件包数量，`upstreamTotal` 单独表示相关上游 PR 总数。站点地图由当前内存目录动态生成。
- `pnpm test:fixture` 用独立的小目录和本地 GitHub 数据执行构建与回归。环境准备后运行 `pnpm exec playwright install chromium` 和 `pnpm test:browser`。生产目录构建后用 `pnpm check:catalog` 验证全部包 ID。详见 [验证说明](docs/verification.md)。

### 运行监测与统计

- v3.4.2 为常用软件筛选和单软件装机单提供中英文静态入口。地址栏保留原参数，浏览器按需加载数据。精选页面、多软件清单与支持的分享预览仍由服务器渲染。详见[参数页面和边缘限速](docs/verification.md#参数页面和边缘限速)。
- Vercel 每 15 分钟检查一次。只有最近的全检通过且有余量应对下一次漏投时才跳过。GitHub 每小时计划两次独立全检，心跳任务发现本小时有漏检风险时会提前补查。通过 `/api/health/monitor` 查看最近 24 小时和 7 天的每小时巡检覆盖率、异常和资源用量。距上次全检通过满 45 分钟预警，满 60 分钟返回 503。详见[巡检验收](docs/verification.md#每小时巡检)。
- `/api/health/jobs` 单列两边的结果和预测归档状态。`/api/health/eta` 区分真实采样和同日复用，列出缺失 UTC 日期。样本满 36 小时预警，满 48 小时或不可用时返回 503。每日两次采集机会，同一 UTC 日只保留一份预测。
- 自测时在新标签页打开[内部访问入口](https://winget.zktww.cn/#internal)，从页脚退出。`pnpm usage:report 7` 可按搜索和推荐入口查看直达详情后的首次复制或新增跟踪。

- `pnpm check:production` 只读检查线上服务。`pnpm check:production --retry` 在一分钟后复查失败项。`pnpm seo:indexnow` 预览已部署站点相对本地基线的差异，构建不会通知搜索引擎。自动巡检与增量提交的触发条件见[验证说明](docs/verification.md)。
- 维护者可在软件或 PR 页面复制 README、Release 片段。仅当声明的目标版本与目录一致时才提供该版本的安装命令。浏览器页脚可关闭本机访问统计。

### 环境要求

- **Node.js `>=26.12.1 <27`**（推荐 **Node.js 26 LTS**，内置 `node:sqlite` 内存序列化支持）
- **pnpm `9.15.9`**

### 启动开发环境

```bash
# 1. 安装依赖
pnpm install

# 2. 拉取微软 CDN source2.msix 并生成本地 FTS5 索引库
pnpm run prepare:catalog

# 3. 并行启动 Hono API (:3001) 与 Vite 前端 (:5173)
pnpm run dev
```

### 测试与生产构建

```bash
pnpm test          # 运行 Vitest 单元测试（标题解析、标签状态机、FIFO 与区间 ETA）
pnpm run build     # 更新软件索引 -> TypeScript 类型检查 -> Vite 生产打包
```

### 环境变量配置（`.env`）

| 变量名 | 是否必填 | 说明 |
| :--- | :---: | :--- |
| `GITHUB_TOKEN` | 强烈推荐 | 普通只读 GitHub Personal Access Token（无需额外权限勾选项），将 API 限额从 60 次/小时提升至 5,000 次/小时，并开启精确 7 日 GraphQL 趋势统计。 |
| `ETA_HISTORY_TOKEN` | 可选 | 仅用于读取 `zktww/winget-pulse` 的 Actions 产物，需 Actions 只读权限。未设置时尝试 `GITHUB_TOKEN`。详见[预测评估](docs/verification.md#预测评估)。 |
| `CRON_SECRET` | 生产巡检必需 | 仅放在 Vercel Production，验证通过的 GET 才能执行全检和写入回执。 |
| `PULSE_USAGE_KEY` | 可选 | `pnpm usage:report 7` 的只读密钥。未配置时尝试已有同步密钥。 |
| `PULSE_USAGE_REST_URL`、`PULSE_USAGE_REST_TOKEN` | 可选 | 通过 Redis REST 跨实例汇总每日计数。留空时仅统计当前进程。 |
| `PULSE_MONITOR_REST_URL`、`PULSE_MONITOR_REST_TOKEN` | 可选 | 巡检回执和原子去重使用独立配置，默认使用 Vercel 区域运行时缓存。已有 Redis 巡检历史的部署需在升级前配置这两个变量，详见[迁移说明](docs/verification.md#每小时巡检)。 |
| `SYNC_ADMIN_KEY` | 可选 | 保护 `POST /api/sync` 手动强制同步端点的密钥。 |
| `WINGET_REPO` | 可选 | 默认 `microsoft/winget-pkgs`。 |

---

## 📄 许可与版权

基于 **[MIT License](./LICENSE)** 开源 © 2026 [zktww](https://github.com/zktww) · 线上访问：**[winget.zktww.cn](https://winget.zktww.cn)**
