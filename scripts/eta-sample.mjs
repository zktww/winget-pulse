import fs from 'node:fs';
import { getOverviewData, getPrDiagnosis } from '../src/server/store.ts';
import { computeEtaRange } from '../src/server/classifier.ts';

// Manual, local-only observations. Never use the hidden model output in the public API.
const numbers = [...new Set(process.argv.slice(2).map(Number))];
if (!numbers.length || numbers.some(n => !Number.isSafeInteger(n) || n < 1)) {
  throw new Error('Usage: pnpm eta:sample <PR number> [additional PR numbers]');
}
const file = 'tmp/eta-observations.jsonl';
fs.mkdirSync('tmp', {recursive: true});
const rows = fs.existsSync(file)
  ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  : [];
const overview = await getOverviewData();
if (overview.status === 'stale') throw new Error('Skipped stale snapshot');
const v = overview.velocity;
let changed = false;
for (const number of numbers) {
  const result = await getPrDiagnosis(number);
  if (!result || result.pr.stale) continue;
  const pr = result.pr;
  const outcome = pr.mergedAt ? 'merged' : pr.publication === 'closed' ? 'closed'
    : pr.stage === 'blocked' ? 'blocked' : 'open';
  const prior = rows.filter(row => row.pr === number);
  for (const row of prior) {
    if (row.outcome === 'closed' || row.outcome === 'merged') continue;
    if (pr.mergedAt && Date.parse(pr.mergedAt) < Date.parse(row.at)) continue;
    if (row.outcome !== outcome) {
      row.outcome = outcome;
      if (pr.mergedAt) row.mergedAt = pr.mergedAt;
      changed = true;
    }
  }
  const at = new Date().toISOString();
  if (prior.some(row => row.at.slice(0,10) === at.slice(0,10)) ||
      outcome !== 'open' || pr.stage !== 'moderator' || !pr.queueRank ||
      !['update','newpkg'].includes(pr.lane)) continue;
  const historical = pr.lane === 'newpkg' ? v.p50NewPkgMinutes : v.p50UpdateMinutes;
  if (historical == null) continue;
  const forecast = computeEtaRange({
    stage: pr.stage, lane: pr.lane, rank: pr.queueRank, updateHourlyRate: v.updateHourlyRate,
    newPkg7dDailyRate: v.newPkg7dDailyRate, newPkg30dDailyRate: v.newPkg30dDailyRate
  });
  const elapsed = (Date.parse(at) - Date.parse(pr.createdAt)) / 60000;
  if (!Number.isFinite(elapsed) || elapsed < 0) continue;
  rows.push({pr:number, lane:pr.lane, at, rank:pr.queueRank, rankSource:pr.rankSource,
    min:forecast.etaMinMinutes, max:forecast.etaMaxMinutes, baseline:Math.max(0,historical-elapsed),
    outcome, snapshot:overview.syncedAt});
  changed = true;
}
if (changed) {
  const temp = file + '.' + process.pid;
  fs.writeFileSync(temp, rows.map(row => JSON.stringify(row)).join('\n') + '\n', {flag:'wx'});
  fs.renameSync(temp, file);
}
console.log(`${rows.length} observations · ${changed ? 'updated' : 'no changes'}`);
