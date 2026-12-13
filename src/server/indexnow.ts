import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { guides } from '../shared/guides.js';
import { PRESET_PACKS } from '../shared/presetPacks.js';
import { coreSitemapPaths } from './seo.js';
import { getIndexNowCatalog } from './store.js';

export const indexNowRoutes = new Hono();

function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Dynamic hubs are tracked only for additions/removals. A new build, PR queue
// refresh or catalog sync should not cause another notification for each hub.
export function indexNowPages(versions: Record<string, string>) {
  const pages = Object.fromEntries(coreSitemapPaths().map(route => [route, fingerprint(route)]));
  pages['/pack'] = fingerprint(PRESET_PACKS);
  pages['/guides'] = fingerprint(guides);
  for (const pack of PRESET_PACKS) {
    pages['/pack?preset=' + encodeURIComponent(pack.key)] = fingerprint([pack, pack.ids.map(id => versions[id])]);
  }
  for (const guide of guides) {
    pages['/guides/' + guide.slug] = fingerprint([guide, guide.choices.map(({ id }) => versions[id])]);
  }
  return pages;
}

indexNowRoutes.get('/api/indexnow/manifest', async c => {
  const catalog = await getIndexNowCatalog();
  c.header('CDN-Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');
  c.header('Cache-Control', 'public, max-age=300');
  return c.json({ schema: 1, ...catalog, pages: indexNowPages(catalog.packages) });
});
