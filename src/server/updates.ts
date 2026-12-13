import { isValidWinGetPackageId } from './classifier.js';
import { publicationOf } from '../shared/publication.js';
import type { InflightPrItem, RecentMergedPrItem, UpdatesResponse, PackageCategory } from '../shared/types.js';

type Lookup = (id: string) => { latest_version: string; category: PackageCategory } | undefined;

export function updateSample(merged: RecentMergedPrItem[], open: InflightPrItem[], lookup: Lookup, now = Date.now()) {
  const items: UpdatesResponse['items'] = [];
  const seen = new Set<string>();
  // Both GitHub sources overlap. Use the newest merge for each package/version pair.
  for (const pr of [...merged].sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))) {
    const { prNumber, packageId, targetVersion, lane, mergedAt } = pr;
    const age = now - Date.parse(mergedAt);
    if (!Number.isFinite(age) || age < 0 || age > 7 * 86400_000 || !targetVersion ||
        (lane !== 'update' && lane !== 'newpkg') || !isValidWinGetPackageId(packageId)) continue;
    const key = packageId.toLowerCase() + ':' + targetVersion;
    if (seen.has(key)) continue;
    seen.add(key);
    const pkg = lookup(packageId);
    const publishedVersion = pkg?.latest_version ?? null;
    const publication = publicationOf({ ...pr, publishedVersion }, now);
    if (!publication) continue;
    items.push({ prNumber, packageId, targetVersion, lane, mergedAt, publication, publishedVersion,
      category: pkg?.category ?? null });
    if (items.length === 200) break;
  }
  const reviewing = open.filter(p => !p.mergedAt && p.lane !== 'removal' && p.targetVersion &&
    isValidWinGetPackageId(p.packageId) && p.stage === 'moderator').slice(0, 6)
    .map(({ packageId, targetVersion, prNumber }) => ({ packageId, targetVersion, prNumber }));
  return { items, reviewing };
}

function xml(text: string) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderUpdatesFeed(snapshot: UpdatesResponse, origin: string, format: 'atom' | 'rss') {
  const site = xml(origin.replace(/\/+$/, ''));
  const atom = format === 'atom';
  const title = 'WinGet Pulse · Catalog updates';
  const note = 'Recent sampled merges with matching WinGet versions. Dates indicate merge time.';
  const page = site + '/updates';
  const self = page + '.' + format;
  const entries = snapshot.items.filter(p => p.publication === 'published' && p.targetVersion &&
    p.targetVersion === p.publishedVersion).slice(0, 60).map(p => {
    const href = site + '/p/' + encodeURIComponent(p.packageId) + '?target=' + encodeURIComponent(p.targetVersion!);
    const name = xml(`${p.packageId} · ${p.targetVersion}`);
    const detail = xml(`${p.lane === 'newpkg' ? 'New package' : 'Update'} in the WinGet catalog. Merged in PR #${p.prNumber}.`);
    const date = new Date(p.mergedAt);
    return atom
      ? `<entry><id>${href}</id><title>${name}</title><link href="${href}"/><updated>${date.toISOString()}</updated><summary>${detail}</summary></entry>`
      : `<item><guid>${href}</guid><title>${name}</title><link>${href}</link><pubDate>${date.toUTCString()}</pubDate><description>${detail}</description></item>`;
  }).join('\n');
  const updated = new Date(Math.max(Date.parse(snapshot.syncedAt), Date.parse(snapshot.catalogUpdatedAt)));
  const body = atom
    ? `<feed xmlns="http://www.w3.org/2005/Atom"><id>${page}</id><title>${title}</title><subtitle>${note}</subtitle><updated>${updated.toISOString()}</updated><author><name>WinGet Pulse</name></author><link rel="self" href="${self}"/><link href="${page}"/>${entries}</feed>`
    : `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${title}</title><description>${note}</description><link>${page}</link><atom:link href="${self}" rel="self" type="application/rss+xml"/><lastBuildDate>${updated.toUTCString()}</lastBuildDate>${entries}</channel></rss>`;
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + body;
}
