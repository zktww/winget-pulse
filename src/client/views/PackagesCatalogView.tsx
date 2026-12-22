import { useEffect, useState } from 'react';
import { CATALOG_CATEGORIES, CATALOG_PAGE_SIZE as PAGE_SIZE, catalogHeading } from '../../shared/catalog';
import type { PackageSummary } from '../../shared/types';
import { type Locale } from '../i18n';
import { AppAvatar } from '../components/AppAvatar';
import { CopyButton } from '../components/CopyButton';
import { PaginationBar } from '../components/PaginationBar';
import { SpaLink } from '../components/SpaLink';
import { packageRoute, ResultVersions } from '../components/PackageResult';
import { installCommand } from '../../shared/wingetCommand';
import { createSearchTracker } from '../lib/analytics';
import { buildHref, withLocaleParam, type RouteState } from '../lib/router';

interface PackagesCatalogViewProps {
  initialQuery?: string;
  initialCategory?: string;
  initialMode?: string;
  initialPublisher?: string;
  initialCommand?: string;
  initialPage?: number;
  totalCatalogCount?: number;
  locale: Locale;
  selectedPackSet: Set<string>;
  onTogglePack: (id: string) => void;
  onNavigate: (route: RouteState, opts?: { replace?: boolean }) => void;
  onToast: (msg: string) => void;
}

export function PackagesCatalogView({
  initialQuery = '',
  initialCategory = 'all',
  initialMode = 'all',
  initialPublisher = '',
  initialCommand = '',
  initialPage = 1,
  totalCatalogCount,
  locale,
  selectedPackSet,
  onTogglePack,
  onNavigate,
  onToast
}: PackagesCatalogViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const [search] = useState(() => createSearchTracker('catalog'));
  const [category, setCategory] = useState(initialCategory || 'all');
  const [mode, setMode] = useState(initialMode || 'all');
  const [publisher, setPublisher] = useState(initialPublisher || '');
  const [command, setCommand] = useState(initialCommand || '');
  const [page, setPage] = useState(initialPage > 0 ? initialPage : 1);
  const [items, setItems] = useState<PackageSummary[]>([]);
  const [partial, setPartial] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [total, setTotal] = useState(0);
  const [resolvedRequest, setResolvedRequest] = useState('');

  // Sync state when browser Back/Forward or CommandPalette navigates to /packages?...
  useEffect(() => {
    search.restore(initialQuery);
    setQuery(initialQuery);
    setCategory(initialCategory || 'all');
    setMode(initialMode || 'all');
    setPublisher(initialPublisher || '');
    setCommand(initialCommand || '');
    setPage(initialPage > 0 ? initialPage : 1);
  }, [search, initialQuery, initialCategory, initialMode, initialPublisher, initialCommand, initialPage]);

  function catalogRoute(nextPage: number, cat = category, nextMode = mode): RouteState {
    return {
      name: 'packages',
      q: query.trim() || undefined,
      category: cat !== 'all' ? cat : undefined,
      mode: nextMode !== 'all' ? nextMode : undefined,
      publisher: publisher.trim() || undefined,
      command: command.trim() || undefined,
      page: nextPage > 1 ? nextPage : undefined
    };
  }

  // Typing replaces the current search. Explicit page and category links create history entries.
  const targetHref = withLocaleParam(buildHref(catalogRoute(page)), locale);
  // Page controls and cards become ready together. An effect-only loading flag
  // leaves one render where a new page number can expose the previous results.
  const requestKey = `${targetHref}#${retry}`;
  const loading = resolvedRequest !== requestKey;
  useEffect(() => {
    const currentHref = `${window.location.pathname}${window.location.search}`;
    if (targetHref !== currentHref) {
      window.history.replaceState(null, '', targetHref);
    }
  }, [targetHref]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setFailed(false);
    const trimmed = query.trim();
    const trimmedPub = publisher.trim();
    const trimmedCmd = command.trim();

    const timer = window.setTimeout(
      async () => {
        try {
          const sp = new URLSearchParams({
            lang: locale,
            category,
            mode,
            q: trimmed,
            limit: String(PAGE_SIZE),
            offset: String((page - 1) * PAGE_SIZE)
          });
          if (trimmedPub) sp.set('publisher', trimmedPub);
          if (trimmedCmd) sp.set('command', trimmedCmd);
          const res = await fetch(`/api/packages?${sp.toString()}`, { signal: controller.signal });
          if (!res.ok) throw new Error('Catalog fetch failed');
          const json = (await res.json()) as { items: PackageSummary[]; total: number; partial?: boolean };
          if (!cancelled) {
            setItems(json.items);
            setTotal(json.total);
            setPartial(!!json.partial);
            search.result(trimmed, json.total, json.partial, 'package');
            const lastPage = Math.max(1, Math.ceil(json.total / PAGE_SIZE));
            if (page > lastPage && (trimmed || trimmedPub || trimmedCmd || mode !== 'all')) {
              setPage(lastPage);
            }
          }
        } catch {
          if (!cancelled) {
            setFailed(true);
            setItems([]);
            setTotal(0);
          }
        } finally {
          if (!cancelled) setResolvedRequest(requestKey);
        }
      },
      trimmed ? 200 : 0
    );

    return () => {
      controller.abort();
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search, category, mode, publisher, command, query, page, requestKey, locale]);

  const openResult = (route: RouteState) => {
    search.select(query, route.name === 'pr' ? 'pr' : 'pkg');
    onNavigate(route);
  };

  const handlePageChange = (nextPage: number) => {
    if (nextPage === page) return;
    setPage(nextPage);
    onNavigate(catalogRoute(nextPage));
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilter = !!(query.trim() || publisher || command || mode !== 'all');
  const count = loading || failed ? undefined : total.toLocaleString('en-US');
  const fullCount = count ?? totalCatalogCount?.toLocaleString('en-US') ?? '—';

  const pills: Array<{ cat: string; m: string; label: string }> = [
    { cat: 'all', m: 'all', label: locale === 'zh' ? '全部软件' : 'All Apps' },
    ...CATALOG_CATEGORIES.map(c => ({ cat: c.id, m: 'all', label: c[locale] })),
    { cat: 'all', m: 'inflight', label: locale === 'zh' ? '⚡ 有在途更新' : '⚡ In-Flight' },
    { cat: 'all', m: 'unlisted', label: locale === 'zh' ? '🌱 待收录新包' : '🌱 Unlisted New' }
  ];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">
            {catalogHeading(category, locale)}
          </h1>
          <p className="text-[13px] mt-1" style={{ color: 'var(--muted)' }}>
            {category !== 'all' || hasFilter
              ? locale === 'zh'
                ? `共 ${count ?? '—'} 款软件 · 查看版本、复制安装命令或加入装机单`
                : `${count ?? '—'} packages · Check versions, copy install commands or build a setup pack`
              : locale === 'zh'
                ? `微软官方 source2.msix 全量索引 (${fullCount} 款) · 一键复制安装或加入装机单`
                : `Full Microsoft source2.msix index (${fullCount} packages)`}
          </p>
        </div>

        <div
          className="relative w-full md:w-80 shrink-0 flex items-center rounded-xl"
          style={{ background: 'var(--s1)', border: '1px solid var(--line)' }}
        >
          <input
            value={query}
            onChange={(e) => {
              search.input(e.target.value);
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder={
              locale === 'zh'
                ? '搜索软件名、ID、标签或 cmd:ffmpeg…'
                : 'Filter by name, ID, tag, or cmd:rg…'
            }
            className="w-full h-10 pl-4 pr-8 text-[14px] bg-transparent outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => {
                search.input('');
                setQuery('');
                setPage(1);
              }}
              aria-label="Clear search"
              className="absolute right-3 text-[12px] opacity-60 hover:opacity-100 cursor-pointer"
            >
              ✕
            </button>
          ) : null}
        </div>
      </div>

      {/* Category & Mode Filter Pills */}
      <div className="mt-5 flex flex-wrap items-center gap-1.5 text-[12px]">
        {publisher ? (
          <button
            type="button"
            onClick={() => {
              setPublisher('');
              setPage(1);
            }}
            className="px-3 py-1.5 rounded-full inline-flex items-center gap-1.5 font-semibold cursor-pointer tint-brand"
          >
            <span>
              🏢 {locale === 'zh' ? `发行商: ${publisher}` : `Publisher: ${publisher}`}
            </span>
            <span className="opacity-75">✕</span>
          </button>
        ) : null}
        {command ? (
          <button
            type="button"
            onClick={() => {
              setCommand('');
              setPage(1);
            }}
            className="px-3 py-1.5 rounded-full inline-flex items-center gap-1.5 font-semibold cursor-pointer tint-brand"
          >
            <span className="mono">
              ⌨️ {locale === 'zh' ? `提供命令: ${command}` : `Command: ${command}`}
            </span>
            <span className="opacity-75">✕</span>
          </button>
        ) : null}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
        {pills.map((p) => {
          const active = category === p.cat && mode === p.m;
          return (
            <SpaLink
              key={`${p.cat}-${p.m}`}
              to={catalogRoute(1, p.cat, p.m)}
              locale={locale}
              onNavigate={onNavigate}
              className="px-3.5 py-1.5 rounded-full whitespace-nowrap font-medium cursor-pointer transition-colors"
              style={{
                background: active ? 'var(--brand)' : 'var(--s1)',
                color: active ? '#FFFFFF' : 'var(--ink)'
              }}
            >
              {p.label}
            </SpaLink>
          );
        })}
        </div>
      </div>

      {/* Grid */}
      {partial && !loading && !failed && <p className="mt-4 text-xs" style={{ color: 'var(--muted)' }}>
        {locale === 'zh' ? `当前快照可浏览 ${total} 款软件，未覆盖全部 PR。` : `${total} packages in this snapshot. Some PRs are outside this sample.`}
      </p>}
      <div
        aria-busy={loading}
        data-catalog-page={page}
        data-catalog-category={category}
        className="mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-4"
      >
        {loading
          ? Array.from({ length: 9 }).map((_, idx) => (
              <div key={idx} className="h-40 rounded-3xl skeleton" />
            ))
          : items.map((pkg) => {
              const inPack = selectedPackSet.has(pkg.id);
              const cmd = pkg.latestVersion && installCommand(pkg.id, pkg.latestVersion);
              const route = packageRoute(pkg);
              return (
                <div
                  key={pkg.id}
                  onClick={() => openResult(route)}
                  className="rounded-3xl p-5 flex flex-col justify-between gap-4 card-hover cursor-pointer"
                  style={{ background: 'var(--s1)' }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <SpaLink
                      to={route}
                      locale={locale}
                      onNavigate={openResult}
                      stopPropagation
                      className="flex items-center gap-3 min-w-0"
                    >
                      <AppAvatar
                        id={pkg.id}
                        name={pkg.name}
                        unlisted={!pkg.latestVersion}
                        size="md"
                      />
                      <div className="min-w-0">
                        <h3 className="font-bold text-[15px] truncate">{pkg.name}</h3>
                        <div className="text-[12px] mono truncate" style={{ color: 'var(--muted)' }}>
                          {pkg.id}
                        </div>
                      </div>
                    </SpaLink>
                  </div>
                  <ResultVersions pkg={pkg} locale={locale} />
                  <div className="flex items-center gap-2">
                    {pkg.latestVersion ? (
                      <>
                        {cmd ? (
                          <CopyButton
                            text={cmd}
                            label={locale === 'zh' ? '复制安装命令' : 'Copy install command'}
                            locale={locale}
                            title={cmd}
                            analyticsEvent="copy_install_cmd"
                            analyticsParams={{
                              package_id: pkg.id,
                              source: 'catalog_card'
                            }}
                            onCopied={() =>
                              onToast(locale === 'zh' ? '安装命令已复制' : 'Install command copied')
                            }
                            className="flex-1 min-w-0 truncate h-8 px-3 rounded-xl mono text-[11.5px] text-left bg-[var(--s0)] hover:opacity-90"
                          />
                        ) : null}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onTogglePack(pkg.id);
                          }}
                          aria-pressed={inPack}
                          className="h-8 px-3 rounded-xl text-[12px] font-semibold shrink-0 cursor-pointer transition-colors"
                          style={{
                            background: inPack ? 'var(--brand)' : 'var(--s0)',
                            color: inPack ? '#FFFFFF' : 'var(--brand)'
                          }}
                        >
                          {inPack
                            ? locale === 'zh'
                              ? '✓ 已选'
                              : '✓ Added'
                            : locale === 'zh'
                              ? '+ 装机单'
                              : '+ Pack'}
                        </button>
                      </>
                    ) : pkg.inflight ? (
                      <SpaLink
                        to={{ name: 'pr', num: pkg.inflight.prNumber }}
                        locale={locale}
                        onNavigate={openResult}
                        stopPropagation
                        className="w-full h-8 px-3 rounded-xl text-[12px] font-semibold tint-warn cursor-pointer inline-flex items-center justify-center"
                      >
                        {locale === 'zh'
                          ? `查看新包 PR #${pkg.inflight.prNumber} 排队进度 →`
                          : `View PR #${pkg.inflight.prNumber} Queue Status →`}
                      </SpaLink>
                    ) : null}
                  </div>
                </div>
              );
            })}
      </div>

      {!loading && failed ? <button className="p-5 underline cursor-pointer" onClick={() => setRetry(n => n+1)}>
        {locale === 'zh' ? '软件列表暂不可用，重试' : 'Catalog unavailable. Retry'}
      </button> : !loading && page > totalPages ? (
        <div className="py-16 text-center text-[14px]">
          {locale === 'zh' ? '此页不存在。' : 'This page does not exist. '}
          <SpaLink to={catalogRoute(1)} locale={locale} onNavigate={onNavigate} className="underline">
            {locale === 'zh' ? '返回第一页' : 'Back to page one'}
          </SpaLink>
        </div>
      ) : !loading && items.length === 0 ? (
        <div className="py-16 text-center text-[14px]" style={{ color: 'var(--muted)' }}>
          {locale === 'zh'
            ? '未找到匹配的软件包，换个关键词或按 ⌘K 搜索试试。'
            : 'No matching packages found.'}
        </div>
      ) : null}

      {total > 0 && page <= totalPages ? (
        <div className="mt-8 rounded-2xl px-4 sm:px-5 py-3.5" style={{ background: 'var(--s1)' }}>
          <PaginationBar
            page={page}
            totalPages={totalPages}
            totalItems={total}
            locale={locale}
            loading={loading}
            pageHref={n => withLocaleParam(buildHref(catalogRoute(n)), locale)}
            onPageChange={handlePageChange}
          />
        </div>
      ) : null}
    </div>
  );
}
