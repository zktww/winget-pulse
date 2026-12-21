import { appendFile } from 'node:fs/promises';
import { monitorTiming } from '../src/server/monitor-timing.ts';

const endpoint = 'https://winget.zktww.cn/api/health/monitor';
const statuses = ['fresh', 'warning', 'failed', 'overdue', 'unavailable', 'disabled'];
const hourStates = ['passed', 'failed', 'missing', 'unknown'];

// Only allow known labels, counts and canonical UTC timestamps into Actions
// commands and Markdown. Never echo arbitrary HTTP bodies or exception text.
function validTimestamp(value, now) {
  if (value === null) return true;
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  if (!(time <= now)) return false;
  const iso = new Date(time).toISOString();
  return value === iso || value === iso.replace('.000Z', 'Z');
}

function assess(data, http, now) {
  const coverage = data?.coverage24h;
  if (typeof data?.ok !== 'boolean' || !statuses.includes(data.status) ||
      !hourStates.includes(data.previousHour) || !validTimestamp(data.lastSuccess, now) ||
      !validTimestamp(data.lastCheckedAt, now) ||
      !Number.isSafeInteger(data.consecutiveFailures) || data.consecutiveFailures < 0 ||
      coverage?.totalHours !== 24 || !Number.isInteger(coverage.passedHours) ||
      !Number.isInteger(coverage.checkedHours) || coverage.passedHours < 0 ||
      coverage.passedHours > coverage.checkedHours || coverage.checkedHours > 24) {
    return { level: 'error', message: 'Invalid monitor response.' };
  }

  const gap = data.maxSuccessGapSeconds24h;
  if (!(gap === null || (Number.isInteger(gap) && gap >= 0 && gap <= 86400)) ||
      !Number.isInteger(coverage.unknownHours) || coverage.unknownHours < 0 ||
      coverage.unknownHours + coverage.checkedHours > 24) {
    return { level: 'error', message: 'Invalid coverage data.' };
  }
  const age = (now - Date.parse(data.lastSuccess)) / 60_000;
  const timing = monitorTiming(data.lastSuccess, data.consecutiveFailures, now);
  const details = [
    `HTTP ${http} · ${data.status} · ${data.consecutiveFailures} consecutive failures`,
    `Last check ${data.lastCheckedAt ?? 'none'} · Last full pass ${data.lastSuccess ?? 'none'}`,
    `Current UTC hour ${timing.passedThisHour ? 'passed' : 'no pass yet'} · Next full pass due ${timing.nextPassDueAt ?? 'now'}`,
    `Previous hour ${data.previousHour} · Last 24 hours ${coverage.checkedHours} checked, ${coverage.passedHours} passed, ${coverage.unknownHours} unknown`,
    `Maximum observed gap in 24 hours ${gap ?? 'unknown'} seconds`
  ];
  if (!data.lastSuccess || !data.lastCheckedAt || Date.parse(data.lastSuccess) > Date.parse(data.lastCheckedAt)) {
    return { level: 'error', message: 'Missing successful full check or heartbeat.', details };
  }
  if (age >= 60) return { level: 'error', message: 'No successful full check in the last 60 minutes.', details };
  if (http !== 200 || !data.ok || data.consecutiveFailures >= 2 || !['fresh', 'warning'].includes(data.status)) {
    return { level: 'error', message: 'Production monitor reports a failure.', details };
  }
  const recovery = timing.needsRecovery;
  if (age >= 45 || data.status === 'warning' || data.consecutiveFailures) {
    return { level: 'warning', message: 'Production monitor needs attention.', details, recovery };
  }
  if (data.previousHour === 'missing' || data.previousHour === 'failed') {
    return { level: 'warning', message: 'No successful full check in the previous hour.', details, recovery };
  }
  if ((gap !== null && gap >= 3600) || coverage.passedHours + coverage.unknownHours < 24) {
    details.push('An earlier monitoring gap was observed in the last 24 hours.');
  }
  return { level: 'ok', message: recovery ? 'Run an early full check to protect hourly coverage.'
    : 'Production monitor heartbeat is current.', details, recovery };
}

async function readMonitor(fetchImpl, clock) {
  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000)
    });
    if (![200, 503].includes(response.status) ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return { level: 'error', message: 'Unexpected HTTP response from the production monitor.' };
    }
    return assess(await response.json(), response.status, clock());
  } catch {
    return { level: 'error', message: 'Could not fetch or parse the production monitor heartbeat.' };
  }
}

async function writeSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) await appendFile(file, markdown);
}

async function writeRecoveryFlag(recover) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) await appendFile(file, `recover=${recover ? 'true' : 'false'}\n`);
}

export async function checkMonitor({ fetchImpl = fetch, clock = Date.now, report = console.log,
  summary = writeSummary, output = writeRecoveryFlag } = {}) {
  const { level, message, details = [], recovery } = await readMonitor(fetchImpl, clock);
  const recover = level === 'error' || recovery === true;
  await output(recover);
  report(level === 'ok' ? message : `::${level}::${message}`);
  details.push(`Independent full check requested: ${recover ? 'yes' : 'no'}`);
  await summary([`### Production monitor · ${level}`, '', message, '', ...details.map(line => '- ' + line), ''].join('\n'));
  return level === 'error' ? 1 : 0;
}

if (import.meta.main) process.exitCode = await checkMonitor();
