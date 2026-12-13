import { useEffect, useState } from 'react';
import { Rss } from 'lucide-react';
import type { UpdatesResponse } from '../../shared/types';
import { publicationLabel } from '../../shared/publication';
import { CopyButton } from '../components/CopyButton';
import { SpaLink } from '../components/SpaLink';
import type { RouteState } from '../lib/router';
import type { Locale } from '../i18n';

type Item = UpdatesResponse['items'][number];
const filters = [
  ['全部', 'All', () => true],
  ['目录已收录', 'In catalog', (p: Item) => p.publication === 'published'],
  ['新增软件', 'New apps', (p: Item) => p.lane === 'newpkg'],
  ['版本更新', 'Updates', (p: Item) => p.lane === 'update'],
  ['等待确认', 'Awaiting confirmation', (p: Item) => p.publication === 'unconfirmed' || p.publication === 'pending'],
  ['开发工具', 'Developer tools', (p: Item) => p.category === 'dev']
] as const;

export default function UpdatesView({ locale, onNavigate, refreshKey }: {
  locale: Locale; onNavigate: (route: RouteState) => void; refreshKey: number;
}) {
  const [sample, setSample] = useState<UpdatesResponse>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [filter, setFilter] = useState(0);
  const zh = locale === 'zh';
  const link = { locale, onNavigate };
  useEffect(() => {
    const ctrl = new AbortController();
    setFailed(false);
    fetch('/api/updates', { signal: ctrl.signal }).then(async res => {
      if (!res.ok) throw new Error();
      const data = await res.json() as UpdatesResponse;
      if (!ctrl.signal.aborted) setSample(data);
    }).catch(() => { if (!ctrl.signal.aborted) setFailed(true); });
    return () => ctrl.abort();
  }, [refreshKey, attempt]);
  const date = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en', { hour: '2-digit', minute: '2-digit', hour12: false });
  const stamp = (iso: string) => date.format(Date.parse(iso)) + ' ' + time.format(Date.parse(iso));
  const groups = new Map<string, Item[]>();
  for (const row of sample?.items.filter(filters[filter][2]) ?? []) {
    const day = date.format(Date.parse(row.mergedAt));
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day)!.push(row);
  }

  return <section className="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-12 space-y-6">
    <h1 className="text-3xl font-bold">{zh ? '近期更新' : 'Recent updates'}</h1>
    <p className="text-[var(--muted)] text-sm leading-6">
      {zh ? '展示近 7 天的部分合并记录，按本地合并时间排列。目录同步可能晚于合并，订阅仅包含已核对收录的版本。'
        : 'A sample from the last seven days, ordered by local merge time. Catalog availability can lag behind a merge. Feeds include only matching catalog versions.'}
    </p>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl px-4 py-3 bg-[var(--s1)] text-sm">
      <span className="hidden sm:flex gap-2 items-center font-semibold"><Rss size={17} className="text-[var(--brand)]" />
        {zh ? '订阅已收录版本' : 'Subscribe to confirmed versions'}</span>
      {['rss', 'atom'].map(format => {
        const href = '/updates.' + format;
        const name = format === 'rss' ? 'RSS' : 'Atom';
        return <div key={name} className="flex gap-2 items-center">
          <a href={href} className="font-semibold hover:underline">{name} ↗</a>
          <CopyButton locale={locale} text={window.location.origin + href}
            label={zh ? '复制地址' : 'Copy link'} title={zh ? '复制 ' + name + ' 地址' : 'Copy ' + name + ' link'} analyticsEvent="copy_updates_feed"
            analyticsParams={{ format }} className="text-xs tint-brand rounded-lg px-2 py-1" />
        </div>;
      })}
    </div>
    {failed && <div role="alert" className="flex flex-wrap gap-2 items-center">
      {sample ? (zh ? '刷新失败，保留上次数据。' : 'Refresh failed. Showing previous data.')
        : (zh ? '更新记录暂不可用。' : 'Updates temporarily unavailable.')}
      <button onClick={() => retry(n => n + 1)} className="tint-brand px-4 py-2 rounded-xl">{zh ? '重试' : 'Retry'}</button>
    </div>}
    {!sample && !failed && <p role="status">{zh ? '正在核对目录…' : 'Checking the catalog…'}</p>}
    {sample && <>
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-[var(--muted)]">
        <span>{zh ? '目录' : 'Catalog'} · {stamp(sample.catalogUpdatedAt)}</span>
        <span>{zh ? '合并样本' : 'Merge sample'} · {stamp(sample.syncedAt)}</span>
        {sample.status !== 'fresh' && <strong>{sample.status === 'stale'
          ? (zh ? '上游延迟，显示旧快照' : 'Upstream delayed. Cached snapshot')
          : (zh ? '仅部分数据可用' : 'Partial data')}</strong>}
      </div>
      <div className="flex flex-wrap gap-2">
        {filters.map(([cn, en, test], i) => <button key={en} aria-pressed={filter === i} onClick={() => setFilter(i)}
          className={`rounded-full px-3 py-2 text-xs font-semibold cursor-pointer ${filter === i ? 'tint-brand' : 'bg-[var(--s1)]'}`}>
          {zh ? cn : en} · {sample.items.filter(test).length}
        </button>)}
      </div>
      {!groups.size && <p>{zh ? '当前样本无匹配记录。' : 'No matching records in this sample.'}</p>}
      {[...groups].map(([day, items]) => <div key={day}>
        <h2 className="font-semibold mb-2">{day}</h2>
        <div className="rounded-2xl px-4 bg-[var(--s1)] divide-y divide-[var(--line)]">
          {items.map(p => <div key={p.prNumber} className="grid grid-cols-[1fr_auto] sm:grid-cols-[auto_1fr_auto_auto] gap-x-3 gap-y-1.5 py-4 text-sm items-center">
            <time dateTime={p.mergedAt} className="row-start-2 sm:row-start-auto text-xs mono text-[var(--muted)]">{time.format(Date.parse(p.mergedAt))}</time>
            <SpaLink {...link} to={{ name: 'package', id: p.packageId, target: p.targetVersion ?? undefined, pr: p.prNumber }}
              className="min-w-0 hover:underline [overflow-wrap:anywhere]">
              <b>{p.packageId}</b> <span className="mono text-xs">{p.targetVersion}</span>
            </SpaLink>
            <span className={p.publication === 'published' ? 'text-[var(--brand)] text-xs' : 'text-xs text-[var(--muted)]'}>
              {publicationLabel(p.publication, locale)}
            </span>
            <SpaLink {...link} to={{ name: 'pr', num: p.prNumber }} className="mono text-xs text-right hover:underline">#{p.prNumber}</SpaLink>
          </div>)}
        </div>
      </div>)}
      {!!sample.reviewing.length && <section className="space-y-3 [overflow-wrap:anywhere]">
        <h2 className="font-semibold">{zh ? '审核中的版本' : 'In review'}</h2>
        {sample.reviewing.map(p => <SpaLink key={p.prNumber} {...link} to={{ name: 'pr', num: p.prNumber }}
          className="block text-sm hover:underline">{p.packageId} · {p.targetVersion} · #{p.prNumber} →</SpaLink>)}
      </section>}
    </>}
    <SpaLink {...link} to={{ name: 'queue' }} className="inline-block text-sm text-[var(--brand)]">
      {zh ? '查看审核队列 →' : 'View the queue →'}
    </SpaLink>
  </section>;
}
