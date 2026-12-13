import { validPackId } from '../../shared/packIds';

const STORAGE_KEY = 'wp-migration:v1';

export type VersionChoice = 'pin' | 'latest' | 'skip';
export type MigrationItem = {
  id: string;
  version?: string;
  choice: VersionChoice;
  needsReview?: boolean;
};

export interface Inventory {
  items: MigrationItem[];
  skipped: number;
  assumedSource: number;
  hasVersions: boolean;
}

function validVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 &&
    value === value.trim() && !/[\u0000-\u001F\u007F]/.test(value) &&
    !/^(unknown|latest|n\/a)$/i.test(value);
}

// Unrecognized source metadata must never redirect an import to another repository.
function isCommunitySource(details: Record<string, unknown>) {
  if (details.Name && String(details.Name).toLowerCase() !== 'winget') return false;
  if (details.Identifier && String(details.Identifier).toLowerCase() !== 'microsoft.winget.source_8wekyb3d8bbwe') return false;
  return !details.Argument || /^https:\/\/cdn\.winget\.microsoft\.com\/cache\/?$/i.test(String(details.Argument));
}

/** Read only package IDs and versions. Never carry through installer arguments or custom sources. */
export function parseInventory(raw: string): Inventory | null {
  let data;
  try { data = JSON.parse(raw.trim()); } catch { return null; }
  if (!data || !Array.isArray(data.Sources)) return null;
  const items = new Map<string, MigrationItem>();
  let skipped = 0;
  let assumedSource = 0;
  let hasVersions = false;
  for (const source of data.Sources) {
    if (!Array.isArray(source?.Packages)) return null;
    const details = source.SourceDetails;
    if (details && (typeof details !== 'object' || Array.isArray(details) || !isCommunitySource(details))) {
      skipped += source.Packages.length;
      continue;
    }
    for (const entry of source.Packages) {
      const id = entry?.PackageIdentifier;
      if (typeof id !== 'string' || !validPackId(id)) {
        skipped++;
        continue;
      }
      if (!details?.Name && !details?.Identifier) assumedSource++;
      if (entry.Version !== undefined) hasVersions = true;
      const version = validVersion(entry.Version) ? entry.Version : undefined;
      const key = id.toLowerCase();
      const prior = items.get(key);
      // Conflicting versions or an unreadable pin require a deliberate choice.
      if (prior?.needsReview || (prior && prior.version !== version) ||
        (entry.Version !== undefined && !version)) {
        items.set(key, { id, choice: 'skip', needsReview: true });
      } else if (!prior) {
        items.set(key, version ? { id, version, choice: 'pin' } : { id, choice: 'latest' });
      }
    }
  }
  return { items: [...items.values()], skipped, assumedSource, hasVersions };
}

export function mergeMigration(current: MigrationItem[], incoming: MigrationItem[]) {
  const ids = new Set(current.map(item => item.id.toLowerCase()));
  return [...current, ...incoming.filter(item => !ids.has(item.id.toLowerCase()))];
}

export function exportPackages(items: MigrationItem[]) {
  return items.filter(item => item.choice !== 'skip').map(item => {
    if (!validPackId(item.id)) throw new Error('Invalid package ID');
    if (item.choice === 'latest') return { PackageIdentifier: item.id };
    if (!validVersion(item.version)) throw new Error('Invalid package version');
    return { PackageIdentifier: item.id, Version: item.version };
  });
}

export function compareInventory(items: MigrationItem[], installed: MigrationItem[]) {
  const index = new Map(installed.map(item => [item.id.toLowerCase(), item]));
  return items.map(item => {
    const current = index.get(item.id.toLowerCase());
    const status = item.choice === 'skip' ? 'skipped'
      : !current ? 'missing'
      : item.choice === 'latest' ? 'present'
      : !current.version ? 'unknown'
      : item.version === current.version ? 'match' : 'different';
    return { item, status, installedVersion: current?.version } as const;
  });
}

function readPlan(): MigrationItem[] {
  const entries = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
  if (!Array.isArray(entries) || !entries.every(item =>
    typeof item?.id === 'string' && validPackId(item.id) &&
    (item.choice === 'pin' || item.choice === 'latest' || item.choice === 'skip') &&
    (item.choice === 'pin' || item.version !== undefined ? validVersion(item.version) : true)
  )) throw new Error('Invalid migration plan');
  return entries;
}

export function loadMigration(): MigrationItem[] {
  try { return readPlan(); } catch { return []; }
}

export function saveMigration(items: MigrationItem[]): boolean {
  try {
    if (items.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    else localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch { return false; }
}

export function pinMigrationVersion(id: string, version: string): boolean {
  if (!validPackId(id) || !validVersion(version)) return false;
  try {
    return saveMigration(mergeMigration([{ id, version, choice: 'pin' }], readPlan()));
  } catch { return false; }
}
