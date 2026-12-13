// Run against a local JSONL file of immutable daily predictions plus subsequent outcomes.
// Only measurements known at prediction time may be used for the baseline.
import fs from 'node:fs';
const file = process.argv[2];
if (!file) throw new Error('Usage: pnpm eta:report <observations.jsonl>');
const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
const median = values => {
  values.sort((a,b) => a-b);
  const i = Math.floor(values.length / 2);
  if (!values.length) return null;
  return values.length % 2 ? values[i] : (values[i-1] + values[i]) / 2;
};
const seen = new Set();
for (const row of rows) {
  const { pr, lane, at, min, max, baseline, outcome, mergedAt } = row;
  if (!Number.isInteger(pr) || !['newpkg','update'].includes(lane) ||
      !['open','blocked','closed','merged'].includes(outcome) ||
      ![min,max,baseline].every(n => Number.isFinite(n) && n >= 0) || min > max ||
      !Number.isFinite(Date.parse(at)) ||
      (outcome === 'merged' && !(Date.parse(mergedAt) >= Date.parse(at)))) {
    throw new Error(`Invalid observation for ${pr}`);
  }
  const key = pr + '/' + new Date(at).toISOString().slice(0,10);
  if (seen.has(key)) throw new Error(`Duplicate daily prediction ${key}`);
  seen.add(key);
}
for (const lane of ['update', 'newpkg']) {
  const cohort = rows.filter(row => row.lane === lane);
  const completed = cohort.filter(row => row.outcome === 'merged');
  const actual = row => (Date.parse(row.mergedAt) - Date.parse(row.at)) / 60000;
  const hits = completed.filter(row => row.min <= actual(row) && actual(row) <= row.max);
  console.log(JSON.stringify({
    lane, predictions: cohort.length, uniquePrs: new Set(cohort.map(r => r.pr)).size,
    outcomes: Object.fromEntries(['open','blocked','closed','merged'].map(k => [k,cohort.filter(r => r.outcome === k).length])),
    coverage: completed.length ? hits.length / completed.length : null,
    medianWidthMinutes: median(completed.map(r => r.max-r.min)),
    medianAbsoluteErrorMinutes: median(completed.map(r => Math.abs(actual(r) - (r.min+r.max)/2))),
    baselineMedianAbsoluteErrorMinutes: median(completed.map(r => Math.abs(actual(r) - r.baseline)))
  }));
}
