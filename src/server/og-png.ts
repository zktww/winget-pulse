import { referenceText } from '../shared/newPackageEta.js';
import { installCommand, queryVersionsCommand } from '../shared/wingetCommand.js';
import { publicationLabel } from '../shared/publication.js';
import fs from 'node:fs';
import path from 'node:path';
import satori, { type Font } from 'satori';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import type { InflightPrItem, PackageSummary, PrEstimatorResponse } from '../shared/types';
import { resolveBundledDataDir } from './store.js';

let wasmInitPromise: Promise<void> | null = null;
let baseFontsCache: Font[] | null = null;
const cjkSubsetCache = new Map<string, ArrayBuffer>();

function renderSvgToPng(svg: string): Uint8Array {
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } });
  try {
    const rendered = resvg.render();
    try {
      return rendered.asPng();
    } finally {
      rendered.free();
    }
  } finally {
    resvg.free();
  }
}

function readAssetBuffer(dataName: string, nodeModulesRel: string): Buffer {
  const dataCandidate = path.join(resolveBundledDataDir(), dataName);
  if (fs.existsSync(dataCandidate)) {
    return fs.readFileSync(dataCandidate);
  }
  return fs.readFileSync(path.resolve(process.cwd(), nodeModulesRel));
}

async function ensureOgEngineReady(): Promise<Font[]> {
  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      const wasmBytes = readAssetBuffer(
        'resvg.wasm',
        'node_modules/@resvg/resvg-wasm/index_bg.wasm'
      );
      await initWasm(wasmBytes);
    })();
  }
  await wasmInitPromise;

  if (!baseFontsCache) {
    const inter400 = readAssetBuffer(
      'inter-400.woff',
      'node_modules/@fontsource/inter/files/inter-latin-400-normal.woff'
    );
    const inter700 = readAssetBuffer(
      'inter-700.woff',
      'node_modules/@fontsource/inter/files/inter-latin-700-normal.woff'
    );
    const mono600 = readAssetBuffer(
      'mono-600.woff',
      'node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-600-normal.woff'
    );
    baseFontsCache = [
      { name: 'Inter', data: inter400, weight: 400, style: 'normal' },
      { name: 'Inter', data: inter700, weight: 700, style: 'normal' },
      { name: 'JetBrains Mono', data: mono600, weight: 600, style: 'normal' }
    ];
  }
  return baseFontsCache;
}

async function resolveFontsForText(text: string): Promise<Font[]> {
  const base = await ensureOgEngineReady();
  const nonAscii = Array.from(new Set(Array.from(text).filter((ch) => ch.charCodeAt(0) > 0x024f)))
    .sort()
    .join('');
  if (!nonAscii) return base;

  const cached = cjkSubsetCache.get(nonAscii);
  if (cached) {
    return [...base, { name: 'Inter', data: cached, weight: 700, style: 'normal' }];
  }

  try {
    const deadline = AbortSignal.timeout(1200);
    const cssUrl = `https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@700&text=${encodeURIComponent(nonAscii)}`;
    const cssRes = await fetch(cssUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; U; Intel Mac OS X 10_6_8; de-at) AppleWebKit/533.21.1 (KHTML, like Gecko) Version/5.0.5 Safari/533.21.1' },
      signal: deadline
    });
    if (cssRes.ok) {
      const css = await cssRes.text();
      const fontUrlMatch = css.match(/src:\s*url\(([^)]+)\)/);
      if (fontUrlMatch?.[1]) {
        const fontRes = await fetch(fontUrlMatch[1], { signal: deadline });
        if (fontRes.ok) {
          const buf = await fontRes.arrayBuffer();
          if (cjkSubsetCache.size >= 32) {
            const oldest = cjkSubsetCache.keys().next().value;
            if (oldest) cjkSubsetCache.delete(oldest);
          }
          cjkSubsetCache.set(nonAscii, buf);
          return [...base, { name: 'Inter', data: buf, weight: 700, style: 'normal' }];
        }
      }
    }
  } catch {
    // Fallback cleanly to Latin base fonts if offline
  }
  return base;
}

function formatEtaEn(pr: InflightPrItem | null): string {
  if (!pr) return 'Checking...';
  if (pr.publication) return publicationLabel(pr.publication, 'en');
  if (pr.mergedAt && pr.labels.includes('CDN-Synced')) return 'Published on CDN';
  if (pr.stage === 'blocked') return 'Action Required';
  const minM = pr.etaMinMinutes ?? pr.estimatedWaitMinutes;
  const maxM = pr.etaMaxMinutes ?? pr.estimatedWaitMinutes;
  if (minM === null || maxM === null) return 'Evaluating';
  if (maxM <= 0) return 'Ready';
  if (maxM < 90) return minM === maxM ? `~${minM} min` : `${minM}-${maxM} min`;
  if (maxM < 48 * 60) {
    const a = (minM / 60).toFixed(1).replace(/\.0$/, '');
    const b = (maxM / 60).toFixed(1).replace(/\.0$/, '');
    return a === b ? `~${a} hrs` : `${a}-${b} hrs`;
  }
  const dMin = Math.max(1, Math.round(minM / 1440));
  const dMax = Math.max(dMin + 1, Math.round(maxM / 1440));
  return `${dMin}-${dMax} days`;
}

function h(
  type: string,
  style: Record<string, unknown> | null,
  children?: unknown,
  extraProps?: Record<string, unknown>
) {
  return {
    type,
    props: {
      ...(style ? { style } : {}),
      ...(extraProps ?? {}),
      ...(children !== undefined ? { children } : {})
    }
  };
}

function brandHeaderNode(subtitle: string, statusBadge: { text: string; bg: string; fg: string }) {
  return h(
    'div',
    {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      width: '100%'
    },
    [
      h('div', { display: 'flex', alignItems: 'center', gap: '16px' }, [
        h(
          'svg',
          { width: '46px', height: '44px' },
          [
            h('path', null, undefined, {
              fill: '#FFFFFF',
              d: 'M 6.5 160.5 L 10.8 86 C 12.4 59, 31.5 41, 56 41 L 137.5 41 C 149.5 48.5, 151.5 66, 136.5 75.5 C 119 85, 76 84.5, 48.5 93.5 C 23.5 101.8, 11.2 125.5, 6.5 160.5 Z'
            }),
            h('path', null, undefined, {
              fill: '#FFFFFF',
              d: 'M 6.4 162.8 C 20.5 137.5, 48.5 126.5, 90 120.8 C 134 114.6, 166.5 103, 177.8 82.5 C 180.5 76.5, 179.8 67, 175.8 59.5 L 185.5 85.5 L 179.6 161.5 C 177.5 188, 156.5 207, 130.5 207 L 38.5 207 C 18.5 207, 5.2 192.5, 5.8 173 Z'
            }),
            h('path', null, undefined, {
              fill: '#318EFD',
              d: 'M 137.5 41 L 206.5 13.2 C 213.8 10.3, 217.6 14.8, 214.2 22 L 185.5 85.5 C 179.2 64.5, 162.5 48.5, 137.5 41 Z'
            })
          ],
          { viewBox: '2 8 216 202' }
        ),
        h('div', { display: 'flex', alignItems: 'baseline', gap: '10px', fontSize: '30px' }, [
          h('span', { fontWeight: 700, color: '#FFFFFF' }, 'WinGet'),
          h('span', { fontWeight: 400, color: '#CBD5E1' }, 'Pulse'),
          h('span', { fontWeight: 400, color: '#64748B', fontSize: '24px' }, `/ ${subtitle}`)
        ])
      ]),
      h(
        'div',
        {
          display: 'flex',
          alignItems: 'center',
          padding: '10px 22px',
          borderRadius: '999px',
          background: statusBadge.bg,
          color: statusBadge.fg,
          fontSize: '22px',
          fontWeight: 700,
          fontFamily: 'JetBrains Mono'
        },
        statusBadge.text
      )
    ]
  );
}

export async function renderPrOgPng(
  diag: PrEstimatorResponse | null,
  prNumber: number
): Promise<Uint8Array> {
  const pr = diag?.pr ?? null;
  const pkgTitle = (pr ? pr.packageId : `PR #${prNumber}`).slice(0, 36);
  const ver = pr?.targetVersion ? `v${pr.targetVersion.slice(0, 16)}` : '';
  const author = pr ? `@${pr.author}` : 'microsoft/winget-pkgs';
  const laneLabel = pr?.lane === 'newpkg' ? 'New-Package Queue' : 'Version Update Fast Lane';
  const reference = diag?.newPackageEta && referenceText(diag.newPackageEta, 'en', diag.etaPending);
  const etaText = reference?.value ?? formatEtaEn(pr);
  const rankText =
    pr?.queueRank && pr.laneTotal
      ? `#${pr.queueRank.toLocaleString('en-US')} / ${pr.laneTotal.toLocaleString('en-US')}`
      : pr?.mergedAt
        ? 'Merged'
        : pr?.stage === 'blocked'
          ? 'Needs Fix'
          : 'Validating CI';

  const badge =
    pr?.mergedAt || pr?.stage === 'publishing'
      ? { text: pr?.publication ? publicationLabel(pr.publication, 'en') : 'APPROVED', bg: 'rgba(34,197,139,0.18)', fg: '#34D399' }
      : pr?.stage === 'blocked'
        ? { text: pr.publication === 'closed' ? 'CLOSED' : 'NEEDS FIX', bg: 'rgba(242,99,99,0.18)', fg: '#F87171' }
        : { text: `PR #${prNumber}`, bg: 'rgba(49,142,253,0.18)', fg: '#60A5FA' };

  const progressPct = pr?.mergedAt
    ? 100
    : pr?.stage === 'publishing'
      ? 90
      : pr?.queueRank && pr.laneTotal
        ? Math.min(94, Math.max(8, Math.round(((pr.laneTotal - pr.queueRank + 1) / pr.laneTotal) * 100)))
        : 22;

  const fonts = await resolveFontsForText(`${pkgTitle} ${ver} ${author}`);

  const tree = h(
    'div',
    {
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      width: '100%',
      height: '100%',
      boxSizing: 'border-box',
      padding: '52px 68px',
      background: 'linear-gradient(135deg, #051026 0%, #0B1D42 60%, #09152E 100%)',
      color: '#FFFFFF',
      fontFamily: 'Inter'
    },
    [
      brandHeaderNode('PR Queue Radar', badge),
      h('div', { display: 'flex', flexDirection: 'column', gap: '14px', marginTop: '8px' }, [
        h(
          'div',
          {
            display: 'flex',
            alignItems: 'center',
            gap: '14px',
            color: '#60A5FA',
            fontSize: '24px',
            fontFamily: 'JetBrains Mono'
          },
          `#${prNumber} · ${author} · ${laneLabel}`
        ),
        h('div', { display: 'flex', alignItems: 'baseline', gap: '18px', flexWrap: 'wrap' }, [
          h('span', { fontSize: '56px', fontWeight: 700, letterSpacing: '-0.02em' }, pkgTitle),
          ver
            ? h(
                'span',
                { fontSize: '36px', color: '#94A3B8', fontFamily: 'JetBrains Mono' },
                ver
              )
            : null
        ].filter(Boolean)),
        h(
          'div',
          {
            display: 'flex',
            width: '100%',
            height: '18px',
            borderRadius: '999px',
            background: '#132856',
            marginTop: '14px',
            overflow: 'hidden'
          },
          h('div', {
            display: 'flex',
            width: `${progressPct}%`,
            height: '100%',
            borderRadius: '999px',
            background: 'linear-gradient(90deg, #155CE8 0%, #318EFD 100%)'
          })
        )
      ]),
      h(
        'div',
        {
          display: 'flex',
          gap: '24px',
          width: '100%',
          marginTop: '8px'
        },
        [
          h(
            'div',
            {
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              padding: '24px 28px',
              borderRadius: '24px',
              background: 'rgba(18, 34, 74, 0.78)',
              border: '1px solid #1E3A70'
            },
            [
              h('span', { fontSize: '20px', color: '#8DA0BF' }, 'FIFO Queue Position'),
              h(
                'span',
                {
                  fontSize: '42px',
                  fontWeight: 700,
                  marginTop: '8px',
                  fontFamily: 'JetBrains Mono',
                  color: '#FFFFFF'
                },
                rankText
              )
            ]
          ),
          h(
            'div',
            {
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              padding: '24px 28px',
              borderRadius: '24px',
              background: 'rgba(18, 34, 74, 0.78)',
              border: '1px solid #1E3A70'
            },
            [
              h('span', { fontSize: '20px', color: '#8DA0BF' }, reference?.label ?? 'Estimated Merge Window'),
              h(
                'span',
                {
                  fontSize: reference && etaText.length > 17 ? '34px' : '42px',
                  fontWeight: 700,
                  marginTop: '8px',
                  fontFamily: 'JetBrains Mono',
                  color: '#34D399'
                },
                etaText
              )
            ]
          )
        ]
      ),
      h(
        'div',
        {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          color: '#64748B',
          fontSize: '20px',
          fontFamily: 'JetBrains Mono'
        },
        [
          h('span', null, `winget.zktww.cn/pr/${prNumber}`),
          h('span', null, 'Real-time WinGet Catalog & PR Telemetry')
        ]
      )
    ]
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svg = await satori(tree as any, { width: 1200, height: 630, fonts });
  return renderSvgToPng(svg);
}

export async function renderPackOgPng(opts: {
  title: string;
  ids: string[];
  isUpgrade: boolean;
}): Promise<Uint8Array> {
  const count = opts.ids.length;
  const heading = (opts.title || (opts.isUpgrade ? 'Windows Batch Upgrade Pack' : 'Windows Setup Pack')).slice(0, 34);
  const badge = opts.isUpgrade
    ? { text: `${count} APPS · UPGRADE`, bg: 'rgba(49,142,253,0.18)', fg: '#60A5FA' }
    : { text: `${count} APPS · INSTALL`, bg: 'rgba(34,197,139,0.18)', fg: '#34D399' };

  const visibleChips = opts.ids.slice(0, 6);
  const extraCount = Math.max(0, count - visibleChips.length);
  const modeSuffix = opts.isUpgrade ? '&mode=upgrade' : '';
  const cmdSample = `irm "https://winget.zktww.cn/pack.ps1?ids=${opts.ids.slice(0, 2).join(',')}${count > 2 ? ',...' : ''}${modeSuffix}" | iex`;

  const fonts = await resolveFontsForText(`${heading} ${visibleChips.join(' ')}`);

  const chipNodes = visibleChips.map((id) =>
    h(
      'div',
      {
        display: 'flex',
        padding: '10px 18px',
        borderRadius: '14px',
        background: 'rgba(18, 34, 74, 0.85)',
        border: '1px solid #1E3A70',
        fontSize: '21px',
        color: '#E2E8F0',
        fontFamily: 'JetBrains Mono'
      },
      id.slice(0, 28)
    )
  );
  if (extraCount > 0) {
    chipNodes.push(
      h(
        'div',
        {
          display: 'flex',
          padding: '10px 18px',
          borderRadius: '14px',
          background: 'rgba(49, 142, 253, 0.2)',
          border: '1px solid #318EFD',
          fontSize: '21px',
          color: '#60A5FA',
          fontFamily: 'JetBrains Mono'
        },
        `+${extraCount} more`
      )
    );
  }

  const tree = h(
    'div',
    {
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      width: '100%',
      height: '100%',
      boxSizing: 'border-box',
      padding: '52px 68px',
      background: 'linear-gradient(135deg, #051026 0%, #0B1D42 60%, #09152E 100%)',
      color: '#FFFFFF',
      fontFamily: 'Inter'
    },
    [
      brandHeaderNode('Shareable Setup Pack', badge),
      h('div', { display: 'flex', flexDirection: 'column', gap: '18px' }, [
        h(
          'div',
          {
            fontSize: '56px',
            fontWeight: 700,
            letterSpacing: '-0.025em',
            lineHeight: 1.15
          },
          heading
        ),
        h(
          'div',
          {
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px'
          },
          chipNodes
        )
      ]),
      h(
        'div',
        {
          display: 'flex',
          alignItems: 'center',
          gap: '16px',
          boxSizing: 'border-box',
          padding: '24px 30px',
          borderRadius: '22px',
          background: 'rgba(9, 20, 46, 0.92)',
          border: '2px solid #1E3A70',
          fontFamily: 'JetBrains Mono',
          fontSize: '23px'
        },
        [
          h('span', { color: '#318EFD', fontWeight: 600 }, 'PS>'),
          h('span', { color: '#F1F5F9' }, cmdSample.slice(0, 66))
        ]
      ),
      h(
        'div',
        {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          color: '#64748B',
          fontSize: '20px',
          fontFamily: 'JetBrains Mono'
        },
        [
          h('span', null, 'winget.zktww.cn/pack'),
          h('span', null, '.winget DSC · PowerShell One-Liner · winget export')
        ]
      )
    ]
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svg = await satori(tree as any, { width: 1200, height: 630, fonts });
  return renderSvgToPng(svg);
}

export async function renderPackageOgPng(
  pkg: PackageSummary | null,
  inflightPr: InflightPrItem | null,
  packageId: string
): Promise<Uint8Array> {
  const canonicalId = pkg?.id ?? inflightPr?.packageId ?? packageId;
  const name = (pkg?.name ?? canonicalId.split('.').slice(1).join(' ') ?? canonicalId).slice(0, 32);
  const publisher = (pkg?.publisher ?? canonicalId.split('.')[0] ?? 'WinGet Community').slice(0, 32);
  const verBadge = pkg?.latestVersion
    ? { text: `v${pkg.latestVersion}`, bg: 'rgba(34,197,139,0.18)', fg: '#34D399' }
    : inflightPr
      ? { text: inflightPr.publication ? publicationLabel(inflightPr.publication, 'en') : `IN REVIEW #${inflightPr.prNumber}`, bg: 'rgba(242,169,59,0.18)', fg: '#FBBF24' }
      : { text: 'WINGET PACKAGE', bg: 'rgba(49,142,253,0.18)', fg: '#60A5FA' };

  const cmd = (pkg?.latestVersion && installCommand(canonicalId)) || queryVersionsCommand(canonicalId) || canonicalId;

  const fonts = await resolveFontsForText(`${name} ${publisher} ${canonicalId}`);

  const tree = h(
    'div',
    {
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      width: '100%',
      height: '100%',
      boxSizing: 'border-box',
      padding: '52px 68px',
      background: 'linear-gradient(135deg, #051026 0%, #0B1D42 60%, #09152E 100%)',
      color: '#FFFFFF',
      fontFamily: 'Inter'
    },
    [
      brandHeaderNode('Windows Package', verBadge),
      h('div', { display: 'flex', flexDirection: 'column', gap: '12px' }, [
        h(
          'div',
          {
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            color: '#60A5FA',
            fontSize: '24px',
            fontFamily: 'JetBrains Mono'
          },
          `${publisher} · ${canonicalId}`
        ),
        h(
          'div',
          {
            fontSize: '64px',
            fontWeight: 700,
            letterSpacing: '-0.025em',
            lineHeight: 1.12
          },
          name
        )
      ]),
      h(
        'div',
        {
          display: 'flex',
          alignItems: 'center',
          gap: '18px',
          boxSizing: 'border-box',
          padding: '28px 34px',
          borderRadius: '24px',
          background: 'rgba(9, 20, 46, 0.92)',
          border: '2px solid #1E3A70',
          fontFamily: 'JetBrains Mono',
          fontSize: '29px'
        },
        [
          h('span', { color: '#318EFD', fontWeight: 600 }, '$'),
          h('span', { color: '#F1F5F9' }, cmd.slice(0, 56))
        ]
      ),
      h(
        'div',
        {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          color: '#64748B',
          fontSize: '20px',
          fontFamily: 'JetBrains Mono'
        },
        [
          h('span', null, `winget.zktww.cn/p/${canonicalId}`),
          h('span', null, '16,600+ Apps · DSC Setup Packs · Live PR Queue')
        ]
      )
    ]
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const svg = await satori(tree as any, { width: 1200, height: 630, fonts });
  return renderSvgToPng(svg);
}
