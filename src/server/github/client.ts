import { metric } from '@vercel/functions';

export class UpstreamUnavailable extends Error {
  constructor() { super('GitHub data temporarily unavailable'); }
}

// Hosts with a slower route to api.github.com (e.g. outside Vercel) can widen
// background GitHub timeouts with PULSE_GITHUB_TIMEOUT_SCALE (1-5). Unset keeps
// the Vercel defaults. Never apply this to the badge path's Camo-bound budget.
export function githubTimeout(defaultMs: number): number {
  const scale = Number(process.env.PULSE_GITHUB_TIMEOUT_SCALE);
  return Number.isFinite(scale) && scale > 1 ? Math.round(defaultMs * Math.min(scale, 5)) : defaultMs;
}

export interface GitHubProxyConfig {
  origin: string;
  key: string;
}

export interface GitHubRequestOptions {
  slimPulls?: boolean;
}

export function getGitHubProxy(): GitHubProxyConfig | null {
  const rawUrl = process.env.PULSE_GITHUB_PROXY_URL?.trim();
  const key = process.env.PULSE_GITHUB_PROXY_KEY?.trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash ||
      parsed.hostname === 'api.github.com' ||
      parsed.hostname === 'raw.githubusercontent.com'
    ) {
      return null;
    }
    return { origin: parsed.origin, key };
  } catch {
    return null;
  }
}

export function resolveGitHubRequest(
  url: string,
  init?: RequestInit,
  opts?: GitHubRequestOptions
): [string, RequestInit | undefined] {
  const proxy = getGitHubProxy();
  if (!proxy) return [url, init];
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [url, init];
  }
  if (parsed.origin !== 'https://api.github.com') {
    return [url, init];
  }
  const headers = new Headers(init?.headers);
  // Anonymous GitHub REST probes (which intentionally omit GITHUB_TOKEN) must
  // egress from the host's dedicated IP rather than shared edge Worker IPs.
  if (!headers.has('authorization')) {
    return [url, init];
  }
  headers.set('X-Pulse-Proxy-Key', proxy.key);
  if (opts?.slimPulls) {
    headers.set('X-Pulse-Slim-Pulls', '1');
  }
  return [`${proxy.origin}${parsed.pathname}${parsed.search}`, { ...init, headers }];
}

export function githubFetch(
  url: string,
  init?: RequestInit,
  opts?: GitHubRequestOptions
): Promise<Response> {
  const [targetUrl, targetInit] = resolveGitHubRequest(url, init, opts);
  return fetch(targetUrl, targetInit);
}

export function buildGitHubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function fetchJsonSafe<T>(
  url: string,
  init?: RequestInit,
  opts?: GitHubRequestOptions
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (init?.signal?.aborted) return null;
    try {
      const effectiveInit: RequestInit = init?.signal
        ? init
        : { ...init, signal: AbortSignal.timeout(githubTimeout(3500)) };
      const res = await githubFetch(url, effectiveInit, opts);
      if (!res.ok) {
        metric('pulse.github.failure', 1, { status: String(res.status) });
        return null;
      }
      return (await res.json()) as T;
    } catch {
      if (attempt === 1 || init?.signal?.aborted) return null;
    }
  }
  return null;
}

export async function fetchSearchCountRest(q: string, timeoutMs?: number): Promise<number | null> {
  const init: RequestInit = { headers: buildGitHubHeaders() };
  if (timeoutMs && timeoutMs > 0) {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  const json = await fetchJsonSafe<{total_count?: number; incomplete_results?: boolean}>(
    `https://api.github.com/search/issues?q=${encodeURIComponent(q)}&per_page=1`,
    init,
    { slimPulls: true }
  );
  return !json?.incomplete_results && typeof json?.total_count === 'number' ? json.total_count : null;
}
