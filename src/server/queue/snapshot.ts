import type { DatabaseSync } from 'node:sqlite';
import { metric } from '@vercel/functions';
import type { DailyThroughputPoint, EtaConfidence, InflightPrItem, RecentMergedPrItem } from '../../shared/types';
import { publicationOf } from '../../shared/publication.js';
import { buildGitHubHeaders, fetchJsonSafe, fetchSearchCountRest, githubFetch, githubTimeout, UpstreamUnavailable } from '../github/client.js';
import { classifyPrLabels, computeEtaRange as modelEtaRange, computePercentile, isValidWinGetPackageId, parsePrTitleAndPaths } from '../classifier.js';

export const WINGET_REPO = process.env.WINGET_REPO || 'microsoft/winget-pkgs';

const BLOCKING_LABEL_LIST = [
  'Needs-Author-Feedback',
  'Needs-CLA',
  'Blocking-Issue',
  'Needs-Attention',
  'Changes-Requested',
  'Error-Hash-Mismatch',
  'Installer-Hash-Mismatch',
  'Validation-404-Error',
  'Possible-Duplicate',
  'Binary-Validation-Error',
  'Manifest-Validation-Error',
  'Internal-Error-Dynamic-Scan',
  'Internal-Error-Static-Scan',
  'Internal-Error',
  'Validation-Defender-Error',
  'Validation-SmartScreen-Error',
  'Validation-Executable-Error',
  'Validation-Unattended-Failed',
  'Validation-Installation-Error',
  'Installation-Validation-Error',
  'Validation-Merge-Conflict',
  'Error-Analysis-Timeout',
  'Error-Installer-Availability'
];

export const NO_BLOCKING_FILTER = `-draft:true ${BLOCKING_LABEL_LIST.map((l) => `-label:${l}`).join(' ')}`;

export const BLOCKING_LABELS_CSV = BLOCKING_LABEL_LIST.join(',');

export const GREEN_MOD_FILTER = `label:Validation-Completed -label:Moderator-Approved ${NO_BLOCKING_FILTER}`;

// The legacy multiplier model stays offline. PR details expose a separately
// labelled newPackageEta based on measured merge durations and daily ranks.
export function computeEtaRange(opts: Parameters<typeof modelEtaRange>[0]): ReturnType<typeof modelEtaRange> {
  if (opts.stage === 'moderator' && (opts.lane === 'newpkg' || !opts.rank || !opts.updateHourlyRate)) {
    return { estimatedWaitMinutes: null, etaMinMinutes: null, etaMaxMinutes: null, etaConfidence: 'low' };
  }
  return modelEtaRange(opts);
}

interface GlobalFunnelCounts {
  totalOpen: number;
  validating: number;
  moderatorUpdate: number;
  moderatorNewPkg: number;
  openApproved: number;
  blocked: number;
  merged24h: number;
  mergedNewPkg24h: number;
  mergedNewPkg7d: number;
  mergedNewPkg30d: number;
  opened24h: number | null;
  closedUnmerged24h: number | null;
}

export interface PrSnapshot {
  syncedAt: string;
  fetchedAtMs: number;
  globalCounts: GlobalFunnelCounts;
  inflightPrs: InflightPrItem[];
  recentMergedPrs: RecentMergedPrItem[];
  newlyAddedPrs: RecentMergedPrItem[];
  complete: boolean;
  updateSamples: number;
  newPkgSamples: number;
  // Private fallback distribution for PR details. The overview only exposes aggregates.
  newPkgDurationsSeconds: number[];
  dailySeries: DailyThroughputPoint[];
  updateHourlyRate: number;
  newPkgDailyRate: number;
  newPkg7dDailyRate: number;
  newPkg30dDailyRate: number;
  p50UpdateMinutes: number;
  p90UpdateMinutes: number;
  p50NewPkgMinutes: number;
  p90NewPkgMinutes: number;
}

export interface GitHubRestPr {
  number: number;
  title: string;
  state: string;
  draft?: boolean;
  html_url: string;
  created_at: string;
  updated_at: string;
  merged_at?: string | null;
  pull_request?: { merged_at?: string | null };
  closed_at?: string | null;
  user: { login: string } | null;
  labels: Array<{ name: string }>;
}

export interface GitHubSearchResponse {
  incomplete_results?: boolean;
  total_count?: number;
  items?: GitHubRestPr[];
}

async function fetchGlobalTelemetry(): Promise<{
  counts: GlobalFunnelCounts;
  dailySeries: DailyThroughputPoint[];
}> {
  const token = process.env.GITHUB_TOKEN?.trim() ?? '';
  const nowMs = Date.now();
  const since24hIso = new Date(nowMs - 86400_000).toISOString();
  const since7dIso = new Date(nowMs - 7 * 86400_000).toISOString();
  const since30dIso = new Date(nowMs - 30 * 86400_000).toISOString();

  const days: Array<{ isoDate: string; label: string }> = [];
  for (let d = 6; d >= 0; d--) {
    const isoDate = new Date(nowMs - d * 86400_000).toISOString().slice(0, 10);
    days.push({ isoDate, label: isoDate.slice(5) });
  }

  if (token) {
    const dayAliases = days
      .map(
        (d, i) => `
        m${i}: search(query: "repo:${WINGET_REPO} is:pr is:merged merged:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
        o${i}: search(query: "repo:${WINGET_REPO} is:pr created:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
        cu${i}: search(query: "repo:${WINGET_REPO} is:pr is:closed is:unmerged closed:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
        np${i}: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:${d.isoDate}..${d.isoDate}", type: ISSUE) { issueCount }
      `
      )
      .join('\n');

    const gql = `
      query {
        totalOpen: search(query: "repo:${WINGET_REPO} is:pr is:open", type: ISSUE) { issueCount }
        modNewPkg: search(query: "repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} label:New-Package", type: ISSUE) { issueCount }
        modUpdate: search(query: "repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} -label:New-Package", type: ISSUE) { issueCount }
        openApproved: search(query: "repo:${WINGET_REPO} is:pr is:open label:Moderator-Approved ${NO_BLOCKING_FILTER}", type: ISSUE) { issueCount }
        validating: search(query: "repo:${WINGET_REPO} is:pr is:open -label:Validation-Completed -label:Moderator-Approved ${NO_BLOCKING_FILTER}", type: ISSUE) { issueCount }
        merged24h: search(query: "repo:${WINGET_REPO} is:pr is:merged merged:>=${since24hIso}", type: ISSUE) { issueCount }
        mergedNewPkg24h: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since24hIso}", type: ISSUE) { issueCount }
        mergedNewPkg7d: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since7dIso}", type: ISSUE) { issueCount }
        mergedNewPkg30d: search(query: "repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since30dIso}", type: ISSUE) { issueCount }
        opened24h: search(query: "repo:${WINGET_REPO} is:pr created:>=${since24hIso}", type: ISSUE) { issueCount }
        closedUnmerged24h: search(query: "repo:${WINGET_REPO} is:pr is:closed is:unmerged closed:>=${since24hIso}", type: ISSUE) { issueCount }
        ${dayAliases}
      }
    `;

    const res = await githubFetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'WinGet-Pulse/2.0'
      },
      body: JSON.stringify({ query: gql }),
      signal: AbortSignal.timeout(githubTimeout(4800))
    }).catch(() => null);

    if (res?.ok) {
      const json = (await res.json().catch(() => ({}))) as { data?: Record<string, { issueCount?: number }> };
      const d = json.data;
      const required = ['totalOpen', 'modNewPkg', 'modUpdate', 'openApproved', 'validating',
        'merged24h', 'mergedNewPkg24h', 'mergedNewPkg7d', 'mergedNewPkg30d', 'opened24h', 'closedUnmerged24h'];
      const valid = (key: string) => Number.isSafeInteger(d?.[key]?.issueCount) && d![key].issueCount! >= 0;
      if (d && required.every(valid)) {
        const totalOpen = d.totalOpen?.issueCount ?? 0;
        const moderatorNewPkg = d.modNewPkg?.issueCount ?? 0;
        const moderatorUpdate = d.modUpdate?.issueCount ?? 0;
        const openApproved = d.openApproved?.issueCount ?? 0;
        const validating = d.validating?.issueCount ?? 0;
        const blocked = Math.max(
          0,
          totalOpen - validating - moderatorNewPkg - moderatorUpdate - openApproved
        );

        const hasSeries = days.every((_, i) => ['m', 'o', 'cu', 'np'].every(k => valid(k + i)));
        const dailySeries = !hasSeries ? [] : days.map((day, idx) => {
          const mergedCount = d[`m${idx}`]?.issueCount ?? 0;
          const openedCount = d[`o${idx}`]?.issueCount ?? 0;
          const closedUnmergedCount = d[`cu${idx}`]?.issueCount ?? 0;
          const mergedNewPkgCount = d[`np${idx}`]?.issueCount ?? 0;
          return {
            date: day.isoDate,
            label: day.label,
            openedCount,
            mergedCount,
            closedUnmergedCount,
            netBacklogDelta: openedCount - mergedCount - closedUnmergedCount,
            mergedUpdateCount: Math.max(0, mergedCount - mergedNewPkgCount),
            mergedNewPkgCount
          };
        });

        return {
          counts: {
            totalOpen,
            validating,
            moderatorUpdate,
            moderatorNewPkg,
            openApproved,
            blocked,
            merged24h: d.merged24h?.issueCount ?? 0,
            mergedNewPkg24h: d.mergedNewPkg24h?.issueCount ?? 0,
            mergedNewPkg7d: d.mergedNewPkg7d.issueCount!,
            mergedNewPkg30d: d.mergedNewPkg30d.issueCount!,
            opened24h: d.opened24h?.issueCount ?? 0,
            closedUnmerged24h: d.closedUnmerged24h?.issueCount ?? 0
          },
          dailySeries
        };
      }
    }
  }

  // The two lane counts and 7-day new package total come from the concurrent page requests.
  const count = (query: string) => fetchSearchCountRest(`repo:${WINGET_REPO} is:pr ${query}`);
  const [totalOpen, merged24h, mergedNewPkg30d, validating, openApproved, mergedNewPkg24h] = await Promise.all([
    count('is:open'), count(`is:merged merged:>=${since24hIso}`),
    count(`is:merged label:New-Package merged:>=${since30dIso}`),
    count(`is:open -label:Validation-Completed -label:Moderator-Approved ${NO_BLOCKING_FILTER}`),
    count(`is:open label:Moderator-Approved ${NO_BLOCKING_FILTER}`),
    count(`is:merged label:New-Package merged:>=${since24hIso}`)
  ]);
  if (totalOpen === null || merged24h === null || mergedNewPkg30d === null ||
      validating === null || openApproved === null || mergedNewPkg24h === null) {
    throw new UpstreamUnavailable();
  }
  return {
    counts: { totalOpen, validating, openApproved, merged24h, mergedNewPkg24h, mergedNewPkg30d,
      moderatorUpdate: 0, moderatorNewPkg: 0, blocked: 0, mergedNewPkg7d: 0,
      opened24h: null, closedUnmerged24h: null },
    dailySeries: []
  };
}

export function friendlyNameFromId(pkgId: string): { name: string; publisher: string } {
  const parts = pkgId.split('.');
  if (parts.length <= 1) {
    return { name: pkgId, publisher: 'Community' };
  }
  return {
    publisher: parts[0],
    name: parts.slice(1).join(' ')
  };
}

export function mapRawRestPrToItem(
  pr: GitHubRestPr,
  lookupPublished: (pkgId: string) => { name: string; latest_version: string } | null,
  forceMerged: boolean,
  rankInfo?: {
    rank: number | null;
    laneTotal: number;
    etaMinutes: number | null;
    etaMinMinutes?: number | null;
    etaMaxMinutes?: number | null;
    etaConfidence?: EtaConfidence;
  }
): InflightPrItem {
  const parsed = parsePrTitleAndPaths(pr.title);
  const labelNames = (pr.labels ?? []).map((l) => l.name);
  if (pr.draft && !labelNames.includes('Draft')) {
    labelNames.push('Draft');
  }
  const pub = lookupPublished(parsed.packageId);
  const classified = classifyPrLabels(labelNames, pr.title, parsed.inferredLane, forceMerged);
  const mergedAt = pr.merged_at ?? pr.pull_request?.merged_at ?? null;

  return {
    prNumber: pr.number,
    title: pr.title,
    packageId: parsed.packageId,
    packageName: pub?.name ?? null,
    publishedVersion: pub?.latest_version ?? null,
    targetVersion: parsed.targetVersion,
    author: pr.user?.login ?? 'ghost',
    stage: classified.stage,
    lane: classified.lane,
    queueRank: rankInfo ? rankInfo.rank : null,
    checkedAt: new Date().toISOString(),
    publication: forceMerged ? publicationOf({
      lane: classified.lane, mergedAt, targetVersion: parsed.targetVersion,
      publishedVersion: pub?.latest_version ?? null
    }) : undefined,
    rankSource: rankInfo?.rank ? 'exact' : 'unknown',
    laneTotal: rankInfo ? rankInfo.laneTotal : 0,
    estimatedWaitMinutes: rankInfo ? rankInfo.etaMinutes : null,
    etaMinMinutes: rankInfo?.etaMinMinutes ?? null,
    etaMaxMinutes: rankInfo?.etaMaxMinutes ?? null,
    etaConfidence: rankInfo?.etaConfidence ?? 'medium',
    labels: forceMerged ? [...labelNames, 'Merged'] : labelNames,
    blockingReason: classified.blockingReason,
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    mergedAt,
    htmlUrl: pr.html_url
  };
}

export function mapMergedPrItem(
  pr: GitHubRestPr,
  lookupPublished: (pkgId: string) => { name: string; latest_version: string } | null,
  forceLane?: 'newpkg'
): RecentMergedPrItem {
  const parsed = parsePrTitleAndPaths(pr.title);
  const labelNames = (pr.labels ?? []).map((l) => l.name);
  const { lane } = classifyPrLabels(labelNames, pr.title, parsed.inferredLane, true);
  const mergedIso = pr.merged_at ?? pr.pull_request?.merged_at ?? pr.closed_at ?? pr.updated_at;
  const waitMinutes = Math.max(
    1,
    Math.round((Date.parse(mergedIso) - Date.parse(pr.created_at)) / 60000)
  );
  const pub = lookupPublished(parsed.packageId);
  const fallback = friendlyNameFromId(parsed.packageId);
  return {
    prNumber: pr.number,
    title: pr.title,
    packageId: parsed.packageId,
    packageName: pub?.name ?? fallback.name,
    publisher: fallback.publisher,
    targetVersion: parsed.targetVersion,
    author: pr.user?.login ?? 'ghost',
    lane: forceLane ?? lane,
    mergedAt: mergedIso,
    waitMinutes,
    htmlUrl: pr.html_url
  };
}

export async function fetchLivePrSnapshot(cat: { readonly db: DatabaseSync }, hasComplete: boolean): Promise<PrSnapshot> {
  const startedAt = performance.now();
  const headers = buildGitHubHeaders();
  const since7dIso = new Date(Date.now() - 7 * 86400_000).toISOString();

  try {
    const [
      telemetry,
      newestOpenData,
      closedData,
      headUpdatesJson,
      headNewPkgJson,
      mergedNewPkg7dJson
    ] = await Promise.all([
      fetchGlobalTelemetry(),
      fetchJsonSafe<GitHubRestPr[]>(
        `https://api.github.com/repos/${WINGET_REPO}/pulls?state=open&sort=created&direction=desc&per_page=100&page=1`,
        { headers },
        { slimPulls: true }
      ),
      fetchJsonSafe<GitHubRestPr[]>(
        `https://api.github.com/repos/${WINGET_REPO}/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1`,
        { headers },
        { slimPulls: true }
      ),
      fetchJsonSafe<GitHubSearchResponse>(
        `https://api.github.com/search/issues?q=${encodeURIComponent(
          `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} -label:New-Package`
        )}&sort=created&order=asc&per_page=30`,
        { headers },
        { slimPulls: true }
      ),
      fetchJsonSafe<GitHubSearchResponse>(
        `https://api.github.com/search/issues?q=${encodeURIComponent(
          `repo:${WINGET_REPO} is:pr is:open ${GREEN_MOD_FILTER} label:New-Package`
        )}&sort=created&order=asc&per_page=40`,
        { headers },
        { slimPulls: true }
      ),
      fetchJsonSafe<GitHubSearchResponse>(
        `https://api.github.com/search/issues?q=${encodeURIComponent(
          `repo:${WINGET_REPO} is:pr is:merged label:New-Package merged:>=${since7dIso}`
        )}&sort=updated&order=desc&per_page=100`,
        { headers },
        { slimPulls: true }
      )
    ]);

    const newestOpen = newestOpenData ?? [];
    const closedPrs = closedData ?? [];
    const headUpdates = headUpdatesJson?.items ?? [];
    const headNewPkgs = headNewPkgJson?.items ?? [];
    const mergedNewPkg7dItems = mergedNewPkg7dJson?.items ?? [];

    const pkgLookupStmt = cat.db.prepare(`SELECT name, latest_version FROM packages WHERE id = ?`);
    const lookupPublished = (pkgId: string) => {
      const row = pkgLookupStmt.get(pkgId) as
        | { name: string; latest_version: string }
        | undefined;
      return row ?? null;
    };

    const counts = { ...telemetry.counts };
    const pages = [headUpdatesJson, headNewPkgJson, mergedNewPkg7dJson];
    const usable = (page: GitHubSearchResponse | null) =>
      !!page && !page.incomplete_results && Array.isArray(page.items) && Number.isSafeInteger(page.total_count);
    const complete = telemetry.dailySeries.length === 7 && pages.every(usable) &&
      Array.isArray(newestOpenData) && Array.isArray(closedData);
    if (!complete && hasComplete) throw new UpstreamUnavailable();
    if (counts.opened24h === null) {
      if (!pages.every(usable)) throw new UpstreamUnavailable();
      counts.moderatorUpdate = headUpdatesJson!.total_count!;
      counts.moderatorNewPkg = headNewPkgJson!.total_count!;
      counts.mergedNewPkg7d = mergedNewPkg7dJson!.total_count!;
      counts.blocked = Math.max(0, counts.totalOpen - counts.validating -
        counts.moderatorUpdate - counts.moderatorNewPkg - counts.openApproved);
    }

    const updateHourlyRate = Number(
      Math.max(0, (counts.merged24h - counts.mergedNewPkg24h) / 24).toFixed(1)
    );
    const newPkg7dDailyRate = Number((counts.mergedNewPkg7d / 7).toFixed(1));
    const newPkg30dDailyRate = Number((counts.mergedNewPkg30d / 30).toFixed(1));
    const newPkgDailyRate = Math.round((newPkg7dDailyRate + newPkg30dDailyRate) / 2);

    const byPrNum = new Map<number, InflightPrItem>();

    // Head of Update Fast Lane
    headUpdates.forEach((pr, idx) => {
      const rank = idx + 1;
      const total = Math.max(counts.moderatorUpdate, headUpdates.length);
      const eta = computeEtaRange({
        stage: 'moderator',
        lane: 'update',
        rank,
        updateHourlyRate,
        newPkg7dDailyRate,
        newPkg30dDailyRate
      });
      byPrNum.set(
        pr.number,
        mapRawRestPrToItem(pr, lookupPublished, false, {
          rank,
          laneTotal: total,
          etaMinutes: eta.estimatedWaitMinutes,
          etaMinMinutes: eta.etaMinMinutes,
          etaMaxMinutes: eta.etaMaxMinutes,
          etaConfidence: eta.etaConfidence
        })
      );
    });

    // Head of New-Package Slow Lane
    headNewPkgs.forEach((pr, idx) => {
      const rank = idx + 1;
      const total = Math.max(counts.moderatorNewPkg, headNewPkgs.length);
      const eta = computeEtaRange({
        stage: 'moderator',
        lane: 'newpkg',
        rank,
        updateHourlyRate,
        newPkg7dDailyRate,
        newPkg30dDailyRate
      });
      byPrNum.set(
        pr.number,
        mapRawRestPrToItem(pr, lookupPublished, false, {
          rank,
          laneTotal: total,
          etaMinutes: eta.estimatedWaitMinutes,
          etaMinMinutes: eta.etaMinMinutes,
          etaMaxMinutes: eta.etaMaxMinutes,
          etaConfidence: eta.etaConfidence
        })
      );
    });

    // Newest Open PRs
    let tailNewPkgOffset = 0;
    let tailUpdateOffset = 0;
    for (const pr of newestOpen) {
      if (byPrNum.has(pr.number)) continue;
      const base = mapRawRestPrToItem(pr, lookupPublished, false);
      if (base.stage === 'moderator') {
        if (base.lane === 'newpkg') {
          const approxRank = counts.moderatorNewPkg > tailNewPkgOffset ? counts.moderatorNewPkg - tailNewPkgOffset : null;
          tailNewPkgOffset++;
          base.queueRank = approxRank;
          base.rankSource = approxRank ? 'estimated' : 'unknown';
          base.laneTotal = counts.moderatorNewPkg;
        } else {
          const approxRank = counts.moderatorUpdate > tailUpdateOffset ? counts.moderatorUpdate - tailUpdateOffset : null;
          tailUpdateOffset++;
          base.queueRank = approxRank;
          base.rankSource = approxRank ? 'estimated' : 'unknown';
          base.laneTotal = counts.moderatorUpdate;
        }
      } else if (base.stage === 'validating') {
        base.laneTotal = counts.validating;
      } else if (base.stage === 'publishing') {
        base.laneTotal = counts.openApproved;
      } else {
        base.laneTotal = counts.blocked;
      }

      const eta = computeEtaRange({
        stage: base.stage,
        lane: base.lane,
        rank: base.queueRank,
        updateHourlyRate,
        newPkg7dDailyRate,
        newPkg30dDailyRate
      });
      base.estimatedWaitMinutes = eta.estimatedWaitMinutes;
      base.etaMinMinutes = eta.etaMinMinutes;
      base.etaMaxMinutes = eta.etaMaxMinutes;
      base.etaConfidence = eta.etaConfidence;
      byPrNum.set(pr.number, base);
    }

    // Recent Merged PRs + Newly Added Packages
    // Note: /pulls?state=closed&sort=updated orders by updated_at (so comments on month-old PRs bubble up).
    // Always re-sort strictly by merged_at DESC so feeds reflect genuine recent merges!
    const nowMs = Date.now();
    const mergedRaw = closedPrs
      .filter((p) => Boolean(p.merged_at))
      .sort((a, b) => Date.parse(b.merged_at ?? '') - Date.parse(a.merged_at ?? ''));
    const recentMergedPrs: RecentMergedPrItem[] = [];

    for (const pr of mergedRaw) {
      if (!pr.merged_at) continue;
      const item = mapMergedPrItem(pr, lookupPublished);
      recentMergedPrs.push(item);

      if (item.lane !== 'removal' && !byPrNum.has(pr.number) && (nowMs - Date.parse(pr.merged_at)) / 60000 <= 50) {
        const pub = lookupPublished(item.packageId);
        if (publicationOf({ ...item, publishedVersion: pub?.latest_version ?? null }, nowMs) === 'pending') {
          const eta = computeEtaRange({
            stage: 'publishing',
            lane: item.lane,
            rank: null,
            updateHourlyRate
          });
          byPrNum.set(
            pr.number,
            mapRawRestPrToItem(pr, lookupPublished, true, {
              rank: null,
              laneTotal: counts.openApproved + 1,
              etaMinutes: eta.estimatedWaitMinutes,
              etaMinMinutes: eta.etaMinMinutes,
              etaMaxMinutes: eta.etaMaxMinutes,
              etaConfidence: eta.etaConfidence
            })
          );
        }
      }
    }

    const newlyAddedMap = new Map<string, RecentMergedPrItem>();
    for (const pr of mergedNewPkg7dItems) {
      const mapped = mapMergedPrItem(pr, lookupPublished, 'newpkg');
      if (
        isValidWinGetPackageId(mapped.packageId) &&
        mapped.lane !== 'removal' &&
        !newlyAddedMap.has(mapped.packageId.toLowerCase())
      ) {
        newlyAddedMap.set(mapped.packageId.toLowerCase(), mapped);
      }
    }
    for (const item of recentMergedPrs) {
      if (
        item.lane === 'newpkg' &&
        isValidWinGetPackageId(item.packageId) &&
        !newlyAddedMap.has(item.packageId.toLowerCase())
      ) {
        newlyAddedMap.set(item.packageId.toLowerCase(), item);
      }
    }
    const newlyAddedPrs = Array.from(newlyAddedMap.values())
      .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
      .slice(0, 8);

    const dailySeries = telemetry.dailySeries;

    // Deduplicate multi-locale batch bursts (e.g. 60+ Mozilla.Firefox.<locale> PRs merged at once)
    // and exclude 'removal' PRs so a single stalled batch never skews fast-lane p50 to days.
    const seenUpdateFamily = new Set<string>();
    const updateWaits: number[] = [];
    for (const r of recentMergedPrs) {
      if (r.lane !== 'update') continue;
      const parts = r.packageId.split('.');
      const familyKey =
        parts.length >= 3
          ? `${parts[0]}.${parts[1]}@${r.targetVersion ?? ''}`
          : `${r.packageId}@${r.targetVersion ?? ''}`;
      if (seenUpdateFamily.has(familyKey)) continue;
      seenUpdateFamily.add(familyKey);
      updateWaits.push(r.waitMinutes);
    }
    // Count real merges once per PR, independently of the eight home-page cards.
    // Search results nest merged_at in pull_request. Neither closed_at nor
    // updated_at establishes that a PR actually merged.
    const newPackageDurations = new Map<number, number>();
    const recentNumbers = new Set(recentMergedPrs.filter(pr => pr.lane === 'newpkg').map(pr => pr.prNumber));
    const knownMerges = mergedNewPkg7dJson && usable(mergedNewPkg7dJson) ? mergedNewPkg7dItems : [];
    for (const pr of [...knownMerges, ...mergedRaw.filter(pr => recentNumbers.has(pr.number))]) {
      if (!Number.isSafeInteger(pr.number) || pr.number <= 0 || pr.state !== 'closed') continue;
      const merged = Date.parse(pr.merged_at ?? pr.pull_request?.merged_at ?? '');
      const elapsed = merged - Date.parse(pr.created_at);
      if (merged <= nowMs && merged > nowMs - 7 * 86400_000 && elapsed > 0 && Number.isFinite(elapsed)) {
        newPackageDurations.set(pr.number, Math.max(1, Math.round(elapsed / 1000)));
      }
    }
    const newPkgDurationsSeconds = [...newPackageDurations.values()].sort((a, b) => a - b);
    const newPkgWaits = newPkgDurationsSeconds.map(seconds => Math.max(1, Math.round(seconds / 60)));

    const snapshot: PrSnapshot = {
      complete,
      updateSamples: updateWaits.length,
      newPkgSamples: newPkgDurationsSeconds.length,
      newPkgDurationsSeconds,
      syncedAt: new Date().toISOString(),
      fetchedAtMs: Date.now(),
      globalCounts: counts,
      inflightPrs: Array.from(byPrNum.values()),
      recentMergedPrs,
      newlyAddedPrs,
      dailySeries,
      updateHourlyRate,
      newPkgDailyRate,
      newPkg7dDailyRate,
      newPkg30dDailyRate,
      p50UpdateMinutes: updateWaits.length > 0 ? computePercentile(updateWaits, 50) : 0,
      p90UpdateMinutes: updateWaits.length > 0 ? computePercentile(updateWaits, 90) : 0,
      p50NewPkgMinutes: newPkgWaits.length > 0 ? computePercentile(newPkgWaits, 50) : 0,
      p90NewPkgMinutes: newPkgWaits.length > 0 ? computePercentile(newPkgWaits, 90) : 0
    };

    metric('pulse.pr_sync', 1, { outcome: complete ? 'success' : 'partial' });
    metric('pulse.pr_sync.duration_ms', Math.round(performance.now() - startedAt));
    return snapshot;
  } catch (err) {
    metric('pulse.pr_sync', 1, { outcome: 'error' });
    if (!(err instanceof UpstreamUnavailable)) console.error('PR sync failed', err);
    throw new UpstreamUnavailable();
  }
}
