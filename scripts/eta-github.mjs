import { setTimeout as wait } from 'node:timers/promises';
import { BLOCKING_LABELS_CSV } from '../src/server/queue/snapshot.ts';

const endpoint = 'https://api.github.com/graphql';
const pageSize = 100;
const excluded = new Set(['Moderator-Approved', ...BLOCKING_LABELS_CSV.split(',')].map(s => s.toLowerCase()));

// A repository connection has no search-result ceiling. Read only the public
// fields needed to reproduce GREEN_MOD_FILTER and to order the new-package lane.
const queueQuery = `query NewPackageQueue($after: String) {
  repository(owner: "microsoft", name: "winget-pkgs") {
    pullRequests(first: ${pageSize}, after: $after, states: [OPEN], labels: ["New-Package"],
                 orderBy: {field: CREATED_AT, direction: ASC}) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        number createdAt isDraft
        labels(first: 50) { totalCount nodes { name } }
      }
    }
  }
}`;

async function graphql({ token, request = fetch }, operation, variables) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('Missing GitHub token');
  const options = {
    method: 'POST', redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + token,
      'User-Agent': 'WinGet-Pulse-ETA',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ query: operation, variables })
  };
  // One retry for a transient transport or server failure. A rate limit or
  // partial GraphQL response must leave the previous observation untouched.
  let response;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await wait(1000);
    try {
      response = await request(endpoint, { ...options, signal: AbortSignal.timeout(15_000) });
      if (response.status < 500) break;
    } catch {
      if (attempt) throw new Error('GitHub GraphQL request failed');
    }
  }
  if (!response.ok) throw new Error(`GitHub GraphQL HTTP ${response.status}`);
  return response.json().catch(() => null);
}

export async function query(options, operation, variables = {}, root = 'repository') {
  const payload = await graphql(options, operation, variables);
  if (!payload?.data?.[root] || (payload.errors !== undefined &&
      (!Array.isArray(payload.errors) || payload.errors.length))) {
    throw new Error('Incomplete GitHub GraphQL response');
  }
  return payload.data[root];
}

function validPr(number) {
  return Number.isInteger(number) && number > 0 && number <= 2147483647;
}

function validTime(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) &&
    Date.parse(value) <= Date.now() + 300_000;
}

function inQueue({ labels, isDraft }) {
  if (typeof isDraft !== 'boolean' || !Array.isArray(labels?.nodes) ||
      labels.totalCount !== labels.nodes.length || labels.nodes.some(label => typeof label?.name !== 'string' || !label.name)) {
    throw new Error('Missing or incomplete PR labels or draft status');
  }
  const names = labels.nodes.map(label => label.name.toLowerCase());
  return !isDraft && names.includes('new-package') && names.includes('validation-completed') &&
    !names.some(name => excluded.has(name));
}

class QueueChanged extends Error {}

export async function fetchQueue(options) {
  const maxAttempts = options.maxAttempts ?? 6;
  for (let attempt = 1; ; attempt++) {
    try {
      return await readPages(options);
    } catch (error) {
      if (!(error instanceof QueueChanged) || attempt >= maxAttempts) throw error;
      // A merge while paging can change the final total. Never splice two scans.
      await (options.pause ?? wait)(10_000);
    }
  }
}

async function readPages(options) {
  const rows = [];
  const seen = new Set();
  const cursors = new Set();
  let after = null;
  let lastCreated = 0;
  let expectedTotal = null;
  for (;;) {
    const { pullRequests: page } = await query(options, queueQuery, { after });
    const { nodes, totalCount, pageInfo } = page ?? {};
    if (!Number.isInteger(totalCount) || !Array.isArray(nodes) || nodes.length > pageSize ||
        typeof pageInfo?.hasNextPage !== 'boolean' ||
        (pageInfo.hasNextPage && nodes.length !== pageSize)) {
      throw new Error('Incomplete new-package queue page');
    }
    if (expectedTotal === null) {
      expectedTotal = totalCount;
    } else if (totalCount !== expectedTotal) {
      throw new QueueChanged(`Queue changed during scan (${totalCount} reported, expected ${expectedTotal})`);
    }
    for (const node of nodes) {
      if (!validPr(node?.number) || seen.has(node.number) || !validTime(node.createdAt) ||
          Date.parse(node.createdAt) < lastCreated) {
        throw new Error('Invalid, duplicated or unordered PR in queue');
      }
      lastCreated = Date.parse(node.createdAt);
      seen.add(node.number);
      if (inQueue(node)) rows.push({ pr: node.number, createdAt: node.createdAt });
    }
    // Count all fetched PRs, including drafts and blocked entries. A changing
    // queue can grow at the tail, but a truncated scan must never shift ranks.
    if (!pageInfo.hasNextPage) {
      if (seen.size !== totalCount && cursors.size) {
        throw new QueueChanged(`Queue changed during scan (${seen.size} read, ${totalCount} reported)`);
      }
      if (seen.size !== totalCount || !rows.length) throw new Error('Incomplete or empty new-package queue');
      return rows.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.pr - b.pr);
    }
    after = pageInfo.endCursor;
    if (typeof after !== 'string' || !after || cursors.has(after) || seen.size >= totalCount) {
      throw new Error('Invalid GitHub queue pagination');
    }
    cursors.add(after);
  }
}

// A PR leaving the queue might be blocked, approved, closed or merged.
// Check each number directly before using it as a completed training example.
export async function fetchOutcomes(numbers, options) {
  if (!Array.isArray(numbers)) throw new Error('Invalid PR numbers');
  const unique = [...new Set(numbers)];
  if (!unique.every(validPr)) throw new Error('Invalid PR number');
  const results = [];
  const batchSize = 50;
  for (let i = 0; i < unique.length; i += batchSize) {
    const batch = unique.slice(i, i + batchSize);
    const fields = batch.map(pr => `pr${pr}: pullRequest(number: ${pr}) { number state mergedAt }`);
    const payload = await graphql(options, `query Outcomes {
      repository(owner: "microsoft", name: "winget-pkgs") { ${fields.join('\n')} }
    }`, {});
    const repo = payload?.data?.repository;
    const errors = payload?.errors === undefined ? [] : payload.errors;
    if (!repo || !Array.isArray(errors)) throw new Error('Incomplete GitHub GraphQL response');
    // Only an explicit NOT_FOUND for a requested null alias is recoverable.
    // A null on its own, a repository error or a partial scan still aborts.
    const aliases = new Set(batch.map(pr => 'pr' + pr));
    const unavailable = new Set();
    for (const error of errors) {
      const path = error?.path;
      if (error?.type !== 'NOT_FOUND' || !Array.isArray(path) || path.length !== 2 ||
          path[0] !== 'repository' || !aliases.has(path[1]) || repo[path[1]] !== null) {
        throw new Error('Incomplete GitHub GraphQL response');
      }
      unavailable.add(path[1]);
    }
    for (const pr of batch) {
      if (unavailable.has('pr' + pr)) {
        results.push({ pr, state: 'unavailable', mergedAt: null });
        continue;
      }
      const item = repo['pr' + pr];
      if (item?.number !== pr || !['OPEN', 'CLOSED', 'MERGED'].includes(item.state) ||
          (item.state === 'MERGED' ? !validTime(item.mergedAt) : item.mergedAt !== null)) {
        throw new Error(`Incomplete outcome for PR #${pr}`);
      }
      results.push({ pr, state: item.state.toLowerCase(), mergedAt: item.mergedAt });
    }
  }
  return results;
}
