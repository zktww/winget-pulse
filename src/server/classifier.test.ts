import { describe, expect, it } from 'vitest';
import {
  assignFifoRanksAndEtas,
  classifyPrLabels,
  computeEtaRange,
  parsePrTitleAndPaths
} from './classifier';
import { classifyBadgeEmbedRequest } from './badge-telemetry';
import { normalizeIconBasePackageId } from './icon-service';
import { renderPrBadgeSvg } from './svg-cards';
import { generatePackScript } from '../shared/packParser';
import { app } from './app';
import type { InflightPrItem } from '../shared/types';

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
});
