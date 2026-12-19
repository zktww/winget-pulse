import { expect, it, vi } from 'vitest';
import { fetchOutcomes, fetchQueue } from '../scripts/eta-github.mjs';
import { BLOCKING_LABELS_CSV } from '../src/server/queue/snapshot.ts';

const token = 'test-only';
const green = ['New-Package', 'Validation-Completed'];
const createdAt = n => new Date(Date.UTC(2024, 0, 1, 0, 0, n)).toISOString();
const row = (number, names = green) => ({
  number, createdAt: createdAt(number), isDraft: false,
  labels: { totalCount: names.length, nodes: names.map(name => ({ name })) }
});
const rows = (length, start = 1) => Array.from({ length }, (_, i) => row(i + start));
const page = (nodes, totalCount = nodes.length, endCursor = null) => ({
  nodes, totalCount, pageInfo: { hasNextPage: endCursor !== null, endCursor }
});
const reply = repository => Response.json({ data: { repository } });
const queue = (...pages) => fetchQueue({ token, request: async () => reply({ pullRequests: pages.shift() }) });

it('follows cursors beyond 1,000 PRs and requests only the public queue fields', async () => {
  let offset = 0;
  const request = vi.fn(async (url, options) => {
    expect(url).toBe('https://api.github.com/graphql');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + token } });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    const { query, variables } = JSON.parse(options.body);
    expect(query).toContain('repository(owner: "microsoft", name: "winget-pkgs")');
    expect(query).toContain('states: [OPEN]');
    expect(query).toContain('field: CREATED_AT, direction: ASC');
    expect(query).not.toMatch(/author|title|body|search\(/);
    expect(variables.after).toBe(offset ? 'cursor' + offset : null);
    const items = rows(Math.min(100, 1001 - offset), offset + 1);
    offset += items.length;
    return reply({ pullRequests: page(items, 1001, offset < 1001 ? 'cursor' + offset : null) });
  });
  const result = await fetchQueue({ token, request });
  expect(request).toHaveBeenCalledTimes(11);
  expect(result).toHaveLength(1001);
  expect(result.at(-1)).toEqual({ pr: 1001, createdAt: createdAt(1001) });
});

it('uses the same exclusions as the detail view, filters drafts and resolves timestamp ties', async () => {
  const excluded = [...BLOCKING_LABELS_CSV.split(','), 'Moderator-Approved'];
  const sample = page([
    row(1, ['NEW-PACKAGE', 'validation-completed']),
    { ...row(2), isDraft: true }, row(3, ['New-Package']), row(4, ['Validation-Completed']),
    { ...row(6), createdAt: createdAt(5) }, row(5),
    ...excluded.map((name, i) => row(7 + i, [...green, name.toUpperCase()]))
  ]);
  expect(await queue(sample)).toEqual([
    { pr: 1, createdAt: createdAt(1) }, { pr: 5, createdAt: createdAt(5) }, { pr: 6, createdAt: createdAt(5) }
  ]);
});

it.each([
  ['missing page', {}],
  ['empty queue', page([])],
  ['truncated final page', page(rows(2), 3)],
  ['short intermediate page', page(rows(2), 3, 'cursor')],
  ['missing cursor', page(rows(100), 150, '')],
  ['missing labels', page([{ ...row(1), labels: null }])],
  ['partial labels', page([{ ...row(1), labels: { ...row(1).labels, totalCount: 6 } }])],
  ['missing draft flag', page([{ ...row(1), isDraft: null }])],
  ['bad number', page([row(0)])],
  ['bad timestamp', page([{ ...row(1), createdAt: 'bad' }])],
  ['duplicate', page([row(1), row(1)])],
  ['unsorted', page([row(2), row(1)])]
])('rejects a %s instead of persisting shifted ranks', async (_name, input) => {
  await expect(queue(input)).rejects.toThrow();
});

it('detects repeats across pages and stops a cursor loop', async () => {
  const first = page(rows(100), 300, 'a');
  await expect(queue(first, page(rows(100, 100), 300, 'b'))).rejects.toThrow('duplicated');
  await expect(queue(first, page(rows(100, 101), 300, 'a'))).rejects.toThrow('pagination');
});

it('requires credentials and rejects rate limits and partial GraphQL data without logging the response', async () => {
  const request = vi.fn(async () => new Response(null, { status: 429 }));
  await expect(fetchQueue({ request, token: '' })).rejects.toThrow('Missing GitHub token');
  expect(request).not.toHaveBeenCalled();
  await expect(fetchQueue({ request, token })).rejects.toThrow('HTTP 429');
  expect(request).toHaveBeenCalledOnce();
  const partial = async () => Response.json({
    data: { repository: { pullRequests: page(rows(1)) } }, errors: [{ message: 'private message' }]
  });
  await expect(fetchQueue({ token, request: partial })).rejects.toThrow(/^Incomplete GitHub GraphQL response$/);
});

it('retries a temporary server error once', async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(reply({ pullRequests: page(rows(1)) }));
  expect(await fetchQueue({ token, request })).toEqual([{ pr: 1, createdAt: createdAt(1) }]);
  expect(request).toHaveBeenCalledTimes(2);
});

it('verifies distinct outcomes by number in bounded batches, keeping open and unmerged PRs separate', async () => {
  const request = vi.fn(async (_url, { body }) => {
    const { query } = JSON.parse(body);
    const calls = [...query.matchAll(/pr(\d+): pullRequest\(number: (\d+)\)/g)];
    expect(calls.length).toBeLessThanOrEqual(50);
    const repo = {};
    for (const [, alias, pr] of calls) {
      expect(alias).toBe(pr);
      const state = pr === '1' ? 'MERGED' : pr === '2' ? 'CLOSED' : 'OPEN';
      repo['pr' + pr] = { number: Number(pr), state, mergedAt: state === 'MERGED' ? createdAt(9) : null };
    }
    return reply(repo);
  });
  expect(await fetchOutcomes([], { token, request })).toEqual([]);
  const ids = rows(51).map(r => r.number);
  const result = await fetchOutcomes([...ids, 1], { token, request });
  expect(request).toHaveBeenCalledTimes(2);
  expect(result).toHaveLength(51);
  expect(result.slice(0, 3)).toEqual([
    { pr: 1, state: 'merged', mergedAt: createdAt(9) },
    { pr: 2, state: 'closed', mergedAt: null },
    { pr: 3, state: 'open', mergedAt: null }
  ]);
});

it('rejects bad inputs before fetching and refuses missing or inconsistent outcomes', async () => {
  const request = vi.fn();
  for (const number of [0, -1, 0.25, '1', 2147483648]) {
    await expect(fetchOutcomes([number], { token, request })).rejects.toThrow('Invalid PR number');
  }
  expect(request).not.toHaveBeenCalled();
  for (const item of [null, { number: 2, state: 'CLOSED', mergedAt: null },
    { number: 1, state: 'MERGED', mergedAt: null }, { number: 1, state: 'OPEN', mergedAt: createdAt(1) }]) {
    request.mockResolvedValueOnce(reply({ pr1: item }));
    await expect(fetchOutcomes([1], { token, request })).rejects.toThrow('Incomplete outcome');
  }
});

it('isolates only explicitly missing aliases and keeps successful outcomes across batches', async () => {
  const ids = Array.from({ length: 52 }, (_, i) => i + 1);
  const request = vi.fn(async (_url, { body }) => {
    const codes = [...JSON.parse(body).query.matchAll(/pr(\d+):/g)].map(m => Number(m[1]));
    const missing = codes.filter(n => [1, 7, 51].includes(n));
    const repository = Object.fromEntries(codes.map(n => ['pr' + n,
      missing.includes(n) ? null : { number: n, state: 'MERGED', mergedAt: createdAt(90) }]));
    return Response.json({ data: { repository },
      errors: missing.map(n => ({ type: 'NOT_FOUND', path: ['repository', 'pr' + n] })) });
  });
  const result = await fetchOutcomes(ids, { token, request });
  expect(request).toHaveBeenCalledTimes(2);
  expect(result).toEqual(ids.map(pr => [1, 7, 51].includes(pr)
    ? { pr, state: 'unavailable', mergedAt: null }
    : { pr, state: 'merged', mergedAt: createdAt(90) }));
});

it('does not allow NOT_FOUND to conceal missing fields, permission failures or queue errors', async () => {
  const missing = { type: 'NOT_FOUND', path: ['repository', 'pr1'] };
  const item = { number: 1, state: 'OPEN', mergedAt: null };
  for (const [repository, errors] of [
    [{ pr1: null }, [missing, { type: 'RATE_LIMITED' }]],
    [{ pr1: null }, [{ ...missing, type: 'FORBIDDEN' }]],
    [{ pr1: null }, [{ ...missing, path: ['repository', 'pr1', 'mergedAt'] }]],
    [{ pr1: null }, [{ ...missing, path: ['repository', 'pr2'] }]],
    [{ pr1: null }, [{ ...missing, path: ['other', 'pr1'] }]],
    [{ pr1: item }, [missing]], [{}, [missing]], [{ pr1: null }, null]
  ]) {
    const request = async () => Response.json({ data: { repository }, errors });
    await expect(fetchOutcomes([1], { token, request })).rejects.toThrow('Incomplete GitHub GraphQL response');
  }
  const request = async () => Response.json({
    data: { repository: { pullRequests: page(rows(1)) } }, errors: [missing]
  });
  await expect(fetchQueue({ token, request })).rejects.toThrow('Incomplete GitHub GraphQL response');
});

it('restarts from the first cursor after a changing total, aborts early on mid-scan drift and never mixes scans', async () => {
  const pause = vi.fn();
  const pages = [
    page(rows(100), 305, 'p1'),
    page(rows(100, 101), 304, 'p2'),
    page(rows(100), 105, 'more'),
    page(rows(4, 101), 105),
    page(rows(3, 211))
  ];
  const request = vi.fn(async () => reply({ pullRequests: pages.shift() }));
  expect((await fetchQueue({ token, pause, request })).map(r => r.pr)).toEqual([211, 212, 213]);
  expect(pause).toHaveBeenCalledTimes(2);
  expect(pause).toHaveBeenCalledWith(10_000);
  expect(request).toHaveBeenCalledTimes(5);
  for (let i = 0; i < 6; i++) pages.push(page(rows(100), 105, 'more'), page(rows(4, 101), 103));
  await expect(fetchQueue({ token, pause, request })).rejects.toThrow('Queue changed');
  expect(request).toHaveBeenCalledTimes(17);
});
