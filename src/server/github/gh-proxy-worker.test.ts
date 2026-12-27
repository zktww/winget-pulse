import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain ESM Cloudflare Worker module
import worker, { isValidPublicDomain } from '../../../workers/gh-proxy/worker.mjs';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('winget-pulse-gh-proxy Cloudflare Worker', () => {
  const env = { PROXY_TOKEN: 'unit-test-proxy-token' };

  it('validates public domain hostnames and blocks localhost, private IPs, and reserved suffixes', () => {
    expect(isValidPublicDomain('code.visualstudio.com')).toBe(true);
    expect(isValidPublicDomain('balena.io')).toBe(true);
    expect(isValidPublicDomain('localhost')).toBe(false);
    expect(isValidPublicDomain('127.0.0.1')).toBe(false);
    expect(isValidPublicDomain('169.254.169.254')).toBe(false);
    expect(isValidPublicDomain('metadata.internal')).toBe(false);
    expect(isValidPublicDomain('app.local')).toBe(false);
    expect(isValidPublicDomain('https://example.com/path')).toBe(false);
  });

  it('enforces constant-time X-Pulse-Proxy-Key authentication except on /_health', async () => {
    const health = await worker.fetch(new Request('https://pulse-gh.zktww.cn/_health'), env);
    expect(health.status).toBe(200);

    const unauth = await worker.fetch(
      new Request('https://pulse-gh.zktww.cn/_raw/microsoft/winget-pkgs/master/manifests/g/Git/Git/2.49.0/Git.Git.yaml'),
      env
    );
    expect(unauth.status).toBe(401);
  });

  it('attaches Cloudflare edge cache settings on /_raw YAML manifest subrequests', async () => {
    const fetcher = vi.fn(async () => new Response('PackageIdentifier: Git.Git\n', { status: 200 }));
    vi.stubGlobal('fetch', fetcher);

    const res = await worker.fetch(
      new Request(
        'https://pulse-gh.zktww.cn/_raw/microsoft/winget-pkgs/master/manifests/g/Git/Git/2.49.0/Git.Git.yaml',
        { headers: { 'X-Pulse-Proxy-Key': 'unit-test-proxy-token' } }
      ),
      env
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Git.Git');
    const [calledUrl, calledInit] = fetcher.mock.calls[0] as unknown as [string, RequestInit & { cf?: unknown }];
    expect(calledUrl).toBe(
      'https://raw.githubusercontent.com/microsoft/winget-pkgs/master/manifests/g/Git/Git/2.49.0/Git.Git.yaml'
    );
    expect(calledInit.cf).toEqual({
      cacheEverything: true,
      cacheTtlByStatus: { '200-299': 86400, '404': 600 }
    });
  });

  it('relays and edge-caches public domain favicons and GitHub avatars while rejecting invalid targets', async () => {
    const png = new Uint8Array(200).fill(7);
    const fetcher = vi.fn(async (url: string) => {
      if (url.startsWith('https://www.google.com/s2/favicons')) {
        return new Response(null, { status: 404 });
      }
      return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
    });
    vi.stubGlobal('fetch', fetcher);

    const badDomain = await worker.fetch(
      new Request('https://pulse-gh.zktww.cn/_icon/domain?d=127.0.0.1', {
        headers: { 'X-Pulse-Proxy-Key': 'unit-test-proxy-token' }
      }),
      env
    );
    expect(badDomain.status).toBe(400);

    const okDomain = await worker.fetch(
      new Request('https://pulse-gh.zktww.cn/_icon/domain?d=balena.io', {
        headers: { 'X-Pulse-Proxy-Key': 'unit-test-proxy-token' }
      }),
      env
    );
    expect(okDomain.status).toBe(200);
    expect(okDomain.headers.get('content-type')).toBe('image/png');
    expect(fetcher).toHaveBeenCalledTimes(2);

    const okGh = await worker.fetch(
      new Request('https://pulse-gh.zktww.cn/_icon/github?u=microsoft', {
        headers: { 'X-Pulse-Proxy-Key': 'unit-test-proxy-token' }
      }),
      env
    );
    expect(okGh.status).toBe(200);
    expect((fetcher.mock.calls[2] as unknown as [string])[0]).toBe(
      'https://avatars.githubusercontent.com/microsoft?size=128'
    );
  });
});
