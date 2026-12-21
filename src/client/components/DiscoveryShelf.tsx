import { picks, suggestTopic } from '../../shared/discovery';
import { ArrowRight, BookOpen, Layers } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { UiEvent } from '../../shared/events';
import { findPresetPackByKey, type Locale } from '../i18n';
import { trackEvent } from '../lib/analytics';
import type { RouteState } from '../lib/router';
import { SpaLink } from './SpaLink';

type Placement = NonNullable<UiEvent['placement']>;

// Count once per route mount, only while visible in the active tab.
// Changing the selection or refreshing a PR in place isn't a new impression.
export function useDiscovery(placement: Placement) {
  const ref = useRef<HTMLElement>(null);
  const seen = useRef(false);
  useEffect(() => {
    if (seen.current || !ref.current || !window.IntersectionObserver) return;
    let visible = false;
    const record = () => {
      if (seen.current || !visible || document.visibilityState !== 'visible') return;
      seen.current = true;
      trackEvent('discovery_view', { placement });
      observer.disconnect();
      document.removeEventListener('visibilitychange', record);
    };
    const observer = new IntersectionObserver(entries => {
      visible = entries.some(e => e.isIntersecting && e.intersectionRatio >= 0.25);
      record();
    }, { threshold: 0.25 });
    observer.observe(ref.current);
    document.addEventListener('visibilitychange', record);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', record);
    };
  }, [placement]);
  return { ref, click: (destination: NonNullable<UiEvent['destination']>) =>
    trackEvent('discovery_click', { placement, destination }) };
}

export function DiscoveryShelf({ placement, packageId = '', locale, onNavigate }: {
  placement: Exclude<Placement, 'home_search'>;
  packageId?: string;
  locale: Locale;
  onNavigate: (route: RouteState) => void;
}) {
  const zh = locale === 'zh';
  const home = placement === 'home';
  const { ref, click } = useDiscovery(placement);
  const [topic, setTopic] = useState(() => suggestTopic(packageId));
  const pick = picks.find(p => p.key === topic) ?? picks[0];
  const preset = findPresetPackByKey(pick.key);
  const title = home ? (zh ? '常用软件与装机单' : 'Apps and setup packs')
    : (zh ? '也可以看看' : 'Explore other apps');
  const [slug, guideZh, guideEn] = pick.guide;
  const shortTitle = {
    'seven-zip': '7-Zip', 'git-for-windows': 'Git', 'python-minor': 'Python',
    'screen-capture': zh ? '录屏截图' : 'Capture'
  };
  // A new submission can reuse a removed ID. Never point back to this page
  // or recommend a preview containing the still-unlisted package.
  if (!preset || preset.ids.some(id => id.toLowerCase() === packageId.toLowerCase())) return null;

  return <section ref={ref} aria-label={title}
    className="rounded-2xl border border-[var(--line)] p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
      <h2 className="text-[15px] font-semibold">{title}</h2>
      {home ? <div role="group" aria-label={zh ? '按用途选择' : 'Choose a use case'}
        className="flex flex-wrap gap-1 text-xs font-medium">
        {picks.map(p => <button key={p.key} type="button" aria-pressed={topic === p.key}
          className={`rounded-lg px-2 sm:px-3 py-2 cursor-pointer ${topic === p.key
            ? 'tint-brand' : 'text-[var(--muted)] hover:bg-[var(--s1)]'}`}
          onClick={() => setTopic(p.key)}>
          {!zh && p.key === 'fullstack-dev'
            ? <><span className="sm:hidden">Dev</span><span className="hidden sm:inline">{p.en}</span></>
            : p[locale]}
        </button>)}
      </div> : <SpaLink to={{name: 'packages'}} locale={locale} onNavigate={onNavigate}
        className="flex items-center gap-1 text-xs font-semibold text-[var(--brand)] hover:underline"
        onBeforeNavigate={() => click('search')}>
        {zh ? '搜索软件库' : 'Search catalog'} <ArrowRight size={14} aria-hidden />
      </SpaLink>}
    </div>
    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 sm:gap-3">
      {pick.apps.map(([id, name, descZh, descEn]) =>
        <SpaLink key={id} to={{name:'package', id}} locale={locale} onNavigate={onNavigate}
          onBeforeNavigate={() => click('package')} title={id}
          className="rounded-xl flex flex-col justify-center text-center sm:text-left bg-[var(--s1)] card-hover p-1.5 py-3 sm:px-4">
          <b className="text-xs sm:text-sm font-semibold [overflow-wrap:anywhere]">{name}</b>
          <span className="mt-1 text-[11px] sm:text-xs text-[var(--muted)]">{zh ? descZh : descEn}</span>
        </SpaLink>)}
      <SpaLink to={{name:'pack', ids:preset.ids, preset:preset.key}} locale={locale} onNavigate={onNavigate}
        onBeforeNavigate={() => {
          click('pack');
          trackEvent('load_preset_pack', { preset_key: preset.key, count: preset.ids.length, source: placement });
        }}
        className="col-span-3 sm:col-span-1 rounded-xl p-3 sm:px-4 tint-brand card-hover flex items-center gap-2 justify-between">
        <span className="flex items-center sm:items-start gap-2 sm:gap-1 sm:flex-col">
          <b className="text-[13px] sm:text-sm font-semibold">{pick[locale]}</b>
          <span className="text-xs">{zh ? `预览装机单 · ${preset.ids.length} 款` : `Preview pack · ${preset.ids.length} apps`}</span>
        </span>
        <Layers size={17} aria-hidden className="shrink-0" />
      </SpaLink>
    </div>
    {home ? <nav aria-label={zh ? '选包指南' : 'Package guides'}
      className="mt-2 flex flex-wrap items-center gap-x-3 sm:gap-x-5 text-xs font-medium">
      <span className="inline-flex items-center gap-1.5 text-[var(--muted)]">
        <BookOpen size={15} aria-hidden />{zh ? '选包指南' : 'Guides'}
      </span>
      {picks.map(({key, guide}) => {
        const [id, cn, en] = guide;
        const label = zh ? cn : en;
        return <SpaLink key={id} to={{name:'guides', slug:id}} title={label}
          locale={locale} onNavigate={onNavigate} onBeforeNavigate={() => click('guide')}
          className={`py-2 text-[var(--brand)] hover:underline underline-offset-4 ${key === topic ? 'font-semibold underline' : ''}`}>
          <span className="lg:hidden">{shortTitle[id]}</span>
          <span className="hidden lg:inline">{label}</span>
        </SpaLink>;
      })}
    </nav> : <SpaLink to={{name:'guides', slug}} locale={locale} onNavigate={onNavigate}
      onBeforeNavigate={() => click('guide')}
      className="mt-3 inline-flex gap-1.5 items-center text-xs font-medium text-[var(--brand)] hover:underline">
      <BookOpen size={15} aria-hidden className="shrink-0" />
      <span>{zh ? `选包指南 · ${guideZh}` : `Guide · ${guideEn}`}</span>
      <ArrowRight size={13} aria-hidden className="shrink-0" />
    </SpaLink>}
  </section>;
}
