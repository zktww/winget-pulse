<div align="center">
  <br />
  <a href="https://winget.zktww.cn">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-light.svg" />
      <img alt="WinGet Pulse" src="./docs/assets/logo-light.svg" height="60" />
    </picture>
  </a>

  <h3>Find Windows apps. Track WinGet releases.</h3>

  <p>
    Full-catalog <b>Windows Package Manager</b> explorer, shareable <code>.winget</code> DSC setup builder,<br />
    and real-time <code>microsoft/winget-pkgs</code> FIFO queue radar — powered by zero-DB in-memory SQLite on Vercel Fluid Compute.
  </p>

  <p>
    <a href="https://winget.zktww.cn">
      <img src="https://img.shields.io/badge/Live-winget.zktww.cn-155CE8?style=flat-square&logo=windows&logoColor=white" alt="Live Website" />
    </a>
    <a href="https://winget.zktww.cn/pr/482214">
      <img src="https://winget.zktww.cn/badge/pr/482214.svg?style=flat-square" alt="Live WinGet PR #482214 Status" />
    </a>
    <img src="https://img.shields.io/badge/Node.js-26_LTS_(node%3Asqlite)-0E9F6E?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 26" />
    <img src="https://img.shields.io/badge/Stack-React_19_·_Hono_·_Tailwind_v4-051026?style=flat-square" alt="Tech Stack" />
    <img src="https://img.shields.io/badge/Deploy-Vercel_Fluid_Compute-000000?style=flat-square&logo=vercel" alt="Vercel Fluid Compute" />
  </p>

  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> · <a href="https://winget.zktww.cn/?lang=en">Live Site ↗</a> · <a href="https://winget.zktww.cn/queue?lang=en">Queue Radar ↗</a> · <a href="https://winget.zktww.cn/pr/482214?lang=en">Sample PR (#482214) ↗</a>
  </p>
</div>

<br />

<p align="center">
  <a href="https://winget.zktww.cn/?lang=en">
    <img src="./docs/assets/shot-home-en.png" alt="WinGet Pulse 2.0 Search-First Home & Ecosystem Pulse" width="100%" />
  </a>
</p>

---

## ✨ Why WinGet Pulse?

WinGet Pulse connects the WinGet catalog with [winget-pkgs reviews](https://github.com/microsoft/winget-pkgs/pulls). Check the available version, follow a submission or prepare a setup for another PC.

- **Pick the right package.** Try `python 3.12`, `node lts` or `firefox esr`. Search and the catalog prioritize exact IDs, requested branches and languages. Copy a pinned command or keep searching as you build a pack.
- **Follow a release.** Compare the catalog with a PR target. Follow package updates or a particular submission. Following shows changed targets, blocked submissions and commands for checking local availability. Mark changes as read when ready.
- **Move to a new PC.** Open PC migration under Setup Pack and load the JSON from `winget export -o apps.json --include-versions`. Keep a version, follow latest or skip each item. Transfer the restore JSON, run `winget import -i winget-restore.json` and compare a new export for missing or different versions. Pins apply to the migration JSON. Regular packs follow latest.
- **Find a starting point.** Compare software in the guides, browse recent updates, or preview essential, developer, creative and local AI packs. Previewing a pack leaves your saved list intact.
- 📡 **Queue and release status** — Track new packages and updates separately, with measured recent merge times and rank provenance. New-package PRs show the 25th, 50th and 75th percentiles of remaining time for comparable merges over the last 30 days, plus 7- and 30-day rank charts. Backtests report observed coverage and median absolute error. Queue pace informs the estimate only after measured improvement.
- 🛠️ **Actionable Bottleneck Diagnostics** — Translates raw GitHub labels (`Error-Hash-Mismatch`, `Validation-404-Error`, `Needs-CLA`, `Validation-Completed`) into plain-language guidance (`✅ No action needed` vs. copy-paste `komac` / `winget validate` fix commands).
- 📦 **Shareable `.winget` DSC & Script Packs** — Combine apps into declarative **WinGet Configuration (`.winget`)**, PowerShell (`.ps1`), or CMD (`.bat`) scripts, or share stateless pack URLs (`/pack?ids=...`).
- 🏷️ **Live SVG README Badges & SEO-Ready Routes** — Embed auto-updating shields (`/badge/pr/:number.svg`) in your repository README, export `1200×630` PNG share cards, and index SSR-enriched `/p/:packageId` pages with `SoftwareApplication` JSON-LD.

---

## 🖼️ Product Tour

| PR progress and merge reference (`/pr/482214`) | Queue Radar in Dark Mode (`/queue`) |
| :---: | :---: |
| ![PR Progress View](./docs/assets/shot-pr-en.png) | ![Queue Radar Dark Mode](./docs/assets/shot-queue-dark-en.png) |

<details>
<summary><b>View Software Detail Page & Historical Merge Timeline (<code>/p/Obsidian.Obsidian</code>)</b></summary>
<br />
<p align="center">
  <img src="./docs/assets/shot-package-en.png" alt="Obsidian Software Detail Page" width="100%" />
</p>
</details>

---

## 🏷️ Embed Live WinGet Status Badge

Package authors can drop a live status badge into their README while a `microsoft/winget-pkgs` PR is queued. It displays your live FIFO rank during moderation and automatically flips to green **`published`** once synced to Microsoft CDN:

```markdown
[![WinGet](https://winget.zktww.cn/badge/pr/482214.svg)](https://winget.zktww.cn/pr/482214?ref=readme)
```

| Pipeline State | Badge Appearance |
| :--- | :--- |
| **New-Package Queue** | Amber `winget │ queued #3,367/4,945` |
| **Update Fast Lane** | Royal Blue `winget │ update #2/28` |
| **Azure Sandbox CI** | Sky Blue `winget │ validating CI` |
| **Merged & Synced to CDN** | Emerald `winget │ published v1.3.0` |
| **Author Action Needed** | Red `winget │ needs fix` |

---

## 🏗️ Zero-Database Architecture

WinGet Pulse runs entirely on **Vercel Fluid Compute (Node.js 26 LTS)** with **zero external database dependencies**:

```mermaid
flowchart LR
    CDN["Microsoft CDN\nsource2.msix (~4.1 MB)"] -->|"Build prewarm +\n15m ETag HEAD check"| SQLite[("Node 26 node:sqlite\n:memory: + FTS5")]
    GH["GitHub API\nmicrosoft/winget-pkgs"] -->|"GraphQL counts +\nREST FIFO search"| Cache["Vercel Runtime Cache\n+ SWR waitUntil()"]
    GHRaw["raw.githubusercontent.com\nYAML Manifests"] -->|"Lazy fetch + 24h TTL"| Cache
    SQLite --> Hono["Hono Server\nSSR Meta · JSON API · SVG"]
    Cache --> Hono
    Hono --> SPA["React 19 + Tailwind v4\nSearch · Radar · ⌘K · DSC"]
```

1. **Build-Time Pre-Warming (`scripts/prepare-catalog.mjs`)**: Downloads `source2.msix` during build, extracts `Public/index.db` in memory via `fflate`, builds a normalized `packages` + `packages_fts` SQLite database (`data/catalog.sqlite`), and bundles it alongside the Fluid Compute function (`cold-start deserialize < 10ms`).
2. **Zero-Downtime Hot-Swap (`src/server/store.ts`)**: Every 15 minutes, background `waitUntil()` tasks send a lightweight `HEAD` check against Microsoft CDN's `ETag`. Whenever a new catalog drops, a fresh `:memory:` SQLite instance is deserialized and atomically swapped in memory.
3. **Rate-Limit-Resilient Telemetry**: Combines single-call GitHub GraphQL `issueCount` aggregations (when `GITHUB_TOKEN` is configured) with graceful 6-request REST fallbacks, cross-indexed Runtime Cache keys, and `@vercel/functions` Custom Metrics.

---

## 🧭 Routes & API Reference

### Web Routes (SSR Meta + SPA Hydration)

| Route | Description |
| :--- | :--- |
| `/` | Search-first home, Ecosystem Pulse curve, live merged/new feeds & starter packs |
| `/guides` and `/guides/:slug` | 31 bilingual task guides with live package IDs, versions and WinGet commands |
| `/updates` | Recent sampled merges, review links, catalog status and feed subscriptions |
| `/p/:packageId` | Package detail, 1-click `winget install`, SHA256/arch metadata, merge timeline & related apps |
| `/pr/:number` | 5-step PR progress tracker, rank source, publication evidence, fix commands & PNG card export |
| `/queue` | Full `microsoft/winget-pkgs` funnel distribution, 7-day throughput chart & filterable queue |
| `/packages` | Paginated catalog explorer with category, in-flight update & unlisted filters |
| `/@:username` | Contributor portfolio listing sampled open PRs and recently merged submissions |
| `/pack?ids=...` | Stateless shareable install pack builder (`.winget` DSC, `.ps1`, `.bat`) |

### Data, Badge & SEO Endpoints

| Endpoint | Format | Description |
| :--- | :---: | :--- |
| `GET /api/updates` | `JSON` | Sampled merges in the last seven days, pending reviews and snapshot times |
| `GET /updates.rss` and `GET /updates.atom` | `XML` | Only exact catalog matches, dated by merge time |
| `GET /api/packages/:id/upstream` and `GET /badge/compare/:id.svg` | `JSON` / `SVG` | Compare audited package IDs with official GitHub releases |
| `GET /api/overview` | `JSON` | Global funnel counts, 24h/7d/30d velocities, 7-day series, live feeds & sampled queue |
| `GET /api/search?q=` | `JSON` | Unified search across FTS5 packages, `#PR` numbers/URLs, and `@author` handles |
| `GET /api/packages/:id` | `JSON` | Published package summary, lazy-fetched YAML manifest, active PRs & related apps |
| `GET /api/prs/:num` | `JSON` | Lane rank with source, publication status & local test command |
| `GET /api/author/:handle` | `JSON` | Contributor's open in-flight PRs and recently merged PR history |
| `GET /badge/pr/:num.svg` | `SVG` | PR status badge with aggregate external embed counts |
| `GET /og/pr/:num.svg` | `SVG` | `1200×630` vector social card for PR progress |
| `GET /sitemap.xml` | `XML` | Static index for 51 stable entry points and a single catalog snapshot |

---

## 🚀 Quick Start

### Prerequisites

- **Node.js `>=26.12.1 <27`** (Node.js **26 LTS** recommended for native `node:sqlite` `serialize` / `deserialize`)
- **pnpm `9.15.9`**

### Release links and verification

- Link to `/p/Git.Git` for the package or `/p/Git.Git?target=2.56.1&pr=476977` for a release comparison. Links never follow a target, run commands or replace local packs automatically. A merge requires catalog confirmation. Check available versions on Windows with `winget show -e --id Git.Git --source winget --versions`.
- `/?view=following` shows follows stored in this browser. Revisit to see changes. There are no background notifications. Clearing site data deletes follows and migration plans.

- Shared packs and presets open in preview. Merge or replace explicitly, undo the last save, or keep named copies locally. Export in batches of 100. Repeated `id=` parameters support IDs containing commas and legacy `ids=Git.Git,7zip.7zip` links still work.
- `/api/v2/overview` and `/api/overview` include snapshot timestamps and status. `partial` denotes missing measurements and `stale` denotes a previous snapshot. Consumers must handle `null` measurements. GitHub outages without a usable snapshot return a non-cacheable 503.
- The `inflight` and `unlisted` catalog filters sample the PR snapshot. Page totals count browsable packages. `upstreamTotal` counts upstream PRs separately. Sitemaps use the current in-memory catalog.
- Run `pnpm test:fixture` for an offline build and tests, then `pnpm exec playwright install chromium` and `pnpm test:browser`. Run `pnpm check:catalog` after a production build for the complete catalog check. See [verification notes](docs/verification.md).

### Monitoring and analytics

- In v3.4.2, Vercel serves static, bilingual entry points for simple catalog filters and single-app pack links. The browser reads the URL. Curated pages, multi-app links and supported link previews keep server rendering. See [edge routing and the optional rate limit](docs/verification.md#参数页面和边缘限速).
- Every 15 minutes Vercel checks whether the latest full pass leaves enough time to tolerate a missed delivery. GitHub schedules two independent checks per hour and requests an extra check if the heartbeat shows a risk of missing the hour. `/api/health/monitor` reports 24-hour and 7-day coverage, resource use and the latest results. It warns after 45 minutes without a full pass and returns 503 at 60 minutes. See [verification](docs/verification.md#每小时巡检).
- `/api/health/jobs` reports each scheduler and the ETA archive separately. `/api/health/eta` reports the source run, same-day reuse and missing UTC days. It warns at 36 hours and returns 503 at 48 hours or when the sample is unavailable.
- Use [internal mode](https://winget.zktww.cn/#internal) in a new tab for checks without analytics. Exit from the footer. Entry-level action counts in `pnpm usage:report 7` include only the first eligible copy or follow per directly opened detail page.

- `pnpm check:production` probes the live service. Append `--retry` to repeat failed checks after one minute. `pnpm seo:indexnow` previews changed URLs on the deployed site against a local baseline. Builds do not notify search engines. See [verification notes](docs/verification.md).
- Maintainers can copy README and Release snippets from package or PR pages. Version-specific install commands require a matching catalog entry. The footer lets visitors opt out of analytics on the current device.

### Local Development

```bash
# 1. Install dependencies
pnpm install

# 2. Download Microsoft CDN source2.msix and build data/catalog.sqlite
pnpm run prepare:catalog

# 3. Start Hono API server (:3001) + Vite dev server (:5173) concurrently
pnpm run dev
```

### Run Tests & Production Build

```bash
pnpm test          # Vitest unit suite (PR parser, label state machine, FIFO & range ETA)
pnpm run build     # Refresh catalog -> TypeScript check -> Vite production bundle
```

### Environment Variables (`.env`)

| Variable | Required | Description |
| :--- | :---: | :--- |
| `GITHUB_TOKEN` | Recommended | Standard read-only GitHub PAT (no special scopes needed). Raises API quota from 60 to 5,000 req/hr and unlocks single-query GraphQL 7-day telemetry. |
| `ETA_HISTORY_TOKEN` | Optional | Read-only access to the GitHub Actions artifacts for `zktww/winget-pulse`. Falls back to `GITHUB_TOKEN`. [Daily observations and backtesting](docs/verification.md#预测评估). |
| `CRON_SECRET` | Required for scheduled production checks | Set in Vercel Production only. Only authenticated scheduled GET requests can start the checks and record results. |
| `PULSE_USAGE_KEY` | Optional | Read-only bearer key for `pnpm usage:report 7`. Defaults to the sync key if configured. |
| `PULSE_USAGE_REST_URL` and `PULSE_USAGE_REST_TOKEN` | Optional | Shared daily counters via Redis REST. Without these settings, counters cover one instance. |
| `PULSE_MONITOR_REST_URL` and `PULSE_MONITOR_REST_TOKEN` | Optional | Shared monitor history and atomic leases. The default is Vercel Runtime Cache. To keep using an existing Redis history, explicitly set this pair to the compatible store before upgrading. See [verification](docs/verification.md). |
| `SYNC_ADMIN_KEY` | Optional | Shared secret protecting `POST /api/sync` (`x-sync-key` or `Bearer` token). |
| `WINGET_REPO` | Optional | Defaults to `microsoft/winget-pkgs`. |

---

## 📂 Project Structure

```text
winget-pulse/
├── api/
│   └── index.ts                 # Vercel Fluid Compute Fetch handler (GET/HEAD/POST/OPTIONS)
├── scripts/
│   ├── prepare-catalog.mjs      # Downloads source2.msix -> builds FTS5 data/catalog.sqlite
│   └── dev-api.ts               # Local @hono/node-server entry (:3001)
├── src/
│   ├── shared/
│   │   └── types.ts             # Shared end-to-end TypeScript contracts
│   ├── server/
│   │   ├── app.ts               # Hono API routes, badge/OG handlers & custom metrics
│   │   ├── store.ts             # In-memory node:sqlite hot-swap, GitHub sync & FIFO ranker
│   │   ├── classifier.ts        # PR title/path parser, label state machine & range ETA model
│   │   ├── manifest-fetcher.ts  # Lazy raw YAML manifest parser with Runtime Cache
│   │   ├── svg-cards.ts         # Dynamic SVG badge & 1200x630 share card renderer
│   │   └── seo.ts               # Dynamic SSR HTML <title>/<meta>/JSON-LD
│   └── client/
│       ├── App.tsx              # App shell, sticky header, H5 tab bar & global state
│       ├── index.css            # Brand color tokens, surface hierarchy & signature pulse CSS
│       ├── components/          # BrandLogo, CommandPalette (⌘K), PackDrawer, CopyButton...
│       └── views/               # Home, PackageDetail, PrDetail, QueueRadar, Catalog, Author, Pack
└── vercel.json                  # Fluid Compute config, data/** bundling & clean URL rewrites
```

---

## 📄 License

Released under the **[MIT License](./LICENSE)** © 2026 [zktww](https://github.com/zktww). Live at **[winget.zktww.cn](https://winget.zktww.cn)**.
