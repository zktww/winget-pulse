import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkMonitor } from '../scripts/check-monitor.mjs';

const { test } = process.env.VITEST ? await import('vitest') : await import('node:test');
const now = Date.parse('2026-12-21T06:30:00Z');
const ago = minutes => new Date(now - minutes * 60_000).toISOString();
const healthy = {
  ok: true, status: 'fresh', lastSuccess: ago(25), lastCheckedAt: ago(5),
  consecutiveFailures: 0, previousHour: 'passed',
  maxSuccessGapSeconds24h: 1800,
  coverage24h: { passedHours: 23, checkedHours: 23, totalHours: 24, unknownHours: 1 }
};
const respond = (data = {}, status = 200) => () => Response.json({ ...healthy, ...data }, { status });

async function run(fetchImpl) {
  const lines = [], summaries = [];
  const code = await checkMonitor({
    fetchImpl, clock: () => now,
    report: line => lines.push(line), summary: markdown => summaries.push(markdown)
  });
  assert.equal(lines.length, 1);
  assert.equal(summaries.length, 1);
  assert.match(summaries[0], /^### Production monitor/);
  return { code, log: lines[0], summary: summaries[0] };
}

test('the GitHub watchdog reads only the fixed public heartbeat and summarizes vetted fields', async () => {
  const calls = [];
  const result = await run((url, options) => {
    calls.push({ url, options });
    return respond({ debug: 'untrusted text' })();
  });
  assert.equal(calls.length, 1);
  const { url, options } = calls[0];
  assert.equal(url, 'https://winget.zktww.cn/api/health/monitor');
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(options, { method: 'GET', redirect: 'error', signal: options.signal });
  assert.equal(result.code, 0);
  assert.doesNotMatch(result.log, /::/);
  assert.match(result.summary, /23 checked, 23 passed/);
  assert.ok(result.summary.includes(healthy.lastSuccess));
  assert.doesNotMatch(result.summary, /untrusted/);
});

test('warns without failing when a slot was missed, the previous check failed or the full pass is aging', async () => {
  for (const changes of [
    { maxSuccessGapSeconds24h: 3600 }, { coverage24h: { ...healthy.coverage24h, passedHours: 22 } },
    { previousHour: 'missing' }, { previousHour: 'failed' }, { consecutiveFailures: 1 },
    { lastSuccess: ago(45) }, { lastSuccess: ago(59) }, { status: 'warning' }
  ]) {
    const result = await run(respond(changes));
    assert.equal(result.code, 0);
    assert.match(result.log, /^::warning::/);
    assert.match(result.summary, /· warning/);
  }
});

test('fails on missing, expired or unhealthy full checks even with a recent basic heartbeat', async () => {
  for (const changes of [
    { lastSuccess: null }, { lastCheckedAt: null }, { lastSuccess: ago(60) },
    { lastSuccess: ago(90) }, { lastSuccess: ago(-1) }, { consecutiveFailures: 2 },
    { status: 'failed' }, { status: 'overdue' }, { status: 'disabled' },
    { status: 'unavailable' }, { ok: false }
  ]) {
    const result = await run(respond(changes));
    assert.equal(result.code, 1);
    assert.match(result.log, /^::error::/);
    assert.match(result.summary, /· error/);
  }
  const unavailable = await run(respond({}, 503));
  assert.equal(unavailable.code, 1);
  assert.match(unavailable.summary, /HTTP 503/);
});

test('never relays remote text or command injection, including on malformed responses and timeouts', async () => {
  const input = '\n::notice::untrusted\n![link](https://example.org)';
  for (const fetchImpl of [
    respond({ status: input }), respond({ previousHour: input }), respond({ lastSuccess: input }),
    respond({ consecutiveFailures: input }), respond({ coverage24h: { ...healthy.coverage24h, checkedHours: input } }),
    respond({ coverage24h: { ...healthy.coverage24h, checkedHours: 2 } }),
    () => new Response(input, { headers: { 'content-type': 'application/json' } }),
    () => new Response(input, { status: 502 }), () => { throw new Error(input); }
  ]) {
    const result = await run(fetchImpl);
    assert.equal(result.code, 1);
    assert.match(result.log, /^::error::/);
    assert.doesNotMatch(result.log + result.summary, /untrusted|example\.org|::notice::/);
  }
});

test('watchdog errors cannot change the result of independent hourly endpoint checks', async () => {
  const yaml = await readFile(new URL('../.github/workflows/production.yml', import.meta.url), 'utf8');
  assert.ok(yaml.includes("cron: '17 * * * *'"));
  assert.doesNotMatch(yaml, /check-monitor/);
  const monitor = await readFile(new URL('../.github/workflows/monitor-heartbeat.yml', import.meta.url), 'utf8');
  assert.ok(monitor.includes("cron: '47 * * * *'"));
  assert.doesNotMatch(monitor, /continue-on-error/);
  assert.ok(monitor.includes("failure() && steps.heartbeat.outcome == 'failure'"));
  assert.ok(monitor.includes('node scripts/check-production.mjs --retry'));
});
