import { expect, it, vi } from 'vitest';
import { collectDaily, loadPrevious, score } from '../scripts/eta-daily.mjs';
import { DAY_MS, calibratedConfidence } from '../src/shared/newPackageEta.ts';

const start = Date.parse('2026-12-01T03:00:00Z');
const stamp = i => new Date(start + DAY_MS * i).toISOString();
const options = (i, previous, overrides = {}) => ({
  previous, clock: () => start + i * DAY_MS,
  getQueue: async () => Array.from({ length: 40 - i }, (_, n) => ({ pr: n + 1 + i, createdAt: stamp(-5) })),
  getSample: async () => ({ status: 'fresh', syncedAt: stamp(i),
    velocity: { p50NewPkgMinutes: 40 * 1440, newPkgSamples: 15 } }),
  getOutcomes: async ids => ids.map(pr => ({ pr, state: 'open', mergedAt: null })),
  ...overrides
});

async function week() {
  let state;
  for (let i = 0; i < 7; i++) {
    const output = await collectDaily(options(i, state));
    if (i < 6) expect(output.state.records).toHaveLength(0);
    state = output.state;
  }
  return state;
}

it('starts with the seventh real day and preserves first forecasts across reruns', async () => {
  const previous = await week();
  expect(previous.records).toHaveLength(34);
  const first = previous.records[0];
  expect(first).toMatchObject({ pr: 7, historical: 29, blended: 15, state: 'open' });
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

it('checks each disappearance, keeps blocked PRs open and only scores known merges', async () => {
  const prior = await week();
  const getOutcomes = vi.fn(async ids => ids.map(pr => ({
    pr, state: pr === 7 ? 'merged' : pr === 8 ? 'closed' : 'open',
    mergedAt: pr === 7 ? stamp(9) : null
  })));
  const early = await collectDaily(options(9, prior, { getOutcomes }));
  expect(getOutcomes.mock.calls[0][0]).toEqual([7, 8, 9]);
  expect(early.history.calibration.merged).toBe(0);
  const later = await collectDaily(options(20, early.state, { getOutcomes }));
  expect(getOutcomes.mock.calls[1][0][0]).toBe(9);
  expect(later.history.calibration).toEqual({
    merged: 1, closed: 1, open: 32, historicalErrorDays: 26, blendedErrorDays: 12
  });
  expect(calibratedConfidence(later.history.calibration)).toBe('low');
  expect(later.state.records[0].historical).toBe(prior.records[0].historical);
  expect(prior.records[0].state).toBe('open');
});

it('requires a mature cohort and enables or disables rank by measured accuracy', () => {
  const rows = Array.from({ length: 100 }, (_, pr) => ({
    pr: pr + 1, state: 'merged', at: stamp(0), mergedAt: stamp(12), historical: 18, blended: 14
  }));
  expect(calibratedConfidence(score(rows, start + 13 * DAY_MS))).toBe('low');
  expect(calibratedConfidence(score(rows, start + 14 * DAY_MS))).toBe('high');
  expect(calibratedConfidence(score(rows.map(r => ({ ...r, blended: 20 })), start + 14 * DAY_MS))).toBe('low');
});

it('keeps only thirty UTC calendar days, disables prediction on a stale sample and rejects damaged state', async () => {
  const days = Array.from({ length: 30 }, (_, i) => ({ at: stamp(i), prs: [11] }));
  const previous = { schema: 1, days, records: [] };
  const result = await collectDaily(options(30, previous, { getSample: async () => null }));
  expect(result.history.days).toHaveLength(30);
  expect(result.history.days[0].at).toBe(stamp(1));
  expect(result.state.records).toEqual([]);
  expect(() => loadPrevious({ ...previous, days: [...days, days[0]] }, start + 31 * DAY_MS)).toThrow();
  await expect(collectDaily(options(7, await week(), { getOutcomes: async () => [] }))).rejects.toThrow('Missing PR');
  await expect(collectDaily(options(0, undefined, { getQueue: async () => [] }))).rejects.toThrow();
});

it('does not backtest a merge that already happened while the queue was being scanned', async () => {
  const previous = await week();
  const res = await collectDaily(options(7, previous, {
    getOutcomes: async () => [{ pr: 7, state: 'merged', mergedAt: stamp(5.99) }]
  }));
  expect(res.state.records.some(r => r.pr === 7)).toBe(false);
  expect(loadPrevious(res.state, start + DAY_MS * 8)).toEqual(res.state);
});
