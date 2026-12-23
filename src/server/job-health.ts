import { createHash, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { etaCoverage } from '../shared/newPackageEta.js';
import { getEtaArchive } from './queue/eta-archive.js';
import { githubFetch, githubTimeout } from './github/client.js';
import { cacheGet, cacheSet } from './cache.js';
import { runProductionChecks, type ProductionCheckSummary } from './production-checks.js';
import { claimRun, readHistory, saveReceipt } from './monitor-store.js';
import { complete, coveredSlot, publicReceipt, summarizeMonitor, type MonitorReceipt } from './monitor.js';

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
    const response = await githubFetch(scheduleUrl, {
      headers: { 'User-Agent': 'WinGet-Pulse-Health/1.0' },
      signal: AbortSignal.timeout(githubTimeout(5000)), redirect: 'error'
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

export const jobHealthRoutes = new Hono();

jobHealthRoutes.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  c.header('CDN-Cache-Control', 'no-store');
  c.header('X-Robots-Tag', 'noindex');
  await next();
});

// The production workflow must not require a previous successful run to recover.
jobHealthRoutes.get('/eta', async c => {
  const eta = await etaHealth();
  return c.json(eta, eta.ok ? 200 : 503);
});

// Both scheduled and dashboard invocations carry the same credentials. Use
// the actual completion time for coverage and never expose a raw execution ID.
function invocation(c: Context) {
  const scheduled = Date.parse(c.req.header('ce-vssscheduledat') ?? '');
  const scheduledAt = Number.isFinite(scheduled) && scheduled <= Date.now()
    ? new Date(scheduled).toISOString() : null;
  const key = c.req.header('ce-id') || scheduledAt || 'legacy-' + Math.floor(Date.now() / 300_000);
  return { id: createHash('sha256').update(key).digest('hex').slice(0, 24), scheduledAt };
}

async function performCheck(event: ReturnType<typeof invocation>) {
  // Keep room for persistence and logging inside the 300s function budget.
  // Never gate a probe on the outcome of another scheduler or call /jobs.
  const start = Date.now();
  const signal = AbortSignal.timeout(240_000);
  const production = productionHealth();
  const result: ProductionCheckSummary = await runProductionChecks({ scope: 'full', retry: true, signal }).catch(() => ({
    failed: [], skipped: [], checked: 0, retries: 0, requests: 0, bytes: 0,
    durationMs: Date.now() - start, warning: false
  }));
  const checkedAt = new Date().toISOString();
  const aborted = signal.aborted || !result.checked;
  const ok = complete({ ...result, aborted }) && result.failed.length === 0;
  const receipt: MonitorReceipt = {
    ...event, ...result, checkedAt, aborted, statusCode: ok ? 200 : 503,
    production: (await production).status,
    eta: aborted || result.failed.includes('etaArchive') ? 'unavailable' : result.warning ? 'warning' : 'fresh'
  };
  await saveReceipt(receipt);
  return receipt;
}

function logCheck(receipt: MonitorReceipt, prior: MonitorReceipt[]) {
  const before = summarizeMonitor(prior, Date.parse(receipt.checkedAt));
  const row = publicReceipt(receipt);
  if (before.status === 'overdue' || before.status === 'failed' || before.previousHour === 'missing') {
    console.error('pulse.monitor.gap_or_failure', { lastSuccess: before.lastSuccess, previousHour: before.previousHour });
  } else if (before.status === 'warning') {
    console.warn('pulse.monitor.warning', { lastSuccess: before.lastSuccess });
  }
  if (receipt.statusCode !== 200) {
    console.error(before.consecutiveFailures ? 'pulse.monitor.repeated_failure' : 'pulse.monitor.failure', row);
  } else {
    const recovered = prior.length > 0 && (!before.ok || before.consecutiveFailures > 0);
    console.info(recovered ? 'pulse.monitor.recovered' : 'pulse.monitor.passed', row);
  }
  // Keep the independent scheduler state in every receipt. Alert on a change,
  // rather than once per Vercel check throughout the same GitHub delay.
  const previous = prior[0]?.production;
  if (receipt.production !== previous) {
    if (receipt.production !== 'fresh') console.warn('pulse.monitor.github', receipt.production);
    else if (previous) console.info('pulse.monitor.github_recovered');
  }
  if (receipt.warning) console.warn('pulse.monitor.eta_warning');
}

// Pure heartbeat for monitors outside Vercel, including the GitHub workflow.
// It doesn't contact GitHub or initiate a probe, even with cron credentials.
jobHealthRoutes.get('/monitor', async c => {
  const { records, storage } = await readHistory();
  const report = summarizeMonitor(records, Date.now(), !!process.env.CRON_SECRET?.trim());
  return c.json({ ...report, storage, history: records.slice(0, 48).map(publicReceipt) }, report.ok ? 200 : 503);
});

jobHealthRoutes.get('/jobs', async c => {
  const secret = process.env.CRON_SECRET?.trim() ?? '';
  if (c.req.method === 'GET' && c.req.header('user-agent') === 'vercel-cron/1.0') {
    if (!secret || !authenticated(c.req.header('authorization'), secret)) {
      if (!secret) console.error('pulse.monitor.secret_missing');
      return c.json({ ok: false, error: 'Cron authentication required' }, secret ? 401 : 503);
    }
    const event = invocation(c);
    const { records } = await readHistory();
    const previous = records.find(row => row.id === event.id);
    if (previous) {
      return c.json({ ok: previous.statusCode === 200, duplicate: true, lastCron: publicReceipt(previous) },
        previous.statusCode);
    }
    const now = Date.now();
    if (coveredSlot(records[0], now)) {
      return c.json({ ok: true, covered: true, lastCron: publicReceipt(records[0]) });
    }
    // A late, still-running primary must not lock out the next quarter. Only
    // duplicates within the same quarter share a lease until success/failure.
    const window = Math.floor(now / (hour / 4));
    const lastFailure = records[0]?.statusCode === 503 ? records[0].id : 'initial';
    if (!await claimRun(event.id) || !await claimRun('slot-' + window + '-' + lastFailure)) {
      return c.json({ duplicate: true }, 202);
    }
    const receipt = await performCheck(event);
    logCheck(receipt, records);
    return c.json({ ok: receipt.statusCode === 200, lastCron: publicReceipt(receipt) }, receipt.statusCode);
  }

  // Preserve the independent GitHub and archive signals. A successful Vercel
  // run cannot reset either one. Public reads never create a new receipt.
  const [eta, production, history] = await Promise.all([etaHealth(), productionHealth(),
    secret ? readHistory() : null]);
  const monitor = history ? summarizeMonitor(history.records) : null;
  const lastCron = history?.records[0] ? publicReceipt(history.records[0]) : null;
  const ok = eta.ok && production.ok && (monitor?.ok ?? true);
  return c.json({ ok, eta, production, lastCron, monitor }, ok ? 200 : 503);
});
