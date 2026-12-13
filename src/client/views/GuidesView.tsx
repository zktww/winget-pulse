import { useEffect, useState } from 'react';
import { ArrowRight, BookOpen } from 'lucide-react';
import { guideFor, guides } from '../../shared/guides';
import { packParams } from '../../shared/packIds';
import { installCommand, queryVersionsCommand } from '../../shared/wingetCommand';
import type { PackageSummary } from '../../shared/types';
import type { RouteState } from '../lib/router';
import type { Locale } from '../i18n';
import { CopyButton } from '../components/CopyButton';
import { SpaLink } from '../components/SpaLink';

interface Props {
  slug?: string;
  locale: Locale;
  onNavigate: (route: RouteState) => void;
}

export default function GuidesView({ slug, locale, onNavigate }: Props) {
  const zh = locale === 'zh';
  const guide = guideFor(slug);
  const [items, setItems] = useState<PackageSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [filter, setFilter] = useState('');
  const title = zh ? '选包指南' : 'Package guides';
  const missing = zh ? '未找到这篇指南' : 'Guide not found';
  const link = { locale, onNavigate };
  useEffect(() => {
    if (slug) document.title = (guide?.title[locale] ?? missing) + ' — WinGet Pulse';
  }, [slug, guide, locale, missing]);

  useEffect(() => {
    if (!guide) return;
    const ctrl = new AbortController();
    setFailed(false);
    const params = packParams(guide.choices.map(p => p.id));
    fetch('/api/packages/batch?' + params, { signal: ctrl.signal }).then(async res => {
      if (!res.ok) throw new Error();
      const data = await res.json() as { items: PackageSummary[] };
      if (!ctrl.signal.aborted) setItems(data.items);
    }).catch(() => { if (!ctrl.signal.aborted) setFailed(true); });
    return () => ctrl.abort();
  }, [guide, attempt]);

  const list = guides.filter(g => [g.title.zh, g.title.en, ...g.choices.map(c => c.id)].some(
    text => text.toLowerCase().includes(filter.trim().toLowerCase())
  ));
  return <section className="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-12 space-y-6">
    {slug && <SpaLink {...link} to={{ name: 'guides' }} className="block text-sm font-semibold text-[var(--brand)]">← {title}</SpaLink>}
    {guide ? <>
      <h1 className="font-bold text-2xl sm:text-3xl text-balance">{guide.title[locale]}</h1>
      <p className="max-w-3xl leading-7 text-[var(--muted)]">{guide.tip[locale]}</p>
      {failed && <button onClick={() => retry(n => n + 1)} className="tint-brand rounded-xl px-4 py-2">
        {zh ? '目录读取失败，点此重试' : 'Catalog unavailable. Retry'}</button>}
      <div className="grid gap-4">
        {guide.choices.map(({ id, use }) => {
          const version = items?.find(p => p.id === id)?.latestVersion;
          const command = version ? installCommand(id, version) : null;
          const check = queryVersionsCommand(id);
          return <article key={id} className="p-5 rounded-2xl bg-[var(--s1)] space-y-3 min-w-0 [overflow-wrap:anywhere]">
            <h2 className="font-semibold">{use[locale]}</h2>
            <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-sm mono">
              <SpaLink {...link} to={{ name: 'package', id }} className="text-[var(--brand)] hover:underline">{id} ↗</SpaLink>
              <span className="text-[var(--muted)]">{version ? 'v' + version : failed ? '' : items ?
                (zh ? '当前目录未收录' : 'Not in this catalog') : (zh ? '正在核对…' : 'Checking…')}</span>
            </div>
            <div className="flex items-center justify-between gap-3 flex-wrap rounded-xl bg-[var(--s0)] px-4 py-3">
              <code className="mono text-xs">{command || check}</code>
              {(command || check) && <CopyButton text={(command || check)!} locale={locale}
                label={command ? (zh ? '复制安装命令' : 'Copy install') : (zh ? '复制查询命令' : 'Copy version check')}
                className="text-xs font-semibold text-[var(--brand)]" analyticsEvent={command ? 'copy_install_cmd' : 'copy_query_cmd'} />}
            </div>
          </article>;
        })}
      </div>
      <p className="text-sm text-[var(--muted)]">{zh ? '安装前请核对本机软件源、架构和版本。可点击软件 ID 查看历史版本和审核进度。'
        : 'Check local source, architecture and version before installing. Open an ID for history and review status.'}</p>
    </> : slug ? <h1 className="font-semibold text-2xl">{missing}</h1> : <>
      <div className="flex gap-3 items-center"><BookOpen className="text-[var(--brand)]"/><h1 className="font-bold text-3xl">{title}</h1></div>
      <p className="text-[var(--muted)]">{zh ? '按实际用途对比发行版，核对当前目录版本，再复制对应命令。'
        : 'Compare editions by task, check the catalog version and copy the matching command.'}</p>
      <input type="search" value={filter} onChange={e => setFilter(e.target.value)}
        placeholder={zh ? '查找指南或软件 ID' : 'Find a guide or package ID'}
        aria-label={zh ? '查找指南' : 'Find guides'} className="w-full max-w-lg bg-[var(--s1)] px-4 py-3 rounded-xl" />
      <div className="grid sm:grid-cols-2 gap-3">
        {list.map(g => <SpaLink key={g.slug} {...link} to={{ name: 'guides', slug: g.slug }}
          className="rounded-2xl p-5 bg-[var(--s1)] min-w-0 card-hover">
          <h2 className="flex gap-3 justify-between font-semibold">{g.title[locale]}<ArrowRight className="shrink-0 text-[var(--brand)]" size={17}/></h2>
          <p className="mono text-xs mt-3 text-[var(--muted)] [overflow-wrap:anywhere]">{g.choices.map(c => c.id).join(' · ')}</p>
        </SpaLink>)}
        {!list.length && <p>{zh ? '暂无匹配的指南。' : 'No matching guide.'}</p>}
      </div>
    </>}
    <SpaLink {...link} to={{ name: 'packages' }} className="inline-block text-sm text-[var(--brand)]">{zh ? '浏览全部软件 →' : 'Browse all apps →'}</SpaLink>
  </section>;
}
