import type { InflightPrItem, PackageSummary, PrEstimatorResponse } from '../shared/types';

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

export function renderPackageBadgeSvg(
  pkg: PackageSummary | null,
  inflightPr: InflightPrItem | null,
  rawId: string
): string {
  if (pkg?.latestVersion) {
    const rightText = `v${pkg.latestVersion}`;
    const color = '#0E9F6E';
    const leftWidth = 66;
    const rightWidth = Math.max(62, Math.round(rightText.length * 6.9 + 20));
    const totalWidth = leftWidth + rightWidth;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="22" viewBox="0 0 ${totalWidth} 22" role="img" aria-label="winget: ${esc(rightText)}">
  <title>winget ${esc(pkg.id)}: ${esc(rightText)}</title>
  <defs>
    <clipPath id="r"><rect width="${totalWidth}" height="22" rx="4" fill="#fff"/></clipPath>
    <linearGradient id="g" x2="0" y2="100%">
      <stop offset="0" stop-color="#fff" stop-opacity=".08"/>
      <stop offset="1" stop-opacity=".08"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#r)">
    <rect width="${leftWidth}" height="22" fill="#051026"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="22" fill="${color}"/>
    <rect width="${totalWidth}" height="22" fill="url(#g)"/>
  </g>
  <g transform="translate(7, 4) scale(0.064)">
    <path fill="#FFFFFF" d="M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z"/>
    <path fill="#FFFFFF" d="M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z"/>
    <path fill="#318EFD" d="M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z"/>
  </g>
  <text x="24" y="15" fill="#FFFFFF" font-family="Inter,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif" font-size="11" font-weight="700">winget</text>
  <text x="${leftWidth + Math.round(rightWidth / 2)}" y="15" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono,ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11" font-weight="600">${esc(rightText)}</text>
</svg>`;
  }

  if (inflightPr) {
    return renderPrBadgeSvg(inflightPr, inflightPr.prNumber);
  }

  const fallbackText = 'not listed';
  const leftWidth = 66;
  const rightWidth = 82;
  const totalWidth = leftWidth + rightWidth;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="22" viewBox="0 0 ${totalWidth} 22" role="img" aria-label="winget ${esc(rawId)}: not listed">
  <title>winget ${esc(rawId)}: not listed</title>
  <defs>
    <clipPath id="r"><rect width="${totalWidth}" height="22" rx="4" fill="#fff"/></clipPath>
  </defs>
  <g clip-path="url(#r)">
    <rect width="${leftWidth}" height="22" fill="#051026"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="22" fill="#64748B"/>
  </g>
  <g transform="translate(7, 4) scale(0.064)">
    <path fill="#FFFFFF" d="M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z"/>
    <path fill="#FFFFFF" d="M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z"/>
    <path fill="#318EFD" d="M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z"/>
  </g>
  <text x="24" y="15" fill="#FFFFFF" font-family="Inter,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif" font-size="11" font-weight="700">winget</text>
  <text x="${leftWidth + Math.round(rightWidth / 2)}" y="15" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono,ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11" font-weight="600">${fallbackText}</text>
</svg>`;
}

export function renderPrBadgeSvg(pr: InflightPrItem | null, prNumber: number): string {
  let rightText = `PR #${prNumber}`;
  let color = '#64748B';

  if (pr) {
    const ver = pr.targetVersion ? ` v${pr.targetVersion}` : '';
    if (pr.mergedAt && pr.labels.includes('CDN-Synced')) {
      rightText = `published${ver}`;
      color = '#0E9F6E';
    } else if (pr.stage === 'publishing') {
      rightText = pr.mergedAt ? `syncing CDN${ver}` : `approved${ver}`;
      color = '#0E9F6E';
    } else if (pr.stage === 'moderator' && pr.lane !== 'newpkg') {
      rightText =
        pr.queueRank !== null
          ? `update #${pr.queueRank}/${pr.laneTotal || '?'}`
          : `update queued${ver}`;
      color = '#155CE8';
    } else if (pr.stage === 'moderator' && pr.lane === 'newpkg') {
      if (pr.queueRank !== null) {
        const rStr = pr.queueRank.toLocaleString('en-US');
        const tStr = (pr.laneTotal || 5000).toLocaleString('en-US');
        rightText = `queued #${rStr}/${tStr}`;
      } else {
        rightText = `in queue${ver}`;
      }
      color = '#D97706';
    } else if (pr.stage === 'validating') {
      rightText = 'validating CI';
      color = '#318EFD';
    } else if (pr.stage === 'blocked') {
      rightText = pr.blockingReason?.includes('Closed') ? 'closed' : 'needs fix';
      color = '#DC2626';
    }
  }

  const leftWidth = 66;
  const rightWidth = Math.max(76, Math.round(rightText.length * 6.9 + 20));
  const totalWidth = leftWidth + rightWidth;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="22" viewBox="0 0 ${totalWidth} 22" role="img" aria-label="winget: ${esc(rightText)}">
  <title>winget: ${esc(rightText)}</title>
  <defs>
    <clipPath id="r"><rect width="${totalWidth}" height="22" rx="4" fill="#fff"/></clipPath>
    <linearGradient id="g" x2="0" y2="100%">
      <stop offset="0" stop-color="#fff" stop-opacity=".08"/>
      <stop offset="1" stop-opacity=".08"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#r)">
    <rect width="${leftWidth}" height="22" fill="#051026"/>
    <rect x="${leftWidth}" width="${rightWidth}" height="22" fill="${color}"/>
    <rect width="${totalWidth}" height="22" fill="url(#g)"/>
  </g>
  <g transform="translate(7, 4) scale(0.064)">
    <path fill="#FFFFFF" d="M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z"/>
    <path fill="#FFFFFF" d="M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z"/>
    <path fill="#318EFD" d="M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z"/>
  </g>
  <text x="24" y="15" fill="#FFFFFF" font-family="Inter,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif" font-size="11" font-weight="700">winget</text>
  <text x="${leftWidth + Math.round(rightWidth / 2)}" y="15" text-anchor="middle" fill="#FFFFFF" font-family="JetBrains Mono,ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11" font-weight="600">${esc(rightText)}</text>
</svg>`;
}

export function renderPrOgSvg(diag: PrEstimatorResponse | null, prNumber: number): string {
  const pr = diag?.pr ?? null;
  const pkgTitle = pr ? pr.packageId : `PR #${prNumber}`;
  const ver = pr?.targetVersion ?? '';
  const author = pr ? `@${pr.author}` : 'microsoft/winget-pkgs';
  const etaText = formatEtaRangeZh(pr);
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
  <text x="640" y="428" fill="#8DA0BF" font-family="Inter,sans-serif" font-size="22">预计上线窗口</text>
  <text x="640" y="482" fill="#22C58B" font-family="JetBrains Mono,monospace" font-size="46" font-weight="700">${esc(etaText)}</text>
  <text x="80" y="585" fill="#64748B" font-family="JetBrains Mono,monospace" font-size="20">winget.zktww.cn/pr/${prNumber}</text>
</svg>`;
}

export function renderPackageOgSvg(pkg: PackageSummary | null, packageId: string): string {
  const name = pkg?.name ?? packageId;
  const pub = pkg?.publisher ?? 'WinGet Community';
  const ver = pkg?.latestVersion ? `v${pkg.latestVersion}` : 'Unlisted';
  const cmd = `winget install -e --id ${pkg?.id ?? packageId}`;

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
