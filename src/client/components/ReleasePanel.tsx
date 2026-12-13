import { ArrowRight, ArrowRightLeft, BookmarkCheck, BookmarkPlus, Database, GitMerge, GitPullRequest } from 'lucide-react';
import { releaseLabel, releaseState, selectRelease, type ReleaseFocus, type ReleaseSource } from '../../shared/release';
import type { PackageDetailResponse } from '../../shared/types';
import type { Locale } from '../i18n';
import { buildHref, withLocaleParam, type RouteState } from '../lib/router';
import type { WatchedPrEntry } from '../lib/tracking';
import { CopyButton } from './CopyButton';
import { SpaLink } from './SpaLink';

interface Props extends ReleaseFocus {
  data: PackageDetailResponse;
  locale: Locale;
  watchedPrs: WatchedPrEntry[];
  onToggleWatch: (pr: ReleaseSource) => void;
  onNavigate: (route: RouteState) => void;
  onToast: (text: string) => void;
}

function observedAt(raw: string | undefined, locale: Locale) {
  if (!raw || !Number.isFinite(Date.parse(raw))) return '';
  return new Date(raw).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US',
    { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
}

export function ReleasePanel(props: Props) {
  const { data, locale, onNavigate, onToast, watchedPrs, onToggleWatch } = props;
  const zh = locale === 'zh';
  const { source, state, target, changed, stale } = selectRelease(data, props);
  const { package: pkg } = data;
  const current = pkg.latestVersion;
  const pr = source?.prNumber ?? props.pr;
  const watched = watchedPrs.find(w => w.prNumber === pr);
  const href = buildHref({ name: 'package', id: pkg.id, target: target ?? current ?? undefined, pr });
  const share = new URL(withLocaleParam(href, locale), window.location.origin).href;
  const stamp = observedAt(data.catalogUpdatedAt, locale);
  const canWatch = source && (watched || (!changed && !stale && state !== 'published' &&
    state !== 'superseded' && state !== 'removed' && state !== 'closed'));
  const tone = state === 'published' ? 'tint-ok' : state === 'blocked' ? 'tint-err' : 'tint-warn';
  const Compare = state === 'superseded' ? ArrowRightLeft : ArrowRight;
  const Icon = source?.mergedAt ? GitMerge : GitPullRequest;
  const heading = zh ? '当前目录' : 'In catalog';
  const version = current ?? (zh ? '尚未收录' : 'Not listed');
  const hasTarget = Boolean(target || pr);

  return (
    <section aria-label={zh ? '版本状态' : 'Release status'} className="mt-4 sm:mt-5 rounded-2xl px-4 sm:px-5 py-3 sm:py-4"
      style={{background:'var(--s1)', border:'1px solid var(--line)'}}>
      {hasTarget && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 mb-3">
          <div className="grid grid-cols-[1fr_auto_1fr] gap-3 sm:gap-6 items-center flex-1 basis-64 min-w-0">
            <div>
              <div className="text-[12px]" style={{color:'var(--muted)'}}>{heading}</div>
              <b className="mono text-lg sm:text-2xl break-all">{version}</b>
            </div>
            <Compare size={18} aria-hidden style={{color:'var(--muted)'}} />
            <div>
              <div className="text-[12px]" style={{color:'var(--muted)'}}>{zh ? '目标版本' : 'Target version'}</div>
              <b className="mono block text-lg sm:text-2xl break-all">{target ?? '—'}</b>
              <span className={`inline-block text-xs mt-1 px-2 py-0.5 rounded-md ${tone}`}>{releaseLabel(state, locale)}</span>
            </div>
          </div>
          {source && canWatch && (
            <button type="button" aria-pressed={!!watched}
              onClick={() => onToggleWatch({ ...source, publishedVersion: current, publication: releaseState(source, current) })}
              className={`inline-flex items-center justify-center gap-2 cursor-pointer font-semibold rounded-xl text-sm px-4 py-2.5 w-full sm:w-auto break-all ${watched ? 'tint-brand' : 'text-white bg-[#155CE8] hover:bg-[#0f4fc5]'}`}>
              {watched ? <BookmarkCheck size={16} aria-hidden /> : <BookmarkPlus size={16} aria-hidden />}
              {watched ? (zh ? '已跟踪 ' : 'Following ') : (zh ? '跟踪 ' : 'Follow ')}
              {watched?.requestedVersion ?? target ?? `#${pr}`}
            </button>
          )}
        </div>
      )}
      {(changed || stale || (pr && !source) || state === 'superseded' || state === 'pending') && (
        <div className="text-[13px] mb-3 space-y-1 break-words" style={{color:'var(--muted)'}}>
          {changed && <p>{zh ? `这条 PR 现在指向 ${source?.targetVersion}。已保留原目标。`
            : `This PR now targets ${source?.targetVersion}. The original target is preserved.`}</p>}
          {stale && <p>{zh ? '目前仅有 PR 历史快照。' : 'Only a cached PR snapshot is available.'}</p>}
          {pr && !source && <p>{zh ? '暂无法确认此 PR 与软件包的关联。' : 'The link between this PR and the package is unconfirmed.'}</p>}
          {state === 'superseded' && <p>{zh ? '目录已有后续版本。请在本机核对原目标是否仍可用。' : 'Check locally whether the requested version is still available.'}</p>}
          {state === 'pending' && <p>{zh ? 'PR 已合并，这份目录还未显示目标版本。' : 'Merged on GitHub. This catalog snapshot does not yet show the target.'}</p>}
        </div>
      )}
      <div className="flex gap-x-4 gap-y-2 items-center flex-wrap text-xs" style={{color:'var(--muted)'}}>
        {!hasTarget && <b className="text-sm break-all" style={{color:'var(--ink)'}}>{heading} · {version}</b>}
        {source && <SpaLink to={{name:'pr', num:source.prNumber}} locale={locale} onNavigate={onNavigate}
          className="inline-flex gap-1 items-center hover:underline" style={{color:'var(--brand)'}}>
          <Icon size={14} aria-hidden /> #{source.prNumber}
          {source.mergedAt ? ` · ${zh ? '合并于' : 'Merged'} ${observedAt(source.mergedAt, locale)}` : (zh ? ' 查看审核' : ' Review')}
        </SpaLink>}
        {stamp && <span className="inline-flex gap-1 items-center"><Database size={14} aria-hidden />
          {zh ? '目录更新时间' : 'Catalog updated'} · {stamp}
        </span>}
        <CopyButton text={share} locale={locale} label={zh ? '复制版本链接' : 'Copy release link'}
          analyticsEvent="copy_release_link" className="sm:ml-auto tint-brand font-semibold px-3 py-1.5 rounded-lg"
          onCopied={() => onToast(zh ? '版本链接已复制' : 'Release link copied')} />
      </div>
    </section>
  );
}
