import { Hono } from 'hono';
import { getEtaArchive } from './queue/eta-archive.js';
import { cacheGet, cacheSet } from './cache.js';

const hour = 3_600_000;
const repo = 'zktww/winget-pulse';
const scheduleUrl = `https://api.github.com/repos/${repo}/actions/workflows/production.yml/runs` +
  '?event=schedule&branch=main&status=success&per_page=1&exclude_pull_requests=true';
const cacheKey = 'jobs:production:last-success:v1';

interface ProductionRun {
  event: string;
  head_branch: string;
  conclusion: string;
  path: string;
  head_repository?: { full_name: string };
  run_started_at: string;
}

async function etaHealth() {
  const archive = await getEtaArchive({ recheckAgeMs: 36 * hour });
  const sampledAt = archive?.merges?.at ?? null;
  const samples = archive?.merges?.durationsSeconds.length ?? 0;
  const age = sampledAt ? Date.now() - Date.parse(sampledAt) : NaN;
  // Alert before the 60h gap limit for rank observations and the 72h archive expiry.
  const status = !samples || !(age >= 0) ? 'unavailable'
    : age >= 48 * hour ? 'overdue' : age >= 36 * hour ? 'warning' : 'fresh';
  return { ok: status === 'fresh' || status === 'warning', status, sampledAt, samples };
}

async function readSchedule() {
  const cached = await cacheGet<{ lastSuccess: string | null }>(cacheKey);
  if (cached) return cached.lastSuccess;
  let lastSuccess: string | null = null;
  try {
    // Public metadata only. Do not forward the caller's headers or cron secret.
    const response = await fetch(scheduleUrl, {
      headers: { 'User-Agent': 'WinGet-Pulse-Health/1.0' },
      signal: AbortSignal.timeout(5000), redirect: 'error'
    });
    if (response.ok) {
      const payload = await response.json() as { workflow_runs?: ProductionRun[] };
      const run = payload?.workflow_runs?.[0];
      if (run?.event === 'schedule' && run.head_branch === 'main' && run.conclusion === 'success' &&
          run.path === '.github/workflows/production.yml' && run.head_repository?.full_name === repo &&
          typeof run.run_started_at === 'string' && Date.parse(run.run_started_at) <= Date.now()) {
        lastSuccess = new Date(run.run_started_at).toISOString();
      }
    }
  } catch {
    // A failed verification must not appear as a successful heartbeat.
  }
  await cacheSet(cacheKey, { lastSuccess }, lastSuccess ? 300 : 60);
  return lastSuccess;
}

let pending: Promise<string | null> | undefined;
async function productionHealth() {
  pending ??= readSchedule().finally(() => { pending = undefined; });
  const lastSuccess = await pending;
  const age = lastSuccess ? Date.now() - Date.parse(lastSuccess) : NaN;
  return { ok: age >= 0 && age < 12 * hour, lastSuccess };
}

export const jobHealthRoutes = new Hono();

jobHealthRoutes.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  c.header('X-Robots-Tag', 'noindex');
  await next();
});

// The production workflow must not require a previous successful run to recover.
jobHealthRoutes.get('/eta', async c => {
  const eta = await etaHealth();
  return c.json(eta, eta.ok ? 200 : 503);
});

// A second scheduler on Vercel checks for missed GitHub schedules, even if
// the production workflow never started. Never dispatch a job from this route.
jobHealthRoutes.get('/jobs', async c => {
  const [eta, production] = await Promise.all([etaHealth(), productionHealth()]);
  const result = { ok: eta.ok && production.ok, eta, production };
  if (c.req.header('user-agent') === 'vercel-cron/1.0') {
    if (!result.ok) console.error('Scheduled job freshness check failed', result);
    else if (eta.status === 'warning') console.warn('ETA archive needs a refresh', eta);
  }
  return c.json(result, result.ok ? 200 : 503);
});
