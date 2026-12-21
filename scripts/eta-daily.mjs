import fs from 'node:fs';
import path from 'node:path';
import { conditionalWindow, DAY_MS, estimateWindow, etaCoverage, parseEtaArchive, rankPace } from '../src/shared/newPackageEta.ts';
import { fetchOutcomes, fetchQueue } from './eta-github.mjs';
import { fetchMergedDurations } from './eta-merged.mjs';

const utcDay = ms => Math.floor(ms / DAY_MS);
const median = values => {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return (values[mid] + values[values.length - 1 - mid]) / 2;
};

const actualDays = r => (Date.parse(r.mergedAt) - Date.parse(r.at)) / DAY_MS;

// Open and closed PRs count toward completion, but never get invented wait times.
function cohort(records, now) {
  const mature = records.filter(r => {
    const age = now - Date.parse(r.at);
    return r.state !== 'unavailable' && age >= 14 * DAY_MS && age <= 90 * DAY_MS;
  });
  const merged = mature.filter(r => r.state === 'merged');
  return { merged, counts: {
    merged: merged.length, open: mature.filter(r => r.state === 'open').length,
    closed: mature.filter(r => r.state === 'closed').length
  } };
}

export function score(records, now) {
  const { merged, counts } = cohort(records, now);
  const error = key => median(merged.map(r => Math.abs(actualDays(r) - r[key])));
  return { ...counts, historicalErrorDays: error('historical'), blendedErrorDays: error('blended') };
}

function calibrationOf(records, now) {
  return score(records.flatMap(r => r.pair ? [{ ...r.pair, state: r.state, mergedAt: r.mergedAt }] : []), now);
}

export function accuracyOf(records, now) {
  const { merged, counts } = cohort(records, now);
  const hits = merged.filter(r => actualDays(r) >= r.low && actualDays(r) <= r.high).length;
  return { ...counts, hits, medianErrorDays: median(merged.map(r => Math.abs(actualDays(r) - r.center))) };
}

function validRecord(r, last) {
  const at = Date.parse(r?.at);
  if (!Number.isSafeInteger(r?.pr) || r.pr < 1 || !(at > 0 && at <= last) ||
      ![r.low, r.center, r.high].every(Number.isFinite) ||
      !(r.low >= 0 && r.low <= r.center && r.center > 0 && r.center <= r.high)) return false;
  const pairAt = r.pair ? Date.parse(r.pair.at) : at;
  if (r.pair !== undefined && (!r.pair || !(pairAt >= at && pairAt <= last) ||
      ![r.pair.historical, r.pair.blended].every(n => Number.isFinite(n) && n > 0))) return false;
  return r.state === 'merged' ? Date.parse(r.mergedAt) > pairAt && Date.parse(r.mergedAt) <= last
    : ['open', 'closed', 'unavailable'].includes(r.state) && r.mergedAt === null;
}

export function loadPrevious(raw, now) {
  if (!raw) return { schema: 2, days: [], records: [] };
  const latest = Date.parse(raw.days?.at(-1)?.at);
  // A schedule interruption may outlast the online cache. Validate as of capture.
  if (!Number.isFinite(latest) || latest > now || !Array.isArray(raw.records) ||
      !parseEtaArchive({ schema: 1, days: raw.days, merges: raw.merges, calibration: null }, latest)) {
    throw new Error('Invalid previous ETA observations');
  }
  // Keep the historical ranks. The former unconditional point predictions are
  // not comparable to conditional intervals, even for the same PR.
  if (raw.schema === 1) return { schema: 2, days: raw.days, records: [] };
  if (raw.schema !== 2 || !raw.merges || raw.records.some(r => !validRecord(r, latest)) ||
      new Set(raw.records.map(r => r.pr)).size !== raw.records.length) {
    throw new Error('Invalid previous ETA observations');
  }
  return raw;
}

async function resolveRecords(previous, present, getOutcomes, token, start) {
  // Keep a still-open PR's original observation even after it ages out of
  // scoring. Otherwise day 91 would silently replace it with an easier forecast.
  const active = previous.filter(r => r.state === 'open' || present.has(r.pr) ||
    start - Date.parse(r.pair?.at ?? r.at) <= 90 * DAY_MS);
  // Keep the frozen prediction and recheck an inaccessible PR on subsequent
  // days within its scoring window. Never infer that it merged or closed.
  const pending = active.filter(r => (r.state === 'open' || r.state === 'unavailable') &&
    !present.has(r.pr)).map(r => r.pr);
  const outcomes = new Map((await getOutcomes(pending, { token })).map(o => [o.pr, o]));
  if (pending.some(pr => !outcomes.has(pr))) throw new Error('Missing PR outcome');
  const records = new Map();
  for (const entry of active) {
    const r = { ...entry };
    const outcome = outcomes.get(r.pr);
    if (outcome) {
      r.state = outcome.state;
      r.mergedAt = outcome.mergedAt;
    } else if (present.has(r.pr) && (r.state === 'closed' || r.state === 'unavailable')) {
      r.state = 'open';
    }
    // A merge during the queue scan can precede either observation. Discard
    // only the affected prediction, never the earlier valid interval.
    if (r.state === 'merged') {
      if (Date.parse(r.mergedAt) <= Date.parse(r.at)) continue;
      if (r.pair && Date.parse(r.mergedAt) <= Date.parse(r.pair.at)) delete r.pair;
    }
    records.set(r.pr, r);
  }
  return records;
}

export async function collectDaily({
  previous, token, getQueue = fetchQueue, getOutcomes = fetchOutcomes, getSample = fetchMergedDurations, clock = Date.now
}) {
  const start = clock();
  const prior = loadPrevious(previous, start);
  if (prior.merges && utcDay(Date.parse(prior.merges.at)) === utcDay(start)) {
    return buildOutput(prior, Date.parse(prior.merges.at));
  }
  const queue = await getQueue({ token });
  const prs = queue.map(row => row.pr);
  const records = await resolveRecords(prior.records, new Set(prs), getOutcomes, token, start);
  const now = clock();
  const at = new Date(now).toISOString();
  const days = prior.days.filter(d => {
    const age = utcDay(now) - utcDay(Date.parse(d.at));
    return age > 0 && age < 30;
  });
  days.push({ at, prs });
  // Never publish a prefix of a paginated search as a complete 30-day sample.
  const merges = await getSample({ token, untilMs: now });
  if (!merges || !parseEtaArchive({ schema: 1, days, merges, calibration: null }, now)) {
    throw new Error('Invalid daily observations or merge sample');
  }
  const calibration = calibrationOf([...records.values()], now);
  const byPr = new Map();
  for (const d of days) {
    if (Date.parse(d.at) <= now - 14 * DAY_MS) continue;
    d.prs.forEach((pr, i) => {
      if (records.get(pr)?.pair) return;
      if (!byPr.has(pr)) byPr.set(pr, []);
      byPr.get(pr).push({ at: d.at, rank: i + 1 });
    });
  }
  queue.forEach(({ pr, createdAt }, i) => {
    const saved = records.get(pr);
    if (saved?.pair) return;
    const created = Date.parse(createdAt);
    const elapsed = now - created;
    if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Invalid PR creation time');
    const { window } = conditionalWindow(merges.durationsSeconds, elapsed);
    if (!window) return;
    const pace = rankPace(byPr.get(pr).filter(p => Date.parse(p.at) >= created), now);
    const { low, center, high, pair } = estimateWindow(window, i + 1, pace, calibration);
    // Freeze the first displayed interval immediately. A separate, later pair
    // compares the two candidates at exactly the same age and queue position.
    const entry = saved ?? { pr, at, low, center, high, state: 'open', mergedAt: null };
    if (pair) entry.pair = { at, ...pair };
    records.set(pr, entry);
  });
  const state = { schema: 2, days, merges, records: [...records.values()] };
  if (state.records.some(r => !validRecord(r, now))) throw new Error('Invalid forecast or PR outcome');
  return buildOutput(state, now);
}

function buildOutput(state, now) {
  const history = { schema: 1, days: state.days, merges: state.merges,
    calibration: calibrationOf(state.records, now), accuracy: accuracyOf(state.records, now) };
  if (!parseEtaArchive(history, now)) throw new Error('Invalid daily rank archive');
  return { history, state };
}

// Compare PR numbers with the last successful archive. A different PR can
// disappear even when the number of unreadable outcomes stays the same.
export function reportUnavailable(previous, state, logger = console) {
  const unreadable = records => records.filter(r => r.state === 'unavailable').map(r => r.pr);
  const known = new Set(previous?.schema === 2 ? unreadable(previous.records) : []);
  const current = unreadable(state.records);
  if (!current.length && !known.size) return;
  const added = current.filter(pr => !known.has(pr));
  const ids = numbers => numbers.slice(0, 10).map(pr => '#' + pr).join(', ');
  const summary = `${current.length} PR outcomes unavailable (NOT_FOUND), excluded from scoring`;
  if (added.length) logger.warn(`::warning::${summary}. Newly unavailable (${added.length}): ${ids(added)}`);
  else logger.log(current.length ? `${summary}. Previously reported: ${ids(current)}` : summary);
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
  reportUnavailable(previous, state);
  const collection = previous?.merges?.at === history.merges.at ? 'reused' : 'sampled';
  console.log({ collection, sampledAt: history.merges.at, ...etaCoverage(history.days), queue: history.days.at(-1).prs.length,
    merges: history.merges.durationsSeconds.length, observations: state.records.length,
    accuracy: history.accuracy, calibration: history.calibration });
}
