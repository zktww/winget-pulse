import type { DatabaseSync } from 'node:sqlite';

const channel = /(?:\.(?:\d+(?:\.\d+)*|LTS|ESR|Beta|Dev|DeveloperEdition|Preview|Insiders|Universal))$/i;
const versionOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

// Match known version/channel suffixes only. Sharing a publisher or a prefix
// (e.g. Microsoft.VisualStudio and Microsoft.VisualStudioCode) isn't enough.
export function relatedBranchIds(db: DatabaseSync, id: string): string[] {
  const base = id.replace(channel, '');
  if (!base.includes('.')) return [];
  const prefix = base.replace(/[\\_%]/g, '\\$&') + '.%';
  const rows = db.prepare("SELECT id FROM packages WHERE id = ? OR id LIKE ? ESCAPE '\\'")
    .all(base, prefix) as Array<{ id: string }>;
  const siblings = rows.map(row => row.id)
    .filter(other => other === base || other.replace(channel, '') === base);
  const versions = siblings.filter(other => /\.\d+$/.test(other))
    .sort((a, b) => versionOrder.compare(b, a));
  const index = versions.indexOf(id);
  const nearby = index >= 0 ? [versions[index - 1], versions[index + 1]].filter(Boolean) : [];
  return [...new Set([
    ...siblings.filter(other => !/\.\d+$/.test(other)).sort(),
    ...nearby,
    ...versions
  ])].filter(other => other !== id);
}
