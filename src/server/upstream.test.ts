import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareUpstream, upstreamSource, upstreamVersion } from '../shared/upstream';

vi.mock('@vercel/functions', () => ({
  getCache: () => ({ get: async () => undefined, set: async () => {} }),
  metric: () => {}
}));
vi.mock('./store.js', () => ({
  getCatalogBatch: async () => ({
    items: [{ id: 'Git.Git', latestVersion: '2.56.1.2' }],
    catalogUpdatedAt: '2026-12-12T12:00:00Z'
  })
}));

const api = '/api/packages/Git.Git/upstream';
const badge = '/badge/compare/Git.Git.svg';
const release = {
  tag_name: 'v2.56.1.windows.2', published_at: '2026-12-11T23:00:00Z',
  draft: false, prerelease: false,
  html_url: 'https://github.com/git-for-windows/git/releases/tag/v2.56.1.windows.2'
};
const now = Date.parse('2026-12-13T03:00:00Z');

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv('GITHUB_TOKEN', 'fixture-credential');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('upstream release mappings', () => {
  it.each([
    ['Git.Git', 'v2.50.1.windows.1', '2.50.1'],
    ['git.git', 'v2.56.1.windows.2', '2.56.1.2'],
    ['GitHub.cli', 'v2.75.0', '2.75.0'],
    ['Neovim.Neovim', 'v0.13.0', '0.13.0'],
    ['sharkdp.fd', 'v10.2.0', '10.2.0'],
    ['sharkdp.bat', 'v0.25.0', '0.25.0'],
    ['BurntSushi.ripgrep.MSVC', '14.1.1', '14.1.1'],
    ['astral-sh.uv', '0.13.15', '0.13.15'],
    ['jqlang.jq', 'jq-1.8.1', '1.8.1']
  ])('maps only the recognized tag convention for %s', (id, tag, version) => {
    expect(upstreamVersion(id, tag)).toBe(version);
    expect(upstreamVersion(id, tag + '-rc1')).toBeNull();
    expect(upstreamSource(id)?.manifestUrl).toMatch(/^https:\/\/github\.com\/microsoft\/winget-pkgs\/.+\.installer\.yaml$/);
  });

  it('keeps unresolved versions distinct from confirmed matches', () => {
    expect(upstreamVersion('Git.Git', 'v2.56.1')).toBeNull();
    expect(upstreamVersion('GitHub.cli', '2.75.0')).toBeNull();
    expect(upstreamVersion('other.cli', 'v2.75.0')).toBeNull();
    expect(compareUpstream(null, '1.2.3')).toBe('unknown');
    expect(compareUpstream('1.2.3', '1.2.3.0')).toBe('unknown');
    expect(compareUpstream('1.2.3', 'preview')).toBe('unknown');
    expect(compareUpstream('1.2.3', '1.2.10')).toBe('catalog-newer');
    expect(compareUpstream('1.3.0', '1.2.10')).toBe('upstream-newer');
  });
});

describe('upstream API and badge', () => {
  it('does not perform a lookup for arbitrary IDs or GitHub URLs', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const { upstreamRoutes } = await import('./upstream');
    for (const url of ['/api/packages/Other.Git/upstream', '/badge/compare/cli%2Fcli.svg',
      '/api/packages/https%3A%2F%2Fgithub.com%2Fcli%2Fcli/upstream']) {
      expect((await upstreamRoutes.request(url)).status).toBe(404);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('shares a credential-free request across JSON and badge paths and caches the observation', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ...release, body: 'private' }));
    vi.stubGlobal('fetch', fetcher);
    const { upstreamRoutes } = await import('./upstream');
    const [json, image] = await Promise.all([
      upstreamRoutes.request(api + '?repo=other/other'), upstreamRoutes.request(badge.toLowerCase())
    ]);
    expect(json.status).toBe(200);
    const body = await json.json();
    expect(body).toMatchObject({
      source: { repo: 'git-for-windows/git' }, catalogVersion: '2.56.1.2',
      release: { tag: release.tag_name, version: '2.56.1.2', checkedAt: new Date(now).toISOString() },
      stale: false, comparison: 'match'
    });
    expect(JSON.stringify(body)).not.toContain('private');
    expect(image.headers.get('content-type')).toMatch(/image\/svg\+xml/);
    expect(await image.text()).toContain('2.56.1.2 in sync');
    const square = await upstreamRoutes.request('/api' + badge + '?style=flat-square');
    expect(await square.text()).toContain('crispEdges');
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.github.com/repos/git-for-windows/git/releases/latest');
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([{ prerelease: true }, { draft: true }, { tag_name: '<script>' },
    { html_url: 'https://example.org/' }, { published_at: 'invalid' }])(
    'refuses invalid releases and briefly backs off on failure %j', async invalid => {
      const fetcher = vi.fn(async () => Response.json({ ...release, ...invalid }));
      vi.stubGlobal('fetch', fetcher);
      const { upstreamRoutes } = await import('./upstream');
      const json = await upstreamRoutes.request(api);
      expect(json.status).toBe(503);
      expect(json.headers.get('cache-control')).toBe('no-store');
      expect(await (await upstreamRoutes.request(badge)).text()).toContain('unavailable');
      expect(fetcher).toHaveBeenCalledOnce();
    });

  it('keeps the original timestamp and suppresses comparison results on failure, then expires the backup', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(release)).mockRejectedValue(new Error('fixture-credential'));
    vi.stubGlobal('fetch', fetcher);
    const { upstreamRoutes } = await import('./upstream');
    await upstreamRoutes.request(api);
    vi.setSystemTime(now + 16 * 60_000);
    const stale = await upstreamRoutes.request(api);
    expect(stale.headers.get('cache-control')).toBe('no-store');
    expect(await stale.json()).toMatchObject({
      stale: true, comparison: 'unknown', release: { checkedAt: new Date(now).toISOString() }
    });
    const svg = await (await upstreamRoutes.request(badge)).text();
    expect(svg).toContain('stale');
    expect(svg).not.toContain('in sync');
    expect(fetcher).toHaveBeenCalledTimes(2);
    vi.setSystemTime(now + 24 * 60 * 60_000);
    const expired = await upstreamRoutes.request(api);
    expect(expired.status).toBe(503);
    expect(await expired.text()).not.toContain('fixture-credential');
  });
});
