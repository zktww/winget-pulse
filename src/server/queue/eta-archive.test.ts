import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const now = Date.parse('2026-12-13T03:00:00Z');
const main = { full_name: 'zktww/winget-pulse' };
const run = {
  id: 765, run_started_at: '', path: '.github/workflows/eta-daily.yml', event: 'schedule', status: 'completed',
  conclusion: 'success', head_branch: 'main', head_sha: 'abc', repository: main, head_repository: main
};
const data = { schema: 1, days: [{ at: new Date(now).toISOString(), prs: [101, 102] }], calibration: null };
const storage = 'https://sample.blob.core.windows.net/observation?sig=test';
const pack = (value: unknown) => Buffer.from(zipSync({ 'history.json': Buffer.from(JSON.stringify(value)) }));
const zip = pack(data);
const artifact = {
  id: 567, name: 'pulse-eta-v1', expired: false, size_in_bytes: zip.length,
  workflow_run: { id: run.id, head_sha: run.head_sha, head_branch: run.head_branch },
  digest: 'sha256:' + createHash('sha256').update(zip).digest('hex')
};

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv('VITEST', undefined);
  vi.stubEnv('WINGET_REPO', undefined);
  vi.stubEnv('GITHUB_TOKEN', 'github-test-token');
  vi.stubEnv('ETA_HISTORY_TOKEN', 'history-test-token');
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function respond(runs = [run], artifacts = [artifact], location = storage, body = zip) {
  return vi.mocked(fetch)
    .mockResolvedValueOnce(Response.json({ workflow_runs: runs }))
    .mockResolvedValueOnce(Response.json({ artifacts }))
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: location } }))
    .mockResolvedValueOnce(new Response(body));
}

describe('daily queue history', () => {
  it('trusts GitHub for run timing, skips unchanged ZIPs, and redownloads on a rerun', async () => {
    const { getEtaArchive } = await import('./eta-archive');
    const valid = { ...run, run_started_at: '2026-12-13T02:59:00Z' };
    const body = pack({ ...data, merges: { at: data.days[0].at, durationsSeconds: [100] },
      sourceRun: { id: 999, startedAt: 'untrusted', token: 'fake' } });
    const file = { ...artifact, size_in_bytes: body.length,
      digest: 'sha256:' + createHash('sha256').update(body).digest('hex') };
    const requests = respond([valid], [file], storage, body);
    const first = await getEtaArchive();
    expect(first?.sourceRun).toEqual({ id: run.id, startedAt: '2026-12-13T02:59:00.000Z', event: 'schedule' });
    vi.setSystemTime(now + 31 * 60_000);
    requests.mockResolvedValueOnce(Response.json({ workflow_runs: [valid] }));
    expect(await getEtaArchive()).toBe(first);
    expect(requests).toHaveBeenCalledTimes(5);
    vi.setSystemTime(now + 62 * 60_000);
    respond([{ ...valid, run_started_at: '2026-12-13T03:45:00Z' }], [file], storage, body);
    const second = await getEtaArchive();
    expect(second?.sourceRun?.startedAt).toBe('2026-12-13T03:45:00.000Z');
    expect(second?.merges?.at).toBe(first?.merges?.at);
    expect(requests).toHaveBeenCalledTimes(9);
  });

  it('shares one read of the latest trusted run and never forwards credentials to storage', async () => {
    const requests = respond([{ ...run, id: 999, event: 'pull_request' },
      { ...run, id: 760 }, { ...run, event: 'workflow_dispatch' }]);
    const { getEtaArchive } = await import('./eta-archive');
    expect(await Promise.all([getEtaArchive(), getEtaArchive()])).toEqual([data, data]);
    expect(await getEtaArchive()).toEqual(data);
    expect(requests).toHaveBeenCalledTimes(4);
    const calls = requests.mock.calls;
    const root = 'https://api.github.com/repos/zktww/winget-pulse/actions';
    expect(calls[0][0]).toContain(root + '/workflows/eta-daily.yml/runs?branch=main&status=success');
    expect(calls[1][0]).toContain(root + '/runs/765/artifacts');
    expect(calls[2][0]).toBe(root + '/artifacts/567/zip');
    expect(String(calls[3][0])).toBe(storage);
    for (const [i, [, init]] of calls.entries()) {
      expect(new Headers(init?.headers).get('Authorization')).toBe(i === 3 ? null : 'Bearer history-test-token');
      expect(init?.redirect).toBe(i === 2 ? 'manual' : 'error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal).toBe(calls[0][1]?.signal);
    }
  });

  it('is isolated in tests, other upstream repos and unauthenticated environments', async () => {
    const { getEtaArchive } = await import('./eta-archive');
    vi.stubEnv('VITEST', 'true');
    expect(await getEtaArchive()).toBeNull();
    vi.stubEnv('VITEST', undefined);
    vi.stubEnv('WINGET_REPO', 'example/repo');
    expect(await getEtaArchive()).toBeNull();
    vi.stubEnv('WINGET_REPO', undefined);
    vi.stubEnv('ETA_HISTORY_TOKEN', ' ');
    vi.stubEnv('GITHUB_TOKEN', undefined);
    expect(await getEtaArchive()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('backs off when unavailable and retries with the fallback credential', async () => {
    vi.stubEnv('ETA_HISTORY_TOKEN', undefined);
    const { getEtaArchive } = await import('./eta-archive');
    vi.mocked(fetch).mockRejectedValueOnce(new Error('connection timed out'));
    expect(await getEtaArchive()).toBeNull();
    vi.setSystemTime(now + 60_000);
    expect(await getEtaArchive()).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
    vi.setSystemTime(now + 300_000);
    const requests = respond();
    expect(await getEtaArchive()).toEqual(data);
    expect(new Headers(requests.mock.calls[1][1]?.headers).get('Authorization')).toBe('Bearer github-test-token');
  });

  it.each([403, 404])('treats missing permission or an unpublished workflow (HTTP %i) as no history', async status => {
    const { getEtaArchive } = await import('./eta-archive');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status }));
    expect(await getEtaArchive()).toBeNull();
    expect(await getEtaArchive()).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not cache an empty first run as a successful result', async () => {
    const { getEtaArchive } = await import('./eta-archive');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ workflow_runs: [] }));
    expect(await getEtaArchive()).toBeNull();
    vi.setSystemTime(now + 300_000);
    respond();
    expect(await getEtaArchive()).toEqual(data);
  });

  it('lets a rate-limited health retry recover before the normal negative cache expires', async () => {
    const { getEtaArchive } = await import('./eta-archive');
    const probe = () => getEtaArchive({ recheckAgeMs: 36 * 3600_000 });
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    expect(await probe()).toBeNull();
    vi.setSystemTime(now + 30_000);
    expect(await probe()).toBeNull();
    vi.setSystemTime(now + 60_000);
    expect(await getEtaArchive()).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
    respond();
    expect(await Promise.all([probe(), probe()])).toEqual([data, data]);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each([
    { head_repository: { full_name: 'another/winget-pulse' } }, { head_branch: 'other' },
    { path: '.github/workflows/unrelated.yml' }, { event: 'pull_request_target' },
    { status: 'in_progress' }, { conclusion: 'failure' }
  ])('rejects unrelated runs %j', async override => {
    const requests = respond([{ ...run, ...override }]);
    const { getEtaArchive } = await import('./eta-archive');
    expect(await getEtaArchive()).toBeNull();
    expect(requests).toHaveBeenCalledOnce();
  });

  it.each([
    { name: 'pulse-eta-state-v1' }, { expired: true }, { size_in_bytes: 20_000_000 },
    { workflow_run: { ...artifact.workflow_run, id: 122 } }
  ])('does not download mismatched artifacts %j', async override => {
    const requests = respond([run], [{ ...artifact, ...override }]);
    const { getEtaArchive } = await import('./eta-archive');
    expect(await getEtaArchive()).toBeNull();
    expect(requests).toHaveBeenCalledTimes(2);
  });

  it.each(['http://test.blob.core.windows.net/snapshot', 'https://elsewhere.test',
    'https://test.blob.core.windows.net.example.org/zip', 'https://user@host.blob.core.windows.net/zip'
  ])('refuses an unexpected redirect to %s', async url => {
    const requests = respond([run], [artifact], url);
    const { getEtaArchive } = await import('./eta-archive');
    expect(await getEtaArchive()).toBeNull();
    expect(requests).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['unexpected digest', () => pack({ ...data, days: [] })],
    ['stream beyond compressed limit', () => Buffer.alloc(4 * 1024 * 1024)],
    ['decompression limit', () => Buffer.from(zipSync({ 'history.json': Buffer.alloc(7 * 1024 * 1024) }))],
    ['different file', () => Buffer.from(zipSync({ 'other.json': Buffer.from('{}') }))],
    ['corrupt zip', () => Buffer.from('not an archive')],
    ['invalid schema', () => pack({ schema: 42 })]
  ] as const)('falls back to null on %s', async (name, body) => {
    const zipData = body();
    const digest = name === 'unexpected digest' ? artifact.digest : 'sha256:' + createHash('sha256').update(zipData).digest('hex');
    respond([run], [{ ...artifact, digest }], storage, zipData);
    const { getEtaArchive } = await import('./eta-archive');
    expect(await getEtaArchive()).toBeNull();
  });

  it('keeps a usable snapshot across a transient failure, bounded by the age limit', async () => {
    const { getEtaArchive } = await import('./eta-archive');
    const { ARCHIVE_MAX_AGE_MS } = await import('../../shared/newPackageEta');
    respond();
    expect(await getEtaArchive()).toEqual(data);
    vi.setSystemTime(now + 31 * 60_000);
    vi.mocked(fetch).mockRejectedValue(new Error('offline'));
    expect(await getEtaArchive()).toEqual(data);
    vi.setSystemTime(now + ARCHIVE_MAX_AGE_MS + 1);
    expect(await getEtaArchive()).toBeNull();
  });

  it('does not extend the freshness of a near-expiry snapshot by the cache duration', async () => {
    const { getEtaArchive } = await import('./eta-archive');
    const { ARCHIVE_MAX_AGE_MS } = await import('../../shared/newPackageEta');
    vi.setSystemTime(now + ARCHIVE_MAX_AGE_MS - 60_000);
    respond();
    expect(await getEtaArchive()).toEqual(data);
    vi.setSystemTime(now + ARCHIVE_MAX_AGE_MS + 60_000);
    respond();
    expect(await getEtaArchive()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(8);
  });
});
