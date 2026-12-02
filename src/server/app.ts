import { Hono } from 'hono';
import {
  forceSyncAll,
  getOverviewData,
  getPackageDetail,
  getPrDiagnosis,
  listCatalogPackages,
  searchUnified
} from './store.js';

export const app = new Hono();

async function verifyAdminKey(provided: string | undefined): Promise<boolean> {
  const expected = (process.env.SYNC_ADMIN_KEY ?? '').trim();
  if (!expected) return true;
  if (!provided) return false;
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected))
  ]);
  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) {
    diff |= viewA[i] ^ viewB[i];
  }
  return diff === 0;
}

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      message: 'unhandled api error',
      path: c.req.path,
      error: err instanceof Error ? err.message : String(err)
    })
  );
  return c.json({ error: 'Internal Server Error' }, 500);
});

app.get('/api/health', (c) => {
  return c.json({
    ok: true,
    service: 'winget-pulse',
    runtime: `node-${process.versions.node}`,
    timestamp: new Date().toISOString()
  });
});

app.get('/api/overview', async (c) => {
  const overview = await getOverviewData();
  c.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  return c.json(overview);
});

app.get('/api/search', async (c) => {
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') ?? '16');
  const result = await searchUnified(q, Number.isFinite(limit) ? limit : 16);
  c.header('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
  return c.json(result);
});

app.get('/api/packages', async (c) => {
  const category = c.req.query('category') ?? 'all';
  const mode = c.req.query('mode') ?? 'all';
  const q = c.req.query('q') ?? '';
  const limit = Number(c.req.query('limit') ?? '24');
  const offset = Number(c.req.query('offset') ?? '0');

  const result = await listCatalogPackages({
    category,
    mode,
    q,
    limit: Number.isFinite(limit) ? limit : 24,
    offset: Number.isFinite(offset) ? offset : 0
  });
  c.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  return c.json(result);
});

app.get('/api/packages/:id', async (c) => {
  const pkgId = c.req.param('id');
  const detail = await getPackageDetail(pkgId);
  if (!detail) {
    return c.json({ error: 'Package not found' }, 404);
  }
  c.header('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  return c.json(detail);
});

app.get('/api/prs/:num', async (c) => {
  const raw = c.req.param('num').replace(/^#/, '');
  const prNum = Number(raw);
  if (!Number.isInteger(prNum) || prNum <= 0) {
    return c.json({ error: 'Invalid PR number' }, 400);
  }
  const diagnosis = await getPrDiagnosis(prNum);
  if (!diagnosis) {
    return c.json({ error: 'PR not found in active or recent queue' }, 404);
  }
  c.header('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120');
  return c.json(diagnosis);
});

app.post('/api/sync', async (c) => {
  const authHeader =
    c.req.header('x-sync-key') ?? c.req.header('authorization')?.replace(/^Bearer\s+/i, '');
  const authorized = await verifyAdminKey(authHeader);
  if (!authorized) {
    return c.json({ error: 'Unauthorized sync request' }, 401);
  }
  const stats = await forceSyncAll();
  return c.json({ ok: true, ...stats });
});
