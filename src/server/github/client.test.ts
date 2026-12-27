import { afterEach, describe, expect, it, vi } from 'vitest';
import { getGitHubProxy, githubFetch, resolveGitHubRequest } from './client';
import { fetchManifestFileWithMirrors } from '../manifest-fetcher';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('GitHub proxy configuration and header isolation', () => {
  it('leaves URL and RequestInit untouched when proxy env vars are unset', () => {
    vi.stubEnv('PULSE_GITHUB_PROXY_URL', '');
    vi.stubEnv('PULSE_GITHUB_PROXY_KEY', '');
    const signal = AbortSignal.timeout(1000);
    const init: RequestInit = { headers: { Accept: 'application/json' }, signal };
    const [targetUrl, targetInit] = resolveGitHubRequest(
      'https://api.github.com/repos/microsoft/winget-pkgs/pulls?per_page=100',
      init,
      { slimPulls: true }
    );
    expect(targetUrl).toBe('https://api.github.com/repos/microsoft/winget-pkgs/pulls?per_page=100');
    expect(targetInit).toBe(init);
  });

  it.each([
    'http://pulse-gh.zktww.cn',
    'https://user:pass@pulse-gh.zktww.cn',
    'https://pulse-gh.zktww.cn/subpath',
    'https://pulse-gh.zktww.cn?foo=1',
    'https://api.github.com',
    'https://raw.githubusercontent.com'
  ])('rejects unsafe or self-referential proxy origin %s', (badUrl) => {
    vi.stubEnv('PULSE_GITHUB_PROXY_URL', badUrl);
    vi.stubEnv('PULSE_GITHUB_PROXY_KEY', 'fixture-proxy-secret');
    expect(getGitHubProxy()).toBeNull();
  });

  it('rewrites api.github.com requests to the proxy origin and never leaks proxy keys to other hosts', async () => {
    vi.stubEnv('PULSE_GITHUB_PROXY_URL', 'https://pulse-gh.zktww.cn/');
    vi.stubEnv('PULSE_GITHUB_PROXY_KEY', 'fixture-proxy-secret');
    const fetcher = vi.fn(async () => Response.json([]));
    vi.stubGlobal('fetch', fetcher);

    const signal = AbortSignal.timeout(2000);
    await githubFetch(
      'https://api.github.com/repos/microsoft/winget-pkgs/pulls?state=closed&per_page=100',
      { headers: { Authorization: 'Bearer gh-test' }, signal },
      { slimPulls: true }
    );

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe('https://pulse-gh.zktww.cn/repos/microsoft/winget-pkgs/pulls?state=closed&per_page=100');
    expect(calledInit.signal).toBe(signal);
    const headers = new Headers(calledInit.headers);
    expect(headers.get('X-Pulse-Proxy-Key')).toBe('fixture-proxy-secret');
    expect(headers.get('X-Pulse-Slim-Pulls')).toBe('1');
    expect(headers.get('Authorization')).toBe('Bearer gh-test');

    // Non-GitHub storage URLs must never be rewritten or receive X-Pulse-Proxy-Key
    const [storageUrl, storageInit] = resolveGitHubRequest(
      'https://sample.blob.core.windows.net/artifact.zip?sig=1',
      { headers: { Authorization: 'Bearer should-not-exist' }, redirect: 'error' }
    );
    expect(storageUrl).toBe('https://sample.blob.core.windows.net/artifact.zip?sig=1');
    expect(new Headers(storageInit?.headers).has('X-Pulse-Proxy-Key')).toBe(false);

    // Anonymous GitHub probes must bypass shared edge egress IPs and never attach X-Pulse-Proxy-Key
    const anonInit: RequestInit = { headers: { Accept: 'application/vnd.github+json' } };
    const [anonUrl, anonTargetInit] = resolveGitHubRequest(
      'https://api.github.com/repos/git-for-windows/git/releases/latest',
      anonInit
    );
    expect(anonUrl).toBe('https://api.github.com/repos/git-for-windows/git/releases/latest');
    expect(anonTargetInit).toBe(anonInit);
  });

  it('tries direct jsDelivr first when proxy is configured, then /_raw on the proxy without leaking proxy headers to public mirrors', async () => {
    vi.stubEnv('PULSE_GITHUB_PROXY_URL', 'https://pulse-gh.zktww.cn');
    vi.stubEnv('PULSE_GITHUB_PROXY_KEY', 'fixture-proxy-secret');
    const calls: Array<{ url: string; key: string | null }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, key: new Headers(init?.headers).get('X-Pulse-Proxy-Key') });
        if (url.startsWith('https://cdn.jsdelivr.net/')) {
          return new Response(null, { status: 404 });
        }
        if (url.startsWith('https://pulse-gh.zktww.cn/')) {
          return new Response(null, { status: 502 });
        }
        return new Response('PackageIdentifier: Git.Git\n', { status: 200 });
      })
    );

    const yaml = await fetchManifestFileWithMirrors('microsoft/winget-pkgs', 'Git.Git', '2.49.0', 'Git.Git.yaml');
    expect(yaml).toContain('PackageIdentifier: Git.Git');
    expect(calls[0]).toEqual({
      url: 'https://cdn.jsdelivr.net/gh/microsoft/winget-pkgs@master/manifests/g/Git/Git/2.49.0/Git.Git.yaml',
      key: null
    });
    expect(calls[1]).toEqual({
      url: 'https://pulse-gh.zktww.cn/_raw/microsoft/winget-pkgs/master/manifests/g/Git/Git/2.49.0/Git.Git.yaml',
      key: 'fixture-proxy-secret'
    });
    expect(calls[2]?.url).toContain('https://raw.githubusercontent.com/');
    expect(calls[2]?.key).toBeNull();
  });
});
