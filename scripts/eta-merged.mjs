import { query } from './eta-github.mjs';

const pageSize = 100;
const searchLimit = 1000;
const windowSeconds = 30 * 86400;
const mergeQuery = `query NewPackageMerges($filter: String!, $after: String) {
  search(type: ISSUE, query: $filter, first: ${pageSize}, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { number state createdAt mergedAt } }
  }
}`;

const utc = seconds => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');

function seconds(value) {
  const result = typeof value === 'string' ? Date.parse(value) / 1000 : NaN;
  if (!Number.isSafeInteger(result) || utc(result) !== value.replace('.000Z', 'Z')) {
    throw new Error('Invalid GitHub merge timestamp');
  }
  return result;
}

export async function fetchMergedDurations({ token, request = fetch, untilMs = Date.now() }) {
  if (!Number.isSafeInteger(untilMs)) throw new Error('Invalid merge window');
  const at = new Date(untilMs).toISOString();
  const last = Math.floor(untilMs / 1000);
  const seen = new Set();
  const durationsSeconds = [];

  async function collect(first, last) {
    const filter = 'repo:microsoft/winget-pkgs is:pr is:merged label:New-Package ' +
      `merged:${utc(first)}..${utc(last)} sort:created-asc`;
    const cursors = new Set();
    let after = null;
    let total;
    let read = 0;
    for (;;) {
      const { issueCount, nodes, pageInfo } = await query({ token, request }, mergeQuery, { filter, after }, 'search');
      if (!Number.isSafeInteger(issueCount) || issueCount < 0 || (total !== undefined && total !== issueCount)) {
        throw new Error('Invalid or changed GitHub merge count');
      }
      total = issueCount;
      // A search exposes only the first 1,000 results. Discard the parent page
      // and reconcile the counts of its two disjoint, inclusive UTC ranges.
      if (total > searchLimit) {
        if (first === last) throw new Error('Too many merges in one second for GitHub search');
        const middle = Math.floor((first + last) / 2);
        const left = await collect(first, middle);
        const right = await collect(middle + 1, last);
        if (left + right !== total) throw new Error('Merge count changed across GitHub search ranges');
        return total;
      }
      if (!Array.isArray(nodes) || nodes.length !== Math.min(pageSize, total - read) ||
          pageInfo?.hasNextPage !== (read + nodes.length < total)) {
        throw new Error('Incomplete GitHub merge page');
      }
      for (const node of nodes) {
        if (!Number.isSafeInteger(node?.number) || node.number <= 0 || seen.has(node.number) ||
            node.state !== 'MERGED') throw new Error('Invalid or duplicated merged PR');
        const created = seconds(node.createdAt);
        const merged = seconds(node.mergedAt);
        if (merged < first || merged > last || created >= merged) throw new Error('Invalid PR merge time');
        seen.add(node.number);
        durationsSeconds.push(merged - created);
      }
      read += nodes.length;
      if (!pageInfo.hasNextPage) return read;
      after = pageInfo.endCursor;
      if (typeof after !== 'string' || !after || cursors.has(after)) throw new Error('Invalid GitHub merge pagination');
      cursors.add(after);
    }
  }

  // GitHub records timestamps to whole seconds. Select (until - 30 days, until].
  await collect(last - windowSeconds + 1, last);
  return { at, durationsSeconds: durationsSeconds.sort((a, b) => a - b) };
}
