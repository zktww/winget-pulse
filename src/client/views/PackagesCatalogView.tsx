import { useEffect, useRef, useState } from 'react';
import type { PackageSummary } from '../../shared/types';
import { type Locale } from '../i18n';
import { AppAvatar } from '../components/AppAvatar';
import { CopyButton } from '../components/CopyButton';
import { PaginationBar } from '../components/PaginationBar';
import { SpaLink } from '../components/SpaLink';
import { packageRoute, ResultVersions } from '../components/PackageResult';
import { installCommand } from '../../shared/wingetCommand';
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

const PAGE_SIZE = 24;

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
  const [loading, setLoading] = useState(true);
  const topRef = useRef<HTMLDivElement | null>(null);

  // Sync state when browser Back/Forward or CommandPalette navigates to /packages?...
  useEffect(() => {
    setQuery(initialQuery);
    setCategory(initialCategory || 'all');
    setMode(initialMode || 'all');
    setPublisher(initialPublisher || '');
    setCommand(initialCommand || '');
    setPage(initialPage > 0 ? initialPage : 1);
  }, [initialQuery, initialCategory, initialMode, initialPublisher, initialCommand, initialPage]);

  // Keep browser address bar synchronized so F5 refresh, share links & Back button preserve filter/page
  useEffect(() => {
    const targetHref = withLocaleParam(
      buildHref({
        name: 'packages',
        q: query.trim() || undefined,
        category: category !== 'all' ? category : undefined,
        mode: mode !== 'all' ? mode : undefined,
        publisher: publisher.trim() || undefined,
        command: command.trim() || undefined,
        page: page > 1 ? page : undefined
      }),
      locale
    );
    const currentHref = `${window.location.pathname}${window.location.search}`;
    if (targetHref !== currentHref) {
      window.history.replaceState(null, '', targetHref);
    }
  }, [query, category, mode, publisher, command, page, locale]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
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
            const lastPage = Math.max(1, Math.ceil(json.total / PAGE_SIZE));
            if (page > lastPage) setPage(lastPage);
          }
        } catch {
          if (!cancelled) {
            setFailed(true);
            setItems([]);
            setTotal(0);
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      },
      trimmed ? 200 : 0
    );

    return () => {
      controller.abort();
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [category, mode, publisher, command, query, page, retry, locale]);

  const handlePageChange = (nextPage: number) => {
    setPage(nextPage);
    topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const pills: Array<{ cat: string; m: string; label: string }> = [
    { cat: 'all', m: 'all', label: locale === 'zh' ? '全部软件' : 'All Apps' },
    { cat: 'dev', m: 'all', label: locale === 'zh' ? '开发与终端' : 'Dev & CLI' },
    { cat: 'productivity', m: 'all', label: locale === 'zh' ? '效率与笔记' : 'Productivity' },
    { cat: 'utility', m: 'all', label: locale === 'zh' ? '系统与网络' : 'Utilities' },
    { cat: 'media', m: 'all', label: locale === 'zh' ? '设计影音' : 'Media & Design' },
    { cat: 'all', m: 'inflight', label: locale === 'zh' ? '⚡ 有在途更新' : '⚡ In-Flight' },
    { cat: 'all', m: 'unlisted', label: locale === 'zh' ? '🌱 待收录新包' : '🌱 Unlisted New' }
  ];

  return (
    <div ref={topRef} className="max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">
            {locale === 'zh' ? '软件库' : 'Software Catalog'}
          </h1>
          <p className="text-[13px] mt-1" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? `微软官方 source2.msix 全量索引 (${totalCatalogCount?.toLocaleString('en-US') ?? '—'} 款) · 一键复制安装或加入装机单`
              : `Full Microsoft source2.msix index (${totalCatalogCount?.toLocaleString('en-US') ?? '—'} packages)`}
          </p>
        </div>

        <div
          className="relative w-full sm:w-80 flex items-center rounded-xl"
          style={{ background: 'var(--s1)', border: '1px solid var(--line)' }}
        >
          <input
            value={query}
            onChange={(e) => {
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
            <button
              key={`${p.cat}-${p.m}`}
              type="button"
              onClick={() => {
                setCategory(p.cat);
                setMode(p.m);
                setPage(1);
              }}
              className="px-3.5 py-1.5 rounded-full whitespace-nowrap font-medium cursor-pointer transition-colors"
              style={{
                background: active ? 'var(--brand)' : 'var(--s1)',
                color: active ? '#FFFFFF' : 'var(--ink)'
              }}
            >
              {p.label}
            </button>
          );
        })}
        </div>
      </div>

      {/* Grid */}
      {partial && !loading && !failed && <p className="mt-4 text-xs" style={{ color: 'var(--muted)' }}>
        {locale === 'zh' ? `当前快照可浏览 ${total} 款软件，未覆盖全部 PR。` : `${total} packages in this snapshot. Some PRs are outside this sample.`}
      </p>}
      <div className={`mt-6 grid sm:grid-cols-2 lg:grid-cols-3 gap-4 ${loading && items.length > 0 ? 'opacity-60 transition-opacity' : ''}`}>
        {loading && items.length === 0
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
                  onClick={() => onNavigate(route)}
                  className="rounded-3xl p-5 flex flex-col justify-between gap-4 card-hover cursor-pointer"
                  style={{ background: 'var(--s1)' }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <SpaLink
                      to={route}
                      locale={locale}
                      onNavigate={onNavigate}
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
                        onNavigate={onNavigate}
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

      {failed ? <button className="p-5 underline cursor-pointer" onClick={() => setRetry(n => n+1)}>
        {locale === 'zh' ? '软件列表暂不可用，重试' : 'Catalog unavailable. Retry'}
      </button> : !loading && items.length === 0 ? (
        <div className="py-16 text-center text-[14px]" style={{ color: 'var(--muted)' }}>
          {locale === 'zh'
            ? '未找到匹配的软件包，换个关键词或按 ⌘K 搜索试试。'
            : 'No matching packages found.'}
        </div>
      ) : null}

      {total > 0 ? (
        <div className="mt-8 rounded-2xl px-4 sm:px-5 py-3.5" style={{ background: 'var(--s1)' }}>
          <PaginationBar
            page={page}
            totalPages={totalPages}
            totalItems={total}
            locale={locale}
            loading={loading}
            onPageChange={handlePageChange}
          />
        </div>
      ) : null}
    </div>
  );
}
