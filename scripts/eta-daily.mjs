import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { candidates, DAY_MS, MIN_MERGE_SAMPLES, parseEtaArchive, rankPace } from '../src/shared/newPackageEta.ts';
import { fetchOutcomes, fetchQueue } from './eta-github.mjs';

const day = iso => iso.slice(0, 10);
const utcDay = ms => Math.floor(ms / DAY_MS);
const median = values => {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return (values[mid] + values[values.length - 1 - mid]) / 2;
};

// Never score a different prediction after seeing an outcome. Include outstanding
// cases in the denominator so a few quick merges cannot enable the new model.
export function score(records, now) {
  const mature = records.filter(r => now - Date.parse(r.at) >= 14 * DAY_MS);
  const merged = mature.filter(r => r.state === 'merged');
  const error = key => median(merged.map(r =>
    Math.abs((Date.parse(r.mergedAt) - Date.parse(r.at)) / DAY_MS - r[key])));
  return {
    merged: merged.length, open: mature.filter(r => r.state === 'open').length,
    closed: mature.filter(r => r.state === 'closed').length,
    historicalErrorDays: error('historical'), blendedErrorDays: error('blended')
  };
}

export function loadPrevious(raw, now) {
  if (!raw) return { schema: 1, days: [], records: [] };
  const latest = Date.parse(raw.days?.at(-1)?.at);
  // An interrupted schedule may be older than the online freshness limit.
  if (raw.schema !== 1 || !Number.isFinite(latest) || latest > now ||
      !parseEtaArchive({ ...raw, calibration: null }, latest) || !Array.isArray(raw.records) ||
      raw.records.some(r => !Number.isSafeInteger(r.pr) || r.pr < 1 || !Number.isFinite(Date.parse(r.at)) ||
        Date.parse(r.at) > latest || ![r.historical, r.blended].every(v => Number.isFinite(v) && v > 0) ||
        !['merged', 'open', 'closed'].includes(r.state) || (r.state === 'merged'
          ? !(Date.parse(r.mergedAt) >= Date.parse(r.at) && Date.parse(r.mergedAt) <= now)
          : r.mergedAt !== null)) || new Set(raw.records.map(r => r.pr)).size !== raw.records.length) {
    throw new Error('Invalid previous ETA observations');
  }
  return raw;
}

export async function collectDaily({
  previous, token, getQueue = fetchQueue, getOutcomes = fetchOutcomes, getSample = sampleOverview, clock = Date.now
}) {
  const start = clock();
  const prior = loadPrevious(previous, start);
  if (prior.days.length && day(prior.days.at(-1).at) === day(new Date(start).toISOString())) {
    return buildOutput(prior, start);
  }
  const queue = await getQueue({ token });
  const sample = await getSample();
  const now = clock();
  const at = new Date(now).toISOString();
  const prs = queue.map(row => row.pr);
  const present = new Set(prs);
  const days = prior.days.filter(d => utcDay(now) - utcDay(Date.parse(d.at)) < 30);
  days.push({ at, prs });
  const active = prior.records.filter(r => now - Date.parse(r.at) <= 90 * DAY_MS);
  const pending = active.filter(r => r.state === 'open' && !present.has(r.pr)).map(r => r.pr);
  const outcomes = new Map((await getOutcomes(pending, { token })).map(o => [o.pr, o]));
  if (pending.some(pr => !outcomes.has(pr))) throw new Error('Missing PR outcome');
  // Discard PRs merged during the scan before the first forecast was recorded.
  const records = active.map(r => {
    const updated = outcomes.get(r.pr);
    return updated ? { ...r, state: updated.state, mergedAt: updated.mergedAt } : r;
  }).filter(r => r.state !== 'merged' || Date.parse(r.mergedAt) > Date.parse(r.at));
  // A fresh roster remains useful when the separate merge sample is unavailable.
  const velocity = sample?.velocity;
  const age = now - Date.parse(sample?.syncedAt);
  if (sample?.status === 'fresh' && age >= -60_000 && age < 5 * 60_000 &&
      Number.isSafeInteger(velocity?.newPkgSamples) && velocity.newPkgSamples >= MIN_MERGE_SAMPLES &&
      Number.isFinite(velocity.p50NewPkgMinutes) && velocity.p50NewPkgMinutes > 0) {
    const measured = new Set(records.map(r => r.pr));
    const byPr = new Map();
    for (const d of days) {
      d.prs.forEach((pr, i) => {
        if (!present.has(pr) || measured.has(pr)) return;
        if (!byPr.has(pr)) byPr.set(pr, []);
        byPr.get(pr).push({ at: d.at, rank: i + 1 });
      });
    }
    queue.forEach(({ pr, createdAt }, i) => {
      if (measured.has(pr)) return;
      const elapsed = (now - Date.parse(createdAt)) / DAY_MS;
      if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Invalid PR creation time');
      const pair = candidates(velocity.p50NewPkgMinutes / 1440 - elapsed, i + 1, rankPace(byPr.get(pr), now));
      if (pair) records.push({ pr, at, ...pair, state: 'open', mergedAt: null });
    });
  }
  return buildOutput({ schema: 1, days, records }, now);
}

function buildOutput(state, now) {
  const history = { schema: 1, days: state.days, calibration: score(state.records, now) };
  if (!parseEtaArchive(history, now)) throw new Error('Invalid daily rank archive');
  return { history, state };
}

async function sampleOverview() {
  for (let i = 0; i < 2; i++) {
    if (i) await sleep(15_000);
    try {
      const res = await fetch('https://winget.zktww.cn/api/v2/overview?refresh=1', {
        redirect: 'error', signal: AbortSignal.timeout(15_000)
      });
      const data = res.ok ? await res.json() : null;
      if (data?.status === 'fresh') return data;
    } catch { /* No guessed durations when the service is unavailable. */ }
  }
  console.warn('No fresh merge sample. Saving exact positions only.');
  return null;
}

if (import.meta.main) {
  const dir = path.resolve('tmp/eta-daily');
  const file = path.join(dir, 'state.json');
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const { state, history } = await collectDaily({ previous, token: process.env.GITHUB_TOKEN });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'history.json'), JSON.stringify(history));
  fs.writeFileSync(file + '.tmp', JSON.stringify(state));
  fs.renameSync(file + '.tmp', file);
  console.log({ days: history.days.length, queue: history.days.at(-1).prs.length,
    observations: state.records.length, calibration: history.calibration });
}
