import type { InflightPrItem } from '../../shared/types';
import { formatDuration, type Locale } from '../i18n';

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
      <span className="inline-flex items-center px-2 py-0.5 rounded-full border text-xs tint-muted">
        {locale === 'zh' ? '无在途更新' : 'Up to date'}
      </span>
    );
  }

  if (pr.stage === 'publishing') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-medium tint-success">
        <span>🔄</span>
        <span>
          {pr.mergedAt
            ? locale === 'zh'
              ? 'PR已合并 · 等CDN刷新'
              : 'Merged · Syncing CDN'
            : locale === 'zh'
              ? '已获批 · 待合并发布'
              : 'Moderator Approved'}
        </span>
      </span>
    );
  }

  if (pr.stage === 'validating') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-medium tint-warning">
        <span>⏳</span>
        <span>
          {locale === 'zh'
            ? `自动验证中 (${formatDuration(pr.estimatedWaitMinutes, locale)})`
            : `Validating (${formatDuration(pr.estimatedWaitMinutes, locale)})`}
        </span>
      </span>
    );
  }

  if (pr.stage === 'blocked') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-medium tint-error">
        <span>⚠️</span>
        <span>{locale === 'zh' ? '验证异常 · 待修复' : 'Blocked · Needs Fix'}</span>
      </span>
    );
  }

  if (pr.lane === 'newpkg') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-medium tint-warning">
        <span>🌱</span>
        <span>
          {locale === 'zh'
            ? `新包待审 #${pr.queueRank ?? '—'}/${pr.laneTotal}`
            : `New Pkg #${pr.queueRank ?? '—'}/${pr.laneTotal}`}
        </span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-medium tint-primary">
      <span>⚡</span>
      <span>
        {locale === 'zh'
          ? `${pr.targetVersion ? `v${pr.targetVersion} ` : ''}排第 #${pr.queueRank ?? '—'} 位`
          : `${pr.targetVersion ? `v${pr.targetVersion} ` : ''}Queue #${pr.queueRank ?? '—'}`}
      </span>
    </span>
  );
}

export function GitHubLabelChip({ label }: { label: string }) {
  let cls = 'tint-muted';
  if (label.includes('Validation-Completed') || label.includes('Azure-Pipeline-Passed')) {
    cls = 'tint-primary';
  } else if (label.includes('Moderator-Approved') || label.includes('Merged') || label.includes('Synced')) {
    cls = 'tint-success';
  } else if (label.includes('New-Package') || label.includes('Needs-Review') || label.includes('Running')) {
    cls = 'tint-warning';
  } else if (
    label.includes('Error') ||
    label.includes('Failed') ||
    label.includes('Feedback') ||
    label.includes('CLA') ||
    label.includes('Blocking') ||
    label.includes('Duplicate') ||
    label.includes('Deprecated')
  ) {
    cls = 'tint-error';
  }

  return (
    <span className={`inline-block px-2 py-0.5 rounded border text-xs font-mono ${cls}`}>
      {label}
    </span>
  );
}
