import { describe, expect, it } from 'vitest';
import {
  calibratedConfidence, candidates, DAY_MS, newPackageEta, parseEtaArchive, rankPace,
  referenceText, type EtaArchive, type EtaCalibration
} from './newPackageEta.js';
import type { InflightPrItem } from './types.js';

const now = Date.parse('2026-12-13T15:37:11.572Z');
const ago = (days: number) => new Date(now - days * DAY_MS).toISOString();

const pr: InflightPrItem = {
  prNumber: 482214, title: 'New package', packageId: 'zktww.ChatGPTInstaller',
  packageName: null, publishedVersion: null, targetVersion: '1.3.0', author: 'zktww',
  lane: 'newpkg', stage: 'moderator', queueRank: 2200, rankSource: 'exact', laneTotal: 4793,
  estimatedWaitMinutes: null, labels: ['New-Package', 'Validation-Completed'], blockingReason: null,
  createdAt: '2026-11-17T12:01:38Z', updatedAt: '2026-11-30T08:49:02Z', mergedAt: null,
  checkedAt: '2026-12-13T15:37:09.678Z', htmlUrl: 'https://github.com/microsoft/winget-pkgs/pull/482214'
};
const fromDays = (...days: number[]) => ({ syncedAt: ago(0), newPkgSamples: days.length,
  newPkgDurationsSeconds: days.map(d => Math.round(86400 * d)), stale: false });
const sample = fromDays(...Array(23).fill(76616 / 1440));
const good: EtaCalibration = {
  merged: 100, open: 10, closed: 5, historicalErrorDays: 6, blendedErrorDays: 3
};
const roster = (days: number, rank: number) => ({
  at: ago(days), prs: [...Array.from({ length: rank - 1 }, (_, i) => i + 1), pr.prNumber]
});

describe('new package review reference', () => {
  it('deducts elapsed time for #482214 and dates the reference in Shanghai and UTC', () => {
    const eta = newPackageEta(pr, sample, null, now)!;
    expect(eta).toMatchObject({
      method: 'historical', confidence: 'low', samples: 23, sampledAt: sample.syncedAt,
      rankHistory: [{ at: pr.checkedAt, rank: 2200 }], pacePerDay: null,
      referenceAt: '2027-01-09T16:57:38.000Z'
    });
    expect(eta.medianDays).toBeCloseTo(53.206, 3);
    expect(eta.remainingDays).toBeCloseTo(27.056, 3);
    expect(referenceText(eta, 'zh')).toMatchObject({
      value: '约 27 天', confidence: '低', date: expect.stringMatching(/2027\D+0?1\D+10/)
    });
    expect(referenceText(eta, 'en')).toMatchObject({ value: 'About 27 days', date: 'Jan 9, 2027' });
  });

  it('keeps a fixed reference across midnight in Shanghai and never rounds a short wait to zero', () => {
    const short = fromDays(...Array(5).fill(10.25));
    const first = newPackageEta({ ...pr, createdAt: ago(10) }, short, null, now)!;
    const later = newPackageEta({ ...pr, createdAt: ago(10), checkedAt: ago(-0.125) },
      { ...short, syncedAt: ago(-0.125) }, null, now + DAY_MS / 8)!;
    expect(later.referenceAt).toBe(first.referenceAt);
    expect(later.remainingDays).toBeCloseTo(0.125);
    expect(referenceText(later, 'zh').value).toBe('不足 1 天');
  });

  it.each<Partial<InflightPrItem>>([
    { lane: 'update' }, { lane: 'removal' }, { stage: 'blocked' }, { stage: 'publishing' },
    { stage: 'validating' }, { blockingReason: 'Needs-Author-Feedback' }, { mergedAt: ago(1) },
    { publication: 'closed' }, { publication: 'pending' }, { publication: 'published' },
    { createdAt: 'invalid' }, { createdAt: ago(-1) }
  ])('does not estimate an ineligible PR %j', change => {
    expect(newPackageEta({ ...pr, ...change }, sample, null, now)).toBeUndefined();
  });

  it('does not extrapolate a merge date from missing, tiny or invalid samples', () => {
    for (const source of [null, ...[0, -1, 4, 5.5].map(newPkgSamples => ({ ...sample, newPkgSamples })),
      { ...sample, newPkgDurationsSeconds: undefined }, fromDays(1, 2, 3, 4), fromDays(50, 60, 70, 80, 30),
      ...[0, -1, NaN, Infinity, Number.MAX_VALUE].map(n => fromDays(n, 50, 50, 50, 50, 50))]) {
      expect(newPackageEta(pr, source, null, now)).toMatchObject({
        reason: 'sample', method: 'unavailable', remainingDays: null, referenceAt: null
      });
    }
  });

  it('keeps long reviews eligible and interpolates only among durations strictly longer than the wait', () => {
    const source = fromDays(1, 1, 3, 4, 5, 9, 10, 11, 13, 16, 19, 20, 22);
    const eta = newPackageEta({ ...pr, createdAt: ago(10) }, source, null, now)!;
    expect(eta).toMatchObject({ samples: 6, totalSamples: 13, medianDays: 17.5, sampleWindowDays: 7,
      optimisticDays: 3.75, remainingDays: 7.5, conservativeDays: 9.75,
      optimisticAt: ago(-3.75), referenceAt: ago(-7.5), conservativeAt: ago(-9.75) });
    expect(referenceText(eta, 'zh')).toMatchObject({ value: '约 4～10 天', date: '2026年12月17日至23日' });
    expect(referenceText(eta, 'en')).toMatchObject({ value: 'About 4–10 days', date: 'Dec 17–23, 2026' });
    const insufficient = newPackageEta({ ...pr, createdAt: ago(13) }, source, null, now)!;
    expect(insufficient).toMatchObject({ samples: 4, totalSamples: 13, reason: 'sample', medianDays: null,
      optimisticAt: null, referenceAt: null, conservativeAt: null });
    expect(referenceText(insufficient, 'zh').date).toBeNull();
  });

  it('formats short waits, dates spanning years, and same-date intervals without a zero-day wait', () => {
    const eta = newPackageEta({ ...pr, createdAt: ago(10) }, fromDays(10.1, 10.2, 11, 30, 35), null, now)!;
    expect(referenceText(eta, 'zh')).toMatchObject({ value: '约 <1～20 天', date: '2026年12月14日至2027年1月2日' });
    expect(referenceText(eta, 'en').date).toBe('Dec 13, 2026–Jan 2, 2027');
    expect(referenceText({ ...eta, conservativeAt: ago(-0.3), conservativeDays: 0.3 }, 'zh')).toMatchObject({
      value: '不足 1 天', date: '2026年12月14日'
    });
  });

  it('drops stale or unverified PR observations and suppresses dates from stale telemetry', () => {
    for (const change of [{ stale: true }, { checkedAt: undefined }, { checkedAt: 'invalid' },
      { checkedAt: ago(30) }, { checkedAt: ago(5 / 1440) }, { checkedAt: ago(-2 / 1440) }]) {
      expect(newPackageEta({ ...pr, ...change }, sample, null, now)).toMatchObject({
        reason: 'stale', rankHistory: [], remainingDays: null, referenceAt: null
      });
    }
    expect(newPackageEta(pr, { ...sample, stale: true }, null, now)).toMatchObject({
      reason: 'stale', remainingDays: null, referenceAt: null
    });
  });

  it('checks the sample clock even when the upstream stale flag is false', () => {
    for (const syncedAt of ['invalid', ago(6 / 1440), ago(-1)]) {
      expect(newPackageEta(pr, { ...sample, syncedAt }, null, now)).toMatchObject({
        method: 'unavailable', remainingDays: null, referenceAt: null
      });
    }
    expect(newPackageEta(pr, { ...sample, syncedAt: ago(4 / 1440) }, null, now)?.method).toBe('historical');
  });
});

describe('observed queue movement and calibration', () => {
  const current = { ...pr, createdAt: ago(10), checkedAt: ago(0), queueRank: 10 };
  const baseline = fromDays(...Array.from({ length: 101 }, (_, i) => 26 + i * 0.08));
  const days = [6, 5, 4, 3, 2, 1].map(d => roster(d, 10 + d));
  const archive: EtaArchive = { schema: 1, days, calibration: good,
    merges: { at: ago(1), durationsSeconds: baseline.newPkgDurationsSeconds } };

  it('does not blend with legacy calibration or stale archives', () => {
    const old: EtaArchive = { schema: 1, days, calibration: good };
    expect(newPackageEta(current, baseline, old, now)).toMatchObject({
      method: 'historical', remainingDays: 20, calibration: null, sampleWindowDays: 7
    });
    for (const at of [ago(4), ago(-1)]) {
      const merges = { ...archive.merges!, at };
      expect(newPackageEta(current, baseline, { ...archive, merges }, now)).toMatchObject({
        reason: 'stale', remainingDays: null, optimisticAt: null, conservativeAt: null
      });
    }
    const wide = { at: ago(1), durationsSeconds: fromDays(...[11, 12, 30, 40, 45]
      .flatMap(v => Array(10).fill(v))).newPkgDurationsSeconds };
    expect(newPackageEta(current, null, { ...archive, merges: wide }, now)).toMatchObject({
      method: 'blended', confidence: 'medium', optimisticDays: 0, optimisticAt: ago(0), remainingDays: 15, conservativeDays: 25
    });
  });

  it('does not promote a sparse conditional tail based on global model scores', () => {
    const merges = { at: ago(1), durationsSeconds: fromDays(11, 12, 30, 40, 45).newPkgDurationsSeconds };
    expect(newPackageEta(current, null, { ...archive, merges }, now)).toMatchObject({
      method: 'historical', samples: 5, remainingDays: 20, confidence: 'low', pacePerDay: 1
    });
  });

  it('uses only actual observations, replacing earlier ranks on the same UTC date', () => {
    const observed = [roster(12, 80), roster(2, 15), { at: ago(1), prs: [5, 6] }, roster(0.1, 14)];
    const eta = newPackageEta(current, baseline, { ...archive, days: observed }, now)!;
    expect(eta.rankHistory).toEqual([{ at: ago(2), rank: 15 }, { at: ago(0), rank: 10 }]);
    expect(eta).toMatchObject({ method: 'historical', confidence: 'low', pacePerDay: null });
  });

  it('requires both a measured pace and validated improvement before blending', () => {
    const eta = newPackageEta(current, baseline, archive, now)!;
    expect(eta).toMatchObject({
      method: 'blended', remainingDays: 15, referenceAt: ago(-15), pacePerDay: 1, confidence: 'high',
      optimisticDays: 13, conservativeDays: 17, sampleWindowDays: 30
    });
    expect(eta.rankHistory).toHaveLength(7);
    for (const calibration of [null, { ...good, merged: 29 }, { ...good, blendedErrorDays: 6 }]) {
      expect(newPackageEta(current, baseline, { ...archive, calibration }, now)).toMatchObject({
        method: 'historical', confidence: 'low', pacePerDay: 1, remainingDays: 20
      });
    }
    expect(newPackageEta(current, baseline, { ...archive, days: days.slice(1) }, now)).toMatchObject({
      method: 'historical', confidence: 'low', pacePerDay: null, remainingDays: 20
    });
  });

  it.each<Partial<InflightPrItem>>([
    { rankSource: 'estimated' }, { rankSource: 'unknown' }, { queueRank: null }, { queueRank: 0 },
    { queueRank: 1.5 }, { queueRank: Infinity }, { queueRank: 4794 }
  ])('never uses an unverified live rank %j in a projection', change => {
    const allDays = [...days, roster(0.1, 10)];
    const eta = newPackageEta({ ...current, ...change }, baseline, { ...archive, days: allDays }, now)!;
    expect(eta).toMatchObject({ method: 'historical', remainingDays: 20, confidence: 'low' });
    expect(eta.rankHistory.at(-1)).toEqual({ at: ago(0.1), rank: 10 });
  });

  it('measures elapsed days and rejects gaps, stale tails, stationary and reversed queues', () => {
    const ranks = (daysAgo: number[]) => daysAgo.map(d => ({ at: ago(d), rank: 10 + 2 * d }));
    const regular = ranks([7, 6, 5, 4, 3, 2, 0]);
    expect(rankPace(regular, now)).toBe(2);
    expect(rankPace([{ at: ago(15), rank: 5000 }, ...regular], now)).toBe(2);
    expect(rankPace(ranks([9, 8, 7, 6, 5, 4, 3]), now)).toBeNull();
    expect(rankPace(ranks([8, 7, 6, 3, 2, 1, 0]), now)).toBeNull();
    expect(rankPace(regular.map(p => ({ ...p, rank: 12 })), now)).toBeNull();
    expect(rankPace(regular.map(p => ({ ...p, rank: 50 - p.rank })), now)).toBeNull();
    expect(rankPace([], now)).toBeNull();
    expect(candidates(30, 181, 1)).toBeNull();
    expect(candidates(30, 30, 0)).toBeNull();
  });

  it('requires enough independent merged results, completion and relative improvement', () => {
    expect(calibratedConfidence(null)).toBe('low');
    expect(calibratedConfidence({ ...good, merged: 29, open: 0, closed: 0 })).toBe('low');
    expect(calibratedConfidence({ ...good, merged: 30, open: 5 })).toBe('medium');
    expect(calibratedConfidence({ ...good, merged: 99 })).toBe('medium');
    expect(calibratedConfidence({ ...good, closed: 50 })).toBe('low');
    expect(calibratedConfidence({ ...good, blendedErrorDays: 5.5 })).toBe('low');
    expect(calibratedConfidence({ ...good, blendedErrorDays: 3.1 })).toBe('medium');
    expect(calibratedConfidence(good)).toBe('high');
  });
});

describe('UTC archive validation', () => {
  const fresh = { at: ago(0), prs: [1, 2] };
  const valid = { schema: 1, days: [fresh], calibration: good };

  it('accepts ordered distinct days and rejects invalid, duplicated, stale or future timestamps', () => {
    const month = Array.from({ length: 30 }, (_, n) => roster(29 - n, 3));
    expect(parseEtaArchive({ ...valid, days: month }, now)?.days).toEqual(month);
    for (const days of [[], [...month, fresh], [null], [fresh, fresh], [fresh, roster(1, 1)],
      [roster(0.1, 1), fresh], [roster(4, 1)], [roster(-1, 1)], [{ ...fresh, at: 'invalid' }],
      [{ ...fresh, at: '2026-12-13T15:37:11+00:00' }]]) {
      expect(parseEtaArchive({ ...valid, days }, now)).toBeNull();
    }
  });

  it('rejects partial, stale or corrupted distributions and impossible accuracy metrics', () => {
    const merges = { at: fresh.at, durationsSeconds: [11, 11, 12, 13, 14] };
    const accuracy = { merged: 7, open: 1, closed: 0, hits: 0, medianErrorDays: 3 };
    const complete = { ...valid, merges, accuracy };
    expect(parseEtaArchive(complete, now)).toEqual(complete);
    for (const change of [{ at: ago(1) }, { at: 'bad' }, { durationsSeconds: [12, 11] },
      { durationsSeconds: [0] }, { durationsSeconds: [1.1] }, { durationsSeconds: ['2'] }]) {
      expect(parseEtaArchive({ ...complete, merges: { ...merges, ...change } }, now)).toBeNull();
    }
    for (const change of [{ hits: -1 }, { hits: 8 }, { hits: 1.5 }, { open: -1 },
      { medianErrorDays: null }, { medianErrorDays: -1 }, { merged: 0 }]) {
      expect(parseEtaArchive({ ...complete, accuracy: { ...accuracy, ...change } }, now)).toBeNull();
    }
    expect(parseEtaArchive({ ...valid, accuracy }, now)).toBeNull();
  });

  it('rejects bad rosters, schema mismatches and incoherent calibration statistics', () => {
    expect(parseEtaArchive(null, now)).toBeNull();
    expect(parseEtaArchive({ ...valid, schema: 2 }, now)).toBeNull();
    for (const prs of [[], [1, 1], [0], [1.1], ['1'], [Infinity]]) {
      expect(parseEtaArchive({ ...valid, days: [{ ...fresh, prs }] }, now)).toBeNull();
    }
    for (const change of [{ merged: -1 }, { open: 0.5 }, { historicalErrorDays: null },
      { merged: 0 }, { blendedErrorDays: -1 }, { blendedErrorDays: Infinity }]) {
      expect(parseEtaArchive({ ...valid, calibration: { ...good, ...change } }, now)).toBeNull();
    }
    expect(parseEtaArchive({ ...valid, calibration: null }, now)).toMatchObject({ calibration: null });
  });
});
