import { expect, it, vi } from 'vitest';
import { accuracyOf, collectDaily, loadPrevious, reportUnavailable, score } from '../scripts/eta-daily.mjs';
import { DAY_MS, calibratedConfidence, etaCoverage, newPackageEta } from '../src/shared/newPackageEta.ts';

const start = Date.parse('2026-12-01T03:00:00Z');
const stamp = i => new Date(start + DAY_MS * i).toISOString();
const options = (i, previous, overrides = {}) => ({
  previous, clock: () => start + i * DAY_MS,
  getQueue: async () => Array.from({ length: 40 - i }, (_, n) => ({ pr: n + 1 + i, createdAt: stamp(-5) })),
  getSample: async () => ({ at: stamp(i), durationsSeconds: Array.from({ length: 41 }, (_, n) => (20 + n) * 86400) }),
  getOutcomes: async ids => ids.map(pr => ({ pr, state: 'open', mergedAt: null })),
  ...overrides
});

async function week() {
  let state;
  for (let i = 0; i < 7; i++) {
    const output = await collectDaily(options(i, state));
    expect(output.state.records).toHaveLength(40);
    if (i < 6) expect(output.state.records.some(r => r.pair)).toBe(false);
    state = output.state;
  }
  return state;
}

it('counts observed UTC dates once and lists only completed missing days in the last 30 days', () => {
  const coverage = (days, at) => etaCoverage(days.map(i => ({ at: stamp(i), prs: [123] })), Date.parse(stamp(at)));
  expect(coverage([], 5)).toEqual({ sampleDays: 0, missingUtcDates: [] });
  expect(coverage([0, 2], 2.8)).toEqual({ sampleDays: 2, missingUtcDates: ['2026-12-02'] });
  expect(coverage([0, 2], 3)).toEqual({ sampleDays: 2, missingUtcDates: ['2026-12-02'] });
  expect(coverage([0, 2], 4)).toEqual({ sampleDays: 2, missingUtcDates: ['2026-12-02', '2026-12-04'] });
  expect(coverage([0, 90], 90).missingUtcDates).toHaveLength(29);
});

it('freezes the first interval and first same-time rank comparison separately across reruns', async () => {
  const previous = await week();
  const pairs = previous.records.filter(r => r.pair);
  expect(pairs).toHaveLength(34);
  expect(pairs[0]).toEqual({ pr: 7, at: stamp(0), low: 25, center: 35, high: 45,
    pair: { at: stamp(6), historical: 29, blended: 15 }, state: 'open', mergedAt: null });
  const getQueue = vi.fn();
  const again = await collectDaily(options(6, previous, { getQueue }));
  expect(getQueue).not.toHaveBeenCalled();
  expect(again.state).toEqual(previous);
  const next = await collectDaily(options(7, previous));
  expect(next.state.records).toEqual(previous.records);
  expect(next.history).not.toHaveProperty('records');
  expect(next.history.days.at(-1)).toEqual({ at: stamp(7), prs: expect.any(Array) });
  expect(JSON.stringify(next.history)).not.toMatch(/createdAt|author|title|token/);
});

it('replays the same prediction as the live page, even when an earlier point estimate would have expired', async () => {
  const getSample = vi.fn(async ({ untilMs }) => ({
    at: new Date(untilMs).toISOString(), durationsSeconds: [1, 2, 3, 4, 5, 5, 6, 9, 10, 11, 12].map(d => d * 86400)
  }));
  const { history, state } = await collectDaily(options(0, undefined, { getSample }));
  expect(getSample).toHaveBeenCalledWith(expect.objectContaining({ untilMs: start }));
  const eta = newPackageEta({ lane: 'newpkg', stage: 'moderator', prNumber: 1, rankSource: 'exact',
    queueRank: 1, laneTotal: 40, createdAt: stamp(-5), checkedAt: stamp(0) }, null, history, start);
  expect(eta).toMatchObject({ samples: 5, totalSamples: 11, remainingDays: 5 });
  expect(state.records[0]).toMatchObject({ at: stamp(0), low: eta.optimisticDays, center: eta.remainingDays,
    high: eta.conservativeDays });
});

it('resolves disappearances and scores intervals before later rank comparisons reach maturity', async () => {
  const prior = await week();
  const getOutcomes = vi.fn(async ids => ids.map(pr => ({
    pr, state: pr === 7 ? 'merged' : pr === 8 ? 'closed' : 'open',
    mergedAt: pr === 7 ? stamp(9) : null
  })));
  const early = await collectDaily(options(9, prior, { getOutcomes }));
  expect(getOutcomes.mock.calls[0][0]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(early.history.accuracy).toEqual({ merged: 0, open: 0, closed: 0, hits: 0, medianErrorDays: null });
  const intermediate = await collectDaily(options(14, early.state, { getOutcomes }));
  expect(getOutcomes.mock.calls[1][0]).not.toContain(7);
  expect(getOutcomes.mock.calls[1][0]).not.toContain(8);
  expect(intermediate.history.accuracy).toEqual({ merged: 1, open: 38, closed: 1, hits: 0, medianErrorDays: 26 });
  expect(intermediate.history.calibration.merged).toBe(0);
  const later = await collectDaily(options(20, intermediate.state, { getOutcomes }));
  expect(later.history.calibration).toEqual({
    merged: 1, closed: 1, open: 32, historicalErrorDays: 26, blendedErrorDays: 12
  });
  expect(calibratedConfidence(later.history.calibration)).toBe('low');
  expect(later.state.records[6].center).toBe(prior.records[6].center);
  expect(prior.records[6].state).toBe('open');
});

it('counts exact edges, zero errors and misses, and excludes immature and expired predictions', () => {
  const merged = (wait, i = 0) => ({ state: 'merged', at: stamp(i), mergedAt: stamp(i + wait),
    low: 5, center: 7, high: 9 });
  const now = start + DAY_MS * 14;
  expect(accuracyOf([merged(5), merged(9), merged(10), merged(7), merged(7, 1), merged(7, -77)], now))
    .toEqual({ merged: 4, open: 0, closed: 0, hits: 3, medianErrorDays: 2 });
  expect(accuracyOf([merged(7)], now)).toMatchObject({ hits: 1, medianErrorDays: 0 });
});

it('requires a mature cohort and enables or disables rank by measured accuracy', () => {
  const rows = Array.from({ length: 100 }, (_, pr) => ({
    pr: pr + 1, state: 'merged', at: stamp(0), mergedAt: stamp(12), historical: 18, blended: 14
  }));
  expect(calibratedConfidence(score(rows, start + 13 * DAY_MS))).toBe('low');
  expect(calibratedConfidence(score(rows, start + 14 * DAY_MS))).toBe('high');
  expect(calibratedConfidence(score(rows.map(r => ({ ...r, blended: 20 })), start + 14 * DAY_MS))).toBe('low');
});

it('migrates legacy rosters on the same UTC day without carrying over unconditional scores', async () => {
  const days = Array.from({ length: 30 }, (_, i) => ({ at: stamp(i), prs: [11] }));
  const previous = { schema: 1, days, records: [
    { pr: 11, state: 'merged', at: stamp(0), mergedAt: stamp(5), historical: 30, blended: 10 }
  ] };
  const migrated = await collectDaily(options(29, previous));
  expect(migrated.state.schema).toBe(2);
  expect(migrated.history.days).toHaveLength(30);
  expect(migrated.history.days[0]).toEqual(days[0]);
  expect(migrated.history.days.at(-1).prs).toHaveLength(11);
  expect(migrated.history.merges.at).toBe(stamp(29));
  expect(migrated.history.calibration.merged).toBe(0);
  expect(migrated.history.accuracy.merged).toBe(0);
  const result = await collectDaily(options(30, migrated.state));
  expect(result.history.days).toHaveLength(30);
  expect(result.history.days[0].at).toBe(stamp(1));
  expect(() => loadPrevious({ ...previous, days: [...days, days[0]] }, start + 31 * DAY_MS)).toThrow();
});

it('retains ranks on a valid empty sample and rejects damaged state, mismatched windows and partial outcomes', async () => {
  const previous = await week();
  const empty = await collectDaily(options(0, undefined, {
    getSample: async () => ({ at: stamp(0), durationsSeconds: [] })
  }));
  expect(empty.history.days[0].prs).toHaveLength(40);
  expect(empty.state.records).toEqual([]);
  for (const sample of [null, { at: stamp(-1), durationsSeconds: [100] }, { at: stamp(0), durationsSeconds: [2, 1] }]) {
    await expect(collectDaily(options(0, undefined, { getSample: async () => sample }))).rejects.toThrow();
  }
  for (const change of [{ low: -1 }, { center: 46 }, { pair: { at: stamp(7), historical: 10, blended: 5 } },
    { state: 'merged', mergedAt: stamp(7) }, { state: 'closed', mergedAt: stamp(1) }]) {
    expect(() => loadPrevious({ ...previous, records: [{ ...previous.records[6], ...change }] },
      start + 7 * DAY_MS)).toThrow();
  }
  await expect(collectDaily(options(7, previous, { getOutcomes: async () => [] }))).rejects.toThrow('Missing PR');
  await expect(collectDaily(options(0, undefined, { getQueue: async () => [] }))).rejects.toThrow();
});

it('excludes forecasts taken after a merge during the queue scan, preserving earlier valid forecasts', async () => {
  const previous = await week();
  const res = await collectDaily(options(7, previous, {
    getOutcomes: async ids => ids.map(pr => ({ pr, state: 'merged', mergedAt: pr === 1 ? stamp(0) : stamp(5.99) }))
  }));
  expect(res.state.records.some(r => r.pr === 1)).toBe(false);
  const kept = res.state.records.find(r => r.pr === 7);
  expect(kept).toMatchObject({ at: stamp(0), state: 'merged' });
  expect(kept).not.toHaveProperty('pair');
  expect(loadPrevious(res.state, start + DAY_MS * 8)).toEqual(res.state);
});

it('does not age forecasts into the scored cohort on a same-day rerun without new observations', async () => {
  const first = await collectDaily(options(0, undefined));
  const next = await collectDaily(options(13.95, first.state, {
    getQueue: async () => [{ pr: 40, createdAt: stamp(-5) }]
  }));
  const again = await collectDaily(options(14.1, next.state));
  expect(again.history.accuracy.open).toBe(0);
  expect(again).toEqual(next);
});

it('does not reset a long-running open PR on day 91', async () => {
  const run = (i, previous) => collectDaily(options(i, previous, {
    getQueue: async () => [{ pr: 100, createdAt: stamp(-1) }],
    getSample: async () => ({ at: stamp(i), durationsSeconds: [95, 96, 97, 98, 99].map(n => n * 86400) })
  }));
  const initial = await run(0);
  const last = await run(90, initial.state);
  expect(last.history.accuracy.open).toBe(1);
  const expired = await run(91, last.state);
  expect(expired.history.accuracy.open).toBe(0);
  expect(expired.state.records).toEqual(initial.state.records);
});

it('quarantines unreadable outcomes, preserves history and recovers both reappearing and merged PRs', async () => {
  const prior = await week();
  const getOutcomes = vi.fn(async ids => ids.map(pr => ({
    pr, state: pr === 7 || pr === 8 ? 'unavailable' : 'open', mergedAt: null
  })));
  const delayed = await collectDaily(options(20, prior, { getOutcomes }));
  expect(delayed.history.days.map(d => d.at)).toEqual([...prior.days.map(d => d.at), stamp(20)]);
  expect(delayed.history.accuracy).toMatchObject({ open: 38, closed: 0, merged: 0 });
  expect(delayed.history.calibration).toMatchObject({ open: 32, closed: 0, merged: 0 });
  expect(delayed.state.records[6]).toEqual({ ...prior.records[6], state: 'unavailable' });
  expect(await collectDaily(options(20, delayed.state))).toEqual(delayed);
  const recover = vi.fn(async ids => ids.map(pr => pr === 7
    ? { pr, state: 'merged', mergedAt: stamp(19) } : { pr, state: 'open', mergedAt: null }));
  const result = await collectDaily(options(21, delayed.state, {
    getQueue: async () => [{ pr: 8, createdAt: stamp(-5) }], getOutcomes: recover
  }));
  expect(recover.mock.calls[0][0]).toContain(7);
  expect(recover.mock.calls[0][0]).not.toContain(8);
  expect(result.state.records[7]).toEqual(prior.records[7]);
  expect(result.state.records[6]).toEqual({ ...prior.records[6], state: 'merged', mergedAt: stamp(19) });
  expect(result.history.accuracy).toMatchObject({ open: 39, merged: 1, closed: 0 });
  expect(result.history.calibration).toMatchObject({ open: 33, merged: 1, closed: 0 });
});

it('alerts on new unreadable PRs by number, retries known ones and reports repeats without annotations', async () => {
  const logger = { warn: vi.fn(), log: vi.fn() };
  const run = async (day, previous, missing) => {
    const getOutcomes = vi.fn(async ids => ids.map(pr => ({
      pr, state: pr === missing ? 'unavailable' : 'open', mergedAt: null
    })));
    const { state } = await collectDaily(options(day, previous, { getOutcomes }));
    reportUnavailable(previous, state, logger);
    return { state, getOutcomes };
  };
  const initial = await run(0);
  const first = await run(1, initial.state, 1);
  expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/^::warning::.*NOT_FOUND.*#1$/));
  const reused = await run(1, first.state, 1);
  expect(reused.getOutcomes).not.toHaveBeenCalled();
  const repeated = await run(2, reused.state, 1);
  expect(repeated.getOutcomes.mock.calls[0][0]).toContain(1);
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(logger.log).toHaveBeenCalledTimes(2);
  expect(logger.log).toHaveBeenLastCalledWith(expect.stringMatching(/^1 PR outcomes unavailable.*#1$/));

  const replaced = await run(3, repeated.state, 2);
  expect(logger.warn).toHaveBeenLastCalledWith(expect.stringMatching(/^::warning::.*#2$/));
  const cleared = await run(4, replaced.state);
  expect(logger.log).toHaveBeenLastCalledWith(expect.stringMatching(/^0 PR outcomes unavailable/));
  await run(5, cleared.state, 2);
  expect(logger.warn).toHaveBeenCalledTimes(3);
});

it('limits the annotation to ten new PR numbers even when old exclusions come first', () => {
  const logger = { warn: vi.fn(), log: vi.fn() };
  const records = Array.from({ length: 13 }, (_, i) => ({ pr: i + 1, state: 'unavailable' }));
  reportUnavailable({ schema: 2, records: records.slice(0, 2) }, { records }, logger);
  const message = logger.warn.mock.calls[0][0];
  expect(message).toContain('13 PR outcomes unavailable');
  expect(message).toContain('Newly unavailable (11)');
  expect(message.match(/#\d+/g)).toEqual(records.slice(2, 12).map(r => '#' + r.pr));
});
