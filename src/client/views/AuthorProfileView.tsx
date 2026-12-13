import { useCallback, useEffect, useState } from 'react';
import type { AuthorProfileResponse } from '../../shared/types';
import { formatDuration, formatEtaRange, formatRelativeAgo, type Locale } from '../i18n';
import { CopyButton } from '../components/CopyButton';
import { SpaLink } from '../components/SpaLink';
import { QueueRowBadge } from '../components/StatusPill';
import type { RouteState } from '../lib/router';

interface AuthorProfileViewProps {
  handle: string;
  locale: Locale;
  onNavigate: (route: RouteState) => void;
  onToast: (msg: string) => void;
}

export function AuthorProfileView({
  handle,
  locale,
  onNavigate,
  onToast
}: AuthorProfileViewProps) {
  const [data, setData] = useState<AuthorProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const triggerRetry = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);

    (async () => {
      try {
        let res = await fetch(`/api/author/${encodeURIComponent(handle)}`);
        if (!res.ok) {
          // Automatic one-shot retry after 350ms on transient network/cold-swap error
          await new Promise((r) => window.setTimeout(r, 350));
          if (cancelled) return;
          res = await fetch(`/api/author/${encodeURIComponent(handle)}`);
        }
        if (!res.ok) throw new Error('Author fetch failed');
        const json = (await res.json()) as AuthorProfileResponse;
        if (!cancelled) {
          setData(json);
          setLoadError(false);
          document.title = `@${json.author} — WinGet Pulse`;
        }
      } catch {
        if (!cancelled) {
          setData(null);
          setLoadError(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [handle, reloadNonce]);

  const shareUrl = `${window.location.origin}/@${encodeURIComponent(handle)}`;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <img
            src={`https://github.com/${encodeURIComponent(handle)}.png?size=120`}
            alt={`@${handle}`}
            className="w-14 h-14 rounded-2xl object-cover bg-[var(--s1)]"
          />
          <div>
            <h1 className="text-[26px] font-bold tracking-[-0.02em]">@{handle}</h1>
            <div className="text-[13px] mt-0.5 flex items-center gap-3" style={{ color: 'var(--muted)' }}>
              <a
                href={`https://github.com/microsoft/winget-pkgs/pulls/${encodeURIComponent(handle)}`}
                target="_blank"
                rel="noreferrer"
                className="hover:underline"
                style={{ color: 'var(--brand)' }}
              >
                GitHub winget-pkgs PRs ↗
              </a>
              {data ? (
                <>
                  <span>·</span>
                  <span>
                    {locale === 'zh'
                      ? `${data.totalOpenCount} 个在审 · ${data.totalMergedCount} 个已合并`
                      : `${data.totalOpenCount} open · ${data.totalMergedCount} merged`}
                  </span>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <CopyButton
          text={shareUrl}
          label={locale === 'zh' ? '复制合集页链接' : 'Copy Profile URL'}
          locale={locale}
          onCopied={() =>
            onToast(locale === 'zh' ? '贡献者主页链接已复制' : 'Profile URL copied')
          }
          className="h-9 px-4 rounded-xl text-[13px] font-semibold bg-[var(--s1)]"
        />
      </div>

      {data && <p className="mt-3 text-[12px]" style={{color:'var(--muted)'}}>
        {locale === 'zh'
          ? `当前展示 ${data.openPrs.length} 个在审 PR，含 ${data.openPrs.filter(p => p.stage === 'blocked').length} 个待处理，以及 ${data.recentMergedPrs.length} 条近期合并记录。`
          : `Showing ${data.openPrs.length} open PRs (${data.openPrs.filter(p => p.stage === 'blocked').length} blocked) and ${data.recentMergedPrs.length} recent merges.`}
      </p>}
      {/* Open PRs */}
      <div className="mt-8">
        <h2 className="text-[15px] font-semibold mb-3">
          {locale === 'zh'
            ? `当前在审 PR (${data?.totalOpenCount ?? '—'})`
            : `Open In-Flight PRs (${data?.totalOpenCount ?? '—'})`}
        </h2>

        {loading ? (
          <div className="space-y-2.5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 rounded-2xl skeleton" />
            ))}
          </div>
        ) : loadError ? (
          <div
            className="rounded-2xl p-6 text-[13px] flex flex-wrap items-center justify-between gap-3"
            style={{ background: 'var(--s1)', color: 'var(--muted)' }}
          >
            <span>
              {locale === 'zh'
                ? '拉取贡献者队列数据暂时超时或失败，请重试。'
                : 'Temporarily failed to load contributor queue data.'}
            </span>
            <button
              type="button"
              onClick={triggerRetry}
              className="h-8 px-3.5 rounded-lg text-[12px] font-semibold text-white cursor-pointer"
              style={{ background: 'var(--brand)' }}
            >
              {locale === 'zh' ? '重新加载' : 'Retry'}
            </button>
          </div>
        ) : !data || data.openPrs.length === 0 ? (
          <div
            className="rounded-2xl p-6 text-[13px]"
            style={{ background: 'var(--s1)', color: 'var(--muted)' }}
          >
            {locale === 'zh'
              ? `@${handle} 当前没有排队中的 Open PR。`
              : `@${handle} currently has no open PRs in microsoft/winget-pkgs.`}
          </div>
        ) : (
          <div className="rounded-3xl overflow-hidden" style={{ background: 'var(--s1)' }}>
            {data.openPrs.map((pr) => (
              <SpaLink
                key={pr.prNumber}
                to={{ name: 'pr', num: pr.prNumber }}
                locale={locale}
                onNavigate={onNavigate}
                className="px-5 py-4 flex items-center gap-4 card-hover cursor-pointer"
                style={{ borderBottom: '1px solid var(--line)' }}
              >
                <QueueRowBadge pr={pr} locale={locale} />
                <div className="flex-1 min-w-0">
                  <div className="font-bold truncate">
                    {pr.packageId !== 'Unknown.PRTitle' ? pr.packageId : pr.title}{' '}
                    {pr.targetVersion && pr.packageId !== 'Unknown.PRTitle' ? (
                      <span className="mono font-normal" style={{ color: 'var(--muted)' }}>
                        {pr.targetVersion}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--muted)' }}>
                    #{pr.prNumber} · {formatRelativeAgo(pr.createdAt, locale)}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="mono text-[13px] font-semibold">
                    {formatEtaRange(pr, locale).full}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--brand)' }}>
                    {locale === 'zh' ? '查看详情 →' : 'Details →'}
                  </div>
                </div>
              </SpaLink>
            ))}
          </div>
        )}
      </div>

      {/* Recently Merged PRs */}
      <div className="mt-9">
        <h2 className="text-[15px] font-semibold mb-3">
          {locale === 'zh'
            ? `最近已合并 PR (${data?.totalMergedCount ?? '—'})`
            : `Recently Merged PRs (${data?.totalMergedCount ?? '—'})`}
        </h2>

        {loading ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-12 rounded-2xl skeleton" />
            ))}
          </div>
        ) : loadError ? (
          <div
            className="rounded-2xl p-6 text-[13px]"
            style={{ background: 'var(--s1)', color: 'var(--muted)' }}
          >
            {locale === 'zh' ? '等待重新加载…' : 'Waiting for retry…'}
          </div>
        ) : !data || data.recentMergedPrs.length === 0 ? (
          <div
            className="rounded-2xl p-6 text-[13px]"
            style={{ background: 'var(--s1)', color: 'var(--muted)' }}
          >
            {locale === 'zh' ? '暂无已合并历史记录。' : 'No merged PRs found.'}
          </div>
        ) : (
          <div className="rounded-3xl overflow-hidden" style={{ background: 'var(--s1)' }}>
            {data.recentMergedPrs.map((m) => {
              const hasValidPkg = Boolean(
                m.packageId && m.packageId.includes('.') && m.packageId !== 'Unknown.PRTitle'
              );
              return (
                <SpaLink
                  key={m.prNumber}
                  to={
                    hasValidPkg
                      ? { name: 'package', id: m.packageId, target: m.targetVersion ?? undefined, pr: m.prNumber }
                      : { name: 'pr', num: m.prNumber }
                  }
                  locale={locale}
                  onNavigate={onNavigate}
                  className="px-5 py-3.5 flex items-center justify-between gap-3 card-hover cursor-pointer"
                  style={{ borderBottom: '1px solid var(--line)' }}
                >
                  <div className="min-w-0">
                    <b className="truncate">
                      {m.packageName ?? (hasValidPkg ? m.packageId : m.title)}
                    </b>{' '}
                    {m.targetVersion && hasValidPkg ? (
                      <span className="mono text-[12px] ml-1" style={{ color: 'var(--muted)' }}>
                        v{m.targetVersion}
                      </span>
                    ) : null}
                    <span className="mono text-[12px] ml-2" style={{ color: 'var(--brand)' }}>
                      #{m.prNumber}
                    </span>
                  </div>
                  <div className="text-[12px] shrink-0 flex items-center gap-3" style={{ color: 'var(--muted)' }}>
                    <span className="hidden sm:inline mono">
                      {locale === 'zh' ? '耗时 ' : 'Wait '}
                      {formatDuration(m.waitMinutes, locale)}
                    </span>
                    <span>{formatRelativeAgo(m.mergedAt, locale)}</span>
                  </div>
                </SpaLink>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
