import { beforeAll, afterAll, vi } from 'vitest';
import { github } from '../../tests/github';
import { describe, expect, it } from 'vitest';
import {
  assignFifoRanksAndEtas,
  classifyPrLabels,
  computeEtaRange,
  isValidWinGetPackageId,
  parsePrTitleAndPaths
} from './classifier';
import { classifyBadgeEmbedRequest } from './badge-telemetry';
import { normalizeIconBasePackageId } from './icon-service';
import { renderPackageBadgeSvg, renderPrBadgeSvg } from './svg-cards';
import { compareVersionsDesc } from './store';
import { generatePackScript, parseWingetImportText } from '../shared/packParser';
import {
  sanitizeAnalyticsEventParams,
  sanitizeAnalyticsLocation,
  sanitizeAnalyticsTitle
} from '../shared/analyticsPrivacy';
import { app } from './app';
import type { InflightPrItem } from '../shared/types';

beforeAll(() => { vi.stubGlobal('fetch', async (url: string) => github(url)); });
afterAll(() => { vi.unstubAllGlobals(); });

describe('winget-pkgs PR classifier & FIFO ETA engine', () => {
  it('parses standard Komac / WingetCreate PR titles accurately', () => {
    expect(parsePrTitleAndPaths('New version: Obsidian.Obsidian version 1.15.2')).toEqual({
      packageId: 'Obsidian.Obsidian',
      targetVersion: '1.15.2',
      inferredLane: 'update'
    });

    expect(parsePrTitleAndPaths('New package: JaydenWang.CardReflex version 1.18.30')).toEqual({
      packageId: 'JaydenWang.CardReflex',
      targetVersion: '1.18.30',
      inferredLane: 'newpkg'
    });

    expect(parsePrTitleAndPaths('Update: Rique.Flashback to 0.9.1')).toEqual({
      packageId: 'Rique.Flashback',
      targetVersion: '0.9.1',
      inferredLane: 'update'
    });

    // Strips trailing Git tag remarks like "(2.56.1.windows.2)" while preserving real versions like "2.13.2 (07-06-2024)"
    expect(
      parsePrTitleAndPaths('New version: Git.Git version 2.56.1.2 (2.56.1.windows.2)')
    ).toEqual({
      packageId: 'Git.Git',
      targetVersion: '2.56.1.2',
      inferredLane: 'update'
    });
    expect(
      parsePrTitleAndPaths('New version: CloudCompare.CloudCompare version 2.13.2 (07-06-2024)')
    ).toEqual({
      packageId: 'CloudCompare.CloudCompare',
      targetVersion: '2.13.2 (07-06-2024)',
      inferredLane: 'update'
    });
  });

  it('falls back to deterministic manifest path extraction when PR title is free-form', () => {
    const parsed = parsePrTitleAndPaths('Avaraline - Initial basic working.', [
      'manifests/g/Groeneveld-BEKA/PC-GINA/BreakAlube/1.0.1.5/Groeneveld-BEKA.PC-GINA.BreakAlube.installer.yaml'
    ]);
    expect(parsed.packageId).toBe('Groeneveld-BEKA.PC-GINA.BreakAlube');
    expect(parsed.targetVersion).toBe('1.0.1.5');
  });

  it('distinguishes New-Manifest (existing pkg update) from New-Package and blocking labels', () => {
    const fastGreen = classifyPrLabels(
      ['Azure-Pipeline-Passed', 'Validation-Completed', 'New-Manifest'],
      'New version: autobrr.mkbrr version 1.30.0',
      'update',
      false
    );
    expect(fastGreen).toEqual({
      stage: 'moderator',
      lane: 'update',
      blockingReason: null
    });

    const slowNewPkg = classifyPrLabels(
      ['Validation-Completed', 'New-Package'],
      'New package: Foo.Bar version 1.0.0',
      'newpkg',
      false
    );
    expect(slowNewPkg.stage).toBe('moderator');
    expect(slowNewPkg.lane).toBe('newpkg');

    const blocked = classifyPrLabels(
      ['Validation-Completed', 'Error-Hash-Mismatch', 'Needs-Author-Feedback'],
      'New version: Foo.Bar version 1.0.1',
      'update',
      false
    );
    expect(blocked.stage).toBe('blocked');
    expect(blocked.blockingReason).toContain('SHA256');

    const approvedThenHeld = classifyPrLabels(
      ['Azure-Pipeline-Passed', 'Validation-Completed', 'Moderator-Approved', 'Needs-Author-Feedback', 'New-Package'],
      'MichalKubilus.AutoOrtho version 0.7.2',
      'newpkg',
      false
    );
    expect(approvedThenHeld.stage).toBe('blocked');
    expect(approvedThenHeld.blockingReason).toContain('Needs-Author-Feedback');

    // Stalled Internal-Error-* / Needs-Attention / Draft PRs must classify as blocked, while Waived-* passes through
    const stalledScanPr = classifyPrLabels(
      ['Internal-Error-Dynamic-Scan', 'Retry-1', 'Needs-Attention', 'New-Manifest', 'Validation-Guide'],
      'New package: Git.Git version 2.47.0.2',
      'newpkg',
      false
    );
    expect(stalledScanPr.stage).toBe('blocked');
    expect(stalledScanPr.blockingReason).toContain('Internal-Error-Dynamic-Scan');

    const draftPr = classifyPrLabels(['Draft', 'New-Package'], 'New package: Foo.Bar version 1.0.0', 'newpkg', false);
    expect(draftPr.stage).toBe('blocked');
    expect(draftPr.blockingReason).toContain('Draft');

    const waivedPr = classifyPrLabels(
      ['Internal-Error-NoArchitectures', 'Waived-Internal-Error-NoArchitectures', 'Validation-Completed', 'New-Manifest'],
      'New version: Foo.Bar version 1.0.2',
      'update',
      false
    );
    expect(waivedPr.stage).toBe('moderator');

    // Stage-2 Sandbox VM validation (Azure-Pipeline-Passed without Validation-Completed) remains in validating
    const stage2SandboxPr = classifyPrLabels(
      ['Azure-Pipeline-Passed', 'New-Manifest'],
      'New version: Foo.Bar version 1.0.3',
      'update',
      false
    );
    expect(stage2SandboxPr.stage).toBe('validating');
  });

  it('assigns separate FIFO queue ranks for update lane vs newpkg lane', () => {
    const baseItem = (num: number, lane: 'update' | 'newpkg', createdAt: string): InflightPrItem => ({
      prNumber: num,
      title: `PR ${num}`,
      packageId: `Test.App${num}`,
      packageName: null,
      publishedVersion: '1.0.0',
      targetVersion: '1.0.1',
      author: 'tester',
      stage: 'moderator',
      lane,
      queueRank: null,
      laneTotal: 0,
      estimatedWaitMinutes: null,
      labels: ['Validation-Completed'],
      blockingReason: null,
      createdAt,
      updatedAt: createdAt,
      mergedAt: null,
      htmlUrl: `https://github.com/microsoft/winget-pkgs/pull/${num}`
    });

    const ranked = assignFifoRanksAndEtas(
      [
        baseItem(102, 'update', '2026-12-02T02:00:00Z'),
        baseItem(101, 'update', '2026-12-02T01:00:00Z'),
        baseItem(201, 'newpkg', '2026-12-01T12:00:00Z')
      ],
      12,
      1
    );

    const pr101 = ranked.find((r) => r.prNumber === 101)!;
    const pr102 = ranked.find((r) => r.prNumber === 102)!;
    const pr201 = ranked.find((r) => r.prNumber === 201)!;

    expect(pr101.queueRank).toBe(1);
    expect(pr101.laneTotal).toBe(2);
    expect(pr102.queueRank).toBe(2);
    expect(pr201.queueRank).toBe(1);
    expect(pr201.laneTotal).toBe(1);
    expect(pr201.estimatedWaitMinutes).toBeGreaterThan(pr101.estimatedWaitMinutes!);
  });

  it('computes realistic optimistic/conservative ETA ranges instead of single-point outliers', () => {
    const newPkgEta = computeEtaRange({
      stage: 'moderator',
      lane: 'newpkg',
      rank: 3375,
      updateHourlyRate: 30,
      newPkg7dDailyRate: 11.1,
      newPkg30dDailyRate: 23.6
    });
    expect(newPkgEta.etaConfidence).toBe('medium');
    expect(newPkgEta.etaMinMinutes).toBeGreaterThanOrEqual(7 * 1440);
    expect(newPkgEta.etaMaxMinutes).toBeLessThanOrEqual(35 * 1440);
    expect(newPkgEta.etaMaxMinutes!).toBeGreaterThan(newPkgEta.etaMinMinutes!);

    const fastUpdateEta = computeEtaRange({
      stage: 'moderator',
      lane: 'update',
      rank: 2,
      updateHourlyRate: 28
    });
    expect(fastUpdateEta.etaConfidence).toBe('high');
    expect(fastUpdateEta.etaMaxMinutes!).toBeLessThan(60);
  });

  it('tracks external badge embeds (github-camo / external Referer) while ignoring self-previews and crawlers', () => {
    expect(
      classifyBadgeEmbedRequest({
        userAgent: 'github-camo (2c4a9b1e)',
        referer: null,
        secFetchSite: 'none'
      })
    ).toEqual({ shouldTrack: true, source: 'github-camo' });

    expect(
      classifyBadgeEmbedRequest({
        userAgent: 'Mozilla/5.0',
        referer: 'https://gitee.com/someone/cool-app',
        secFetchSite: 'cross-site'
      })
    ).toEqual({ shouldTrack: true, source: 'gitee.com' });

    expect(
      classifyBadgeEmbedRequest({
        userAgent: 'Mozilla/5.0',
        referer: 'https://winget.zktww.cn/p/Git.Git',
        secFetchSite: 'same-origin'
      }).shouldTrack
    ).toBe(false);

    expect(
      classifyBadgeEmbedRequest({
        userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        referer: null,
        secFetchSite: null
      }).shouldTrack
    ).toBe(false);
  });

  it('renders truthful fallback badge text when exact rank is deferred and emits Camo-resilient SWR/ETag headers', async () => {
    const unrankedNewPkg: InflightPrItem = {
      prNumber: 482214,
      title: 'New package: zktww.ChatGPTInstaller version 1.5.1',
      packageId: 'zktww.ChatGPTInstaller',
      packageName: null,
      publishedVersion: null,
      targetVersion: '1.5.1',
      author: 'zktww',
      stage: 'moderator',
      lane: 'newpkg',
      queueRank: null,
      laneTotal: 5100,
      estimatedWaitMinutes: null,
      labels: ['Validation-Completed', 'New-Package'],
      blockingReason: null,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      mergedAt: null,
      htmlUrl: 'https://github.com/microsoft/winget-pkgs/pull/482214'
    };

    const svgNoRank = renderPrBadgeSvg(unrankedNewPkg, 482214);
    expect(svgNoRank).toContain('in queue v1.5.1');
    expect(svgNoRank).not.toContain('#1/');

    const res = await app.request('https://winget.zktww.cn/badge/pkg/Git.Git.svg');
    expect(res.status).toBe(200);
    const cacheCtrl = res.headers.get('cache-control') ?? '';
    const cdnCacheCtrl = res.headers.get('cdn-cache-control') ?? '';
    const etag = res.headers.get('etag');
    expect(cacheCtrl).not.toContain('must-revalidate');
    expect(cacheCtrl).toContain('stale-if-error=86400');
    expect(cdnCacheCtrl).toContain('stale-while-revalidate=86400');
    expect(etag).toMatch(/^W\/"/);

    const res304 = await app.request('https://winget.zktww.cn/badge/pkg/Git.Git.svg', {
      headers: { 'If-None-Match': etag! }
    });
    expect(res304.status).toBe(304);
  });

  it('collapses multi-locale sub-package IDs for shared icon caching while preserving real edition suffixes', () => {
    expect(normalizeIconBasePackageId('Mozilla.Thunderbird.nb-NO')).toBe('Mozilla.Thunderbird');
    expect(normalizeIconBasePackageId('Mozilla.Firefox.ESR.zh-CN')).toBe('Mozilla.Firefox.ESR');
    expect(normalizeIconBasePackageId('Mozilla.Thunderbird.he')).toBe('Mozilla.Thunderbird');
    expect(normalizeIconBasePackageId('OpenJS.NodeJS.LTS')).toBe('OpenJS.NodeJS.LTS');
    expect(normalizeIconBasePackageId('GitHub.cli')).toBe('GitHub.cli');
    expect(normalizeIconBasePackageId('GoLang.Go')).toBe('GoLang.Go');
  });

  it('returns 200 1x1 fallback GIF instead of 404 on missing package icons to keep browser console clean for Lighthouse', async () => {
    const missingIconRes = await app.request(
      'https://winget.zktww.cn/icon/NonExistent.Publisher.NoSuchPackage123'
    );
    expect(missingIconRes.status).toBe(200);
    expect(missingIconRes.headers.get('content-type')).toBe('image/gif');
    expect(missingIconRes.headers.get('x-icon-status')).toBe('fallback');
  });

  it('clearly warns about DSC declarative install-if-missing semantics in upgrade mode while PS1/CMD emit strict winget upgrade', () => {
    const ps1Upg = generatePackScript(['Git.Git'], 'ps1', true, undefined, {
      actionMode: 'upgrade'
    });
    expect(ps1Upg.code).toContain('winget upgrade -e --id $pkg');
    expect(ps1Upg.code).not.toContain('winget install');

    const dscUpg = generatePackScript(['Git.Git'], 'dsc', true, undefined, {
      actionMode: 'upgrade'
    });
    expect(dscUpg.code).toContain('missing packages WILL be installed');
    expect(dscUpg.usageHintZh).toContain('DSC 缺失时也会安装软件');
  });

  it('exports valid winget import JSON and UniGetUI .ubundle v3 bundles and round-trips imports while filtering non-WinGet managers', () => {
    const wingetJson = generatePackScript(['Git.Git', 'Obsidian.Obsidian'], 'json', true);
    expect(wingetJson.filename).toBe('winget-packages.json');
    const parsedJson = JSON.parse(wingetJson.code);
    expect(parsedJson.$schema).toBe('https://aka.ms/winget-packages.schema.2.0.json');
    expect(parsedJson.Sources[0].Packages).toEqual([
      { PackageIdentifier: 'Git.Git' },
      { PackageIdentifier: 'Obsidian.Obsidian' }
    ]);

    const ubundleOut = generatePackScript(['Git.Git', '7zip.7zip'], 'ubundle', true, undefined, {
      resolvedPackages: [{ id: 'Git.Git', name: 'Git' }]
    });
    expect(ubundleOut.filename).toBe('winget-pack.ubundle');
    const parsedBundle = JSON.parse(ubundleOut.code);
    expect(parsedBundle.export_version).toBe(3);
    expect(parsedBundle.packages[0]).toMatchObject({
      Id: 'Git.Git',
      Name: 'Git',
      Source: 'winget',
      ManagerName: 'Winget'
    });

    // Round-trip mixed UniGetUI .ubundle containing Scoop/Npm & system runtime noise
    const mixedBundleInput = JSON.stringify({
      export_version: 3,
      packages: [
        { Id: 'Git.Git', ManagerName: 'Winget' },
        { Id: 'Obsidian.Obsidian', ManagerName: 'winget' },
        { Id: 'Microsoft.VCLibs.140.00', ManagerName: 'Winget' },
        { Id: 'extras/lazygit', ManagerName: 'Scoop' },
        { Id: 'typescript.pkg', ManagerName: 'Npm' }
      ]
    });
    const roundTripped = parseWingetImportText(mixedBundleInput);
    expect(roundTripped.detectedFormat).toBe('ubundle');
    expect(roundTripped.ids).toEqual(['Git.Git', 'Obsidian.Obsidian']);
    expect(roundTripped.skippedSystemCount).toBe(1);
    expect(roundTripped.skippedOtherManagerCount).toBe(2);
  });

  it('supports Shields-compatible ?style=flat-square, ?label=, and ?color= badge customization', async () => {
    const flatSqSvg = renderPackageBadgeSvg(
      {
        id: 'Git.Git',
        name: 'Git',
        publisher: 'Git',
        moniker: 'git',
        latestVersion: '2.56.1',
        tags: [],
        commands: ['git'],
        category: 'dev',
        inflight: null
      },
      null,
      'Git.Git',
      { style: 'flat-square', label: 'WinGet', color: 'blue' }
    );
    expect(flatSqSvg).toContain('shape-rendering="crispEdges"');
    expect(flatSqSvg).not.toContain('rx="3"');
    expect(flatSqSvg).toContain('>WinGet</text>');
    expect(flatSqSvg).toContain('fill="#155CE8"');

    const httpFlatSq = await app.request(
      'https://winget.zktww.cn/badge/pkg/Git.Git.svg?style=flat-square&label=WinGet'
    );
    expect(httpFlatSq.status).toBe(200);
    const body = await httpFlatSq.text();
    expect(body).toContain('shape-rendering="crispEdges"');
    expect(body).toContain('>WinGet</text>');
  });

  it('sorts semantic and multi-segment historical versions newest-first with stable releases above pre-releases', () => {
    const raw = ['1.2.0', '1.10.0', '2.0.0-rc1', '2.0.0', '1.9.4'];
    const sorted = [...raw].sort(compareVersionsDesc);
    expect(sorted).toEqual(['2.0.0', '2.0.0-rc1', '1.10.0', '1.9.4', '1.2.0']);
  });

  it('rejects numeric version tokens as packageId while preserving edge-case catalog IDs and classifying removal PRs', () => {
    expect(isValidWinGetPackageId('2.9.0.9')).toBe(false);
    expect(isValidWinGetPackageId('2.1.0.72')).toBe(false);
    expect(isValidWinGetPackageId('v1.4.2')).toBe(false);
    expect(isValidWinGetPackageId('1.0.0-beta.1')).toBe(false);
    expect(isValidWinGetPackageId('Unknown.PRTitle')).toBe(false);
    expect(isValidWinGetPackageId('unknown.prtitle')).toBe(false);

    // Real catalog IDs that look like file extensions or numeric publishers must remain valid
    expect(isValidWinGetPackageId('sharkdp.bat')).toBe(true);
    expect(isValidWinGetPackageId('k3d.k3d')).toBe(true);
    expect(isValidWinGetPackageId('Google.Chrome.EXE')).toBe(true);
    expect(isValidWinGetPackageId('3899.ncmm')).toBe(true);

    expect(parsePrTitleAndPaths('Remove XMLNotepad version 2.9.0.9')).toEqual({
      packageId: 'Unknown.PRTitle',
      targetVersion: '2.9.0.9',
      inferredLane: 'removal'
    });
    expect(parsePrTitleAndPaths('Remove: SomeSingleWordApp version 2.1.0.72')).toEqual({
      packageId: 'Unknown.PRTitle',
      targetVersion: '2.1.0.72',
      inferredLane: 'removal'
    });
    expect(parsePrTitleAndPaths('Revert changes to XmlNotepad release 2.9.0.25')).toEqual({
      packageId: 'Unknown.PRTitle',
      targetVersion: '2.9.0.25',
      inferredLane: 'removal'
    });
  });

  it('accepts whitelisted first-party UI funnel beacons at POST /api/event with 204', async () => {
    const okRes = await app.request('https://winget.zktww.cn/api/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'copy_install_cmd' })
    });
    expect(okRes.status).toBe(204);

    const ignoredRes = await app.request('https://winget.zktww.cn/api/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'unlisted_custom_spam' })
    });
    expect(ignoredRes.status).toBe(204);
  });

  it('strips free-text queries, emails, local paths, and custom titles from analytics URLs, titles, and event params', () => {
    // 1. /packages?q=<email> keeps safe enum params while stripping q, publisher, command
    const pkgSearch = sanitizeAnalyticsLocation(
      'https://winget.zktww.cn/packages?q=alice.dev%40example.com&category=dev&publisher=alice%40example.com&command=secret&lang=en&page=2'
    );
    expect(pkgSearch).toEqual({
      pagePath: '/packages?lang=en&category=dev&page=2',
      pageLocation: 'https://winget.zktww.cn/packages?lang=en&category=dev&page=2'
    });

    // 2. /pack?ids=...&title=<email> strips custom title and ids while preserving curated preset & upgrade mode
    const customPack = sanitizeAnalyticsLocation(
      'https://winget.zktww.cn/pack?ids=Git.Git,Obsidian.Obsidian&title=alice.dev%40example.com&mode=upgrade'
    );
    expect(customPack).toEqual({
      pagePath: '/pack?mode=upgrade',
      pageLocation: 'https://winget.zktww.cn/pack?mode=upgrade'
    });
    expect(
      sanitizeAnalyticsTitle('alice.dev@example.com (2) — WinGet Pulse', customPack.pagePath)
    ).toBe('批量装机清单 — WinGet Pulse');

    const presetPack = sanitizeAnalyticsLocation(
      'https://winget.zktww.cn/pack?preset=ai-local&title=should-strip'
    );
    expect(presetPack.pagePath).toBe('/pack?preset=ai-local');

    // 3. Direct navigation to /p/<email> or /p/<numeric-version> redacts PII path segment & title
    const emailPkgPath = sanitizeAnalyticsLocation(
      'https://winget.zktww.cn/p/alice.dev@example.com'
    );
    expect(emailPkgPath.pagePath).toBe('/p/[redacted]');
    expect(
      sanitizeAnalyticsTitle('未找到软件包：alice.dev@example.com', emailPkgPath.pagePath)
    ).toBe('WinGet Pulse');

    const validPkgPath = sanitizeAnalyticsLocation('https://winget.zktww.cn/p/Git.Git?lang=en');
    expect(validPkgPath.pagePath).toBe('/p/Git.Git?lang=en');

    // 4. Event param sanitizer blocks query_term / snippet_prefix / email keys and scrubs inline emails or C:\Users\ paths
    const cleanedParams = sanitizeAnalyticsEventParams({
      query_term: 'alice.dev@example.com',
      snippet_prefix: 'https://winget.zktww.cn/pack?title=alice@example.com',
      intent: 'package',
      result_count: 0,
      query_length: 21,
      note: 'contact alice.dev@example.com at C:\\Users\\Alice\\secrets.txt'
    });
    expect(cleanedParams).toEqual({
      intent: 'package',
      result_count: 0,
      query_length: 21,
      note: 'contact [redacted] at [redacted-path]'
    });
  });
});
