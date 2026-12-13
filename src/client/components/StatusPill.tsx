import type { InflightPrItem } from '../../shared/types';
import { formatEtaRange, type Locale } from '../i18n';

export function InflightStatusPill({
  pr,
  locale,
  showWhenIdle = false
}: {
  pr: InflightPrItem | null;
  locale: Locale;
  showWhenIdle?: boolean;
}) {
  if (!pr) {
    if (!showWhenIdle) return null;
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 tint-ok">
        <span>●</span>
        <span>{locale === 'zh' ? '已是最新' : 'Up to date'}</span>
      </span>
    );
  }

  if (pr.publication) return <span className="text-[12px]">{formatEtaRange(pr, locale).full}</span>;
  if (pr.stage === 'publishing') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 tint-ok">
        <span>✓</span>
        <span>
          {pr.mergedAt
            ? locale === 'zh'
              ? '已合并 · 等 CDN'
              : 'Merged · CDN'
            : locale === 'zh'
              ? '已批待发'
              : 'Approved'}
        </span>
      </span>
    );
  }

  if (pr.stage === 'validating') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 tint-warn">
        <span>⏳</span>
        <span>
          {locale === 'zh'
            ? `验证中 (${formatEtaRange(pr, locale).full})`
            : `CI (${formatEtaRange(pr, locale).full})`}
        </span>
      </span>
    );
  }

  if (pr.stage === 'blocked') {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 tint-err">
        <span>⚠</span>
        <span>{locale === 'zh' ? '需作者修复' : 'Needs fix'}</span>
      </span>
    );
  }

  if (pr.lane === 'newpkg') {
    const rankStr = pr.queueRank
      ? `${pr.rankSource === 'estimated' ? '≈' : ''}#${pr.queueRank.toLocaleString('en-US')}`
      : locale === 'zh'
        ? '排队中'
        : 'Queued';
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 tint-warn mono">
        <span>🌱</span>
        <span>{rankStr}</span>
      </span>
    );
  }

  const rankStr = pr.queueRank ? `${pr.rankSource === 'estimated' ? '≈' : ''}#${pr.queueRank}` : '';
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 tint-brand mono">
      <span>⚡</span>
      <span>
        {pr.targetVersion ? `${pr.targetVersion} ` : ''}
        {rankStr || (locale === 'zh' ? '审核中' : 'Review')}
      </span>
    </span>
  );
}

export function QueueRowBadge({ pr, locale }: { pr: InflightPrItem; locale: Locale }) {
  if (pr.publication) return <span className="text-[12px]">{formatEtaRange(pr, locale).full}</span>;
  if (pr.stage === 'publishing') {
    return (
      <span className="mono text-[12px] px-2.5 py-0.5 rounded-full w-24 text-center shrink-0 font-medium tint-ok">
        {locale === 'zh' ? '✓ 待发布' : '✓ Ready'}
      </span>
    );
  }
  if (pr.stage === 'validating') {
    return (
      <span className="mono text-[12px] px-2.5 py-0.5 rounded-full w-24 text-center shrink-0 font-medium tint-warn">
        {locale === 'zh' ? '⏳ 验证中' : '⏳ CI'}
      </span>
    );
  }
  if (pr.stage === 'blocked') {
    return (
      <span className="mono text-[12px] px-2.5 py-0.5 rounded-full w-24 text-center shrink-0 font-medium tint-err">
        {locale === 'zh' ? '⚠ 需修复' : '⚠ Fix'}
      </span>
    );
  }
  if (pr.lane === 'newpkg') {
    const r = pr.queueRank ? `${pr.rankSource === 'estimated' ? '≈' : ''}#${pr.queueRank.toLocaleString('en-US')}` : '#—';
    return (
      <span className="mono text-[12px] px-2 py-0.5 rounded-full w-24 text-center shrink-0 font-medium tint-warn truncate">
        🌱 {r}
      </span>
    );
  }
  const r = pr.queueRank ? `${pr.rankSource === 'estimated' ? '≈' : ''}#${pr.queueRank}` : '#—';
  return (
    <span className="mono text-[12px] px-2.5 py-0.5 rounded-full w-24 text-center shrink-0 font-medium tint-brand">
      ⚡ {r}
    </span>
  );
}

export function GitHubLabelChip({ label }: { label: string }) {
  let cls = 'tint-muted';
  if (label.includes('Validation-Completed') || label.includes('Azure-Pipeline-Passed')) {
    cls = 'tint-brand';
  } else if (
    label.includes('Moderator-Approved') ||
    label.includes('Merged') ||
    label.includes('Synced')
  ) {
    cls = 'tint-ok';
  } else if (
    label.includes('New-Package') ||
    label.includes('Needs-Review') ||
    label.includes('Running')
  ) {
    cls = 'tint-warn';
  } else if (
    label.includes('Error') ||
    label.includes('Failed') ||
    label.includes('Feedback') ||
    label.includes('CLA') ||
    label.includes('Blocking') ||
    label.includes('Duplicate') ||
    label.includes('Deprecated')
  ) {
    cls = 'tint-err';
  }

  return (
    <span className={`inline-block px-2 py-0.5 rounded-md text-[11px] mono whitespace-nowrap ${cls}`}>
      {label}
    </span>
  );
}
