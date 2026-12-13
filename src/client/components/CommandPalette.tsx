import { useEffect, useMemo, useRef, useState } from 'react';
import type { InflightPrItem, PackageSummary, UnifiedSearchResponse } from '../../shared/types';
import { AppAvatar } from './AppAvatar';
import { CopyButton } from './CopyButton';
import { packageRoute, ResultVersions } from './PackageResult';
import { installCommand } from '../../shared/wingetCommand';
import { InflightStatusPill } from './StatusPill';
import type { Locale } from '../i18n';
import { trackEvent } from '../lib/analytics';
import type { RouteState } from '../lib/router';

interface CommandPaletteProps {
  open: boolean;
  initialQuery?: string;
  locale: Locale;
  dark: boolean;
  onClose: () => void;
  onNavigate: (route: RouteState) => void;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onOpenPackDrawer: () => void;
  selectedPackSet: Set<string>;
  onTogglePack: (id: string) => void;
}

type PaletteOption =
  | { kind: 'pkg'; key: string; pkg: PackageSummary }
  | { kind: 'pr'; key: string; pr: InflightPrItem }
  | { kind: 'author'; key: string; handle: string }
  | { kind: 'cmd'; key: string; label: string; hint?: string; action: () => void };

export function CommandPalette({
  open,
  initialQuery = '',
  locale,
  dark,
  onClose,
  onNavigate,
  onToggleTheme,
  onToggleLocale,
  onOpenPackDrawer,
  selectedPackSet,
  onTogglePack
}: CommandPaletteProps) {
  const [query, setQuery] = useState(initialQuery);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [results, setResults] = useState<UnifiedSearchResponse | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const resultList = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setResults(null);
      setQuery(initialQuery);
      setActiveIndex(0);
      const previous = document.activeElement;
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => {
        window.clearTimeout(timer);
        if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      };
    }
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    setFailed(false);
    setResults(null);
    setActiveIndex(0);
    if (resultList.current) resultList.current.scrollTop = 0;
    if (!trimmed) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const started = performance.now();
        const url = `/api/search?q=${encodeURIComponent(trimmed)}&limit=8&lang=${locale}`;
        const init = { signal: controller.signal };
        const res = await fetch(url + '&local=1', init);
        if (!res.ok) throw new Error('Search failed');
        let json = (await res.json()) as UnifiedSearchResponse;
        if (!cancelled) {
          const latency = Math.round(performance.now() - started);
          trackEvent('search_response', { duration_ms: latency, intent: json.intent });
        }
        if (!cancelled && json.intent === 'package' && trimmed.length >= 3 &&
            json.packages.length < 3 && !json.prs.length) {
          setResults(json);
          const full = await fetch(url, init);
          if (!full.ok) throw new Error('PR search failed');
          json = await full.json();
        }
        if (!cancelled) {
          setResults(json);
          if (trimmed.length >= 2) {
            const totalHits = json.packages.length + json.prs.length;
            trackEvent(totalHits === 0 ? 'search_zero_result' : 'search_query', {
              intent: json.intent,
              result_count: totalHits,
              query_length: Math.min(trimmed.length, 64)
            });
          }
        }
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);

    return () => {
      controller.abort();
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, locale]);

  const commands = useMemo<PaletteOption[]>(() => {
    const base: PaletteOption[] = [
      {
        kind: 'cmd',
        key: 'cmd-obs',
        label: locale === 'zh' ? '查看软件示例：Obsidian' : 'Inspect Package: Obsidian',
        hint: 'Obsidian.Obsidian',
        action: () => onNavigate({ name: 'package', id: 'Obsidian.Obsidian' })
      },
      {
        kind: 'cmd',
        key: 'cmd-pr482214',
        label:
          locale === 'zh'
            ? '查看在审 PR 示例：#482214 zktww.ChatGPTInstaller'
            : 'Inspect Live PR: #482214 zktww.ChatGPTInstaller',
        hint: '#482214',
        action: () => onNavigate({ name: 'pr', num: 482214 })
      },
      {
        kind: 'cmd',
        key: 'cmd-queue',
        label: locale === 'zh' ? '打开队列雷达看板' : 'Open Queue Radar',
        hint: '/queue',
        action: () => onNavigate({ name: 'queue' })
      },
      {
        kind: 'cmd',
        key: 'cmd-packages',
        label: locale === 'zh' ? '浏览完整软件库' : 'Browse Full Software Catalog',
        hint: '/packages',
        action: () => onNavigate({ name: 'packages' })
      },
      {
        kind: 'cmd',
        key: 'cmd-pack',
        label: locale === 'zh' ? '打开批量装机单抽屉' : 'Open Install Pack Drawer',
        hint: '.winget',
        action: () => onOpenPackDrawer()
      },
      {
        kind: 'cmd',
        key: 'cmd-theme',
        label:
          locale === 'zh'
            ? `切换为${dark ? '浅色' : '深色'}主题`
            : `Switch to ${dark ? 'Light' : 'Dark'} Theme`,
        hint: dark ? '☀' : '☾',
        action: () => onToggleTheme()
      },
      {
        kind: 'cmd',
        key: 'cmd-lang',
        label: locale === 'zh' ? 'Switch Language to English' : '切换界面语言为中文',
        hint: locale === 'zh' ? 'EN' : '中文',
        action: () => onToggleLocale()
      }
    ];
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (c) =>
        c.kind === 'cmd' &&
        (c.label.toLowerCase().includes(q) || (c.hint ?? '').toLowerCase().includes(q))
    );
  }, [locale, dark, query, onNavigate, onOpenPackDrawer, onToggleTheme, onToggleLocale]);

  const options = useMemo<PaletteOption[]>(() => {
    const list: PaletteOption[] = [];
    const trimmed = query.trim();

    if (trimmed.startsWith('@') && trimmed.length > 1) {
      const cleanHandle = trimmed.slice(1).replace(/[^A-Za-z0-9-]/g, '');
      if (cleanHandle) {
        list.push({
          kind: 'author',
          key: `author-${cleanHandle}`,
          handle: cleanHandle
        });
      }
    }

    const directNumMatch = trimmed.match(/^#?(\d{4,7})$/);
    if (directNumMatch && (!results || results.prs.length === 0)) {
      const prNum = Number(directNumMatch[1]);
      list.push({
        kind: 'cmd',
        key: `jump-pr-${prNum}`,
        label: locale === 'zh' ? `直接诊断 PR #${prNum}` : `Diagnose PR #${prNum}`,
        hint: `/pr/${prNum}`,
        action: () => onNavigate({ name: 'pr', num: prNum })
      });
    }

    if (results) {
      for (const pkg of results.packages.slice(0, 6)) {
        list.push({ kind: 'pkg', key: `pkg-${pkg.id}`, pkg });
      }
      if (results.packages.length > 6) {
        list.push({
          kind: 'cmd',
          key: 'catalog-results',
          label: locale === 'zh' ? '查看全部软件结果' : 'View all software results',
          action: () => onNavigate({ name: 'packages', q: trimmed })
        });
      }
      for (const pr of results.prs.slice(0, 5)) {
        list.push({ kind: 'pr', key: `pr-${pr.prNumber}`, pr });
      }
    }

    for (const cmd of commands) {
      list.push(cmd);
    }

    return list;
  }, [query, results, commands, locale, onNavigate]);

  const selectOption = (opt: PaletteOption | undefined) => {
    if (!opt) return;
    onClose();
    if (opt.kind === 'pkg') {
      trackEvent('select_search_result', { target_kind: 'pkg', package_id: opt.pkg.id });
      onNavigate(packageRoute(opt.pkg));
    } else if (opt.kind === 'pr') {
      trackEvent('select_search_result', { target_kind: 'pr', pr_number: opt.pr.prNumber });
      onNavigate({ name: 'pr', num: opt.pr.prNumber });
    } else if (opt.kind === 'author') {
      trackEvent('select_search_result', { target_kind: 'author' });
      onNavigate({ name: 'author', handle: opt.handle });
    } else {
      opt.action();
    }
  };

  const moveSelection = (step: number) => {
    if (!options.length) return;
    const next = (activeIndex + options.length + step) % options.length;
    setActiveIndex(next);
    resultList.current?.children[next]?.scrollIntoView({ block: 'nearest' });
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={locale === 'zh' ? '软件搜索和快捷操作' : 'Command Palette'}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
        if (e.key === 'Tab') {
          const controls = e.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled)');
          const first = controls[0], last = controls[controls.length - 1];
          if (e.shiftKey ? e.target === first : e.target === last) {
            e.preventDefault();
            (e.shiftKey ? last : first)?.focus();
          }
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-start justify-center pt-[8vh] sm:pt-[12vh] px-3 sm:px-4"
      style={{ background: 'rgba(5, 16, 38, 0.52)', backdropFilter: 'blur(4px)' }}
    >
      <div
        className="w-full max-w-2xl rounded-2xl overflow-hidden flex flex-col max-h-[78dvh]"
        style={{
          background: 'var(--s0)',
          border: '1px solid var(--line)',
          boxShadow: '0 30px 80px -20px rgba(5, 16, 38, 0.55)'
        }}
      >
        <div
          className="flex items-center gap-3 px-4 sm:px-5 h-14 shrink-0"
          style={{ borderBottom: '1px solid var(--line)' }}
        >
          <span className="text-[18px] shrink-0" style={{ color: 'var(--brand)' }}>
            ⌕
          </span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={locale === 'zh' ? '搜索软件、包 ID 或 PR' : 'Search software, ID or PR'}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                moveSelection(e.key === 'ArrowDown' ? 1 : -1);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                selectOption(options[activeIndex]);
              }
            }}
            placeholder={
              locale === 'zh'
                ? '搜软件、包 ID、#PR 号、@GitHub 用户名，或输入命令…'
                : 'Search software, package ID, #PR, @author, or command…'
            }
            className="flex-1 bg-transparent outline-none text-[15px] min-w-0"
            style={{ color: 'var(--ink)' }}
          />
          {loading ? (
            <span className="text-[11px] mono shrink-0" style={{ color: 'var(--muted)' }}>
              {locale === 'zh' ? '检索中…' : 'Searching…'}
            </span>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="mono text-[11px] px-1.5 py-0.5 rounded cursor-pointer shrink-0"
            style={{ background: 'var(--s1)', color: 'var(--muted)' }}
          >
            ESC
          </button>
        </div>

        {results?.correction && results.packages.length > 0 && (
          <div role="status" className="px-5 pt-2 text-xs" style={{ color: 'var(--muted)' }}>
            {locale === 'zh' ? `已按“${results.correction}”搜索软件` : `Showing package results for “${results.correction}”`}
          </div>
        )}
        <div ref={resultList} className="overflow-y-auto overscroll-contain p-2 text-[13px] space-y-0.5">
          {options.length === 0 && !loading ? (
            <div className="py-8 text-center text-[13px]" style={{ color: 'var(--muted)' }}>
              {failed ? (locale === 'zh' ? '搜索暂不可用，请重试' : 'Search unavailable. Try again.')
                : /\d+\.\d+\.\d+$/.test(query.trim())
                ? (locale === 'zh'
                  ? '当前目录未匹配到此版本。试试去掉版本号搜索，再到软件详情查看历史版本。'
                  : 'No catalog match for this version. Search without the version, then check version history on the package page.')
                : locale === 'zh'
                ? '未找到匹配软件或 PR，试试输入完整包 ID 或 #PR 编号'
                : 'No matching package or PR found.'}
            </div>
          ) : (
            options.map((opt, idx) => {
              const active = idx === activeIndex;
              const pkg = opt.kind === 'pkg' ? opt.pkg : null;
              const inPack = pkg && selectedPackSet.has(pkg.id);
              const command = pkg?.latestVersion && installCommand(pkg.id, pkg.latestVersion);
              const prevKind = idx > 0 ? options[idx - 1].kind : null;
              const showHeader = opt.kind !== prevKind && opt.key !== 'catalog-results';
              const headerText =
                opt.kind === 'pkg'
                  ? locale === 'zh'
                    ? '软件 · 按包 ID 和版本选择'
                    : 'Software · Check package ID and version'
                  : opt.kind === 'pr'
                    ? 'PR'
                    : opt.kind === 'author'
                      ? locale === 'zh'
                        ? '贡献者主页'
                        : 'Contributor'
                      : locale === 'zh'
                        ? '快捷操作'
                        : 'Quick Actions';

              return (
                <div key={opt.key}>
                  {showHeader ? (
                    <div
                      className="px-3 pt-2.5 pb-1 text-[11px] font-medium"
                      style={{ color: 'var(--muted)' }}
                    >
                      {headerText}
                    </div>
                  ) : null}

                  <div
                    className="flex items-center gap-1 sm:gap-2 pr-1.5 rounded-xl transition-colors"
                    onMouseMove={() => { if (!active) setActiveIndex(idx); }}
                    style={{ background: active ? 'var(--s1)' : 'transparent' }}
                  >
                    <button
                      type="button"
                      onClick={() => selectOption(opt)}
                      className="min-w-0 flex-1 flex items-center justify-between gap-2.5 px-2 sm:px-3 py-2.5 rounded-xl text-left cursor-pointer"
                    >
                      {opt.kind === 'pkg' ? (
                        <>
                          <span className="hidden sm:block shrink-0">
                            <AppAvatar id={opt.pkg.id} name={opt.pkg.name} unlisted={!opt.pkg.latestVersion} size="xs" />
                          </span>
                          <span className="flex-1 min-w-0 space-y-1">
                            <span className="flex flex-wrap gap-x-2 items-baseline">
                              <b className="font-semibold [overflow-wrap:anywhere]">{opt.pkg.name}</b>
                              <span className="mono text-[11px] [overflow-wrap:anywhere]" style={{ color: 'var(--muted)' }}>
                                {opt.pkg.id}
                              </span>
                            </span>
                            <ResultVersions pkg={opt.pkg} locale={locale} />
                          </span>
                        </>
                      ) : opt.kind === 'pr' ? (
                        <>
                          <div className="min-w-0 flex-1 truncate">
                            <span className="mono font-semibold" style={{ color: 'var(--brand)' }}>
                              #{opt.pr.prNumber}
                            </span>{' '}
                            <span className="font-medium ml-1">{opt.pr.packageId}</span>{' '}
                            {opt.pr.targetVersion ? (
                              <span className="mono text-[12px]" style={{ color: 'var(--muted)' }}>
                                {opt.pr.targetVersion}
                              </span>
                            ) : null}
                          </div>
                          <InflightStatusPill pr={opt.pr} locale={locale} />
                        </>
                      ) : opt.kind === 'author' ? (
                        <>
                          <span className="font-medium">
                            {locale === 'zh'
                              ? `查看 @${opt.handle} 的全部 PR 合集页`
                              : `View @${opt.handle}'s PR portfolio`}
                          </span>
                          <span className="mono text-[11px]" style={{ color: 'var(--brand)' }}>
                            /@{opt.handle} →
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="truncate">{opt.label}</span>
                          {opt.hint ? (
                            <span
                              className="mono text-[11px] px-2 py-0.5 rounded shrink-0"
                              style={{ background: 'var(--s2)', color: 'var(--muted)' }}
                            >
                              {opt.hint}
                            </span>
                          ) : null}
                        </>
                      )}
                    </button>
                    {pkg?.latestVersion && (
                      <>
                        {command && (
                          <CopyButton
                            text={command}
                            locale={locale}
                            title={command}
                            label={locale === 'zh' ? '复制命令' : 'Copy'}
                            analyticsEvent="copy_install_cmd"
                            analyticsParams={{ package_id: pkg.id, source: 'palette' }}
                            className="h-9 px-2 sm:px-3 shrink-0 rounded-lg tint-brand text-xs font-medium hover:opacity-80"
                          />
                        )}
                        <button
                          type="button"
                          disabled={!!inPack}
                          title={locale === 'zh' ? '加入装机单后继续搜索' : 'Add to pack and keep searching'}
                          onClick={() => {
                            onTogglePack(pkg.id);
                            inputRef.current?.focus();
                            inputRef.current?.select();
                          }}
                          className="h-9 px-2 sm:px-3 shrink-0 rounded-lg text-xs font-medium cursor-pointer disabled:cursor-default hover:opacity-80"
                          style={{ background: 'var(--s2)', color: inPack ? 'var(--ok)' : 'var(--ink)' }}
                        >
                          {inPack ? (locale === 'zh' ? '✓ 已选' : '✓ Added') : (locale === 'zh' ? '+ 装机单' : '+ Pack')}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
