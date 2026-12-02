import fs from 'node:fs';
import path from 'node:path';
import {
  getPackageSummaryFast,
  getPrDiagnosis,
  getSitemapEntries,
  resolveBundledDataDir
} from './store.js';
import { formatEtaRangeZh } from './svg-cards.js';

const SITE_ORIGIN = 'https://winget.zktww.cn';

function escHtml(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let cachedShellTemplate: string | null = null;

function getHtmlShell(): string {
  if (cachedShellTemplate) return cachedShellTemplate;

  const candidates = [
    path.join(resolveBundledDataDir(), 'index-shell.html'),
    path.resolve(process.cwd(), 'dist/index.html')
  ];

  for (const file of candidates) {
    if (fs.existsSync(file)) {
      try {
        cachedShellTemplate = fs.readFileSync(file, 'utf8');
        return cachedShellTemplate;
      } catch {
        // Fallback below
      }
    }
  }

  // Deterministic production fallback matching vite.config.ts rollupOptions.output
  cachedShellTemplate = `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>WinGet Pulse — 找 Windows 软件，看 WinGet 审核进度</title>
    <meta name="description" content="WinGet 软件库 + PR 审核进度一站看清：检索 16,600+ 官方软件、导出 .winget 批量装机单、实时查询 microsoft/winget-pkgs 排队位次与上线时间。" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="icon" type="image/png" sizes="192x192" href="/icon-light-192.png" media="(prefers-color-scheme: light)" />
    <link rel="icon" type="image/png" sizes="192x192" href="/icon-dark-192.png" media="(prefers-color-scheme: dark)" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/site.webmanifest" />
    <meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#051026" media="(prefers-color-scheme: dark)" />
    <meta property="og:title" content="WinGet Pulse — 找 Windows 软件，看 WinGet 审核进度" />
    <meta property="og:description" content="一键复制安装命令、生成可分享装机清单，或输入 PR 号查看还要等多久。" />
    <meta property="og:image" content="${SITE_ORIGIN}/og-banner.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <script>try{var t=localStorage.getItem('wp-theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme:dark)').matches))document.documentElement.classList.add('dark')}catch(e){}</script>
    <link rel="stylesheet" crossorigin href="/assets/app.css" />
    <script type="module" crossorigin src="/assets/app.js"></script>
  </head>
  <body class="antialiased">
    <div id="root"></div>
  </body>
</html>`;
  return cachedShellTemplate;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

export async function renderSeoHtml(
  rawRoute: string,
  searchParams: URLSearchParams
): Promise<{ html: string; status: number }> {
  const cleanPath = rawRoute.startsWith('/') ? rawRoute : `/${rawRoute}`;
  let title = 'WinGet Pulse — 找 Windows 软件，看 WinGet 审核进度';
  let description =
    'WinGet 软件库 + PR 审核进度一站看清：检索 16,600+ 官方软件、导出 .winget 批量装机单、实时查询 microsoft/winget-pkgs 排队位次与上线时间。';
  let canonical = `${SITE_ORIGIN}${cleanPath}`;
  let jsonLd: Record<string, unknown> | null = null;
  const status = 200;

  if (cleanPath.startsWith('/p/')) {
    const pkgId = decodeURIComponent(cleanPath.slice(3)).replace(/\/+$/, '');
    canonical = `${SITE_ORIGIN}/p/${encodeURIComponent(pkgId)}`;
    const pkg = await getPackageSummaryFast(pkgId);
    if (pkg) {
      const ver = pkg.latestVersion ? `v${pkg.latestVersion}` : '待收录';
      title = `${pkg.name} (${pkg.id}) ${ver} — WinGet 安装命令与版本进度 | WinGet Pulse`;
      description = `一键复制 winget install -e --id ${pkg.id} 安装 ${pkg.name}（发布者 ${pkg.publisher} · 最新版 ${ver}），查看版本过审时间线、标签与装机配置。`;
      canonical = `${SITE_ORIGIN}/p/${encodeURIComponent(pkg.id)}`;
      jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: pkg.name,
        identifier: pkg.id,
        operatingSystem: 'Windows',
        softwareVersion: pkg.latestVersion ?? undefined,
        applicationCategory: pkg.category,
        author: {
          '@type': 'Organization',
          name: pkg.publisher
        },
        url: canonical
      };
    } else {
      title = `${pkgId} — WinGet 软件包详情与在途 PR | WinGet Pulse`;
      description = `查看 ${pkgId} 的 WinGet 安装命令、清单信息与 microsoft/winget-pkgs 实时审核状态。`;
    }
  } else if (cleanPath.startsWith('/pr/')) {
    const numStr = cleanPath.slice(4).replace(/[^0-9]/g, '');
    const prNum = Number(numStr);
    canonical = `${SITE_ORIGIN}/pr/${numStr}`;
    if (Number.isInteger(prNum) && prNum > 0) {
      const diag = await withTimeout(getPrDiagnosis(prNum), 2200, null);
      if (diag) {
        const pr = diag.pr;
        const eta = formatEtaRangeZh(pr);
        const rankPart =
          pr.queueRank && pr.laneTotal
            ? `排队 #${pr.queueRank.toLocaleString('en-US')}/${pr.laneTotal.toLocaleString('en-US')}`
            : pr.mergedAt
              ? '已合并'
              : pr.stage === 'blocked'
                ? '需作者处理'
                : '自动验证中';
        title = `#${pr.prNumber} ${pr.packageId} ${pr.targetVersion ?? ''} · ${rankPart} | WinGet Pulse`;
        description = `${pr.lane === 'newpkg' ? '新包慢车道' : '版本更新快车道'} ${rankPart}，预计上线：${eta}。提交者 @${pr.author}，实时追踪 microsoft/winget-pkgs 审核流水线。`;
      } else {
        title = `PR #${prNum} 审核排队进度与预计上线时间 | WinGet Pulse`;
        description = `实时查询 microsoft/winget-pkgs PR #${prNum} 的同轨 FIFO 排名、乐观/保守预计上线区间与自救修复指引。`;
      }
    }
  } else if (cleanPath.startsWith('/@')) {
    const user = decodeURIComponent(cleanPath.slice(2)).replace(/[^A-Za-z0-9-]/g, '');
    canonical = `${SITE_ORIGIN}/@${user}`;
    title = `@${user} 的 WinGet PR 贡献合集 | WinGet Pulse`;
    description = `一页查看 GitHub 贡献者 @${user} 在 microsoft/winget-pkgs 的全部在途 PR 排队进度与已合并版本记录。`;
  } else if (cleanPath === '/queue') {
    title = '队列雷达 — microsoft/winget-pkgs 实时审核分布与吞吐趋势 | WinGet Pulse';
    description =
      '实时透视全部在审 WinGet PR 的快慢车道分布、近 7 日合并 vs 新提交净积压趋势与排队明细。';
  } else if (cleanPath === '/packages') {
    title = 'Windows 全量软件库检索 (16,600+ 官方索引包) | WinGet Pulse';
    description =
      '极速检索微软官方 source2.msix 全量 Windows 软件包与待收录新包，一键复制 winget install 命令或批量生成装机脚本。';
  } else if (cleanPath === '/pack') {
    const rawIds = searchParams.get('ids') ?? '';
    const ids = rawIds
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (ids.length > 0) {
      const sample = ids.slice(0, 4).join(' · ');
      title = `Windows 批量装机单 (${ids.length} 款软件) | WinGet Pulse`;
      description = `包含 ${sample}${ids.length > 4 ? ' 等' : ''} 共 ${ids.length} 款软件的装机清单，支持一键导出 .winget DSC、PowerShell 与 CMD 脚本。`;
      canonical = `${SITE_ORIGIN}/pack?ids=${encodeURIComponent(ids.join(','))}`;
    } else {
      title = '批量装机清单生成器 (.winget DSC / PowerShell / CMD) | WinGet Pulse';
      description = '自由组合 Windows 必备软件，一键导出微软官方声明式 .winget 配置或生成可分享装机链接。';
    }
  }

  const shell = getHtmlShell();
  const safeTitle = escHtml(title);
  const safeDesc = escHtml(description);
  const safeCanonical = escHtml(canonical);

  let html = shell
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${safeDesc}" />`
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:title" content="${safeTitle}" />`
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
      `<meta property="og:description" content="${safeDesc}" />`
    );

  const extraHead = [
    `<link rel="canonical" href="${safeCanonical}" />`,
    `<meta property="og:url" content="${safeCanonical}" />`,
    `<meta property="og:type" content="website" />`,
    jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>` : ''
  ]
    .filter(Boolean)
    .join('\n    ');

  html = html.replace('</head>', `    ${extraHead}\n  </head>`);
  return { html, status };
}

export async function renderSitemapXml(): Promise<string> {
  const { packageIds, prNumbers, syncedAt } = await getSitemapEntries(4500);
  const lastmod = syncedAt.slice(0, 10);

  const urls: string[] = [
    `  <url><loc>${SITE_ORIGIN}/</loc><lastmod>${lastmod}</lastmod><changefreq>hourly</changefreq><priority>1.0</priority></url>`,
    `  <url><loc>${SITE_ORIGIN}/queue</loc><lastmod>${lastmod}</lastmod><changefreq>hourly</changefreq><priority>0.9</priority></url>`,
    `  <url><loc>${SITE_ORIGIN}/packages</loc><lastmod>${lastmod}</lastmod><changefreq>daily</changefreq><priority>0.9</priority></url>`,
    `  <url><loc>${SITE_ORIGIN}/pack</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`
  ];

  for (const num of prNumbers) {
    urls.push(
      `  <url><loc>${SITE_ORIGIN}/pr/${num}</loc><changefreq>hourly</changefreq><priority>0.7</priority></url>`
    );
  }

  for (const id of packageIds) {
    urls.push(
      `  <url><loc>${SITE_ORIGIN}/p/${escHtml(encodeURIComponent(id))}</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>`
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`;
}

export function renderRobotsTxt(): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`;
}
