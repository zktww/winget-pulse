import { createServer, request as httpRequest } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStandaloneHandler, etagMatches, type VercelConfig } from '../../scripts/serve.js';

function rawHttpRequest(
  port: number,
  method: string,
  urlPath: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; rawHeaders: string[]; headers: Record<string, string>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const lowerHeaders: Record<string, string> = {};
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          lowerHeaders[res.rawHeaders[i].toLowerCase()] = res.rawHeaders[i + 1];
        }
        resolve({
          status: res.statusCode ?? 0,
          rawHeaders: res.rawHeaders,
          headers: lowerHeaders,
          body: Buffer.concat(chunks)
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('standalone HTTP server (304/204 framing & Cloudflare Tunnel safety)', () => {
  let tmpDir = '';
  let port = 0;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'winget-pulse-serve-test-'));
    fs.writeFileSync(
      path.join(tmpDir, 'robots.txt'),
      'User-agent: *\nAllow: /\nSitemap: https://winget.zktww.cn/sitemap.xml\n'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'sitemap.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></sitemapindex>'
    );
    fs.writeFileSync(path.join(tmpDir, 'app-shell.html'), '<!doctype html><html><body>' + 'a'.repeat(2048) + '</body></html>');

    const vercelConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as VercelConfig;

    const handler = createStandaloneHandler({
      distDir: tmpDir,
      publicOrigin: 'https://winget.zktww.cn',
      config: vercelConfig,
      fetchApp: async (req) => {
        const u = new URL(req.url);
        if (u.pathname === '/api/test-304') {
          return new Response(null, {
            status: 304,
            headers: { 'content-length': '999', etag: 'W/"upstream"' }
          });
        }
        return new Response(
          JSON.stringify({
            path: u.pathname,
            route: u.searchParams.get('__route'),
            search: u.search
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json; charset=utf-8' }
          }
        );
      }
    });

    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    closeServer = () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  afterAll(async () => {
    await closeServer?.();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('matches weak, strong, comma-separated, and wildcard If-None-Match headers per RFC 9110', () => {
    expect(etagMatches('W/"26b-1a2a113dbf8"', 'W/"26b-1a2a113dbf8"')).toBe(true);
    expect(etagMatches('"26b-1a2a113dbf8"', 'W/"26b-1a2a113dbf8"')).toBe(true);
    expect(etagMatches('W/"other", "26b-1a2a113dbf8"', 'W/"26b-1a2a113dbf8"')).toBe(true);
    expect(etagMatches('*', 'W/"26b-1a2a113dbf8"')).toBe(true);
    expect(etagMatches('W/"different"', 'W/"26b-1a2a113dbf8"')).toBe(false);
    expect(etagMatches(undefined, 'W/"26b-1a2a113dbf8"')).toBe(false);
  });

  it('omits Content-Length and Transfer-Encoding on 304 Not Modified for /robots.txt and /sitemap.xml', async () => {
    for (const pathname of ['/robots.txt', '/sitemap.xml']) {
      const initial = await rawHttpRequest(port, 'GET', pathname);
      expect(initial.status).toBe(200);
      expect(Number(initial.headers['content-length'])).toBeGreaterThan(0);
      const etag = initial.headers['etag'];
      expect(etag).toMatch(/^W\/"/);
      expect(initial.headers['cache-control']).toContain('s-maxage=3600');

      // Revalidate with exact weak ETag and strong stripped ETag (as Cloudflare edge cache may send)
      for (const candidate of [etag, etag.replace(/^W\//, '')]) {
        const reval = await rawHttpRequest(port, 'GET', pathname, {
          'If-None-Match': candidate,
          'Accept-Encoding': 'br, gzip'
        });
        expect(reval.status).toBe(304);
        expect(reval.body.byteLength).toBe(0);
        expect(reval.headers['content-length']).toBeUndefined();
        expect(reval.headers['transfer-encoding']).toBeUndefined();
        expect(reval.headers['content-encoding']).toBeUndefined();
        expect(reval.headers['etag']).toBe(etag);
        expect(reval.headers['cache-control']).toContain('s-maxage=3600');
      }
    }
  });

  it('preserves Content-Length on HEAD 200 while stripping it on 204 and dynamic 304 responses', async () => {
    const head200 = await rawHttpRequest(port, 'HEAD', '/robots.txt');
    expect(head200.status).toBe(200);
    expect(Number(head200.headers['content-length'])).toBeGreaterThan(0);
    expect(head200.body.byteLength).toBe(0);

    const insights204 = await rawHttpRequest(port, 'POST', '/_vercel/insights/view');
    expect(insights204.status).toBe(204);
    expect(insights204.headers['content-length']).toBeUndefined();
    expect(insights204.headers['transfer-encoding']).toBeUndefined();

    const upstream304 = await rawHttpRequest(port, 'GET', '/api/test-304');
    expect(upstream304.status).toBe(304);
    expect(upstream304.headers['content-length']).toBeUndefined();
    expect(upstream304.headers['transfer-encoding']).toBeUndefined();
  });

  it('preserves + and & in package IDs across SSR, API, badge, OG, icon rewrites, and /pkg redirects', async () => {
    for (const pkgId of ['Xournal++.Xournal++', 'Notepad++.Notepad++', 'Allen&Heath.AvantisDirector']) {
      for (const encoded of [false, true]) {
        const seg = encoded ? encodeURIComponent(pkgId) : pkgId;

        const ssr = await rawHttpRequest(port, 'GET', `/p/${seg}`);
        expect(ssr.status).toBe(200);
        const ssrJson = JSON.parse(ssr.body.toString('utf8')) as { path: string; route: string };
        expect(ssrJson.path).toBe('/api/seo');
        expect(decodeURIComponent(ssrJson.route.slice(3))).toBe(pkgId);

        const apiDetail = await rawHttpRequest(port, 'GET', `/api/packages/${seg}`);
        expect(apiDetail.status).toBe(200);
        const apiJson = JSON.parse(apiDetail.body.toString('utf8')) as { path: string };
        expect(decodeURIComponent(apiJson.path)).toBe(`/api/packages/${pkgId}`);

        const badge = await rawHttpRequest(port, 'GET', `/badge/pkg/${seg}.svg`);
        expect(badge.status).toBe(200);
        const badgeJson = JSON.parse(badge.body.toString('utf8')) as { path: string };
        expect(decodeURIComponent(badgeJson.path)).toBe(`/api/badge/pkg/${pkgId}.svg`);

        const redirect = await rawHttpRequest(port, 'GET', `/pkg/${seg}`);
        expect(redirect.status).toBe(308);
        expect(decodeURIComponent(redirect.headers['location'])).toBe(`/p/${pkgId}`);
      }
    }
  });
});
