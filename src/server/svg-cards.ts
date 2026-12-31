import { referenceText } from '../shared/newPackageEta.js';
import { installCommand, queryVersionsCommand } from '../shared/wingetCommand.js';
import { publicationLabel } from '../shared/publication.js';
import type {
  BadgeStyleOptions,
  InflightPrItem,
  PackageSummary,
  PrEstimatorResponse
} from '../shared/types';

function esc(raw: string | number | null | undefined): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatEtaRangeZh(pr: InflightPrItem | null): string {
  if (!pr) return '查询中';
  if (pr.publication) return publicationLabel(pr.publication, 'zh');
  if (pr.mergedAt && pr.labels.includes('CDN-Synced')) return '已发布上线';
  if (pr.stage === 'blocked') return '等待作者修复';
  const minM = pr.etaMinMinutes ?? pr.estimatedWaitMinutes;
  const maxM = pr.etaMaxMinutes ?? pr.estimatedWaitMinutes;
  if (minM === null || maxM === null) return '评估中';
  if (maxM <= 0) return '已就绪';
  if (maxM < 90) {
    return minM === maxM ? `≈${minM} 分钟` : `${minM}–${maxM} 分钟`;
  }
  if (maxM < 48 * 60) {
    const a = (minM / 60).toFixed(1).replace(/\.0$/, '');
    const b = (maxM / 60).toFixed(1).replace(/\.0$/, '');
    return a === b ? `≈${a} 小时` : `${a}–${b} 小时`;
  }
  const dMin = Math.max(1, Math.round(minM / 1440));
  const dMax = Math.max(dMin + 1, Math.round(maxM / 1440));
  return `${dMin}–${dMax} 天`;
}

function measureCompactBadgeText(text: string): number {
  let w = 0;
  for (const ch of text) {
    if (ch === ',' || ch === '.' || ch === ':' || ch === ';' || ch === '!' || ch === '|') w += 3.4;
    else if (ch === 'i' || ch === 'l' || ch === 'I' || ch === 'j') w += 3.6;
    else if (ch === ' ') w += 3.6;
    else if (ch === '/' || ch === '-' || ch === 'f' || ch === 'r' || ch === 't') w += 4.5;
    else if (ch === '1') w += 5.8;
    else if (ch >= '0' && ch <= '9') w += 6.5;
    else if (ch === '#') w += 7.5;
    else if (ch === 'm' || ch === 'w' || ch === 'M' || ch === 'W') w += 8.8;
    else if (ch >= 'A' && ch <= 'Z') w += 7.1;
    else w += 6.1;
  }
  return Math.ceil(w);
}

const NAMED_BADGE_COLORS: Record<string, string> = {
  blue: '#155CE8',
  brightgreen: '#0E9F6E',
  green: '#0E9F6E',
  emerald: '#0E9F6E',
  yellow: '#D97706',
  amber: '#D97706',
  orange: '#D97706',
  red: '#DC2626',
  gray: '#64748B',
  grey: '#64748B',
  lightgrey: '#64748B',
  navy: '#051026',
  dark: '#051026'
};

export function resolveBadgeColorOverride(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const expanded = trimmed
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase();
    return `#${expanded}`;
  }
  const named = NAMED_BADGE_COLORS[trimmed.toLowerCase()];
  return named ?? fallback;
}

export function renderFlatBadgeSvg(opts: {
  rightText: string;
  color: string;
  ariaLabel: string;
  titleText: string;
  styleOpts?: BadgeStyleOptions;
}): string {
  const isFlatSquare = opts.styleOpts?.style === 'flat-square';
  const rawLabel = opts.styleOpts?.label?.trim();
  const leftLabel = rawLabel !== undefined && rawLabel.length > 0 ? rawLabel.slice(0, 24) : 'winget';
  const leftTextWidth = measureCompactBadgeText(leftLabel);
  const leftWidth =
    leftLabel === 'winget' ? 61 : Math.max(40, Math.round(20.5 + leftTextWidth + 5.5));
  const textWidth = measureCompactBadgeText(opts.rightText);
  const rightWidth = Math.max(36, textWidth + 11);
  const totalWidth = leftWidth + rightWidth;
  const rightCenterX = leftWidth + Math.round((rightWidth / 2) * 10) / 10;
  const effectiveColor = resolveBadgeColorOverride(opts.styleOpts?.color, opts.color);
  const rx = isFlatSquare ? 0 : 3;

  const defsBlock = isFlatSquare
    ? ''
    : `\n  <defs>
    <clipPath id="r"><rect width="${totalWidth}" height="20" rx="${rx}" fill="#fff"/></clipPath>
    <linearGradient id="g" x2="0" y2="100%">
      <stop offset="0" stop-color="#fff" stop-opacity=".08"/>
      <stop offset="1" stop-opacity=".08"/>
    </linearGradient>
  </defs>`;

  const bgGroup = isFlatSquare
    ? `  <g shape-rendering="crispEdges">
    <rect width="${leftWidth}" height="20" fill="#051026"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${effectiveColor}"/>
  </g>`
    : `  <g clip-path="url(#r)">
    <rect width="${leftWidth}" height="20" fill="#051026"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${effectiveColor}"/>
    <rect width="${totalWidth}" height="20" fill="url(#g)"/>
  </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" viewBox="0 0 ${totalWidth} 20" role="img" aria-label="${esc(opts.ariaLabel)}">
  <title>${esc(opts.titleText)}</title>${defsBlock}
${bgGroup}
  <g transform="translate(5.5, 3) scale(0.06)">
    <path fill="#FFFFFF" d="M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z"/>
    <path fill="#FFFFFF" d="M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z"/>
    <path fill="#318EFD" d="M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z"/>
  </g>
  <text x="20.5" y="13.8" fill="#FFFFFF" font-family="Inter,-apple-system,BlinkMacSystemFont,Segoe UI,Verdana,sans-serif" font-size="11" font-weight="700">${esc(leftLabel)}</text>
  <text x="${rightCenterX}" y="13.8" text-anchor="middle" fill="#FFFFFF" font-family="Inter,-apple-system,BlinkMacSystemFont,Segoe UI,Verdana,sans-serif" font-size="11" font-weight="600">${esc(opts.rightText)}</text>
</svg>`;
}

export function renderPackageBadgeSvg(
  pkg: PackageSummary | null,
  inflightPr: InflightPrItem | null,
  rawId: string,
  styleOpts?: BadgeStyleOptions
): string {
  if (pkg?.latestVersion) {
    const rightText = `v${pkg.latestVersion}`;
    return renderFlatBadgeSvg({
      rightText,
      color: '#0E9F6E',
      ariaLabel: `winget: ${rightText}`,
      titleText: `winget ${pkg.id}: ${rightText}`,
      styleOpts
    });
  }

  if (inflightPr) {
    return renderPrBadgeSvg(inflightPr, inflightPr.prNumber, styleOpts);
  }

  return renderFlatBadgeSvg({
    rightText: 'unlisted',
    color: '#64748B',
    ariaLabel: `winget ${rawId}: unlisted`,
    titleText: `winget ${rawId}: unlisted`,
    styleOpts
  });
}

export function renderPrBadgeSvg(
  pr: InflightPrItem | null,
  prNumber: number,
  styleOpts?: BadgeStyleOptions
): string {
  let rightText = `#${prNumber}`;
  let titleDetail = `PR #${prNumber}`;
  let color = '#64748B';

  if (pr) {
    const ver = pr.targetVersion ? `v${pr.targetVersion}` : '';
    if (pr.publication === 'published') {
      rightText = ver || 'published';
      titleDetail = ver ? `published ${ver}` : 'published';
      color = '#0E9F6E';
    } else if (pr.publication) {
      rightText = publicationLabel(pr.publication, 'en').toLowerCase();
      titleDetail = pr.publishedVersion ? `${rightText} · current v${pr.publishedVersion}` : rightText;
      if (pr.publication === 'pending' || pr.publication === 'unconfirmed' || pr.publication === 'superseded') {
        color = '#0E9F6E';
      } else if (pr.publication === 'closed') {
        color = '#DC2626';
      }
    } else if (pr.stage === 'publishing') {
      rightText = pr.mergedAt ? 'syncing' : 'approved';
      titleDetail = pr.mergedAt ? `syncing CDN ${ver}`.trim() : `approved ${ver}`.trim();
      color = '#0E9F6E';
    } else if (pr.stage === 'moderator' && pr.lane !== 'newpkg') {
      if (pr.queueRank !== null) {
        rightText = `${pr.rankSource === 'estimated' ? '~' : ''}#${pr.queueRank}/${pr.laneTotal || '?'}`;
        titleDetail = `update queue ${rightText}`;
      } else {
        rightText = 'queued';
        titleDetail = `update queued ${ver}`.trim();
      }
      color = '#155CE8';
    } else if (pr.stage === 'moderator' && pr.lane === 'newpkg') {
      if (pr.queueRank !== null) {
        const rStr = pr.queueRank.toLocaleString('en-US');
        const tStr = pr.laneTotal ? pr.laneTotal.toLocaleString('en-US') : '?';
        rightText = `${pr.rankSource === 'estimated' ? '~' : ''}#${rStr}/${tStr}`;
        titleDetail = `new-package queue ${rightText}`;
      } else {
        rightText = 'queued';
        titleDetail = `in queue ${ver}`.trim();
      }
      color = '#D97706';
    } else if (pr.stage === 'validating') {
      rightText = 'validating';
      titleDetail = 'validating CI';
      color = '#318EFD';
    } else if (pr.stage === 'blocked') {
      const isClosed = Boolean(pr.blockingReason?.includes('Closed'));
      rightText = isClosed ? 'closed' : 'needs fix';
      titleDetail = rightText;
      color = '#DC2626';
    }
  }

  return renderFlatBadgeSvg({
    rightText,
    color,
    ariaLabel: `winget: ${rightText}`,
    titleText: `winget: ${titleDetail}`,
    styleOpts
  });
}

export function renderPrOgSvg(diag: PrEstimatorResponse | null, prNumber: number): string {
  const pr = diag?.pr ?? null;
  const pkgTitle = pr ? pr.packageId : `PR #${prNumber}`;
  const ver = pr?.targetVersion ?? '';
  const author = pr ? `@${pr.author}` : 'microsoft/winget-pkgs';
  const reference = diag?.newPackageEta && referenceText(diag.newPackageEta, 'zh', diag.etaPending);
  const etaText = reference?.value ?? formatEtaRangeZh(pr);
  const rankText =
    pr?.queueRank && pr.laneTotal
      ? `#${pr.queueRank.toLocaleString('en-US')} / ${pr.laneTotal.toLocaleString('en-US')}`
      : pr?.mergedAt
        ? 'Merged'
        : pr?.stage === 'blocked'
          ? 'Needs Action'
          : 'In Pipeline';

  const progressPct =
    pr?.mergedAt
      ? 100
      : pr?.stage === 'publishing'
        ? 88
        : pr?.queueRank && pr.laneTotal
          ? Math.min(92, Math.max(8, Math.round(((pr.laneTotal - pr.queueRank + 1) / pr.laneTotal) * 100)))
          : 25;
  const barWidth = Math.round((1040 * progressPct) / 100);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#051026"/>
      <stop offset="1" stop-color="#0B1B3D"/>
    </linearGradient>
    <linearGradient id="bar" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#155CE8"/>
      <stop offset="1" stop-color="#318EFD"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <path d="M0 540 C 160 530, 260 490, 400 505 S 640 555, 780 535 S 980 470, 1200 490" fill="none" stroke="url(#bar)" stroke-width="4" opacity="0.55"/>
  <g transform="translate(80, 68)">
    <g transform="scale(0.22)">
      <path fill="#FFFFFF" d="M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z"/>
      <path fill="#FFFFFF" d="M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z"/>
      <path fill="#318EFD" d="M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z"/>
    </g>
    <text x="64" y="34" fill="#FFFFFF" font-family="Inter,sans-serif" font-size="28" font-weight="700">WinGet <tspan font-weight="400" fill="#94A3B8">Pulse · PR 实时进度</tspan></text>
  </g>
  <text x="80" y="195" fill="#318EFD" font-family="JetBrains Mono,monospace" font-size="26" font-weight="600">#${prNumber} · ${esc(author)}</text>
  <text x="80" y="268" fill="#FFFFFF" font-family="Inter,sans-serif" font-size="54" font-weight="700">${esc(pkgTitle.slice(0, 34))} <tspan fill="#8DA0BF" font-family="JetBrains Mono,monospace" font-weight="500" font-size="40">${esc(ver.slice(0, 16))}</tspan></text>
  <rect x="80" y="335" width="1040" height="20" rx="10" fill="#12224A"/>
  <rect x="80" y="335" width="${barWidth}" height="20" rx="10" fill="url(#bar)"/>
  <text x="80" y="428" fill="#8DA0BF" font-family="Inter,sans-serif" font-size="22">当前通道排名</text>
  <text x="80" y="482" fill="#FFFFFF" font-family="JetBrains Mono,monospace" font-size="46" font-weight="700">${esc(rankText)}</text>
  <text x="640" y="428" fill="#8DA0BF" font-family="Inter,sans-serif" font-size="22">${reference?.label ?? '预计上线窗口'}</text>
  <text x="640" y="482" fill="#22C58B" font-family="JetBrains Mono,monospace" font-size="46" font-weight="700">${esc(etaText)}</text>
  <text x="80" y="585" fill="#64748B" font-family="JetBrains Mono,monospace" font-size="20">winget.zktww.cn/pr/${prNumber}</text>
</svg>`;
}

export function renderPackageOgSvg(pkg: PackageSummary | null, packageId: string): string {
  const name = pkg?.name ?? packageId;
  const pub = pkg?.publisher ?? 'WinGet Community';
  const ver = pkg?.latestVersion ? `v${pkg.latestVersion}` : 'Unlisted';
  const cmd = (pkg?.latestVersion && installCommand(pkg.id)) || queryVersionsCommand(packageId) || packageId;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#051026"/>
      <stop offset="1" stop-color="#0B1B3D"/>
    </linearGradient>
    <linearGradient id="bar" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#155CE8"/>
      <stop offset="1" stop-color="#318EFD"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <path d="M0 545 C 180 530, 300 495, 460 510 S 700 555, 860 530 S 1020 475, 1200 495" fill="none" stroke="url(#bar)" stroke-width="4" opacity="0.55"/>
  <g transform="translate(80, 68)">
    <g transform="scale(0.22)">
      <path fill="#FFFFFF" d="M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z"/>
      <path fill="#FFFFFF" d="M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z"/>
      <path fill="#318EFD" d="M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z"/>
    </g>
    <text x="64" y="34" fill="#FFFFFF" font-family="Inter,sans-serif" font-size="28" font-weight="700">WinGet <tspan font-weight="400" fill="#94A3B8">Pulse · 软件详情</tspan></text>
  </g>
  <text x="80" y="205" fill="#318EFD" font-family="Inter,sans-serif" font-size="26" font-weight="600">${esc(pub)} · ${esc(ver)}</text>
  <text x="80" y="282" fill="#FFFFFF" font-family="Inter,sans-serif" font-size="62" font-weight="700">${esc(name.slice(0, 28))}</text>
  <rect x="80" y="350" width="1040" height="92" rx="20" fill="#0F1F44" stroke="#1E3A70" stroke-width="2"/>
  <text x="116" y="407" fill="#E2E8F0" font-family="JetBrains Mono,monospace" font-size="30">$ ${esc(cmd.slice(0, 56))}</text>
  <text x="80" y="585" fill="#64748B" font-family="JetBrains Mono,monospace" font-size="20">winget.zktww.cn/p/${esc(pkg?.id ?? packageId)}</text>
</svg>`;
}
