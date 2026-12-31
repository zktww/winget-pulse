import { useEffect, useState } from 'react';
import { ArrowRight, ArrowRightLeft, BookmarkCheck, BookmarkPlus, Database, ExternalLink, GitMerge, GitPullRequest } from 'lucide-react';
import { releaseLabel, releaseState, selectRelease, type ReleaseFocus, type ReleaseSource } from '../../shared/release';
import { compareUpstream, upstreamSource, type UpstreamResponse } from '../../shared/upstream';
import type { PackageDetailResponse } from '../../shared/types';
import type { Locale } from '../i18n';
import { trackEvent } from '../lib/analytics';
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
  const upstream = upstreamSource(pkg.id);
  const canWatch = source && (watched || (!changed && !stale && state !== 'published' &&
    state !== 'superseded' && state !== 'removed' && state !== 'closed'));
  const isMergedAwaitingFirstSync =
    !current && Boolean(source?.mergedAt) && (state === 'pending' || state === 'unconfirmed');
  const tone =
    state === 'published' || isMergedAwaitingFirstSync
      ? 'tint-ok'
      : state === 'blocked'
        ? 'tint-err'
        : 'tint-warn';
  const Compare = state === 'superseded' ? ArrowRightLeft : ArrowRight;
  const Icon = source?.mergedAt ? GitMerge : GitPullRequest;
  const heading = zh ? '当前目录' : 'In catalog';
  const version =
    current ??
    (isMergedAwaitingFirstSync
      ? zh
        ? '等待首次同步'
        : 'Awaiting 1st sync'
      : zh
        ? '尚未收录'
        : 'Not listed');
  const targetHeading = isMergedAwaitingFirstSync
    ? zh
      ? '已合并版本'
      : 'Merged version'
    : zh
      ? '目标版本'
      : 'Target version';
  const badgeText = isMergedAwaitingFirstSync
    ? zh
      ? '✓ GitHub 已合并 · 等待微软 CDN 同步'
      : '✓ Merged on GitHub · Awaiting Microsoft CDN'
    : releaseLabel(state, locale);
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
              <div className="text-[12px]" style={{color:'var(--muted)'}}>{targetHeading}</div>
              <b className="mono block text-lg sm:text-2xl break-all">{target ?? '—'}</b>
              <span className={`inline-block text-xs mt-1 px-2 py-0.5 rounded-md font-medium ${tone}`}>{badgeText}</span>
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
      {(changed || stale || (pr && !source) || state === 'superseded' || state === 'pending' || isMergedAwaitingFirstSync) && (
        <div className="text-[13px] mb-3 space-y-1 leading-relaxed break-words" style={{color:'var(--muted)'}}>
          {changed && <p>{zh ? `这条 PR 现在指向 ${source?.targetVersion}。已保留原目标。`
            : `This PR now targets ${source?.targetVersion}. The original target is preserved.`}</p>}
          {stale && <p>{zh ? '目前仅有 PR 历史快照。' : 'Only a cached PR snapshot is available.'}</p>}
          {pr && !source && <p>{zh ? '暂无法确认此 PR 与软件包的关联。' : 'The link between this PR and the package is unconfirmed.'}</p>}
          {state === 'superseded' && <p>{zh ? '目录已有后续版本。请在本机核对原目标是否仍可用。' : 'Check locally whether the requested version is still available.'}</p>}
          {isMergedAwaitingFirstSync ? (
            <p>
              {zh
                ? `PR #${source?.prNumber} 已合入微软 winget-pkgs 主干！微软官方分发源（source2.msix）通常每 1～3 小时打包刷新一次（集中合并高峰期可能顺延），同步完成后将自动解锁 winget install 安装命令；现在急用可直接下载下方清单中的官方原版安装包。`
                : `PR #${source?.prNumber} is merged into microsoft/winget-pkgs! Microsoft's global catalog index (source2.msix) typically rebuilds every 1–3 hours (longer during large merge waves). Once synced, winget install unlocks automatically — or download the official installer directly below.`}
            </p>
          ) : (
            state === 'pending' && <p>{zh ? 'PR 已合并，这份目录还未显示目标版本。' : 'Merged on GitHub. This catalog snapshot does not yet show the target.'}</p>
          )}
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
      {upstream && <UpstreamComparison key={upstream.id} upstream={upstream} data={data}
        locale={locale} onNavigate={onNavigate} />}
    </section>
  );
}

function UpstreamComparison({ upstream, data, locale, onNavigate }:
  Pick<Props, 'data' | 'locale' | 'onNavigate'> & { upstream: UpstreamResponse['source'] }) {
  const zh = locale === 'zh';
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<UpstreamResponse | null | undefined>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    let active = true;
    setResult(undefined);
    fetch(`/api/packages/${encodeURIComponent(upstream.id)}/upstream`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) return null;
        const value: UpstreamResponse = await response.json();
        return value?.source?.id === upstream.id && value.release?.tag ? value : null;
      })
      .then(value => { if (active) setResult(value); })
      .catch(() => { if (active) setResult(null); })
      .finally(() => window.clearTimeout(timer));
    return () => { active = false; window.clearTimeout(timer); controller.abort(); };
  }, [upstream.id, retry]);

  const release = result?.release;
  const version = release?.version;
  // Compare against the snapshot already visible on this page, even across a catalog refresh.
  const comparison = result && !result.stale ? compareUpstream(version ?? null, data.package.latestVersion) : 'unknown';
  const label = result === undefined ? (zh ? '正在核对官方版本…' : 'Checking upstream…')
    : !result ? (zh ? '暂时无法获取官方版本' : 'Release unavailable')
    : result.stale ? (zh ? '上次查询结果，待重新核对' : 'Cached release, recheck needed')
    : comparison === 'match' ? (zh ? '目录版本一致' : 'Matches catalog')
    : comparison === 'upstream-newer' ? (zh ? '官方版本较新' : 'Upstream is newer')
    : comparison === 'catalog-newer' ? (zh ? '目录版本较新' : 'Catalog is newer')
    : (zh ? '暂无法比较版本' : 'Cannot compare versions');
  const matching = version && !result?.stale ? selectRelease(data, { target: version }) : null;
  const href = release ? `${upstream.url}/tag/${encodeURIComponent(release.tag)}` : upstream.url;
  return (
    <div className="mt-3 pt-3 space-y-2 text-xs" style={{ borderTop: '1px solid var(--line)', color: 'var(--muted)' }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <a href={href} target="_blank" rel="noreferrer" onClick={() => trackEvent('open_upstream_release')}
          className="inline-flex gap-1 items-center min-w-0 hover:underline break-all" style={{color:'var(--brand)'}}>
          <span>GitHub · {upstream.repo} {release && <b className="mono">{release.tag}</b>}</span>
          <ExternalLink size={13} className="shrink-0" aria-hidden />
        </a>
        <span aria-live="polite" className={comparison === 'match' ? 'tint-ok px-2 py-1 rounded-md'
          : comparison === 'upstream-newer' ? 'tint-warn px-2 py-1 rounded-md' : ''}>{label}</span>
        {result === null && <button type="button" className="underline cursor-pointer"
          onClick={() => setRetry(value => value + 1)}>{zh ? '重试' : 'Retry'}</button>}
        {matching?.source && <SpaLink to={{name:'pr', num:matching.source.prNumber}} locale={locale} onNavigate={onNavigate}
          className="inline-flex items-center gap-1 hover:underline" style={{color:'var(--brand)'}}>
          <GitPullRequest size={14} aria-hidden /> #{matching.source.prNumber}
          {' · '}{releaseLabel(matching.state, locale)}
        </SpaLink>}
      </div>
      {release && <div className="flex items-center flex-wrap gap-x-3 gap-y-1">
        <span>{zh ? '官方发布' : 'Released'} · {observedAt(release.publishedAt, locale)}</span>
        <span>{zh ? '查询于' : 'Checked'} · {observedAt(release.checkedAt, locale)}</span>
        <a className="underline" href={upstream.manifestUrl} target="_blank" rel="noreferrer">
          {zh ? '仓库对应的 WinGet 清单示例' : 'Example WinGet manifest'}
        </a>
      </div>}
    </div>
  );
}
