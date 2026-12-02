# WinGet Pulse

**WinGet Pulse** (`winget.zktww.cn`) 是一个运行在 **Vercel Fluid Compute (Node.js 26 LTS)** 上、零外部数据库依赖的全栈应用，打通了微软官方 `source2.msix` 全量已发布软件索引库（16,600+ 包）与 `microsoft/winget-pkgs` 实时 GitHub PR 审核队列。

## 核心架构与自动热更新机制

1. **零外部数据库 · 内存级 FTS5 软件库自动热替换**
   - **构建期预热 (`scripts/prepare-catalog.mjs`)**：每次 Vercel 构建时自动从微软官方 CDN 下载最新 `source2.msix`（4.1 MB），纯内存解压构建 SQLite + FTS5 全文检索库 (`data/catalog.sqlite`) 随 Function 一起打包，确保冷启动首字节响应 `< 10ms`。
   - **运行期自动热更新 (`src/server/store.ts`)**：Fluid Compute 实例每 **15 分钟**通过 `waitUntil` 异步发送轻量 `HEAD` 请求检查微软 CDN 的 `ETag`。一旦检测到官方发布新索引包，直接在内存中通过 `fflate` + `node:sqlite` `deserialize()` 热替换全量索引库，无需重部署、无需外部数据库。
2. **PR 排队与 7 日趋势自动同步**
   - 结合 `@vercel/functions` 的 **Vercel Runtime Cache (`getCache()`)** 与 `stale-while-revalidate` 后台刷新，每 **3 分钟**自动向 GitHub 同步在途 Open PR、近期 Merged PR 及近 7 日合并吞吐曲线。
3. **可观测性指标 (`@vercel/functions` Custom Metrics)**
   - 内置上报 `pulse.pr_sync`、`pulse.pr_sync.duration_ms`、`pulse.catalog_sync`、`pulse.catalog_sync.duration_ms`、`pulse.manifest_fetch`。

## 本地开发

```bash
pnpm install
pnpm run prepare:catalog
pnpm run dev
```

## 部署至 Vercel

1. 导入 GitHub 私有仓库 `zktww/winget-pulse` 至 Vercel（默认自动识别 `vercel.json`，运行于 Node.js 26 Fluid Compute）。
2. 在 Vercel 项目 **Settings -> Environment Variables** 中添加 `GITHUB_TOKEN`（普通只读 Token 即可，获得 5,000 次/小时配额与 7 日精确趋势）。
3. 绑定自定义域名 `winget.zktww.cn`。
