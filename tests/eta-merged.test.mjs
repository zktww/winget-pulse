import { expect, it, vi } from 'vitest';
import { fetchMergedDurations } from '../scripts/eta-merged.mjs';

const token = 'test-only';
const at = '2024-03-01T04:05:06.789Z';
const untilMs = Date.parse(at);
const day = 86400;
const first = 1 - 30 * day;
const time = offset => new Date((Math.floor(untilMs / 1000) + offset) * 1000).toISOString();
const row = (number, offset = 0, duration = number) => ({
  number, state: 'MERGED', createdAt: time(offset - duration), mergedAt: time(offset).replace('.000Z', 'Z')
});
const rows = (n, start = 1, offset = 0) => Array.from({ length: n }, (_, i) => row(i + start, offset));
const page = (nodes, issueCount = nodes.length, endCursor = null) => ({
  nodes, issueCount, pageInfo: { hasNextPage: endCursor !== null, endCursor }
});
const reply = search => Response.json({ data: { search } });
const collect = request => fetchMergedDurations({ token, untilMs, request });
const scan = (...pages) => collect(async () => reply(pages.shift()));

it('measures submission to merge across a fixed UTC window, preserving equal durations for distinct PRs', async () => {
  const request = vi.fn(async () => reply(page([row(1, first, 50 * day), row(2, 0, 20), row(3, -1, 20), row(4)])));
  expect(await collect(request)).toEqual({ at, durationsSeconds: [4, 20, 20, 50 * day] });
  const [url, options] = request.mock.calls[0];
  expect(url).toBe('https://api.github.com/graphql');
  expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + token } });
  expect(options.signal).toBeInstanceOf(AbortSignal);
  const { query, variables } = JSON.parse(options.body);
  expect(query).toContain('... on PullRequest { number state createdAt mergedAt }');
  expect(query).not.toMatch(/updatedAt|closedAt|author|title|body/);
  expect(variables.after).toBeNull();
  expect(variables.filter).toContain('repo:microsoft/winget-pkgs is:pr is:merged label:New-Package ' +
    'merged:2024-01-31T04:05:07Z..2024-03-01T04:05:06Z');
});

it('recursively splits oversized ranges down to inclusive seconds and follows each range’s own cursors', async () => {
  const data = [
    row(1, first), row(2, -22.5 * day), ...rows(999, 3, -22.5 * day + 1),
    row(1002, -15 * day), row(1003, -15 * day + 1), row(1004)
  ];
  const request = vi.fn(async (_url, { body }) => {
    const { filter, after } = JSON.parse(body).variables;
    const [, start, end] = filter.match(/merged:(\S+)\.\.(\S+)/);
    const matches = data.filter(r => r.mergedAt >= start && r.mergedAt <= end);
    const offset = Number(after);
    const cursor = offset + 100 < matches.length ? String(offset + 100) : null;
    return reply(page(matches.slice(offset, offset + 100), matches.length, cursor));
  });
  expect(await collect(request)).toEqual({ at, durationsSeconds: data.map(r => r.number) });
  expect(request).toHaveBeenCalledTimes(14);
});

it.each([
  ['missing page', {}],
  ['missing item', page([null])],
  ['invalid PR number', page([row(0)])],
  ['duplicate PR', page([row(1), row(1)])],
  ['unmerged closed PR', page([{ ...row(1), state: 'CLOSED' }])],
  ['pending merge', page([{ ...row(1), mergedAt: null, updatedAt: time(0) }])],
  ['missing creation time', page([{ ...row(1), createdAt: null }])],
  ['invalid calendar date', page([{ ...row(1), createdAt: '2024-02-30T00:00:00Z' }])],
  ['zero duration', page([row(1, 0, 0)])],
  ['negative duration', page([row(1, 0, -1)])],
  ['before first second', page([row(1, first - 1)])],
  ['after cutoff', page([row(1, 1)])],
  ['short page', page(rows(1), 101, 'a')],
  ['missing cursor', page(rows(100), 101, '')],
  ['truncated result', page(rows(100), 101)],
  ['extra page', page(rows(1), 1, 'a')]
])('rejects a %s instead of publishing a partial distribution', async (_name, input) => {
  await expect(scan(input)).rejects.toThrow();
});

it('rejects changing totals, duplicate IDs and cursor loops across pages and splits', async () => {
  const start = page(rows(100), 201, 'a');
  await expect(scan(start, page(rows(100, 101), 200))).rejects.toThrow('count');
  await expect(scan(start, page(rows(100, 100), 201, 'b'))).rejects.toThrow('duplicated');
  await expect(scan(start, page(rows(100, 101), 201, 'a'))).rejects.toThrow('pagination');
  const parent = page(rows(100), 1001, 'a');
  await expect(scan(parent, page([row(1, first)]), page([row(1)]))).rejects.toThrow('duplicated');
  await expect(scan(parent, page([row(1, first)]), page([]))).rejects.toThrow('count changed');
});

it('stops when the search limit is exceeded within a single second', async () => {
  const request = vi.fn(async () => reply(page(rows(100, 1, first), 1001, 'a')));
  await expect(collect(request)).rejects.toThrow('one second');
  expect(request.mock.calls.length).toBeLessThan(25);
});

it('refuses partial GraphQL responses and does not retry a rate limit', async () => {
  const partial = async () => Response.json({ data: { search: page(rows(1)) }, errors: [{ message: 'private' }] });
  await expect(collect(partial)).rejects.toThrow(/^Incomplete GitHub GraphQL response$/);
  const limited = vi.fn(async () => new Response(null, { status: 429 }));
  await expect(collect(limited)).rejects.toThrow('HTTP 429');
  expect(limited).toHaveBeenCalledOnce();
});
