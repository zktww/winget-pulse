import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { githubFetch, githubTimeout } from '../github/client.js';
import { ARCHIVE_MAX_AGE_MS, parseEtaArchive, type EtaArchive } from '../../shared/newPackageEta.js';

const REPO = 'zktww/winget-pulse';
const API = `https://api.github.com/repos/${REPO}/actions`;
const WORKFLOW = 'eta-daily.yml';
const ARTIFACT = 'pulse-eta-v1';
const MAX_ZIP = 3 * 1024 * 1024;
const MAX_JSON = 6 * 1024 * 1024;
const CACHE_MS = 30 * 60_000;
const RETRY_MS = 5 * 60_000;

interface Run {
  id: number;
  run_started_at?: string;
  path: string;
  event: string;
  status: string;
  conclusion: string;
  head_branch: string;
  head_sha: string;
  repository: { full_name: string };
  head_repository: { full_name: string };
}

// Source metadata comes from the checked workflow, never from the JSON file.
type VerifiedArchive = EtaArchive & {
  sourceRun?: { id: number; event: string; startedAt: string };
};

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  size_in_bytes: number;
  digest?: string | null;
  workflow_run?: { id: number; head_sha: string; head_branch: string };
}

// Content-Length can be absent or refer to the compressed HTTP body.
async function readBytes(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader || !response.ok || Number(response.headers.get('Content-Length')) > limit) {
    await reader?.cancel();
    throw new Error('Invalid archive response');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error('Archive response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

function trusted(run: Run) {
  return Number.isSafeInteger(run.id) && run.id > 0 &&
    run.repository?.full_name === REPO && run.head_repository?.full_name === REPO &&
    run.path === `.github/workflows/${WORKFLOW}` && run.head_branch === 'main' &&
    run.status === 'completed' && run.conclusion === 'success' &&
    (run.event === 'schedule' || run.event === 'workflow_dispatch');
}

function storageUrl(location: string) {
  const url = new URL(location);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !(/\.blob\.core\.windows\.net$/.test(url.hostname) ||
        /\.actions\.githubusercontent\.com$/.test(url.hostname) ||
        url.hostname === 'objects.githubusercontent.com')) return null;
  return url;
}

async function download(token: string): Promise<VerifiedArchive | null> {
  const signal = AbortSignal.timeout(githubTimeout(5_000));
  const headers = {
    Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
    'User-Agent': 'WinGet-Pulse (+https://winget.zktww.cn)', 'X-GitHub-Api-Version': '2022-11-28'
  };
  async function metadata<T>(path: string): Promise<T> {
    const response = await githubFetch(API + path, { headers, signal, redirect: 'error' });
    return JSON.parse((await readBytes(response, 512 * 1024)).toString('utf8'));
  }

  const { workflow_runs } = await metadata<{ workflow_runs: Run[] }>(
    `/workflows/${WORKFLOW}/runs?branch=main&status=success&per_page=5&exclude_pull_requests=true`
  );
  const run = workflow_runs.filter(trusted).sort((a, b) => b.id - a.id)[0];
  if (!run) return null;
  const started = Date.parse(run.run_started_at ?? '');
  const sourceRun = started > 0 && started <= Date.now()
    ? { id: run.id, event: run.event, startedAt: new Date(started).toISOString() } : undefined;
  // Most probes see the same artifact. Do not redownload and inflate the
  // entire queue again. A rerun of a workflow ID has a new start time.
  if (sourceRun && cached?.sourceRun?.id === run.id && cached.sourceRun.startedAt === sourceRun.startedAt &&
      cached.merges?.durationsSeconds.length && Date.now() - Date.parse(cached.merges.at) < ARCHIVE_MAX_AGE_MS) {
    return cached;
  }
  const { artifacts } = await metadata<{ artifacts: Artifact[] }>(`/runs/${run.id}/artifacts?name=${ARTIFACT}`);
  const archive = artifacts.find(item => item.name === ARTIFACT && item.expired === false);
  if (!archive || !Number.isSafeInteger(archive.id) || archive.id <= 0 ||
      !(archive.size_in_bytes > 0 && archive.size_in_bytes <= MAX_ZIP)) return null;
  const origin = archive.workflow_run;
  if (origin && (origin.id !== run.id || origin.head_branch !== 'main' || origin.head_sha !== run.head_sha)) return null;

  // Only GitHub API requests carry credentials. Fetch the short-lived storage URL separately.
  const redirect = await githubFetch(`${API}/artifacts/${archive.id}/zip`, { headers, signal, redirect: 'manual' });
  await redirect.body?.cancel();
  if (redirect.status !== 302) return null;
  const url = storageUrl(redirect.headers.get('Location') ?? '');
  if (!url) return null;
  const zip = await readBytes(await fetch(url, { signal, redirect: 'error' }), MAX_ZIP);
  if (archive.digest && archive.digest !== 'sha256:' + createHash('sha256').update(zip).digest('hex')) return null;
  let bytes = 0;
  const files = unzipSync(zip, {
    filter(file) {
      if (bytes || file.name !== 'history.json' || file.originalSize < 1 || file.originalSize > MAX_JSON) {
        throw new Error('Unexpected archive contents');
      }
      bytes = file.originalSize;
      return true;
    }
  });
  const history = files['history.json'];
  if (!history || history.length !== bytes) return null;
  const parsed = parseEtaArchive(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(history)));
  return parsed && { ...parsed, sourceRun };
}

// This index is shared by all PRs in one process. Never put the entire roster in a per-PR cache.
let cached: VerifiedArchive | null = null;
let expires = 0;
let nextProbe = 0;
let pending: Promise<VerifiedArchive | null> | undefined;

export async function getEtaArchive({ recheckAgeMs }: { recheckAgeMs?: number } = {}): Promise<VerifiedArchive | null> {
  const token = process.env.ETA_HISTORY_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim();
  if (!token || process.env.VITEST || (process.env.WINGET_REPO && process.env.WINGET_REPO !== 'microsoft/winget-pkgs')) {
    return null;
  }
  // Allow the monitor's one-minute retry to see a recovered GitHub download
  // without invalidating a healthy snapshot or changing normal PR backoff.
  const started = Date.now();
  const probe = recheckAgeMs !== undefined && started >= nextProbe &&
    (!cached?.merges?.durationsSeconds.length || started - Date.parse(cached.merges.at) >= recheckAgeMs);
  if (started < expires && !probe) return cached;
  pending ??= download(token).catch(() => null).then(data => {
    const now = Date.now();
    nextProbe = now + 45_000;
    if (data || !cached || now - Date.parse(cached.days.at(-1)!.at) > ARCHIVE_MAX_AGE_MS) cached = data;
    expires = data
      ? Math.min(now + CACHE_MS, Date.parse(data.days.at(-1)!.at) + ARCHIVE_MAX_AGE_MS)
      : Math.min(now + RETRY_MS, cached ? Date.parse(cached.days.at(-1)!.at) + ARCHIVE_MAX_AGE_MS : Infinity);
    return cached;
  }).finally(() => { pending = undefined; });
  return pending;
}
