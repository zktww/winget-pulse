import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { etaCoverage } from '../shared/newPackageEta.js';
import { getEtaArchive } from './queue/eta-archive.js';
import { cacheGet, cacheSet } from './cache.js';

const hour = 3_600_000;
const repo = 'zktww/winget-pulse';
const scheduleUrl = `https://api.github.com/repos/${repo}/actions/workflows/production.yml/runs` +
  '?event=schedule&branch=main&status=success&per_page=1&exclude_pull_requests=true';
const cacheKey = 'jobs:production:last-success:v1';
const cronKey = 'jobs:vercel:last-check:v1';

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
  const lastRun = archive?.sourceRun ?? null;
  // Only a sample made earlier on the SAME UTC day can be a valid reuse.
  const collection = !lastRun || !sampledAt ? 'unknown'
    : sampledAt >= lastRun.startedAt ? 'sampled'
    : sampledAt.slice(0, 10) === lastRun.startedAt.slice(0, 10) ? 'reused' : 'unknown';
  return { ok: status === 'fresh' || status === 'warning', status, sampledAt, samples,
    lastRun, collection, ...etaCoverage(archive?.days ?? []) };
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
  const status = !(age >= 0) ? 'unavailable'
    : age >= 12 * hour ? 'overdue' : age >= 2 * hour ? 'warning' : 'fresh';
  return { ok: status === 'fresh' || status === 'warning', status, lastSuccess };
}

function authenticated(header: string | undefined, secret: string) {
  if (!header || !secret) return false;
  const expected = Buffer.from('Bearer ' + secret);
  const supplied = Buffer.from(header);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

// This check runs only for a verified, delayed cron. No forwarded headers,
// dynamic hosts, redirects, retries, or dependency on the jobs endpoint.
async function fallbackCheck() {
  const options = { redirect: 'error' as const, signal: AbortSignal.timeout(4_000),
    headers: { 'User-Agent': 'WinGet-Pulse-Health/1.0 (undici)' } };
  const [health, sitemap] = await Promise.all([
    fetch('https://winget.zktww.cn/api/health', options).then(async response => {
      const body = await response.json() as { ok?: boolean; service?: string };
      return response.status === 200 && body.ok === true && body.service === 'winget-pulse';
    }).catch(() => false),
    fetch('https://winget.zktww.cn/sitemap.xml', options).then(async response => {
      const xml = await response.text();
      return response.status === 200 && /<sitemapindex\b/.test(xml) && xml.trimEnd().endsWith('</sitemapindex>') &&
        xml.includes('<loc>https://winget.zktww.cn/sitemaps/core.xml</loc>') &&
        xml.includes('<loc>https://winget.zktww.cn/sitemaps/packages.xml</loc>');
    }).catch(() => false)
  ]);
  return { health, sitemap };
}

interface CronReceipt {
  checkedAt: string;
  statusCode: number;
  eta: string;
  production: string;
  fallback: Awaited<ReturnType<typeof fallbackCheck>> | null;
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
  const secret = process.env.CRON_SECRET?.trim() ?? '';
  const cron = c.req.method === 'GET' && c.req.header('user-agent') === 'vercel-cron/1.0';
  const verified = cron && authenticated(c.req.header('authorization'), secret);
  const fallback = verified && production.status !== 'fresh' ? await fallbackCheck() : null;
  const ok = eta.ok && production.ok && (!fallback || (fallback.health && fallback.sitemap));
  const statusCode = ok ? 200 : 503;
  let lastCron: CronReceipt | null = null;
  if (verified) {
    lastCron = { checkedAt: new Date().toISOString(), statusCode, eta: eta.status,
      production: production.status, fallback };
    // A receipt is best-effort evidence, never a replacement for the last
    // successful scheduled GitHub check or an input to overall health.
    await cacheSet(cronKey, lastCron, 48 * 3600);
  } else if (secret) {
    lastCron = await cacheGet<CronReceipt>(cronKey);
  }
  const result = { ok, eta, production, lastCron };
  if (verified || (cron && !secret)) {
    if (!ok) console.error('Scheduled job check failed', result);
    else {
      if (eta.status === 'warning') console.warn('ETA archive needs a refresh', eta);
      if (production.status === 'warning') console.warn('Scheduled production check delayed', production);
    }
  }
  return c.json(result, statusCode);
});
