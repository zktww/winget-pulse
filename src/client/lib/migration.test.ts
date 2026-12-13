import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateWingetJson } from '../../shared/packParser';
import {
  compareInventory, exportPackages, loadMigration, mergeMigration, parseInventory,
  pinMigrationVersion, saveMigration, type MigrationItem
} from './migration';

const inventory = (Packages: unknown[]) => JSON.stringify({ Sources: [{ Packages }] });
const packageOf = (PackageIdentifier: string, Version?: unknown) => ({ PackageIdentifier, Version });

afterEach(() => { vi.unstubAllGlobals(); });

describe('PC migration', () => {
  it('restores versions only for explicitly pinned entries, without copying custom installer arguments', () => {
    const parsed = parseInventory('\uFEFF' + inventory([
      { ...packageOf('Git.Git', '2.42.0.1'), InitialCustomSwitches: 'unsafe', InitialOverrideArguments: 'x' },
      packageOf('7zip.7zip', '23.04'),
      packageOf('Power.User', '4.2.1 (326)'),
      packageOf('Optional.App')
    ]))!;
    expect(parsed.hasVersions).toBe(true);
    parsed.items[1].choice = 'latest';
    parsed.items[3].choice = 'skip';
    const file = generateWingetJson(exportPackages(parsed.items));
    expect(JSON.parse(file).Sources[0].Packages).toEqual([
      packageOf('Git.Git', '2.42.0.1'), { PackageIdentifier: '7zip.7zip' }, packageOf('Power.User', '4.2.1 (326)')
    ]);
    expect(file).not.toContain('Initial');
    expect(parseInventory(file)?.items.map(row => row.choice)).toEqual(['pin', 'latest', 'pin']);
  });

  it('keeps community packages, excludes other or untrusted sources, and records partial imports', () => {
    const result = parseInventory(JSON.stringify({ Sources: [
      { SourceDetails: { Name: 'winget', Identifier: 'Microsoft.Winget.Source_8wekyb3d8bbwe' },
        Packages: [packageOf('Git.Git', '2.5'), packageOf('invalid')] },
      { SourceDetails: { Name: 'msstore' }, Packages: [packageOf('Other.Manager')] },
      { SourceDetails: { Name: 'winget', Argument: 'https://example.com/custom' },
        Packages: [packageOf('Other.Source')] }
    ] }))!;
    expect(result.items.map(row => row.id)).toEqual(['Git.Git']);
    expect(result.skipped).toBe(3);
    expect(result.assumedSource).toBe(0);
  });

  it('never silently falls back to latest for conflicting, unknown or malformed versions', () => {
    const parsed = parseInventory(inventory([
      packageOf('Git.Git', '2'), packageOf('git.git', '1'), packageOf('No.Version', 'Unknown'),
      packageOf('Bad.Value', 4), packageOf('Other.Bad', '2\n3'), packageOf('My.Tool')
    ]))!;
    expect(parsed.items.filter(x => x.needsReview)).toHaveLength(4);
    expect(exportPackages(parsed.items)).toEqual([{ PackageIdentifier: 'My.Tool' }]);
    expect(() => exportPackages([{ id: 'Git.Git', choice: 'pin' }])).toThrow();
    expect(parseInventory('Git.Git')).toBeNull();
    expect(parseInventory('{"Sources":[null]}')).toBeNull();
    expect(parseInventory('{"Sources":[{"Packages":"Git.Git"}]}')).toBeNull();
  });

  it('distinguishes a missing app, changed version, unknown version, and unpinned presence', () => {
    const items = parseInventory(inventory([
      packageOf('Git.Git', '1'), packageOf('App.Missing'), packageOf('App.Changed', 'v2'),
      packageOf('App.Unknown', 'v3'), packageOf('App.Latest'), packageOf('App.Skipped')
    ]))!.items;
    items[5].choice = 'skip';
    const installed = parseInventory(inventory([
      packageOf('git.git', '1'), packageOf('App.Changed', 'v3'), packageOf('App.Unknown'), packageOf('App.Latest', '4')
    ]))!.items;
    expect(compareInventory(items, installed).map(row => row.status)).toEqual([
      'match', 'missing', 'different', 'unknown', 'present', 'skipped'
    ]);
  });

  it('keeps prior choices during merges, supports over 100 entries, and retains uncommon IDs', () => {
    const items: MigrationItem[] = [{ id: 'Foo.Bar,App', version: '1.2', choice: 'pin' }];
    const extra = parseInventory(inventory([
      packageOf('foo.bar,app', '2'), ...Array.from({ length: 135 }, (_, i) => packageOf('App.ID' + i))
    ]))!.items;
    const merged = mergeMigration(items, extra);
    expect(merged).toHaveLength(136);
    expect(merged[0].version).toBe('1.2');
    expect(parseInventory(generateWingetJson(exportPackages(merged)))?.items).toEqual(merged);
  });

  it('persists historical version selections separately and preserves earlier entries on failure', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key),
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key)
    });
    expect(pinMigrationVersion('Git.Git', '2.50')).toBe(true);
    expect(pinMigrationVersion('Obsidian.Obsidian', '1.6')).toBe(true);
    expect(pinMigrationVersion('Git.Git', '2.51')).toBe(true);
    expect(loadMigration().map(item => item.version)).toEqual(['2.51', '1.6']);
    expect(pinMigrationVersion('Git.Git', '')).toBe(false);
    expect(store.size).toBe(1);
    expect(saveMigration([])).toBe(true);
    expect(loadMigration()).toEqual([]);
    vi.stubGlobal('localStorage', { getItem: () => 'corrupt' });
    expect(pinMigrationVersion('Git.Git', '2.51')).toBe(false);
    expect(loadMigration()).toEqual([]);
  });
});
