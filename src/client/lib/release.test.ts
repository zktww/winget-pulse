import { describe, expect, it } from 'vitest';
import { buildHref, parseCurrentRoute } from './router';
import { releaseFocus, selectRelease } from '../../shared/release';
import type { PackageDetailResponse, RecentMergedPrItem } from '../../shared/types';
import { installCommand, queryVersionsCommand } from '../../shared/wingetCommand';

const merged: RecentMergedPrItem = {
  prNumber: 505199, packageId: 'TylerHats.SyncCrest', title: 'New version', lane: 'update',
  targetVersion: '1.4.0', mergedAt: new Date().toISOString(), author: 'example', waitMinutes: 57, htmlUrl: ''
};
function detail(current: string | null, source = merged): PackageDetailResponse {
  return {
    package: { id: source.packageId, name: 'App', publisher: 'Test', latestVersion: current,
      category: 'dev', moniker: null, commands: [], tags: [], inflight: null },
    linkedPr: undefined, manifest: null, inflightPrs: [], recentMergedPrs: [source], relatedPackages: []
  };
}

describe('release evidence', () => {
  // Dec 13, 18:27 and 20:01 catalog observations. Simulate a recent merge at test time.
  it.each([
    ['TylerHats.SyncCrest', '1.3.1', '1.4.0'],
    ['DynoTable.DynoTable', '1.26.4', '1.26.5'],
    ['wnzzer.RankAnalysis', '2.2.4', '2.2.5'],
    ['code-yeongyu.OmO.Baseline', '5.1.108', '5.1.109'],
    ['TerraformEntertainment.UassetTranslator', null, '0.2.3'],
    ['VaclavJedlicka.ProfiCAD', '14.1.6', '14.1.7']
  ])('changes from merged to listed only with catalog evidence for %s', (id, before, after) => {
    const pr = { ...merged, packageId: id!, targetVersion: after };
    const focus = { pr: pr.prNumber, target: after! };
    expect(selectRelease(detail(before, pr), focus).state).toBe('pending');
    expect(selectRelease(detail(after, pr), focus).state).toBe('published');
  });

  it('preserves shared targets through renames, missing PRs and subsequent releases', () => {
    expect(selectRelease(detail('1.2'), { target:'1.3', pr:505199 })).toMatchObject({
      state:'changed', target:'1.3', changed:true
    });
    expect(selectRelease(detail('1.2'), { pr:12345 }).source).toBeUndefined();
    expect(selectRelease(detail('2.0'), { pr:505199 }).state).toBe('superseded');
    expect(selectRelease(detail('1.4.0', {...merged,lane:'removal'}), { pr:505199 }).state).toBe('removed');
    expect(selectRelease(detail('1.0'), { target:'1.0' }).state).toBe('published');
    expect(selectRelease(detail(null, {...merged,mergedAt:'2020-01-01'}), {pr:505199}).state).toBe('unconfirmed');
    // Unlisted first submission without ?pr= keeps displaying the merged PR across long CDN build delays (>50m),
    // while already-listed packages do not surface stale unconfirmed historical PRs without explicit focus.
    expect(selectRelease(detail(null, {...merged, targetVersion:'1.3.0', mergedAt:'2020-01-01'}), {})).toMatchObject({
      target: '1.3.0', state: 'unconfirmed'
    });
    expect(selectRelease(detail('1.2', {...merged, targetVersion:'1.2-custom', mergedAt:'2020-01-01'}), {}).source).toBeUndefined();
  });

  it('only parses bounded link hints and keeps old package routes', () => {
    const route = { name:'package' as const, id:merged.packageId, target:'1.0+build', pr:505199 };
    const url = new URL(buildHref(route), 'https://localhost');
    expect(parseCurrentRoute(url.pathname, url.search)).toEqual(route);
    expect(parseCurrentRoute('/p/Git.Git', '')).toEqual({name:'package', id:'Git.Git'});
    expect(releaseFocus(new URLSearchParams('pr=-1&target=a%0Ab'))).toEqual({});
  });
});

describe('WinGet command choices', () => {
  it('preserves literal IDs, versions and options', () => {
    expect(installCommand('Publisher.A&B', '7.2.5 (51704)')).toBe(
      'winget install -e --id "Publisher.A&B" --source winget -v "7.2.5 (51704)"');
    expect(installCommand('Git.Git', '2.56', {upgrade:true, user:true, location:'D:\\My Apps'})).toBe(
      'winget upgrade -e --id Git.Git --source winget -v 2.56 --scope user --location "D:\\My Apps"');
    expect(queryVersionsCommand('Git.Git')).toBe('winget show -e --id Git.Git --source winget --versions');
  });
  it('does not copy unrepresentable options', () => {
    expect(installCommand('Bad Id')).toBeNull();
    expect(installCommand('Git.Git','1.0\n2.0')).toBeNull();
    expect(installCommand('Git.Git','1.0',{location:'D:\\bad"path'})).toBeNull();
  });
});
