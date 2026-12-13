import { CopyButton } from './CopyButton';
import { queryVersionsCommand } from '../../shared/wingetCommand';
import { useEffect, useRef, useState } from 'react';
import { BookmarkCheck, Check, ChevronDown, GitPullRequest, X } from 'lucide-react';
import { releaseLabel } from '../../shared/release';
import type { Locale } from '../i18n';
import { trackEvent } from '../lib/analytics';
import type { RouteState } from '../lib/router';
import { changeKey, countWatchAction, countWatchReturn, type WatchedPrEntry } from '../lib/tracking';
import { useLibrary } from '../lib/useLibrary';
import type { PrWatches } from '../lib/useWatchedPrs';
import { AppAvatar } from './AppAvatar';
import { SpaLink } from './SpaLink';

interface Row {
  key: string;
  title: string;
  text: string;
  state: string;
  tone: string;
  changed: boolean;
  stale: boolean;
  route: RouteState;
  read: () => void;
  remove: () => void;
  retarget?: () => void;
}

function prRow(entry: WatchedPrEntry, watches: PrWatches, locale: Locale): Row {
  const zh = locale === 'zh';
  const { prNumber, packageId, requestedVersion, targetVersion, lastStage, publication } = entry;
  const key = changeKey(entry);
  const changedTarget = key.startsWith('retarget:');
  const blocked = key === 'blocked';
  const action = blocked || changedTarget || publication === 'closed' || publication === 'removed';
  const state = releaseLabel(changedTarget ? 'changed' : publication ?? lastStage, locale);
  const version = requestedVersion || targetVersion;
  const rank = !publication && lastStage === 'moderator' && entry.lastRank
    ? ' · ' + (zh ? '队列 ' : 'Queue ') + (entry.rankSource === 'exact' ? '#' : '≈#') + entry.lastRank : '';
  const showPackage = publication && !action && packageId !== 'Unknown.PRTitle';
  return {
    key: 'pr:' + prNumber,
    title: packageId,
    text: ['#' + prNumber, version].filter(Boolean).join(' · ') + (changedTarget ? ' → ' + targetVersion : rank),
    state,
    tone: action ? 'tint-err' : key === 'published' ? 'tint-ok' : 'tint-warn',
    changed: entry.readKey !== key,
    stale: watches.outdated.has(prNumber),
    route: showPackage
      ? { name: 'package', id: packageId, target: version ?? undefined, pr: prNumber }
      : { name: 'pr', num: prNumber },
    read: () => watches.acknowledge(entry),
    remove: () => watches.toggle(entry),
    retarget: changedTarget ? () => watches.acknowledge(entry, true) : undefined
  };
}

interface Props {
  dedicated?: boolean;
  locale: Locale;
  onNavigate: (route: RouteState) => void;
  watches: PrWatches;
  refreshKey: number;
  catalogUpdatedAt?: string;
}

export function PackageLibrary({ dedicated, locale, onNavigate, watches, refreshKey, catalogUpdatedAt }: Props) {
  const zh = locale === 'zh';
  const [expanded, setExpanded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [checking, setChecking] = useState(false);
  const library = useLibrary(refreshKey + retry, catalogUpdatedAt);
  const { refresh } = watches;
  useEffect(() => {
    const controller = new AbortController();
    setChecking(true);
    void refresh(controller.signal).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [refresh, refreshKey, retry]);

  const rows: Row[] = watches.entries.map(entry => prRow(entry, watches, locale));
  for (const entry of library.favorites) {
    const changed = !!entry.latestVersion && entry.version !== entry.latestVersion;
    rows.push({
      key: 'pkg:' + entry.id, title: entry.name,
      text: entry.id + ' · ' + entry.version + (changed ? ' → ' + entry.latestVersion : ''),
      state: changed ? (zh ? '目录版本变化' : 'Catalog changed') : (zh ? '跟踪更新' : 'Following releases'),
      tone: changed ? 'tint-ok' : 'tint-muted',
      changed, stale: library.outdated.has(entry.id),
      route: { name: 'package', id: entry.id },
      read: () => library.update(entry, true),
      remove: () => library.update(entry, false)
    });
  }
  const priority = (row: Row) => (row.changed ? 0 : 4) + (row.tone === 'tint-err' ? 0 : row.tone === 'tint-ok' ? 1 : 2);
  rows.sort((a, b) => priority(a) - priority(b));
  const unread = rows.filter(row => row.changed).length;
  const shown = (dedicated || expanded ? rows : rows.slice(0, 3)).map(row => ({
    ...row,
    query: row.changed && !row.stale && row.route.name === 'package'
      ? queryVersionsCommand(row.route.id) : null
  }));
  const partial = rows.some(row => row.stale);
  const visibleChanges = shown.some(item => item.changed && !item.stale);
  const counted = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const hasEntries = rows.length > 0;
  useEffect(() => {
    if (hasEntries) countWatchReturn();
  }, [hasEntries]);
  useEffect(() => {
    if (counted.current || !visibleChanges || !panel.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        counted.current = true;
        trackEvent('watch_change_seen');
        observer.disconnect();
      }
    });
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, [visibleChanges]);

  if (!dedicated && !rows.length && !library.recent.length) return null;
  return <section className="max-w-6xl mx-auto px-4 sm:px-5 mb-5 space-y-3">
    {!hasEntries && library.storageError && <p className="text-xs tint-err p-2 rounded-lg" role="alert">
      {zh ? '无法清除记录，请检查浏览器存储权限' : 'Cannot clear history. Check browser storage permissions.'}
    </p>}
    {dedicated && !hasEntries && <div className="p-8 text-center rounded-2xl bg-[var(--s1)]">
      <BookmarkCheck size={28} className="mx-auto text-[var(--brand)] mb-3" aria-hidden />
      <h2 className="font-semibold text-lg">{zh ? '从一个常用软件开始' : 'Start with an app you use'}</h2>
      <p className="my-3 text-[var(--muted)] text-sm">
        {zh ? '打开软件页跟踪更新，或在 PR 页跟踪提交。记录仅保存在此浏览器。'
          : 'Follow software updates or a pull request. Your choices stay in this browser.'}
      </p>
      <SpaLink to={{name:'packages'}} locale={locale} onNavigate={onNavigate}
        className="inline-block bg-[#155ce8] text-white rounded-xl px-4 py-2.5 font-semibold">
        {zh ? '浏览软件库' : 'Browse packages'}
      </SpaLink>
    </div>}
    {hasEntries && <div id="following" className="rounded-2xl border border-[var(--line)] p-3 sm:px-5 sm:py-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-2">
          <BookmarkCheck size={18} className="text-[var(--brand)]" aria-hidden="true" />
          <h2 className="text-[15px] font-bold">{dedicated ? (zh ? '全部记录' : 'All follows') : (zh ? '我的跟踪' : 'Following')}</h2>
          <span className="tint-muted text-xs num px-2 py-0.5 rounded-lg">{rows.length}</span>
          {unread > 0 && <span className="text-xs font-semibold text-[var(--brand)]" role="status">
            {unread} {zh ? '项变化' : 'changed'}
          </span>}
        </div>
        <span className="text-xs text-[var(--muted)]">
          {zh ? '仅保存在此浏览器，回访查看变化' : 'Saved in this browser. Check back for changes.'}
        </span>
      </div>
      {(watches.storageError || library.storageError) && <p className="mb-2 text-xs tint-err p-2 rounded-lg" role="alert">
        {zh ? '无法保存更改，请检查浏览器存储权限' : 'Cannot save changes. Check browser storage permissions.'}
      </p>}
      {partial && <p className="mb-2 text-xs tint-warn p-2 rounded-lg" role="status">
        {zh ? '部分查询失败，已保留上次记录' : 'Some checks failed. Showing last known results.'}
        <button type="button" onClick={() => setRetry(n => n + 1)} disabled={checking}
          className="ml-2 cursor-pointer underline">{zh ? '重试' : 'Retry'}</button>
      </p>}
      <div ref={panel} className="space-y-1.5">
        {shown.map(row => <div key={row.key}
          className="flex flex-wrap gap-2 items-center rounded-xl bg-[var(--s1)] px-3 py-2">
          <SpaLink to={row.route} locale={locale} onNavigate={onNavigate}
            onBeforeNavigate={() => { if (row.changed && !row.stale && row.tone === 'tint-err' && row.route.name === 'pr') countWatchAction(); }}
            className="flex items-center gap-2.5 flex-auto min-w-0 basis-64 hover:text-[var(--brand)]">
            {row.key.startsWith('pr:') ? <GitPullRequest className="shrink-0 text-[var(--muted)]" size={20} aria-hidden="true" />
              : <AppAvatar id={row.key.slice(4)} name={row.title} size="xs" />}
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px]" title={row.title}>{row.title}</b>
              <span className="block text-xs text-[var(--muted)] break-all">{row.text}</span>
            </span>
            <span className={`text-[11px] leading-5 text-center px-2 rounded-md max-w-[45%] break-words ${row.stale ? 'tint-muted' : row.tone}`}>
              {row.stale ? (zh ? '上次记录' : 'Last known') + ' · ' : ''}{row.state}
            </span>
          </SpaLink>
          <div className="flex items-center flex-wrap gap-2 ml-auto text-xs">
            {row.query && !checking && <CopyButton locale={locale} text={row.query}
              title={row.query} label={zh ? '复制核对命令' : 'Copy check command'}
              analyticsEvent="copy_query_cmd" onCopied={() => countWatchAction()}
              className="font-medium px-2 py-2 rounded-lg tint-brand" />}
            {row.retarget && !row.stale && <button type="button" onClick={row.retarget}
              className="py-2 cursor-pointer text-[var(--brand)] hover:underline">
              {zh ? '改跟新目标' : 'Follow new target'}
            </button>}
            {row.changed && <button type="button" onClick={row.read}
              className="inline-flex items-center gap-1 cursor-pointer py-2 font-medium text-[var(--brand)] hover:underline">
              <Check size={14} aria-hidden="true" />{zh ? '标为已读' : 'Mark as read'}
            </button>}
            <button type="button" onClick={row.remove} title={zh ? '取消跟踪' : 'Unfollow'}
              aria-label={(zh ? '取消跟踪 ' : 'Unfollow ') + row.title + ' ' + row.text}
              className="cursor-pointer hover:text-[var(--err)] text-[var(--muted)] p-2">
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </div>)}
      </div>
      {!dedicated && rows.length > 3 && <button type="button" className="mt-3 flex gap-1 mx-auto items-center text-xs text-[var(--brand)] cursor-pointer"
        onClick={() => setExpanded(prev => !prev)} aria-expanded={expanded}>
        {expanded ? (zh ? '收起' : 'Show less') : (zh ? '查看全部 ' : 'Show all ') + rows.length}
        <ChevronDown size={14} className={expanded ? 'rotate-180' : ''} aria-hidden="true" />
      </button>}
    </div>}
    {library.recent.length > 0 && <div className="flex items-center flex-wrap gap-2 text-[12px]">
      <b>{zh ? '最近访问' : 'Recent'}</b>
      {library.recent.map(item => <SpaLink key={item.id} to={{name:'package',id:item.id}} locale={locale} onNavigate={onNavigate}
        className="rounded-lg px-3 py-1.5 tint-brand max-w-full truncate">{item.name}</SpaLink>)}
      <button type="button" className="cursor-pointer underline ml-auto" onClick={library.clearRecent}>
        {zh ? '清除记录' : 'Clear history'}
      </button>
    </div>}
  </section>;
}
