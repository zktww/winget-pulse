import { picks, suggestTopic } from '../shared/discovery.js';
import { referenceText } from '../shared/newPackageEta.js';
import {
  CATALOG_CATEGORIES, CATALOG_PAGE_SIZE, catalogCategory, catalogHeading, isCatalogMode,
  catalogPageNumbers, catalogPath, catalogTitle
} from '../shared/catalog.js';
import { guideFor, guides, guidesForPackage } from '../shared/guides.js';
import { releaseFocus, releaseLabel, selectRelease } from '../shared/release.js';
import { installCommand, queryVersionsCommand } from '../shared/wingetCommand.js';
import { publicationLabel } from '../shared/publication.js';
import { githubTimeout, UpstreamUnavailable } from './github/client.js';
import { packParams, readPackIds } from '../shared/packIds.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  getAuthorProfile,
  getCatalogHubSliceFast,
  getOverviewData,
  getPackageBadgeTarget,
  getPackageDetail,
  getPackageSummaryFast,
  getPopularPackagesFast,
  getPackagesBatch,
  getRecentUpdates,
  getPrDiagnosis,
  getRelatedPackagesFast,
  getSitemapSnapshot,
  getSitemapShardMeta,
  resolveBundledDataDir
} from './store.js';
import { isValidWinGetPackageId } from './classifier.js';
import { formatEtaRangeZh } from './svg-cards.js';
import { findPresetPackByKey, PRESET_PACKS } from '../shared/presetPacks.js';
import {
  ANALYTICS_OPT_OUT,
  EXCLUDED_VISITOR_UA,
  INTERNAL_HASH,
  INTERNAL_VISIT,
  sanitizeAnalyticsLocation,
  sanitizeAnalyticsTitle
} from '../shared/analyticsPrivacy.js';

const SITE_ORIGIN = (process.env.SITE_ORIGIN || 'https://winget.zktww.cn').replace(/\/+$/, '');

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}


const LOGO_UPPER_PATH =
  'M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z';
const LOGO_LOWER_PATH =
  'M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z';
const LOGO_FIN_PATH =
  'M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z';

function relatedTools(id: string, isEn: boolean) {
  const item = picks.find(p => p.key === suggestTopic(id));
  if (!item || findPresetPackByKey(item.key)?.ids.some(pkg => pkg.toLowerCase() === id.toLowerCase())) return '';
  const lang = isEn ? '?lang=en' : '';
  return `<section class="rounded-2xl p-4 bg-[var(--s1)]">
    <h2 class="font-semibold">${isEn ? 'Explore other apps' : '也可以看看'}</h2>
    <nav class="flex flex-wrap gap-3 mt-3 text-sm text-[var(--brand)]">
      ${item.apps.map(([app, name]) => `<a href="/p/${encodeURIComponent(app)}${lang}">${escHtml(name)}</a>`).join('')}
      <a href="/guides/${item.guide[0]}${lang}">${escHtml(item.guide[isEn ? 2 : 1])}</a>
      <a href="/pack?preset=${item.key}${isEn ? '&amp;lang=en' : ''}">${isEn ? 'Preview pack' : '预览装机单'} · ${item[isEn ? 'en' : 'zh']}</a>
      <a href="/packages${lang}">${isEn ? 'Search catalog' : '搜索软件库'}</a>
    </nav>
  </section>`;
}

type ShellNav = 'home' | 'packages' | 'queue' | 'pack' | 'following';

function renderIsomorphicShell(opts: {
  activeNav: ShellNav;
  isEn: boolean;
  altLangHref: string;
  mainHtml: string;
}): string {
  const { activeNav, isEn, altLangHref, mainHtml } = opts;
  const langSuffix = isEn ? '?lang=en' : '';
  const navDefs: Array<{ key: ShellNav; href: string; label: string }> = [
    { key: 'home', href: `/${langSuffix}`, label: isEn ? 'Home' : '首页' },
    { key: 'packages', href: `/packages${langSuffix}`, label: isEn ? 'Software' : '软件库' },
    { key: 'queue', href: `/queue${langSuffix}`, label: isEn ? 'Queue Radar' : '队列雷达' },
    { key: 'pack', href: `/pack${langSuffix}`, label: isEn ? 'Setup Pack' : '装机清单' }
  ];
  if (activeNav === 'following') navDefs.push({
    key: 'following', href: '/?view=following' + (isEn ? '&amp;lang=en' : ''), label: isEn ? 'Following' : '我的跟踪'
  });

  const desktopNavHtml = navDefs
    .map((n) => {
      const active = n.key === activeNav;
      return `<a href="${n.href}" class="px-3 py-1.5 rounded-lg" style="background:${active ? 'var(--s1)' : 'transparent'};color:${active ? 'var(--ink)' : 'var(--muted)'};font-weight:${active ? 600 : 500}">${n.label}</a>`;
    })
    .join('');

  return `<div class="min-h-screen flex flex-col text-[14px] antialiased pb-20 md:pb-0">
    <header class="sticky top-0 z-30 backdrop-blur-md" style="background:color-mix(in srgb, var(--s0) 86%, transparent);border-bottom:1px solid var(--line)">
      <div class="max-w-6xl mx-auto px-4 sm:px-5 h-14 flex items-center gap-2.5 sm:gap-4">
        <a href="/${langSuffix}" class="shrink-0">
          <span class="inline-flex items-center gap-2 sm:gap-2.5 select-none">
            <svg viewBox="2 8 216 202" fill="none" class="w-7 h-7 sm:w-8 sm:h-8 shrink-0" aria-hidden="true">
              <path d="${LOGO_UPPER_PATH}" fill="var(--body)" />
              <path d="${LOGO_LOWER_PATH}" fill="var(--body)" />
              <path d="${LOGO_FIN_PATH}" fill="#318EFD" />
            </svg>
            <span class="text-[15px] sm:text-[17px] tracking-[-0.02em] leading-none whitespace-nowrap">
              <strong class="font-bold">WinGet</strong> <span class="font-normal">Pulse</span>
            </span>
          </span>
        </a>
        <nav class="hidden md:flex items-center gap-1 ml-3 text-[13px]">${desktopNavHtml}</nav>
        <div class="flex-1"></div>
        <div class="hidden sm:flex items-center gap-2 h-8 pl-3 pr-1.5 rounded-lg text-[12px]" style="background:var(--s1);color:var(--muted);border:1px solid var(--line)">
          <span>${isEn ? 'Search…' : '搜索…'}</span>
          <kbd class="mono px-1.5 py-0.5 rounded text-[11px]" style="background:var(--s0);border:1px solid var(--line)">⌘K</kbd>
        </div>
        <a href="${escHtml(altLangHref)}" class="h-8 px-2 rounded-lg text-[12px] font-semibold mono inline-flex items-center" style="border:1px solid var(--line);color:var(--muted)">${isEn ? '中' : 'EN'}</a>
        <a href="/pack${langSuffix}" class="hidden sm:inline-flex items-center h-8 px-3 rounded-lg text-[12px] font-semibold text-white" style="background:var(--brand)">${isEn ? 'Pack' : '装机单'}</a>
      </div>
    </header>
    <main class="flex-1">${mainHtml}</main>
    <footer class="max-w-6xl w-full mx-auto px-4 sm:px-5 py-8 flex flex-wrap items-center justify-between gap-3 text-[12px]" style="color:var(--muted);border-top:1px solid var(--line)">
      <span><b style="color:var(--ink)">WinGet</b> Pulse · ${isEn ? 'Real-time Windows Package Manager Catalog &amp; PR Pipeline' : '实时追踪 Windows Package Manager 软件库与审核队列'}</span>
      <div class="flex flex-wrap items-center gap-4 mono">
        <a href="/updates${langSuffix}">${isEn ? 'Updates' : '近期更新'}</a>
        <a href="/guides${langSuffix}">${isEn ? 'Guides' : '选包指南'}</a>
        <a href="https://github.com/zktww/winget-pulse" target="_blank" rel="noreferrer">GitHub ↗</a>
        <a href="https://github.com/microsoft/winget-pkgs/pulls" target="_blank" rel="noreferrer">winget-pkgs ↗</a>
      </div>
    </footer>
  </div>`;
}

function toSchemaAppCategory(category: string): string {
  switch (category) {
    case 'dev':
      return 'DeveloperApplication';
    case 'productivity':
      return 'BusinessApplication';
    case 'utility':
      return 'UtilitiesApplication';
    case 'media':
      return 'MultimediaApplication';
    default:
      return 'DesktopEnhancementApplication';
  }
}

function scriptJson(value: unknown) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function escHtml(raw: string | number | null | undefined): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function catalogCategoryLinks(locale: 'en' | 'zh', active?: string): string {
  return CATALOG_CATEGORIES.map(c =>
    `<a href="${escHtml(catalogPath(c.id, 1, locale))}"${active === c.id ? ' aria-current="page"' : ''} class="px-3 py-1.5 rounded-full" style="background:var(--s1)">${escHtml(c[locale])}</a>`
  ).join('');
}

function catalogPagination(category: string | undefined, page: number, totalPages: number, locale: 'en' | 'zh') {
  if (totalPages < 2) return '';
  const isEn = locale === 'en';
  const link = (n: number, label: string, rel?: 'prev' | 'next') =>
    `<a href="${escHtml(catalogPath(category, n, locale))}"${rel ? ` rel="${rel}"` : ''} class="rounded-lg px-3 py-2" style="background:var(--s1)">${label}</a>`;
  return `<nav aria-label="${isEn ? 'Catalog pages' : '软件库分页'}" class="mt-6 flex items-center flex-wrap gap-2">
    ${page > 1 ? link(page - 1, isEn ? '← Prev' : '← 上一页', 'prev') : ''}
    ${catalogPageNumbers(page, totalPages).map(n => n === page
      ? `<span aria-current="page" class="px-3 font-bold">${n}</span>`
      : link(n, String(n))).join('')}
    ${page < totalPages ? link(page + 1, isEn ? 'Next →' : '下一页 →', 'next') : ''}
  </nav>`;
}

let cachedShellTemplate: string | null = null;

function getHtmlShell(): string {
  if (cachedShellTemplate) return cachedShellTemplate;

  const candidates = [
    path.join(resolveBundledDataDir(), 'index-shell.html'),
    path.resolve(process.cwd(), 'dist/app-shell.html'),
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

  cachedShellTemplate = `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <!-- WP_SEO_HEAD_START -->
    <title>WinGet Pulse — 选对 Windows 软件，跟踪版本收录</title>
    <!-- WP_SEO_HEAD_END -->
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="icon" type="image/png" sizes="192x192" href="/icon-light-192.png" media="(prefers-color-scheme: light)" />
    <link rel="icon" type="image/png" sizes="192x192" href="/icon-dark-192.png" media="(prefers-color-scheme: dark)" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/site.webmanifest" />
    <meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#051026" media="(prefers-color-scheme: dark)" />
    <script>try{var t=localStorage.getItem('wp-theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme:dark)').matches))document.documentElement.classList.add('dark')}catch(e){}</script>
    <link rel="stylesheet" crossorigin href="/assets/app.css" />
    <script type="module" crossorigin src="/assets/app.js"></script>
  </head>
  <body class="antialiased">
    <div id="root"><!-- WP_SSR_ROOT_START --><!-- WP_SSR_ROOT_END --></div>
  </body>
</html>`;
  return cachedShellTemplate;
}

export function resetHtmlShellCacheForTests(): void {
  cachedShellTemplate = null;
}

function withTimeout<T, F = T>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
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
  searchParams: URLSearchParams,
  buildInteractiveShell = false
): Promise<{ html: string; status: number; noStore: boolean }> {
  const cleanPath = (rawRoute.startsWith('/') ? rawRoute : `/${rawRoute}`).replace(/\/+$/, '') || '/';
  const isEn = searchParams.get('lang')?.toLowerCase() === 'en';

  let title = isEn
    ? 'WinGet Pulse — Find Windows apps and track WinGet releases'
    : 'WinGet Pulse — 选对 Windows 软件，跟踪版本收录';
  let description = isEn
    ? 'Compare software versions, copy precise WinGet commands, follow a release from review to publication and prepare a setup pack for your next PC.'
    : '查清 WinGet 当前收录的版本，复制安装命令，跟踪新版从审核到收录的进度，也能为新电脑准备装机清单。';
  let canonical = `${SITE_ORIGIN}${cleanPath}`;
  let ogImage = `${SITE_ORIGIN}/og-banner.png`;
  let ssrBodyHtml = '';
  const graphNodes: Record<string, unknown>[] = [
    {
      '@type': 'WebSite',
      '@id': `${SITE_ORIGIN}/#website`,
      url: `${SITE_ORIGIN}/`,
      name: 'WinGet Pulse',
      inLanguage: isEn ? 'en' : 'zh-CN',
      potentialAction: {
        '@type': 'SearchAction',
        target: {
          '@type': 'EntryPoint',
          urlTemplate: `${SITE_ORIGIN}/packages?q={search_term_string}`
        },
        'query-input': 'required name=search_term_string'
      }
    }
  ];
  let status = 200;
  let robotsMeta = '';
  const langSuffix = isEn ? '?lang=en' : '';
  let activeNav: ShellNav = 'home';
  let noStore = false;

  if (buildInteractiveShell) {
    // One file per route and language. Never bake a visitor's query or pack IDs
    // into shared HTML, GA bootstrap data or structured metadata.
    if (cleanPath !== '/pack' && cleanPath !== '/packages') throw new Error('Invalid interactive route');
    const pack = cleanPath === '/pack';
    activeNav = pack ? 'pack' : 'packages';
    const heading = pack ? (isEn ? 'Shared setup pack' : '分享的装机清单')
      : (isEn ? 'Catalog results' : '软件筛选结果');
    title = heading + ' — WinGet Pulse';
    description = pack ? (isEn ? 'Open the shared list to review apps before installing.' : '查看分享的软件清单，确认后再安装。')
      : (isEn ? 'Browse matching Windows packages and installation commands.' : '查看匹配的 Windows 软件与安装命令。');
    robotsMeta = '<meta name="robots" content="noindex, follow" />';
    ssrBodyHtml = `<section data-pulse-shell="${activeNav}" class="max-w-6xl mx-auto px-4 sm:px-5 py-8">
      <h1 class="text-2xl font-bold">${heading}</h1><p class="my-3">${description}</p>
      <div class="skeleton rounded-xl h-20" role="status" aria-label="${isEn ? 'Loading' : '加载中'}"></div>
      <noscript>${isEn ? 'Enable JavaScript to open this link.' : '请启用 JavaScript 以打开此链接。'}
        <a href="${cleanPath}${langSuffix}">${isEn ? 'Browse all' : '浏览全部'}</a></noscript></section>`;
  } else if (cleanPath === '/following' || (cleanPath === '/' && searchParams.get('view') === 'following')) {
    // No catalog lookup or personal data in this shell. Only the browser can
    // tell whether there are follows, so avoid rendering a false empty state.
    activeNav = 'following';
    noStore = true;
    const heading = isEn ? 'Following' : '我的跟踪';
    title = heading + ' — WinGet Pulse';
    description = isEn ? 'Your followed apps and pull requests are saved only in this browser.'
      : '你跟踪的软件和 PR 仅保存在此浏览器中。';
    canonical = SITE_ORIGIN + '/?view=following';
    robotsMeta = '<meta name="robots" content="noindex, follow" />';
    ssrBodyHtml = `<section class="max-w-6xl mx-auto px-4 sm:px-5 py-6 sm:py-10">
      <h1 class="text-2xl font-bold mb-5">${heading}</h1>
      <div class="rounded-2xl p-5 border border-[var(--line)]">
        <p class="text-sm text-[var(--muted)]">${description}</p>
        <div role="status" class="mt-3 h-16 skeleton rounded-xl" aria-label="${isEn ? 'Loading follows' : '正在读取跟踪记录'}"></div>
        <noscript>${isEn ? 'Enable JavaScript to view your follows.' : '请启用 JavaScript 查看跟踪记录。'}</noscript>
      </div>
    </section>`;
  } else if (cleanPath === '/') {
    activeNav = 'home';
    const [popular, shardMeta] = await Promise.all([
      getPopularPackagesFast(24),
      getSitemapShardMeta()
    ]);
    // The same four topics exposed by the interactive discovery shelf.
    // Keep the links visible without JS and describe only content on this page.
    const featured = picks.map(({ guide }) => ({
      href: `/guides/${guide[0]}${langSuffix}`,
      name: guide[isEn ? 2 : 1]
    }));
    graphNodes.push({
      '@type': 'ItemList',
      name: isEn ? 'Package guides' : '选包指南',
      itemListElement: featured.map(({ href, name }, i) => ({
        '@type': 'ListItem', position: i + 1, name, url: SITE_ORIGIN + href
      }))
    });
    const popCards = popular
      .map(
        (p) =>
          `<a href="/p/${encodeURIComponent(p.id)}${langSuffix}" class="rounded-2xl p-3.5 block" style="background:var(--s1)">
            <div class="font-semibold truncate">${escHtml(p.name)}</div>
            <div class="mono text-[12px] truncate mt-0.5" style="color:var(--muted)">${escHtml(p.id)}${p.latestVersion ? ` · v${escHtml(p.latestVersion)}` : ''}</div>
          </a>`
      )
      .join('');
    const presetCards = PRESET_PACKS.map(
      (p) =>
        `<a href="/pack?preset=${encodeURIComponent(p.key)}${isEn ? '&amp;lang=en' : ''}" class="rounded-2xl p-4 block" style="background:var(--s1)">
          <div class="font-semibold">${escHtml(p.emoji)} ${escHtml(isEn ? p.titleEn : p.titleZh)} (${p.ids.length})</div>
          <div class="text-[12px] mt-1" style="color:var(--muted)">${escHtml(isEn ? p.descEn : p.descZh)}</div>
        </a>`
    ).join('');

    ssrBodyHtml = `<section class="hero-glow">
        <div class="max-w-3xl mx-auto px-4 sm:px-5 pt-12 sm:pt-16 pb-9 sm:pb-11 text-center">
          <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[12px] mb-5 sm:mb-6 tint-brand">
            <span class="w-1.5 h-1.5 rounded-full" style="background:var(--brand)"></span>
            <span>${isEn ? `Tracking ${shardMeta.totalPackages.toLocaleString('en-US')} Windows apps` : `正在追踪 ${shardMeta.totalPackages.toLocaleString('en-US')} 个官方软件`}</span>
          </div>
          <h1 class="text-[32px] sm:text-[46px] font-bold leading-[1.14] tracking-[-0.03em]">${
            isEn
              ? `Find Windows apps. Track <span style="color:var(--brand)">WinGet</span> releases.`
              : `选对 Windows 软件，跟踪<span style="color:var(--brand)">版本收录</span>。`
          }</h1>
          <p class="mt-3.5 sm:mt-4 text-[14px] sm:text-[15px] max-w-xl mx-auto" style="color:var(--muted)">${escHtml(description)}</p>
          <div class="mt-7 sm:mt-8 w-full flex items-center gap-3 h-13 sm:h-14 px-4 sm:px-5 rounded-2xl text-left text-[14px] sm:text-[15px]" style="background:var(--s0);border:1.5px solid var(--line)">
            <span class="text-[18px] shrink-0" style="color:var(--brand)">⌕</span>
            <span class="flex-1 truncate" style="color:var(--muted)">${isEn ? 'Search software, package ID, PR (#482214), or @author' : '搜软件名、包 ID、PR 号 (#482214) 或 @用户名'}</span>
          </div>
          <nav class="mt-4 flex flex-wrap items-center justify-center gap-2 text-[12px]">
            <a href="/packages${langSuffix}" class="px-2.5 py-1 rounded-full font-medium" style="color:var(--brand);background:var(--s1)">${isEn ? 'All Apps →' : '全部软件库 →'}</a>
            <a href="/guides${langSuffix}" class="px-2.5 py-1 rounded-full font-semibold tint-brand">${isEn ? 'Package guides' : '选包指南'}</a>
            <a href="/updates${langSuffix}" class="px-2.5 py-1 rounded-full font-semibold tint-brand">${isEn ? 'Updates · RSS' : '近期更新 · RSS'}</a>
            ${catalogCategoryLinks(isEn ? 'en' : 'zh')}
            <a href="/queue${langSuffix}" class="px-2.5 py-1 rounded-full" style="background:var(--s1)">${isEn ? 'Queue Radar' : 'PR 队列雷达'}</a>
            <a href="/pack${langSuffix}" class="px-2.5 py-1 rounded-full" style="background:var(--s1)">${isEn ? 'Setup Pack' : '批量装机清单'}</a>
            <a href="/pr/482214${langSuffix}" class="px-2.5 py-1 rounded-full mono" style="background:var(--s1)">#482214</a>
          </nav>
        </div>
      </section>
      <section class="max-w-6xl mx-auto px-4 sm:px-5 py-6">
        <div class="flex items-center justify-between mb-3">
          <h2 class="text-[15px] font-bold">${isEn ? 'Package guides' : '选包指南'}</h2>
          <a href="/guides${langSuffix}" class="text-[12px]" style="color:var(--brand)">${isEn ? 'All guides →' : '全部指南 →'}</a>
        </div>
        <nav class="grid sm:grid-cols-2 lg:grid-cols-4 gap-3" aria-label="${isEn ? 'Package guides' : '选包指南'}">
          ${featured.map(({ href, name }) => `<a href="${href}" class="rounded-2xl p-3.5 tint-brand font-semibold">${escHtml(name)}</a>`).join('')}
        </nav>
      </section>
      <section class="max-w-6xl mx-auto px-4 sm:px-5 py-6">
        <div class="flex items-center justify-between mb-3">
          <h2 class="text-[15px] font-bold">${isEn ? 'Curated Windows Setup Packs (.winget DSC / UniGetUI / PowerShell)' : '精选 Windows 场景装机方案 (.winget DSC / UniGetUI / 一行直装)'}</h2>
          <a href="/pack${langSuffix}" class="text-[12px]" style="color:var(--brand)">${isEn ? 'Custom Builder →' : '自定义装机单 →'}</a>
        </div>
        <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">${presetCards}</div>
      </section>
      <section class="max-w-6xl mx-auto px-4 sm:px-5 py-6">
        <h2 class="text-[15px] font-bold mb-3">${isEn ? 'Popular Windows Packages on WinGet' : '热门 Windows 官方收录软件'}</h2>
        <div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">${popCards}</div>
      </section>`;
  } else if (cleanPath.startsWith('/p/')) {
    activeNav = 'packages';
    const pkgId = safeDecode(cleanPath.slice(3)).replace(/\/+$/, '');
    const focus = releaseFocus(searchParams);
    const target = isValidWinGetPackageId(pkgId)
      ? await getPackageBadgeTarget(pkgId, focus.pr)
      : { pkg: null, inflightPr: null };
    const pkg = target.pkg;
    const inflightPr = target.inflightPr;
    const resolvedId = pkg?.id ?? inflightPr?.packageId ?? pkgId;
    canonical = `${SITE_ORIGIN}/p/${encodeURIComponent(resolvedId)}`;
    ogImage = `${SITE_ORIGIN}/og/pkg/${encodeURIComponent(resolvedId)}.png`;

    if (pkg) {
      const ver = pkg.latestVersion ? `v${pkg.latestVersion}` : isEn ? 'Unlisted' : '待收录';
      const related = await getRelatedPackagesFast(pkg);
      const catText = catalogHeading(pkg.category, isEn ? 'en' : 'zh');
      const categoryUrl = catalogPath(pkg.category, 1, isEn ? 'en' : 'zh');

      const release = selectRelease({
        package: pkg, linkedPr: inflightPr ?? undefined, inflightPrs: [], recentMergedPrs: []
      }, focus);
      const releaseText = release.target
        ? ` · ${isEn ? 'Target' : '目标'} ${release.target} · ${releaseLabel(release.state, isEn ? 'en' : 'zh')}` : '';
      const install = installCommand(pkg.id, pkg.latestVersion);
      const check = queryVersionsCommand(pkg.id) ?? pkg.id;
      const upgrade = installCommand(pkg.id, pkg.latestVersion, {upgrade:true});
      title = `${pkg.name} (${pkg.id}) ${ver}${releaseText} — WinGet Pulse`;
      description = isEn
        ? `WinGet catalog · ${pkg.name} ${ver} by ${pkg.publisher}${releaseText}. Compare releases, check local availability, and copy commands.`
        : `WinGet 目录 · ${pkg.name} ${ver}（${pkg.publisher}）${releaseText}。核对本机源中的可用版本，查看历史清单和安装参数。`;

      graphNodes.push(
        {
          '@type': 'SoftwareApplication',
          name: pkg.name,
          identifier: pkg.id,
          operatingSystem: 'Windows 10, Windows 11',
          softwareVersion: pkg.latestVersion ?? undefined,
          applicationCategory: toSchemaAppCategory(pkg.category),
          keywords: pkg.tags.length > 0 ? pkg.tags.join(', ') : undefined,
          author: { '@type': 'Organization', name: pkg.publisher },
          description,
          url: canonical + langSuffix
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'WinGet Pulse', item: `${SITE_ORIGIN}/${langSuffix}` },
            { '@type': 'ListItem', position: 2, name: catText, item: SITE_ORIGIN + categoryUrl },
            { '@type': 'ListItem', position: 3, name: `${pkg.name} (${pkg.id})`, item: canonical + langSuffix }
          ]
        }
      );

      // Native GET forms keep filters usable without JS and avoid publishing
      // a separate crawlable URL for every tag, command, publisher and pack.
      const langField = isEn ? '<input type="hidden" name="lang" value="en" />' : '';
      const [packKey] = packParams([pkg.id]).keys();
      const cmdTagsHtml = [
        ...pkg.commands.map(
          (c) =>
            `<button type="submit" name="command" value="${escHtml(c)}" class="px-2.5 py-1 rounded-lg text-[11.5px] mono tint-brand cursor-pointer">&gt;_ ${escHtml(c)}</button>`
        ),
        ...pkg.tags.map(
          (t) =>
            `<button type="submit" name="q" value="${escHtml(t)}" class="px-2.5 py-1 rounded-lg text-[11.5px] mono cursor-pointer" style="background:var(--s1);color:var(--muted)">#${escHtml(t)}</button>`
        )
      ].join('');

      const relCards = related
        .map(
          (r) =>
            `<a href="/p/${encodeURIComponent(r.id)}${langSuffix}" class="rounded-2xl p-3.5 block" style="background:var(--s1)">
              <div class="font-semibold truncate">${escHtml(r.name)}</div>
              <div class="mono text-[12px] truncate mt-0.5" style="color:var(--muted)">${escHtml(r.id)}${r.latestVersion ? ` · v${escHtml(r.latestVersion)}` : ''}</div>
            </a>`
        )
        .join('');

      ssrBodyHtml = `<div class="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-6">
        <nav aria-label="Breadcrumb" class="text-[12px] flex flex-wrap items-center gap-1.5" style="color:var(--muted)">
          <a href="/${langSuffix}">${isEn ? 'Home' : '首页'}</a> <span>/</span>
          <a href="${escHtml(categoryUrl)}">${escHtml(catText)}</a> <span>/</span>
          <span class="mono truncate">${escHtml(pkg.id)}</span>
        </nav>
        <div>
          <h1 class="text-[26px] sm:text-[32px] font-bold tracking-[-0.02em] leading-tight">${escHtml(pkg.name)} <span class="text-[15px] font-normal mono" style="color:var(--muted)">(${escHtml(pkg.id)})</span></h1>
          <p class="mt-2 text-[13px]" style="color:var(--muted)">${escHtml(pkg.publisher)} · ${escHtml(ver)}${pkg.moniker ? ` · moniker: ${escHtml(pkg.moniker)}` : ''}</p>
          <p class="mt-3 text-[14px] max-w-2xl leading-relaxed">${escHtml(description)}</p>
        </div>
        <div class="rounded-2xl px-4 py-3.5 mono text-[13px]" style="background:#051026;color:#F1F5F9">
          <code>${escHtml(install ?? check)}</code>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div class="rounded-2xl p-4" style="background:var(--s1)">
            <div class="text-[11px]" style="color:var(--muted)">${isEn ? 'Publisher' : '发行商'}</div>
            <form method="get" action="/packages">
              <button type="submit" name="publisher" value="${escHtml(pkg.publisher)}" class="mt-1 font-semibold text-[14px] block max-w-full truncate cursor-pointer" style="color:var(--brand)">${escHtml(pkg.publisher)}</button>
              ${langField}
            </form>
          </div>
          <div class="rounded-2xl p-4" style="background:var(--s1)">
            <div class="text-[11px]" style="color:var(--muted)">${isEn ? 'Catalog version' : '目录版本'}</div>
            <div class="mt-1 font-semibold mono text-[14px] truncate">${escHtml(ver)}</div>
          </div>
          <div class="rounded-2xl p-4" style="background:var(--s1)">
            <div class="text-[11px]" style="color:var(--muted)">${isEn ? 'Category' : '软件分类'}</div>
            <div class="mt-1 font-semibold text-[14px] truncate">${escHtml(catText)}</div>
          </div>
          <div class="rounded-2xl p-4" style="background:var(--s1)">
            <div class="text-[11px]" style="color:var(--muted)">${isEn ? 'CLI Alias / Commands' : '终端别名 / 命令'}</div>
            <div class="mt-1 font-semibold mono text-[14px] truncate">${escHtml(pkg.commands[0] ?? pkg.moniker ?? pkg.id.split('.').pop() ?? pkg.id)}</div>
          </div>
        </div>
        <section class="rounded-2xl p-5 space-y-2.5" style="background:var(--s1)">
          <h2 class="text-[14px] font-bold">${isEn ? 'Check local availability' : '本机核对'}</h2>
          <div class="space-y-1.5 text-[12.5px] mono">
            <div><code>${escHtml(check)}</code></div>
            ${upgrade ? `<div>${isEn ? 'Upgrade' : '升级已装版本'} · <code>${escHtml(upgrade)}</code></div>` : ''}
            <form method="get" action="/pack">
              <button type="submit" name="${packKey}" value="${escHtml(pkg.id)}" class="cursor-pointer" style="color:var(--brand)">${isEn ? 'Preview a setup pack with this app' : '预览包含此软件的装机单'} →</button>
              ${langField}
            </form>
          </div>
        </section>
        ${cmdTagsHtml ? `<form method="get" action="/packages" class="flex flex-wrap items-center gap-1.5">${cmdTagsHtml}${langField}</form>` : ''}
        ${guidesForPackage(pkg.id).map(g => `<p><a href="/guides/${g.slug}${langSuffix}" class="text-[var(--brand)]">${escHtml(g.title[isEn ? 'en' : 'zh'])} →</a></p>`).join('')}
        ${relCards ? `<section class="pt-2"><h2 class="text-[15px] font-bold mb-3">${isEn ? `Packages related to ${escHtml(pkg.name)}` : `与 ${escHtml(pkg.name)} 相关的软件包`}</h2><div class="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">${relCards}</div></section>` : ''}
      </div>`;
    } else if (inflightPr) {
      const state = inflightPr.publication
        ? publicationLabel(inflightPr.publication, isEn ? 'en' : 'zh')
        : (isEn ? 'In review' : '审核中');
      title = `${inflightPr.packageId} · ${state} · PR #${inflightPr.prNumber} | WinGet Pulse`;
      description = isEn
        ? `${inflightPr.packageId} is not listed in this catalog snapshot. PR #${inflightPr.prNumber} · ${state}.`
        : `本次目录快照尚未收录 ${inflightPr.packageId}。PR #${inflightPr.prNumber} · ${state}。`;
      ssrBodyHtml = `<div class="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-4">
        <h1 class="text-[26px] sm:text-[30px] font-bold mono">${escHtml(inflightPr.packageId)}</h1>
        <p class="text-[14px]" style="color:var(--muted)">${escHtml(description)}</p>
        <p><a href="/pr/${inflightPr.prNumber}${langSuffix}" class="font-semibold" style="color:var(--brand)">${isEn ? `Inspect PR #${inflightPr.prNumber} Queue Progress →` : `查看 PR #${inflightPr.prNumber} 实时审核排队进度 →`}</a></p>
        ${inflightPr.lane === 'newpkg' && inflightPr.stage !== 'blocked' && inflightPr.publication !== 'closed'
          ? relatedTools(inflightPr.packageId, isEn) : ''}
      </div>`;
    } else {
      status = 404;
      robotsMeta = '<meta name="robots" content="noindex, follow" />';
      title = isEn
        ? `Package Not Found: ${pkgId} | WinGet Pulse`
        : `未找到软件包：${pkgId} | WinGet Pulse`;
      description = isEn
        ? `${pkgId} was not found in the official Microsoft WinGet catalog or active PR queue.`
        : `微软官方 WinGet 软件库与当前在审 PR 队列中均未找到 ${pkgId}。`;
      ssrBodyHtml = `<div class="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-4">
        <h1 class="text-[24px] sm:text-[28px] font-bold">${escHtml(isEn ? `Package not found: ${pkgId}` : `未找到软件包：${pkgId}`)}</h1>
        <p class="text-[14px]" style="color:var(--muted)">${escHtml(description)}</p>
        <p><a href="/packages${langSuffix}" style="color:var(--brand)">${isEn ? 'Browse All 16,800+ Packages →' : '浏览 16,800+ 全量软件库 →'}</a></p>
      </div>`;
    }
  } else if (cleanPath.startsWith('/pr/')) {
    activeNav = 'queue';
    const numStr = cleanPath.slice(4).replace(/[^0-9]/g, '');
    const prNum = Number(numStr);
    canonical = `${SITE_ORIGIN}/pr/${numStr || '0'}`;
    if (Number.isInteger(prNum) && prNum > 0) {
      ogImage = `${SITE_ORIGIN}/og/pr/${prNum}.png`;
    }

    const SEO_TIMEOUT = Symbol('seo-timeout');
    if (!Number.isInteger(prNum) || prNum <= 0) {
      status = 404;
      robotsMeta = '<meta name="robots" content="noindex, follow" />';
      title = isEn ? 'Invalid PR Number | WinGet Pulse' : '无效的 PR 编号 | WinGet Pulse';
      description = isEn
        ? 'Please provide a valid pull request number from microsoft/winget-pkgs.'
        : '请输入有效的 microsoft/winget-pkgs Pull Request 编号。';
      ssrBodyHtml = `<div class="max-w-4xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-4">
        <h1 class="text-[24px] font-bold">${escHtml(isEn ? 'Invalid PR Number' : '无效的 PR 编号')}</h1>
        <p><a href="/queue${langSuffix}" style="color:var(--brand)">${isEn ? 'Open Queue Radar →' : '返回队列雷达 →'}</a></p>
      </div>`;
    } else {
      const diagOrTimeout = await withTimeout(getPrDiagnosis(prNum), githubTimeout(2400), SEO_TIMEOUT);
      if (diagOrTimeout === SEO_TIMEOUT) throw new UpstreamUnavailable();
      if (diagOrTimeout === null) {
        status = 404;
        robotsMeta = '<meta name="robots" content="noindex, follow" />';
        title = isEn
          ? `PR #${prNum} Not Found | WinGet Pulse`
          : `未找到 PR #${prNum} | WinGet Pulse`;
        description = isEn
          ? `Pull Request #${prNum} does not exist in microsoft/winget-pkgs.`
          : `microsoft/winget-pkgs 仓库中不存在编号为 #${prNum} 的 Pull Request。`;
        ssrBodyHtml = `<div class="max-w-4xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-4">
          <h1 class="text-[24px] sm:text-[28px] font-bold">${escHtml(isEn ? `PR #${prNum} Not Found` : `未找到 PR #${prNum}`)}</h1>
          <p class="text-[14px]" style="color:var(--muted)">${escHtml(description)}</p>
          <p><a href="/queue${langSuffix}" style="color:var(--brand)">${isEn ? 'Browse Live PR Queue →' : '查看实时审核队列雷达 →'}</a></p>
        </div>`;
      } else {
        const pr = diagOrTimeout.pr;
        const hasValidPrPkg = isValidWinGetPackageId(pr.packageId);
        const displayPkgLabel = hasValidPrPkg ? pr.packageId : pr.title;
        const language = isEn ? 'en' : 'zh';
        const stages = {
          blocked: isEn ? 'Needs attention' : '需要处理',
          validating: isEn ? 'Validating' : '自动验证中',
          moderator: isEn ? 'Queued' : '等待审核',
          publishing: isEn ? 'Approved' : '审核通过'
        };
        const rankPart = pr.publication ? publicationLabel(pr.publication, language)
          : pr.queueRank && pr.laneTotal
            ? `${pr.rankSource === 'estimated' ? '≈' : ''}#${pr.queueRank.toLocaleString('en-US')}/${pr.laneTotal.toLocaleString('en-US')}`
            : stages[pr.stage];
        noStore = !!diagOrTimeout.etaPending;
        const reference = diagOrTimeout.newPackageEta &&
          referenceText(diagOrTimeout.newPackageEta, language, diagOrTimeout.etaPending);
        const eta = reference ? reference.value : pr.publication ? publicationLabel(pr.publication, language)
          : pr.etaMinMinutes == null ? (isEn ? 'Unavailable' : '暂无预测')
          : isEn ? `${pr.etaMinMinutes}–${pr.etaMaxMinutes} min` : formatEtaRangeZh(pr);
        const target = `${displayPkgLabel} ${hasValidPrPkg ? (pr.targetVersion ?? '') : ''}`.trim();
        title = `${isEn ? 'PR ' : ''}#${pr.prNumber} ${target} · ${rankPart} | WinGet Pulse`;
        description = isEn
          ? `Review status for ${target} by @${pr.author} in microsoft/winget-pkgs · ${rankPart}.`
          : `${target} · ${rankPart}。查看 @${pr.author} 提交的 microsoft/winget-pkgs PR #${pr.prNumber} 审核详情。`;

        graphNodes.push({
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'WinGet Pulse', item: `${SITE_ORIGIN}/` },
            { '@type': 'ListItem', position: 2, name: isEn ? 'Queue Radar' : '队列雷达', item: `${SITE_ORIGIN}/queue` },
            { '@type': 'ListItem', position: 3, name: `PR #${pr.prNumber}`, item: canonical }
          ]
        });

        const pkgLinkHtml = hasValidPrPkg
          ? `<a href="/p/${encodeURIComponent(pr.packageId)}${langSuffix}" style="color:var(--brand)">${escHtml(pr.packageId)}</a> · `
          : `<span>${escHtml(pr.title)}</span> · `;

        ssrBodyHtml = `<div class="max-w-4xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-5">
          <nav aria-label="Breadcrumb" class="text-[12px] flex items-center gap-1.5" style="color:var(--muted)">
            <a href="/${langSuffix}">${isEn ? 'Home' : '首页'}</a> <span>/</span>
            <a href="/queue${langSuffix}">${isEn ? 'Queue Radar' : '队列雷达'}</a> <span>/</span>
            <span class="mono">#${pr.prNumber}</span>
          </nav>
          <div>
            <h1 class="text-[24px] sm:text-[28px] font-bold tracking-[-0.02em]">PR #${pr.prNumber} · ${escHtml(displayPkgLabel)}${hasValidPrPkg && pr.targetVersion ? ` v${escHtml(pr.targetVersion)}` : ''}</h1>
            <p class="mt-2 text-[13px]" style="color:var(--muted)">
              ${pkgLinkHtml}<a href="/@${encodeURIComponent(pr.author)}${langSuffix}">@${escHtml(pr.author)}</a> · <a href="${escHtml(pr.htmlUrl)}" target="_blank" rel="noreferrer">GitHub PR ↗</a>
            </p>
          </div>
          <div class="grid sm:grid-cols-2 gap-4">
            <div class="rounded-3xl p-5 sm:p-6" style="background:var(--s1)">
              <div class="text-[12px]" style="color:var(--muted)">${isEn ? 'Queue Position (FIFO)' : '同轨排队位次 (FIFO)'}</div>
              <div class="text-[28px] font-bold mono num mt-1">${escHtml(rankPart)}</div>
            </div>
            <div class="rounded-3xl p-5 sm:p-6" style="background:var(--s1)">
              <div class="text-[12px]" style="color:var(--muted)">${reference?.label ?? (pr.publication ? (isEn ? 'Publication' : '发布状态') : (isEn ? 'Estimated wait' : '预计剩余时间'))}</div>
              <div class="text-[24px] font-bold mono num mt-1">${escHtml(eta)}</div>
              ${reference?.date ? `<p class="text-[13px] mt-2">${escHtml(reference.date)} ${isEn ? 'UTC' : '北京时间'} · ${isEn ? 'Confidence' : '可信度'} ${reference.confidence} · ${diagOrTimeout.newPackageEta!.samples}/${diagOrTimeout.newPackageEta!.totalSamples} ${isEn ? 'comparable merges' : '个可比样本'}</p>` : ''}
            </div>
          </div>
          ${hasValidPrPkg && pr.lane === 'newpkg' && !pr.publishedVersion && !diagOrTimeout.package?.latestVersion &&
            !pr.mergedAt && !pr.publication && pr.stage !== 'blocked' ? relatedTools(pr.packageId, isEn) : ''}
        </div>`;
      }
    }
  } else if (cleanPath.startsWith('/@')) {
    activeNav = 'queue';
    const user = safeDecode(cleanPath.slice(2))
      .replace(/[^A-Za-z0-9-]/g, '')
      .slice(0, 39);
    canonical = `${SITE_ORIGIN}/@${user}`;
    const SEO_TIMEOUT = Symbol('seo-author-timeout');

    if (!user) {
      status = 404;
      robotsMeta = '<meta name="robots" content="noindex, follow" />';
      title = isEn ? 'Contributor Not Found | WinGet Pulse' : '未找到贡献者 | WinGet Pulse';
      description = isEn ? 'Invalid GitHub contributor handle.' : '无效的 GitHub 贡献者用户名。';
      ssrBodyHtml = `<div class="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10"><h1 class="text-[24px] font-bold">${escHtml(title)}</h1></div>`;
    } else {
      const profileOrTimeout = await withTimeout(getAuthorProfile(user), githubTimeout(2200), SEO_TIMEOUT);
      if (profileOrTimeout === SEO_TIMEOUT) throw new UpstreamUnavailable();
      title = isEn
        ? `@${user} — WinGet PR Portfolio & Queue Status | WinGet Pulse`
        : `@${user} 的 WinGet PR 贡献合集 | WinGet Pulse`;
      description = isEn
        ? `Track all open in-flight PRs and recently merged Windows packages submitted by @${user} in microsoft/winget-pkgs.`
        : `一页查看 GitHub 贡献者 @${user} 在 microsoft/winget-pkgs 的全部在途 PR 排队进度与已合并版本记录。`;

      if (
        profileOrTimeout.totalOpenCount === 0 &&
        profileOrTimeout.totalMergedCount === 0
      ) {
        robotsMeta = '<meta name="robots" content="noindex, follow" />';
      }

      graphNodes.push({
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'WinGet Pulse', item: `${SITE_ORIGIN}/` },
          { '@type': 'ListItem', position: 2, name: `@${user}`, item: canonical }
        ]
      });

      const openListHtml =
         profileOrTimeout.openPrs.length > 0
          ? `<section class="space-y-2"><h2 class="text-[15px] font-semibold">${escHtml(isEn ? `Open In-Flight PRs (${profileOrTimeout.totalOpenCount})` : `当前在审 PR (${profileOrTimeout.totalOpenCount})`)}</h2><div class="grid gap-2">${profileOrTimeout.openPrs
              .slice(0, 12)
              .map(
                (p) =>
                  `<a href="/pr/${p.prNumber}${langSuffix}" class="rounded-2xl p-3.5 block" style="background:var(--s1)"><span class="mono font-semibold" style="color:var(--brand)">#${p.prNumber}</span> · <b>${escHtml(isValidWinGetPackageId(p.packageId) ? p.packageId : p.title)}</b>${isValidWinGetPackageId(p.packageId) && p.targetVersion ? ` <span class="mono text-[12px]" style="color:var(--muted)">v${escHtml(p.targetVersion)}</span>` : ''}</a>`
              )
              .join('')}</div></section>`
          : '';

      const mergedListHtml =
         profileOrTimeout.recentMergedPrs.length > 0
          ? `<section class="space-y-2"><h2 class="text-[15px] font-semibold">${escHtml(isEn ? `Recently Merged PRs (${profileOrTimeout.totalMergedCount})` : `最近已合并 PR (${profileOrTimeout.totalMergedCount})`)}</h2><div class="grid gap-2">${profileOrTimeout.recentMergedPrs
              .slice(0, 12)
              .map((m) => {
                const validPkg = isValidWinGetPackageId(m.packageId);
                const href = validPkg
                  ? `/p/${encodeURIComponent(m.packageId)}${langSuffix}`
                  : `/pr/${m.prNumber}${langSuffix}`;
                return `<a href="${href}" class="rounded-2xl p-3.5 block" style="background:var(--s1)"><b>${escHtml(m.packageName ?? (validPkg ? m.packageId : m.title))}</b>${validPkg && m.targetVersion ? ` <span class="mono text-[12px]" style="color:var(--muted)">v${escHtml(m.targetVersion)}</span>` : ''} · <span class="mono text-[12px]" style="color:var(--brand)">#${m.prNumber}</span></a>`;
              })
              .join('')}</div></section>`
          : '';

      ssrBodyHtml = `<div class="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-5">
        <nav aria-label="Breadcrumb" class="text-[12px] flex items-center gap-1.5" style="color:var(--muted)">
          <a href="/${langSuffix}">${isEn ? 'Home' : '首页'}</a> <span>/</span>
          <span class="mono">@${escHtml(user)}</span>
        </nav>
        <div>
          <h1 class="text-[26px] sm:text-[30px] font-bold mono">@${escHtml(user)}</h1>
          <p class="text-[13px] mt-1" style="color:var(--muted)">${escHtml(description)}</p>
        </div>
        ${openListHtml || mergedListHtml ? `${openListHtml}${mergedListHtml}` : `<div class="h-36 w-full rounded-3xl skeleton"></div>`}
      </div>`;
    }
  } else if (cleanPath === '/queue') {
    activeNav = 'queue';
    if (['filter', 'sort', 'q', 'page'].some((k) => searchParams.get(k)?.trim())) {
      robotsMeta = '<meta name="robots" content="noindex, follow" />';
    }
    title = isEn
      ? 'Queue Radar — Live microsoft/winget-pkgs PR Pipeline & Backlog Telemetry | WinGet Pulse'
      : '队列雷达 — microsoft/winget-pkgs 实时审核分布与吞吐趋势 | WinGet Pulse';
    description = isEn
      ? 'Real-time breakdown of open PRs in microsoft/winget-pkgs: fast-lane updates vs. New-Package backlog, 7-day throughput chart, and full-repo FIFO search.'
      : '实时透视全部在审 WinGet PR 的快慢车道分布、近 7 日合并 vs 新提交净积压趋势与全仓搜索分页明细。';
    graphNodes.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'WinGet Pulse', item: `${SITE_ORIGIN}/${langSuffix}` },
        { '@type': 'ListItem', position: 2, name: isEn ? 'Queue Radar' : '队列雷达', item: canonical + langSuffix }
      ]
    });
    ssrBodyHtml = `<div class="max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 class="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">${isEn ? 'Queue Radar' : '队列雷达'}</h1>
          <p class="text-[13px] mt-1" style="color:var(--muted)">${escHtml(description)}</p>
        </div>
        <div class="h-9 w-56 rounded-xl skeleton"></div>
      </div>
      <div class="mt-6 rounded-3xl p-5 sm:p-6 space-y-5" style="background:var(--s1)">
        <div class="h-4 w-full rounded-full skeleton"></div>
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-4">
          <div class="h-12 rounded-xl skeleton"></div>
          <div class="h-12 rounded-xl skeleton"></div>
          <div class="h-12 rounded-xl skeleton"></div>
          <div class="h-12 rounded-xl skeleton"></div>
          <div class="h-12 rounded-xl skeleton"></div>
        </div>
      </div>
      <div class="mt-6 grid md:grid-cols-3 gap-4">
        <div class="md:col-span-2 rounded-3xl p-5 sm:p-6 h-56 skeleton"></div>
        <div class="rounded-3xl p-5 sm:p-6 flex flex-col justify-between" style="background:var(--s1)">
          <div class="space-y-3">
            <div class="h-4 w-28 rounded skeleton"></div>
            <div class="h-16 w-full rounded-xl skeleton"></div>
          </div>
          <p class="text-[12px] mt-4">
            <a href="/pr/482214${langSuffix}" class="font-semibold" style="color:var(--brand)">${isEn ? 'Example: Inspect PR #482214 →' : '示例：查看 #482214 新包排队详情 →'}</a>
            <span style="color:var(--muted)"> · </span>
            <a href="/packages${langSuffix}" style="color:var(--muted)">${isEn ? 'Software Catalog' : '软件库'}</a>
          </p>
        </div>
      </div>
      <div class="mt-6 rounded-3xl p-5 sm:p-6 h-72 skeleton"></div>
    </div>`;
  } else if (cleanPath === '/packages') {
    activeNav = 'packages';
    const locale = isEn ? 'en' : 'zh';
    const requested = searchParams.get('category');
    const category = catalogCategory(requested)?.id;
    const mode = searchParams.get('mode') || 'all';
    const rawPage = searchParams.get('page') ?? '1';
    const page = Number(rawPage);
    const invalid = !isCatalogMode(mode) || (!!requested && requested !== 'all' && !category)
      || !/^\d+$/.test(rawPage) || page < 1 || !Number.isSafeInteger(page * CATALOG_PAGE_SIZE);
    const filtered = ['q', 'publisher', 'command'].some(key => searchParams.get(key)?.trim())
      || mode !== 'all';

    // Arbitrary searches and live PR filters belong to the interactive UI.
    // Do not expose those queries in metadata, trigger GitHub fetches, or show unfiltered cards.
    const hub = invalid || filtered ? null : await getCatalogHubSliceFast(category ?? null, page);
    const totalPages = Math.max(1, Math.ceil((hub?.total ?? 0) / CATALOG_PAGE_SIZE));
    const missing = invalid || (!!hub && page > totalPages);
    const heading = catalogHeading(category, locale);
    const root = catalogPath(category, 1, locale);
    canonical = SITE_ORIGIN + catalogPath(category, missing || filtered ? 1 : page);
    title = catalogTitle(category, page, locale);
    let content = '';
    if (!hub || missing) {
      if (missing) status = 404;
      robotsMeta = '<meta name="robots" content="noindex, follow" />';
      title = missing
        ? (isEn ? 'Catalog page not found | WinGet Pulse' : '未找到软件库页面 | WinGet Pulse')
        : (isEn ? 'Filtered catalog | WinGet Pulse' : '软件库筛选结果 | WinGet Pulse');
      description = missing
        ? (isEn ? 'This catalog page does not exist.' : '此分类或页码不存在。')
        : (isEn ? 'Enable JavaScript to view filtered results.' : '启用 JavaScript 即可查看筛选结果。');
      content = `<a class="mt-6 inline-block underline" href="${escHtml(root)}">${isEn ? 'Browse from page one' : '从第一页开始浏览'}</a>`;
    } else {
      const total = hub.total.toLocaleString('en-US');
      description = isEn
        ? `${heading} · ${total} Windows packages · Page ${page} of ${totalPages}. Check WinGet versions, copy install commands or add apps to a setup pack.`
        : `${heading}共 ${total} 款 Windows 软件，第 ${page} 页，共 ${totalPages} 页。查看 WinGet 收录版本，复制安装命令或加入装机单。`;
      graphNodes.push({
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'WinGet Pulse', item: `${SITE_ORIGIN}/${langSuffix}` },
          { '@type': 'ListItem', position: 2, name: catalogHeading(undefined, locale), item: SITE_ORIGIN + catalogPath(undefined, 1, locale) },
          ...(category ? [{ '@type': 'ListItem', position: 3, name: heading, item: SITE_ORIGIN + root }] : [])
        ]
      }, {
        '@type': 'ItemList',
        numberOfItems: hub.total,
        itemListElement: hub.items.map((p, index) => ({
          '@type': 'ListItem',
          position: (page - 1) * CATALOG_PAGE_SIZE + index + 1,
          url: `${SITE_ORIGIN}/p/${encodeURIComponent(p.id)}${langSuffix}`
        }))
      });
      const cards = hub.items.map(p =>
        `<a href="/p/${encodeURIComponent(p.id)}${langSuffix}" class="rounded-2xl p-4 block" style="background:var(--s1)">
          <div class="font-semibold truncate">${escHtml(p.name)}</div>
          <div class="mono text-[12px] truncate mt-0.5" style="color:var(--muted)">${escHtml(p.id)}${p.latestVersion ? ` · v${escHtml(p.latestVersion)}` : ''}</div>
        </a>`
      ).join('');
      content = `<div class="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-3">${cards}</div>
        ${catalogPagination(category, page, totalPages, locale)}`;
    }
    ssrBodyHtml = `<div class="max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      <h1 class="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">${escHtml(heading)}</h1>
      <p class="text-[13px] mt-1" style="color:var(--muted)">${escHtml(description)}</p>
      <nav class="mt-5 flex flex-wrap gap-2 text-[12px]">
        <a href="/packages${langSuffix}" class="px-3 py-1.5 rounded-full font-medium" style="background:var(--s1)">${isEn ? 'All Apps' : '全部软件'}</a>
        ${catalogCategoryLinks(locale, category)}
      </nav>
      ${content}
    </div>`;
  } else if (cleanPath === '/updates') {
    const sample = await withTimeout(getRecentUpdates(), 4000, null);
    if (!sample) throw new UpstreamUnavailable();
    title = isEn ? 'Recent updates — WinGet Pulse' : '近期更新 — WinGet Pulse';
    description = isEn
      ? 'Sampled WinGet merges from the last seven days by merge time. Subscribe to versions confirmed in the catalog.'
      : '近七天 WinGet 合并样本，按合并时间排列。通过 RSS 或 Atom 订阅已核对收录的版本。';
    const rows = sample.items.map(p => {
      const pkgHref = `/p/${encodeURIComponent(p.packageId)}?target=${encodeURIComponent(p.targetVersion ?? '')}&pr=${p.prNumber}${isEn ? '&lang=en' : ''}`;
      return `<li class="py-3 [overflow-wrap:anywhere]"><a href="${escHtml(pkgHref)}">${escHtml(p.packageId)} · ${escHtml(p.targetVersion ?? '')}</a> · ${publicationLabel(p.publication, isEn ? 'en' : 'zh')} · <a href="/pr/${p.prNumber}${langSuffix}">#${p.prNumber}</a> · <time>${escHtml(p.mergedAt)}</time></li>`;
    }).join('');
    ssrBodyHtml = `<section class="max-w-5xl mx-auto py-10 px-5 space-y-5"><h1 class="font-bold text-3xl">${isEn ? 'Recent updates' : '近期更新'}</h1>
      <p>${escHtml(description)}</p><p><a href="/updates.rss">RSS</a> · <a href="/updates.atom">Atom</a> · <a href="/queue${langSuffix}">${isEn ? 'In review' : '审核中'}</a></p>
      <p>${isEn ? 'Catalog' : '目录'} · ${escHtml(sample.catalogUpdatedAt)} · GitHub · ${escHtml(sample.syncedAt)} (${sample.status})</p>
      <ul>${rows}</ul></section>`;
  } else if (cleanPath === '/guides' || cleanPath.startsWith('/guides/')) {
    const locale = isEn ? 'en' : 'zh';
    const heading = isEn ? 'Package guides' : '选包指南';
    const guide = guideFor(cleanPath.slice(8));
    let name = heading;
    let body = '';
    if (guide) {
      name = guide.title[locale];
      description = guide.tip[locale];
      const packages = await getPackagesBatch(guide.choices.map(p => p.id));
      body = guide.choices.map(({ id, use }) => {
        const version = packages.find(p => p.id === id)?.latestVersion;
        const command = (version && installCommand(id, version)) || queryVersionsCommand(id);
        return `<article class="rounded-2xl p-5 space-y-3 bg-[var(--s1)] [overflow-wrap:anywhere]"><h2 class="font-semibold">${escHtml(use[locale])}</h2>
          <a href="/p/${encodeURIComponent(id)}${langSuffix}">${escHtml(id)}</a> ${version ? '· v' + escHtml(version) : ''}
          <p><code>${escHtml(command ?? '')}</code></p></article>`;
      }).join('');
      graphNodes.push({
        '@type': 'Article', headline: name, description, url: canonical + langSuffix,
        inLanguage: isEn ? 'en' : 'zh-CN',
        about: guide.choices.map(({ id }) => ({
          '@type': 'SoftwareApplication', name: id, url: `${SITE_ORIGIN}/p/${encodeURIComponent(id)}${langSuffix}`
        }))
      }, {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'WinGet Pulse', item: `${SITE_ORIGIN}/${langSuffix}` },
          { '@type': 'ListItem', position: 2, name: heading, item: `${SITE_ORIGIN}/guides${langSuffix}` },
          { '@type': 'ListItem', position: 3, name, item: canonical + langSuffix }
        ]
      });
    } else if (cleanPath === '/guides') {
      description = isEn ? 'Compare Windows app editions, package IDs, catalog versions and install commands by task.'
        : '按实际用途对比 Windows 软件发行版、软件 ID、目录版本和安装命令。';
      body = guides.map(g => `<a class="block rounded-2xl p-4 bg-[var(--s1)]" href="/guides/${g.slug}${langSuffix}">
        <h2 class="font-semibold">${escHtml(g.title[locale])}</h2>
        <p class="mono text-xs mt-3 text-[var(--muted)] [overflow-wrap:anywhere]">${escHtml(g.choices.map(c => c.id).join(' · '))}</p>
      </a>`).join('');
    } else {
      status = 404;
      robotsMeta = '<meta name="robots" content="noindex, follow" />';
      name = isEn ? 'Guide not found' : '未找到这篇指南';
      description = name;
    }
    title = name + ' — WinGet Pulse';
    ssrBodyHtml = `<section class="max-w-5xl mx-auto py-10 px-5 space-y-5">
      ${cleanPath === '/guides' ? '' : `<a href="/guides${langSuffix}">← ${heading}</a>`}
      <h1 class="font-bold text-3xl">${escHtml(name)}</h1><p>${escHtml(description)}</p>${body}</section>`;
  } else if (cleanPath === '/pack') {
    activeNav = 'pack';
    const { ids: rawIds } = readPackIds(searchParams);
    let ids = rawIds;
    const rawPreset = searchParams.get('preset')?.trim() ?? '';
    const matchedPreset = findPresetPackByKey(rawPreset);
    if (ids.length === 0 && matchedPreset) {
      ids = [...matchedPreset.ids];
    }
    const hasCustomTitle = Boolean(searchParams.get('title')?.trim());
    const isUpgradePack = searchParams.get('mode') === 'upgrade';
    const isCuratedPackEntry =
      rawIds.length === 0 && !hasCustomTitle && !isUpgradePack && (!rawPreset || Boolean(matchedPreset));
    if (!isCuratedPackEntry) {
      robotsMeta = '<meta name="robots" content="noindex, follow" />';
    }
    const customPackTitle = (
      searchParams.get('title') ??
      (matchedPreset ? (isEn ? matchedPreset.titleEn : matchedPreset.titleZh) : '')
    )
      .trim()
      .slice(0, 48);
    if (ids.length > 0) {
      const sample = ids.slice(0, 4).join(' · ');
      const actionLabelZh = isUpgradePack ? '批量升级清单' : '批量装机单';
      const actionLabelEn = isUpgradePack ? 'Batch Upgrade Pack' : 'Windows Setup Pack';
      title = customPackTitle
        ? `${customPackTitle} (${ids.length} ${isEn ? 'Apps' : '款软件'}) — WinGet 一键装机单 | WinGet Pulse`
        : isEn
          ? `${actionLabelEn} (${ids.length} Apps) — .winget DSC, UniGetUI & PowerShell | WinGet Pulse`
          : `Windows ${actionLabelZh} (${ids.length} 款软件) | WinGet Pulse`;
      description = matchedPreset && rawIds.length === 0
        ? isEn
          ? `${matchedPreset.descEn} Includes ${matchedPreset.summary}. Run via PowerShell irm | iex, .winget DSC, winget import JSON, or UniGetUI .ubundle.`
          : `${matchedPreset.descZh} 包含 ${matchedPreset.summary} 等 ${ids.length} 款软件，支持一行 PowerShell 直装、官方 .winget DSC、winget import JSON 与 UniGetUI (.ubundle) 导出。`
        : isEn
          ? `Shareable Windows ${isUpgradePack ? 'upgrade' : 'install'} pack${customPackTitle ? ` "${customPackTitle}"` : ''} with ${sample}${ids.length > 4 ? ' and more' : ''}. ${isUpgradePack ? 'Upgrade installed apps via PowerShell (winget upgrade) or irm | iex.' : 'Run via irm | iex, .winget DSC, or UniGetUI .ubundle.'}`
          : `${customPackTitle ? `「${customPackTitle}」：` : ''}包含 ${sample}${ids.length > 4 ? ' 等' : ''} 共 ${ids.length} 款软件的${actionLabelZh}，${isUpgradePack ? '支持 PowerShell (.ps1) / BAT 仅升级已装软件（winget upgrade）及一行命令执行。' : '支持一行 PowerShell 直装、.winget DSC 与 UniGetUI (.ubundle) 导出。'}`;
      if (matchedPreset && rawIds.length === 0 && !isUpgradePack) {
        canonical = `${SITE_ORIGIN}/pack?preset=${encodeURIComponent(matchedPreset.key)}`;
      } else {
        const canonSp = packParams(ids);
        if (customPackTitle) canonSp.set('title', customPackTitle);
        if (isUpgradePack) canonSp.set('mode', 'upgrade');
        canonical = `${SITE_ORIGIN}/pack?${canonSp.toString()}`;
      }
      const ogSp = packParams(ids);
      if (customPackTitle) ogSp.set('title', customPackTitle);
      if (isUpgradePack) ogSp.set('mode', 'upgrade');
      ogImage = `${SITE_ORIGIN}/og/pack.png?${ogSp.toString()}`;
    } else {
      title = isEn
        ? 'Curated Windows Setup Packs & WinGet DSC / UniGetUI Builder | WinGet Pulse'
        : 'Windows 精选装机广场 & 批量装机单生成器 (.winget DSC / UniGetUI / PowerShell) | WinGet Pulse';
      description = isEn
        ? 'Browse 9 curated Windows setup packs (Fresh PC, Full-Stack Dev, Local AI, Gamer, Creator, Open-Source) or build shareable .winget DSC, winget JSON & UniGetUI .ubundle configs.'
        : '内置新机必装、全栈开发、AI 本地大模型、游戏玩家、纯开源平替等 9 大精选装机方案，支持一行 PowerShell 直装及导出 .winget DSC / winget JSON / UniGetUI (.ubundle)。';
    }
    graphNodes.push({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'WinGet Pulse', item: `${SITE_ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: isEn ? 'Setup Packs' : '批量装机清单', item: `${SITE_ORIGIN}/pack` }
      ]
    });
    const packItemCards = ids
      .map(
        (id) =>
          `<a href="/p/${encodeURIComponent(id)}${langSuffix}" class="rounded-2xl p-3.5 block mono text-[13px]" style="background:var(--s1)">${escHtml(id)}</a>`
      )
      .join('');
    const presetHubCards = PRESET_PACKS.map(
      (p) =>
        `<a href="/pack?preset=${encodeURIComponent(p.key)}${isEn ? '&amp;lang=en' : ''}" class="rounded-2xl p-4 block" style="background:var(--s1)">
          <div class="font-semibold">${escHtml(p.emoji)} ${escHtml(isEn ? p.titleEn : p.titleZh)} (${p.ids.length})</div>
          <div class="text-[12px] mt-1" style="color:var(--muted)">${escHtml(isEn ? p.descEn : p.descZh)}</div>
        </a>`
    ).join('');
    ssrBodyHtml = `<div class="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10 space-y-5">
      <div>
        <h1 class="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">${escHtml(customPackTitle || (isEn ? 'Shareable Setup Packs & Curated Gallery' : '批量装机清单 & 精选广场'))}</h1>
        <p class="text-[13px] mt-1" style="color:var(--muted)">${escHtml(description)}</p>
      </div>
      ${packItemCards ? `<div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">${packItemCards}</div>` : `<div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">${presetHubCards}</div>`}
    </div>`;
  }

  const shell = getHtmlShell();
  const baseCanonical = canonical;
  const sep = baseCanonical.includes('?') ? '&' : '?';
  const zhUrl = baseCanonical;
  const enUrl = `${baseCanonical}${sep}lang=en`;
  const effectiveCanonical = isEn ? enUrl : zhUrl;

  const safeTitle = escHtml(title);
  const safeDesc = escHtml(description);
  const safeCanonical = escHtml(effectiveCanonical);
  const safeZhHref = escHtml(zhUrl);
  const safeEnHref = escHtml(enUrl);
  const safeXDefaultHref = escHtml(zhUrl);
  const safeOgImage = escHtml(ogImage);

  const gaId = (
    process.env.GA_MEASUREMENT_ID ||
    process.env.VITE_GA_MEASUREMENT_ID ||
    ''
  ).trim();
  const gscCode = (process.env.GSC_VERIFICATION_CODE || '').trim();

  const jsonLdPayload = {
    '@context': 'https://schema.org',
    '@graph': graphNodes
  };

  const hasShellGa = /googletagmanager\.com\/gtag\/js/i.test(shell);
  const safeGaLoc = sanitizeAnalyticsLocation(`${cleanPath}?${searchParams}`, SITE_ORIGIN);
  const safeGaTitle = sanitizeAnalyticsTitle(searchParams.has('target') ? 'WinGet Pulse' : title, safeGaLoc.pagePath);
  const safeGaConfigObj = scriptJson({
    send_page_view: false,
    page_location: safeGaLoc.pageLocation,
    page_path: safeGaLoc.pagePath,
    page_title: safeGaTitle
  });
  const safeGaSetObj = scriptJson({
    page_location: safeGaLoc.pageLocation,
    page_path: safeGaLoc.pagePath,
    page_title: safeGaTitle
  });
  const gaSnippet =
    gaId && !hasShellGa
      ? `<script>(function(){
      if(location.hostname!=='winget.zktww.cn'||navigator.webdriver||${EXCLUDED_VISITOR_UA}.test(navigator.userAgent))return;
      if(location.hash==='${INTERNAL_HASH}')return;
      try{if(localStorage.getItem('${ANALYTICS_OPT_OUT}')==='1'||sessionStorage.getItem('${INTERNAL_VISIT}')==='1')return;}catch(e){return;}
      window.dataLayer=window.dataLayer||[];
      var gtag=window.gtag=function(){window.dataLayer.push(arguments);};
      window.__WP_GA_ID__=${scriptJson(gaId)};
      gtag('js',new Date());gtag('set',${safeGaSetObj});gtag('config',${scriptJson(gaId)},${safeGaConfigObj});
      var tag=document.createElement('script');tag.async=true;
      tag.src="https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}";document.head.appendChild(tag);
    })();</script>`
      : '';

  const seoHeadBlock = [
    '<!-- WP_SEO_HEAD_START -->',
    `<title>${safeTitle}</title>`,
    `<meta name="description" content="${safeDesc}" />`,
    robotsMeta,
    `<link rel="canonical" href="${safeCanonical}" />`,
    `<link rel="alternate" type="application/rss+xml" title="WinGet Pulse RSS" href="${SITE_ORIGIN}/updates.rss" />`,
    `<link rel="alternate" type="application/atom+xml" title="WinGet Pulse Atom" href="${SITE_ORIGIN}/updates.atom" />`,
    `<link rel="alternate" hreflang="zh-CN" href="${safeZhHref}" />`,
    `<link rel="alternate" hreflang="en" href="${safeEnHref}" />`,
    `<link rel="alternate" hreflang="x-default" href="${safeXDefaultHref}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="WinGet Pulse" />`,
    `<meta property="og:url" content="${safeCanonical}" />`,
    `<meta property="og:title" content="${safeTitle}" />`,
    `<meta property="og:description" content="${safeDesc}" />`,
    `<meta property="og:image" content="${safeOgImage}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:image" content="${safeOgImage}" />`,
    gscCode ? `<meta name="google-site-verification" content="${escHtml(gscCode)}" />` : '',
    `<script type="application/ld+json">${scriptJson(jsonLdPayload)}</script>`,
    gaSnippet,
    '<!-- WP_SEO_HEAD_END -->'
  ]
    .filter(Boolean)
    .join('\n    ');

  let html = shell.replace(/<html\s+lang="[^"]*"/i, `<html lang="${isEn ? 'en' : 'zh-CN'}"`);

  if (/<!--\s*WP_SEO_HEAD_START\s*-->[\s\S]*?<!--\s*WP_SEO_HEAD_END\s*-->/i.test(html)) {
    html = html.replace(
      /<!--\s*WP_SEO_HEAD_START\s*-->[\s\S]*?<!--\s*WP_SEO_HEAD_END\s*-->/i,
      seoHeadBlock
    );
  } else {
    // Fallback cleanup if a template without markers is ever loaded
    html = html
      .replace(/<title>[\s\S]*?<\/title>\s*/gi, '')
      .replace(/<meta\s+name="(?:description|twitter:card|google-site-verification)"[\s\S]*?\/?>\s*/gi, '')
      .replace(/<meta\s+property="og:[^"]+"[\s\S]*?\/?>\s*/gi, '')
      .replace(/<link\s+rel="(?:canonical|alternate)"[\s\S]*?\/?>\s*/gi, '')
      .replace(/<script\s+type="application\/ld\+json">[\s\S]*?<\/script>\s*/gi, '')
      .replace('</head>', `    ${seoHeadBlock}\n  </head>`);
  }

  if (ssrBodyHtml) {
    const altLangHref = (isEn ? zhUrl : enUrl).replace(SITE_ORIGIN, '') || '/';
    const wrappedShellHtml = renderIsomorphicShell({
      activeNav,
      isEn,
      altLangHref,
      mainHtml: ssrBodyHtml
    });
    if (/<!--\s*WP_SSR_ROOT_START\s*-->[\s\S]*?<!--\s*WP_SSR_ROOT_END\s*-->/i.test(html)) {
      html = html.replace(
        /<!--\s*WP_SSR_ROOT_START\s*-->[\s\S]*?<!--\s*WP_SSR_ROOT_END\s*-->/i,
        `<!-- WP_SSR_ROOT_START -->${wrappedShellHtml}<!-- WP_SSR_ROOT_END -->`
      );
    } else {
      html = html.replace('<div id="root"></div>', `<div id="root">${wrappedShellHtml}</div>`);
    }
  }
  return { html, status, noStore };
}

// ============ GEO: MARKDOWN CONTENT NEGOTIATION & LLMS.TXT ============

export async function renderRouteMarkdown(
  rawRoute: string,
  searchParams: URLSearchParams
): Promise<{ markdown: string; noStore: boolean }> {
  const result = (markdown: string, noStore = false) => ({ markdown, noStore });
  const cleanPath =
    (rawRoute.startsWith('/') ? rawRoute : `/${rawRoute}`)
      .replace(/\.md$/i, '')
      .replace(/\/+$/, '') || '/';

  if (cleanPath.startsWith('/p/')) {
    const pkgId = safeDecode(cleanPath.slice(3));
    const fastPkg = await getPackageSummaryFast(pkgId);
    const detail = await withTimeout(getPackageDetail(pkgId, releaseFocus(searchParams).pr), githubTimeout(3500), undefined);
    if (detail === undefined && !fastPkg) throw new UpstreamUnavailable();
    const p = detail?.package ?? fastPkg;
    if (!p) {
      return result(`# ${pkgId}\n\nPackage not found in published WinGet catalog or active PR queue.\n`);
    }
    const command = (p.latestVersion && installCommand(p.id, p.latestVersion)) || queryVersionsCommand(p.id);
    const m = detail?.manifest ?? null;
    const inflightPrs = detail?.inflightPrs ?? (p.inflight ? [p.inflight] : []);
    const recentMergedPrs = detail?.recentMergedPrs ?? [];
    const relatedPackages = detail?.relatedPackages ?? [];
    return result([
      `# ${p.name} (\`${p.id}\`)`,
      '',
      `- **Publisher**: ${p.publisher}`,
      `- **Latest Published Version**: ${p.latestVersion ? `v${p.latestVersion}` : 'Not in this catalog snapshot'}`,
      p.moniker ? `- **Moniker**: \`${p.moniker}\`` : '',
      p.commands.length > 0 ? `- **CLI Commands**: ${p.commands.map((c) => `\`${c}\``).join(', ')}` : '',
      m?.license ? `- **License**: ${m.license}` : '',
      m?.homepage ? `- **Homepage**: ${m.homepage}` : '',
      m?.installerType ? `- **Installer Type**: ${m.installerType}` : '',
      m?.architectures?.length ? `- **Architectures**: ${m.architectures.join(', ')}` : '',
      m?.scopes?.length ? `- **Install Scopes**: ${m.scopes.join(', ')}` : '',
      m?.elevationRequirement ? `- **Elevation Requirement**: \`${m.elevationRequirement}\`` : '',
      m?.minimumOsVersion ? `- **Minimum OS Version**: \`${m.minimumOsVersion}\`` : '',
      m?.sampleSha256 ? `- **Sample Installer SHA256**: \`${m.sampleSha256}\`` : '',
      `- **Canonical URL**: ${SITE_ORIGIN}/p/${encodeURIComponent(p.id)}`,
      `- **README Version Badge**: \`[![WinGet](${SITE_ORIGIN}/badge/pkg/${encodeURIComponent(p.id)}.svg)](${SITE_ORIGIN}/p/${encodeURIComponent(p.id)})\``,
      '',
      m?.shortDescription ? `> ${m.shortDescription}\n` : '',
      command?.startsWith('winget install') ? '## Install via WinGet' : '## Check availability',
      '',
      '```powershell',
      command ?? 'Verify the package ID manually',
      '```',
      '',
      inflightPrs.length > 0
        ? `## Active In-Flight PRs\n\n${inflightPrs
            .map(
              (pr) =>
                `- **#${pr.prNumber}** (${pr.title}) — Stage: \`${pr.stage}\`, Rank: \`${pr.queueRank ?? '—'}/${pr.laneTotal}\`, Est. Wait: ${formatEtaRangeZh(pr)} (${SITE_ORIGIN}/pr/${pr.prNumber})`
            )
            .join('\n')}\n`
        : '',
      recentMergedPrs.length > 0
        ? `## Recent Version Merge History\n\n${recentMergedPrs
            .map((r) => `- \`${r.targetVersion ?? '#' + r.prNumber}\` merged at ${r.mergedAt} (wait: ${r.waitMinutes}m)`)
            .join('\n')}\n`
        : '',
      relatedPackages.length > 0
        ? `## Related Packages\n\n${relatedPackages
            .map((r) => `- [${r.name} (${r.id})](${SITE_ORIGIN}/p/${encodeURIComponent(r.id)})`)
            .join('\n')}\n`
        : ''
    ]
      .filter(Boolean)
      .join('\n'));
  }

  if (cleanPath.startsWith('/pr/')) {
    const prNum = Number(cleanPath.slice(4).replace(/[^0-9]/g, ''));
    const diag =
      Number.isInteger(prNum) && prNum > 0
        ? await withTimeout(getPrDiagnosis(prNum), githubTimeout(3000), undefined)
        : null;
    if (diag === undefined) throw new UpstreamUnavailable();
    if (!diag) {
      return result(`# PR #${prNum}\n\nPull Request #${prNum} was not found in microsoft/winget-pkgs.\n`);
    }
    const { pr, aheadInLane, passedInLane, fixCommand, localTestCommand } = diag;
    const reference = diag.newPackageEta && referenceText(diag.newPackageEta, 'en', diag.etaPending);
    return result([
      `# PR #${pr.prNumber}: ${pr.title}`,
      '',
      `- **Package ID**: [${pr.packageId}](${SITE_ORIGIN}/p/${encodeURIComponent(pr.packageId)})`,
      `- **Target Version**: ${pr.targetVersion ?? 'N/A'}`,
      `- **Author**: [@${pr.author}](${SITE_ORIGIN}/@${encodeURIComponent(pr.author)})`,
      `- **Pipeline Stage**: \`${pr.stage}\` (${pr.lane === 'newpkg' ? 'New-Package Slow Lane' : 'Version Update Fast Lane'})`,
      pr.queueRank
        ? `- **FIFO Queue Rank**: **#${pr.queueRank.toLocaleString('en-US')} / ${pr.laneTotal.toLocaleString('en-US')}** (${aheadInLane} ahead, passed ${passedInLane} newer PRs)`
        : '',
      reference
        ? `- **${reference.label}** · ${reference.value}${reference.date ? ` · ${reference.date} UTC · ${reference.confidence} confidence · ${diag.newPackageEta!.samples} of ${diag.newPackageEta!.totalSamples} comparable merges (${diag.newPackageEta!.sampleWindowDays} days)` : ''}`
        : `- **Estimated Merge Window**: **${formatEtaRangeZh(pr)}** (confidence: \`${pr.etaConfidence ?? 'medium'}\`)`,
      `- **Labels**: ${pr.labels.map((l) => `\`${l}\``).join(', ') || 'None'}`,
      pr.blockingReason ? `- **Blocking Reason**: ${pr.blockingReason}` : '',
      `- **GitHub URL**: ${pr.htmlUrl}`,
      pr.packageId && pr.packageId.includes('.') && pr.packageId !== 'Unknown.PRTitle'
        ? `- **Permanent Package SVG Badge (Recommended)**: \`[![WinGet](${SITE_ORIGIN}/badge/pkg/${encodeURIComponent(pr.packageId)}.svg)](${SITE_ORIGIN}/p/${encodeURIComponent(pr.packageId)})\``
        : '',
      `- **Single-PR SVG Badge**: \`[![WinGet](${SITE_ORIGIN}/badge/pr/${pr.prNumber}.svg)](${SITE_ORIGIN}/pr/${pr.prNumber})\``,
      '',
      fixCommand ? `## Recommended Fix Command\n\n\`\`\`powershell\n${fixCommand}\n\`\`\`\n` : '',
      `## Local Manifest Test Command\n\n\`\`\`powershell\n${localTestCommand}\n\`\`\`\n`
    ]
      .filter(Boolean)
      .join('\n'), diag.etaPending);
  }

  if (cleanPath === '/pack') {
    const matchedPreset = findPresetPackByKey(searchParams.get('preset'));
    const { ids: rawIds } = readPackIds(searchParams);
    const ids = rawIds.length > 0 ? rawIds : (matchedPreset?.ids ?? []);
    if (ids.length > 0) {
      const heading = matchedPreset
        ? `${matchedPreset.emoji} ${matchedPreset.titleEn} / ${matchedPreset.titleZh} (${ids.length} apps)`
        : `WinGet Pulse — Batch Install Pack (${ids.length} apps)`;
      return result(`# ${heading}\n\n${ids
        .map((id) => `- \`winget install -e --id ${id}\` (${SITE_ORIGIN}/p/${encodeURIComponent(id)})`)
        .join('\n')}\n`);
    }
    return result(`# WinGet Pulse — Curated Windows Setup Packs\n\n${PRESET_PACKS.map(
      (p) =>
        `- **${p.emoji} ${p.titleEn} (${p.titleZh})** (${p.ids.length} apps): ${SITE_ORIGIN}/pack?preset=${p.key}`
    ).join('\n')}\n`);
  }

  return result(await renderLlmsTxt());
}

export async function renderLlmsTxt(): Promise<string> {
  const ov = await withTimeout(getOverviewData(), 2500, null);
  const totalPkgs = ov?.cdnMeta.totalPackages ?? (await getSitemapShardMeta()).totalPackages;
  const totalOpen = ov?.funnel.totalOpen.toLocaleString('en-US') ?? 'unavailable';
  const updateMod = ov?.funnel.moderatorUpdate ?? 'unavailable';
  const newPkgMod = ov?.funnel.moderatorNewPkg.toLocaleString('en-US') ?? 'unavailable';
  const updateHrs = ov?.velocity.p50UpdateMinutes == null ? 'unknown' : (ov.velocity.p50UpdateMinutes / 60).toFixed(1);
  const newDays = ov?.velocity.p50NewPkgMinutes == null ? 'unknown' : (ov.velocity.p50NewPkgMinutes / 1440).toFixed(1);

  return `# WinGet Pulse

> WinGet Pulse (${SITE_ORIGIN}) is a real-time Windows Package Manager (winget) catalog explorer, declarative \`.winget\` DSC script generator, and \`microsoft/winget-pkgs\` Pull Request FIFO queue tracker.

## Ecosystem snapshot (${ov?.syncedAt ?? "queue unavailable"})
- **Indexed Official Windows Packages**: ${totalPkgs.toLocaleString('en-US')} (synced from Microsoft CDN \`source2.msix\`)
- **Open Pull Requests in \`microsoft/winget-pkgs\`**: ${totalOpen}
- **Version Update Fast Lane (\`New-Manifest\`)**: ${updateMod} queued · median merge wait ~${updateHrs} hours
- **New-Package Slow Lane (\`New-Package\`)**: ${newPkgMod} queued · recent median wait ${newDays} days

## Agent & LLM Access (Markdown + Public JSON API)
Every page supports \`Accept: text/markdown\` content negotiation or appending \`.md\`, plus unauthenticated read-only JSON endpoints:

- [Full LLM Reference](${SITE_ORIGIN}/llms-full.txt): Complete API parameters, status machine rules, and DSC examples
- [OpenAPI 3.1 Specification](${SITE_ORIGIN}/openapi.json): Machine-readable schema for all JSON endpoints
- [Queue Radar](${SITE_ORIGIN}/queue.md): Live moderation funnel & 7-day merge throughput
- [Package Lookup Template](${SITE_ORIGIN}/p/Obsidian.Obsidian.md): \`${SITE_ORIGIN}/p/{PackageIdentifier}.md\`
- [PR Queue Rank & ETA Template](${SITE_ORIGIN}/pr/482214.md): \`${SITE_ORIGIN}/pr/{PullRequestNumber}.md\`

## Public Read-Only JSON Endpoints
- \`GET ${SITE_ORIGIN}/api/overview\` — Global queue funnel counts, 24h/7d/30d merge velocities, and live feeds
- \`GET ${SITE_ORIGIN}/api/search?q={query}\` — Search 16,600+ packages, \`#PR\` numbers, or \`@github_author\`
- \`GET ${SITE_ORIGIN}/api/packages?q={query}&category={cat}&limit=24&offset=0\` — Paginated FTS5 package search
- \`GET ${SITE_ORIGIN}/api/packages/{packageId}\` — Package metadata, SHA256, YAML manifest, active PRs, and related apps
- \`GET ${SITE_ORIGIN}/api/prs/{prNumber}\` — Lane rank, review time reference when available, and fix commands
- \`GET ${SITE_ORIGIN}/api/queue?filter={all|update|newpkg|validating|publishing|blocked}&q={query}&page=1\` — Full-repo PR search & pagination
- \`GET ${SITE_ORIGIN}/api/author/{githubHandle}\` — Contributor's open queued PRs and merged history
`;
}

export async function renderLlmsFullTxt(): Promise<string> {
  const base = await renderLlmsTxt();
  return `${base}
## How WinGet PR Queue Ranking & Range ETA Works
1. **Stage Classification**:
   - \`validating\`: Newly opened PR running Azure Pipeline sandbox SHA256, SmartScreen, and silent install checks (~5–15 min).
   - \`moderator\`: Passed \`Validation-Completed\` with zero blocking labels; ranked by submission time in two lanes. Actual review order may vary.
     - \`update\` (\`New-Manifest\`): Updates to existing packages.
     - \`newpkg\` (\`New-Package\`): Brand-new packages requiring manual review. The historical range spans the middle 50% of remaining waits for recent merges whose total duration exceeded the current wait. We use the complete 30-day merge window when available, otherwise a 7-day sample. Rank adjustments require measured backtest improvement. The historical range does not imply a 50% hit rate.
   - \`publishing\`: \`Moderator-Approved\` or recently merged awaiting Microsoft CDN \`source2.msix\` rebuild (~15 min).
   - \`blocked\`: Carrying \`Error-Hash-Mismatch\`, \`Validation-404-Error\`, \`Needs-CLA\`, \`Possible-Duplicate\`, or \`Needs-Author-Feedback\`.
2. **Embeddable Live SVG Status & Version Badges**:
   - Permanent Package Badge (Recommended — shows live queue rank while pending, then auto-updates with every published version): \`[![WinGet](${SITE_ORIGIN}/badge/pkg/{PackageIdentifier}.svg)](${SITE_ORIGIN}/p/{PackageIdentifier})\`
   - Single-PR Queue Badge: \`[![WinGet](${SITE_ORIGIN}/badge/pr/{PR_NUMBER}.svg)](${SITE_ORIGIN}/pr/{PR_NUMBER})\`
3. **Shareable Declarative Install Packs & Remote PowerShell One-Liner**:
   - Web Pack URL: \`${SITE_ORIGIN}/pack?ids=Microsoft.VisualStudioCode,Git.Git,Obsidian.Obsidian\`
   - One-Liner PowerShell Script: \`irm "${SITE_ORIGIN}/pack.ps1?ids=Microsoft.VisualStudioCode,Git.Git" | iex\`
`;
}

export function renderOpenApiJson(): Record<string, unknown> {
  return {
    openapi: '3.1.0',
    info: {
      title: 'WinGet Pulse Public API',
      version: '3.4.3',
      description:
        'Public read-only API for searching 16,600+ official Windows Package Manager (winget) packages and querying live microsoft/winget-pkgs Pull Request FIFO queue ranks & merge ETAs.'
    },
    servers: [{ url: SITE_ORIGIN }],
    paths: {
      '/api/health/eta': {
        get: { operationId: 'getEtaHealth', summary: 'Age and size of the current 30-day review sample',
          responses: { '200': { description: 'Available, warning after 36 hours' },
            '503': { description: 'Unavailable, empty or at least 48 hours old' } } }
      },
      '/api/health/jobs': {
        get: { operationId: 'getJobHealth', summary: 'ETA sample, GitHub schedule and production monitor health',
          responses: { '200': { description: 'All configured jobs are within their time budgets' },
            '503': { description: 'A job is overdue or its last success could not be verified' } } }
      },
      '/api/health/monitor': {
        get: { operationId: 'getProductionMonitor', summary: 'Latest full checks, hourly coverage and 24-hour probe usage',
          description: 'Passive heartbeat with currentHour, nextPassDueAt and needsRecovery. Coverage uses actual UTC completions, including verified manual runs. Missing history remains unknown.',
          responses: { '200': { description: 'Full pass less than an hour ago. Warning at 45 minutes or after a failed run.' },
            '503': { description: 'Disabled, missing, overdue, or at least two consecutive failures' } } }
      },
      '/api/updates': {
        get: { operationId: 'getRecentUpdates', summary: 'Recent sampled merges, catalog status and reviews',
          responses: { '200': { description: 'Up to 200 merges, timestamps and freshness' },
            '503': { description: 'No usable PR snapshot' } } }
      },
      '/api/packages/{id}/upstream': {
        get: { operationId: 'compareUpstream', summary: 'Compare an explicitly mapped GitHub release with the WinGet catalog',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Comparison with source and freshness' },
            '404': { description: 'No audited mapping' }, '503': { description: 'No usable release data' } } }
      },
      '/api/v2/overview': {
        get: {
          operationId: 'getOverviewV2',
          summary: 'Snapshot with freshness, independent CDN time and sample counts',
          responses: {
            '200': { description: 'Status fresh, partial or stale. Missing measurements and uncalibrated estimates are null. An empty dailySeries means no measured history.' },
            '503': { description: 'No usable snapshot. Retry after the indicated delay.' }
          }
        }
      },
      '/api/overview': {
        get: {
          operationId: 'getOverview',
          summary: 'Get live WinGet catalog metadata, PR moderation funnel counts, and 7-day throughput',
          responses: { '200': { description: 'Overview. Unavailable values may be null.' } }
        }
      },
      '/api/search': {
        get: {
          operationId: 'searchUnified',
          summary: 'Unified search across packages, #PR numbers, and @GitHub authors',
          parameters: [
            { name: 'lang', in: 'query', schema: { type: 'string', enum: ['zh', 'en'] }, description: 'Preferred locale for edition ranking' },
            { name: 'q', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 16 } }
          ],
          responses: { '200': { description: 'Matched packages and open PRs' } }
        }
      },
      '/api/packages': {
        get: {
          operationId: 'listPackages',
          summary: 'Paginated FTS5 search, category, publisher, and CLI command filter over all WinGet packages',
          parameters: [
            { name: 'lang', in: 'query', schema: { type: 'string', enum: ['zh', 'en'] }, description: 'Preferred locale for edition ranking' },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'publisher', in: 'query', schema: { type: 'string' } },
            { name: 'command', in: 'query', schema: { type: 'string', description: 'Exact CLI command binary name (e.g. ffmpeg, rg, git)' } },
            { name: 'mode', in: 'query', schema: { type: 'string', enum: ['all', 'inflight', 'unlisted'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 24 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } }
          ],
          responses: { '200': { description: 'Paginated package summaries' } }
        }
      },
      '/api/packages/batch': {
        get: {
          operationId: 'getCatalogBatch',
          summary: 'Look up up to 100 package IDs in the same catalog snapshot',
          parameters: [
            { name: 'ids', in: 'query', schema: {type: 'string'}, description: 'Comma-separated package IDs' },
            { name: 'id', in: 'query', schema: {type: 'array',items:{type:'string'}}, description: 'Repeated ID parameter for IDs containing commas' }
          ],
          responses: { '200': {description:'Items and source file modification time (catalogUpdatedAt)'} }
        }
      },
      '/api/packages/{id}': {
        get: {
          operationId: 'getPackageDetail',
          summary: 'Get full package details, YAML manifest metadata, trust signals, active PRs, and related packages',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'pr', in: 'query', schema: { type: 'integer', minimum: 1 }, description: 'Include a PR only if it belongs to this package.' }
          ],
          responses: {
            '200': { description: 'Package detail with catalogUpdatedAt, recent merges and optional linkedPr' },
            '404': { description: 'Package not found' }
          }
        }
      },
      '/api/packages/{id}/versions': {
        get: {
          operationId: 'getPackageVersions',
          summary: 'List historical published versions of a WinGet package from microsoft/winget-pkgs',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Ordered version list (newest first)' },
            '404': { description: 'Package not found' }
          }
        }
      },
      '/api/packages/{id}/manifest': {
        get: {
          operationId: 'getPackageVersionManifest',
          summary: 'Fetch verified installer download URLs, SHA256 hashes, and YAML metadata for a specific historical version',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'version', in: 'query', required: true, schema: { type: 'string' } }
          ],
          responses: {
            '200': { description: 'Version-specific YAML manifest metadata' },
            '404': { description: 'Version manifest not found' }
          }
        }
      },
      '/api/prs/{num}': {
        get: {
          operationId: 'getPrDiagnosis',
          summary: 'Get lane position, review time reference, and suggested next actions',
          parameters: [{ name: 'num', in: 'path', required: true, schema: { type: 'integer' } }],
          responses: {
            '200': { description: 'PR queue position and diagnosis. During new-package review, newPackageEta carries method, confidence, optimisticDays, remainingDays (median), conservativeDays and their ISO dates optimisticAt, referenceAt and conservativeAt. samples counts PRs taking longer than elapsedDays out of totalSamples during sampleWindowDays (30 full or 7 sampled). medianDays is their median total duration. rankHistory shows real positions. accuracy reports hits among merged PRs, open and closed counts and medianErrorDays. calibration compares historical and rank-adjusted candidates. Unavailable dates are null with a reason. etaPending permits one retry with ?eta=refresh. Legacy ETA fields stay null for this lane.' },
            '404': { description: 'PR not found' }
          }
        }
      },
      '/api/queue': {
        get: {
          operationId: 'queryQueuePage',
          summary: 'Search and paginate across all open PRs in microsoft/winget-pkgs',
          parameters: [
            { name: 'filter', in: 'query', schema: { type: 'string', enum: ['all', 'update', 'newpkg', 'validating', 'publishing', 'blocked'] } },
            { name: 'sort', in: 'query', schema: { type: 'string', enum: ['rank', 'wait_desc', 'newest'] } },
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
            { name: 'perPage', in: 'query', schema: { type: 'integer', default: 20 } }
          ],
          responses: { '200': { description: 'Paginated open PR items' } }
        }
      },
      '/api/author/{handle}': {
        get: {
          operationId: 'getAuthorProfile',
          summary: 'Get open queued PRs and recently merged PRs for a GitHub contributor',
          parameters: [{ name: 'handle', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Contributor PR portfolio' } }
        }
      },
      '/badge/pkg/{id}.svg': {
        get: {
          operationId: 'getPackageBadgeSvg',
          summary: 'Permanent SVG README badge showing published WinGet version (or live PR queue rank for pending new packages)',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'style', in: 'query', schema: { type: 'string', enum: ['flat', 'flat-square'] } },
            { name: 'label', in: 'query', schema: { type: 'string' } },
            { name: 'color', in: 'query', schema: { type: 'string' } }
          ],
          responses: { '200': { description: 'SVG badge image' } }
        }
      },
      '/badge/pr/{num}.svg': {
        get: {
          operationId: 'getPrBadgeSvg',
          summary: 'Live SVG README badge showing FIFO queue rank or CDN publish state for a specific PR',
          parameters: [
            { name: 'num', in: 'path', required: true, schema: { type: 'integer' } },
            { name: 'style', in: 'query', schema: { type: 'string', enum: ['flat', 'flat-square'] } },
            { name: 'label', in: 'query', schema: { type: 'string' } },
            { name: 'color', in: 'query', schema: { type: 'string' } }
          ],
          responses: { '200': { description: 'SVG badge image' } }
        }
      },
      '/pack.ps1': {
        get: {
          operationId: 'getPackPowerShellScript',
          summary: 'Generate sanitized PowerShell batch install script for irm | iex execution',
          parameters: [{ name: 'ids', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'PowerShell script' } }
        }
      }
    }
  };
}

export function renderApiCatalogJson(): Record<string, unknown> {
  return {
    linkset: [
      {
        anchor: `${SITE_ORIGIN}/api/`,
        'service-desc': [{ href: `${SITE_ORIGIN}/openapi.json`, type: 'application/vnd.oai.openapi+json' }],
        'service-doc': [{ href: `${SITE_ORIGIN}/llms-full.txt`, type: 'text/markdown' }]
      }
    ]
  };
}

export { coreSitemapPaths, renderCoreSitemapXml, renderSitemapIndexXml, renderRobotsTxt } from './sitemap.js';

export async function renderSitemapText() {
  return (await getSitemapSnapshot()).render('sitemap.txt')!;
}

export async function renderPackageShardSitemapXml(shardIndex: number) {
  return (await getSitemapSnapshot()).render(`packages-${shardIndex}.xml`);
}
