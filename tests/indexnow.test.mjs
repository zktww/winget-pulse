import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { runIndexNow } from '../scripts/submit-indexnow.mjs';
import { indexNowPages, indexNowRoutes } from '../src/server/indexnow.ts';

const origin = 'https://example.test';
const key = 'public-key-001';

function sandbox() {
  const directory = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'winget-indexnow-'));
  onTestFinished(() => directory.remove());
  const baseline = path.join(directory.path, 'baseline.json');
  const posts = [];
  const manifest = {
    schema: 1, catalogLastModified: '2026-10-02T00:00:00Z', totalPackages: 2,
    packages: { 'Sample.A': '1', 'Sample.B': '2' }, pages: indexNowPages({})
  };
  const request = async (url, opts) => {
    if (url === origin + '/api/indexnow/manifest') return Response.json(manifest);
    if (url === origin + '/' + key + '.txt') return new Response(key);
    expect(url).toBe('https://api.indexnow.org/indexnow');
    expect(opts.method).toBe('POST');
    posts.push(JSON.parse(opts.body));
    return new Response(null, { status: 202 });
  };
  const run = options => runIndexNow({ baseline, origin, key, request, ...options });
  return { baseline, manifest, posts, request, run };
}

it('provides only public package versions and content fingerprints from the running catalog', async () => {
  const { run } = sandbox();
  const request = async () => indexNowRoutes.request('/api/indexnow/manifest');
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get('CDN-Cache-Control')).toContain('s-maxage=');
  const manifest = await response.json();
  expect(Object.keys(manifest).sort()).toEqual(['catalogLastModified', 'packages', 'pages', 'schema', 'totalPackages']);
  expect(manifest.totalPackages).toBe(Object.keys(manifest.packages).length);
  expect(manifest.packages['Git.Git']).toBeTruthy();
  expect(manifest.pages['/guides/git-for-windows']).toBeTruthy();
  const updated = indexNowPages({ ...manifest.packages, 'Git.Git': 'new' });
  expect(updated['/guides/git-for-windows']).not.toBe(manifest.pages['/guides/git-for-windows']);
  expect(updated['/pack?preset=fullstack-dev']).not.toBe(manifest.pages['/pack?preset=fullstack-dev']);
  expect(updated['/queue']).toBe(manifest.pages['/queue']);
  expect(updated['/updates']).toBe(manifest.pages['/updates']);
  expect(await run({ request })).toEqual([]);
});

it('never submits on bootstrap or dry run and sends only added, changed and removed URLs', async () => {
  const { run, posts, manifest, baseline } = sandbox();
  expect(await run()).toEqual([]);
  expect(fs.existsSync(baseline)).toBe(false);
  await run({ submit: true });
  expect(posts).toHaveLength(0);
  const original = fs.readFileSync(baseline, 'utf8');
  manifest.packages = { 'Sample.A': '2', 'Example.C++': '1' };
  manifest.pages['/guides/git-for-windows'] = 'b'.repeat(64);
  const expected = ['/guides/git-for-windows', '/p/Sample.A', '/p/Sample.B', '/p/Example.C%2B%2B'];
  expect(await run()).toEqual(expected);
  expect(posts).toHaveLength(0);
  expect(fs.readFileSync(baseline, 'utf8')).toBe(original);
  await run({ submit: true });
  await run({ submit: true });
  expect(posts).toEqual([{ host: 'example.test', key, keyLocation: origin + '/' + key + '.txt',
    urlList: expected.map(route => origin + route) }]);
});

it('does not overwrite a successful baseline on a failed batch, stale snapshot or invalid manifest', async () => {
  const { run, request, posts, manifest, baseline } = sandbox();
  await run({ submit: true });
  const original = fs.readFileSync(baseline, 'utf8');
  for (let i = 0; i < 10_001; i++) manifest.packages['Extra.' + i] = '1';
  manifest.totalPackages = Object.keys(manifest.packages).length;
  await expect(run({
    submit: true,
    request: (url, opts) => posts.length ? new Response(null, { status: 429 }) : request(url, opts)
  })).rejects.toThrow('HTTP 429');
  expect(posts[0].urlList).toHaveLength(10_000);
  manifest.catalogLastModified = '2025-10-02T00:00:00Z';
  await expect(run({ submit: true })).rejects.toThrow('predates');
  manifest.pages['//other.test'] = 'a'.repeat(64);
  await expect(run({ submit: true })).rejects.toThrow('Invalid public page entry');
  expect(fs.readFileSync(baseline, 'utf8')).toBe(original);
});
