<div align="center">
  <br />
  <a href="https://winget.zktww.cn">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg" />
      <img alt="WinGet Pulse" src="./docs/assets/logo-light.svg" height="60" />
    </picture>
  </a>

  <h3>找 Windows 软件，看 WinGet 审核进度。</h3>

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

现有的 WinGet 网页工具大多只做了一半：要么只是静态索引库（用来复制 `winget install` 命令，看不到新版本是不是已经在审核中），要么让提交软件包的贡献者在 [`microsoft/winget-pkgs`](https://github.com/microsoft/winget-pkgs/pulls) **6,300+ 个在途 PR** 里盲等，不知道自己排第几、卡在哪一步、还要等多久。

**WinGet Pulse** 把「找软件装机」与「查 PR 进度」彻底打通：

- 🔍 **毫秒级 16,600+ 全量软件检索** — 直接解析微软官方 CDN 的 `source2.msix`（提取 `Public/index.db`），注入 Node.js 原生 `:memory:` SQLite + **FTS5 全文索引**，同时覆盖尚未收录、正在排队的全新软件包。
- 📡 **快慢双车道 FIFO 算号与区间化 ETA** — 自动区分**老包版本更新快车道**（`New-Manifest`，中位耗时约 1.2 小时）与**新包首次收录慢车道**（`New-Package`，积压 ~4,940 个），结合近 7 日常规速度与近 30 日批量清理节奏给出合理的乐观/保守上线区间与可信度评级。
- 🛠️ **清晰直白的卡点自救指引** — 自动识别 `Error-Hash-Mismatch`、`Validation-404-Error`、`Needs-CLA` 等阻塞标签：绿灯排队直接提示 `✅ 你不需要做任何事`，异常拦截则一键生成 `komac` / `winget validate` 修复命令。
- 📦 **可分享 `.winget` DSC 批量装机单** — 支持导出微软新一代声明式 `WinGet Configuration (.winget)`、`PowerShell (.ps1)` 与 `CMD (.bat)` 脚本，并可一键生成免登录分享链接（`/pack?ids=...`）。
- 🏷️ **README 动态状态徽章 + 全站独立 SEO 路由** — 提供自动更新的 SVG 徽章（`/badge/pr/:num.svg`）与 `1200×630` PNG 分享卡；16,600+ 个 `/p/:packageId` 页面均由服务端直出独立 `<title>`、`<meta>` 与 `SoftwareApplication` JSON-LD 结构化数据。

---

## 🖼️ 核心界面一览

| PR 排队进度与区间预测（`/pr/482214`） | 深色模式队列雷达（`/queue`） |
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
[![WinGet](https://winget.zktww.cn/badge/pr/482214.svg)](https://winget.zktww.cn/pr/482214)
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
| `/` | 页面 | 搜索优先首页、生态脉搏折线、刚刚上线 / 新收录实时流、热门装机单 |
| `/p/:packageId` | 页面 | 软件详情页、一键复制安装命令、架构/SHA256、历史过审耗时条、相关推荐 |
| `/pr/:number` | 页面 | PR 5 步闯关进度条、同轨 FIFO 排名、乐观/保守区间 ETA、修复命令、PNG 分享卡导出 |
| `/queue` | 页面 | 全量在审 PR 分布条、近 7 日合并 vs 新提交柱图、一句话结论与多维筛选列表 |
| `/packages` | 页面 | 16,600+ 软件库分类探索、在途新版与待收录新包过滤 |
| `/@:username` | 页面 | 贡献者个人 PR 合集页（展示全部在审 PR 与近期已合并记录） |
| `/pack?ids=...` | 页面 | 免存储可分享装机单页面，支持 `.winget` DSC / `.ps1` / `.bat` 导出 |
| `/badge/pr/:num.svg` | `SVG` | 实时 PR 状态徽章（内置 CDN `s-maxage=300, stale-while-revalidate=600`） |
| `/sitemap.xml` | `XML` | 动态 Sitemap（覆盖核心入口、活跃 PR 与高频软件包详情页） |

---

## 🚀 本地开发与部署

### 环境要求

- **Node.js `>= 24`**（推荐 **Node.js 26 LTS**，内置 `node:sqlite` 内存序列化支持）
- **pnpm `>= 9`**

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
| `SYNC_ADMIN_KEY` | 可选 | 保护 `POST /api/sync` 手动强制同步端点的密钥。 |
| `WINGET_REPO` | 可选 | 默认 `microsoft/winget-pkgs`。 |

---

## 📄 许可与版权

基于 **[MIT License](./LICENSE)** 开源 © 2026 [zktww](https://github.com/zktww) · 线上访问：**[winget.zktww.cn](https://winget.zktww.cn)**
