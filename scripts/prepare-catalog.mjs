#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildCatalogDbFromMsixBytes } from '../src/server/catalog/builder.ts';

const CDN_URL =
  process.env.WINGET_CDN_MSIX_URL || 'https://cdn.winget.microsoft.com/cache/source2.msix';
const DATA_DIR = path.resolve(process.cwd(), process.argv.includes('--fixture') ? 'tmp/test-data' : 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

async function main() {
  if (typeof DatabaseSync.prototype.deserialize !== 'function') {
    throw new Error('SQLite serialization is required. Use Node.js 26.12.1 or later in the 26.x line.');
  }
  const fixture = process.argv.includes('--fixture');
  if (fixture && process.env.VERCEL) throw new Error('Fixtures are for local tests only');

  const sqlitePath = path.join(DATA_DIR, 'catalog.sqlite');
  const metaPath = path.join(DATA_DIR, 'catalog-meta.json');
  if (!fixture && !process.argv.includes('--force') && fs.existsSync(sqlitePath) && fs.existsSync(metaPath)) {
    try {
      const prevMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const headRes = await fetch(CDN_URL, {
        method: 'HEAD',
        signal: AbortSignal.timeout(10_000),
        headers: { 'User-Agent': 'WinGet-Pulse-Build' }
      });
      const remoteEtag = (headRes.headers.get('etag') ?? '').replace(/"/g, '');
      if (headRes.ok && remoteEtag && prevMeta?.etag === remoteEtag) {
        console.log(`[prepare-catalog] Catalog ETag unchanged (${remoteEtag}, ${prevMeta.totalPackages} packages); reusing ${sqlitePath}.`);
        return;
      }
    } catch {
      // Fall through to full GET download on HEAD failure
    }
  }
  const res = fixture
    ? new Response((await import('../tests/catalog-fixture.mjs')).fixture(), { headers: { etag: 'fixture' } })
    : await fetch(CDN_URL, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'WinGet-Pulse-Build' } });
  if (!res.ok) throw new Error(`Failed to download source2.msix: HTTP ${res.status}`);
  const etag = (res.headers.get('etag') ?? '').replace(/"/g, '');
  const lastModified = res.headers.get('last-modified') ?? new Date().toUTCString();
  const sourceVersion = res.headers.get('x-ms-meta-sourceversion') ?? (fixture ? 'fixture' : 'live');
  const { db: outDb, totalPackages } = buildCatalogDbFromMsixBytes(new Uint8Array(await res.arrayBuffer()));
  const serialized = outDb.serialize();
  outDb.close();

  fs.writeFileSync(path.join(DATA_DIR, 'catalog.sqlite'), serialized);
  fs.writeFileSync(
    path.join(DATA_DIR, 'catalog-meta.json'),
    JSON.stringify(
      {
        etag,
        lastModified,
        sourceVersion,
        totalPackages,
        builtAt: new Date().toISOString()
      },
      null,
      2
    )
  );

  console.log(
    `[prepare-catalog] Built ${DATA_DIR}/catalog.sqlite (${totalPackages} packages, ${(
      serialized.byteLength /
      1024 /
      1024
    ).toFixed(2)} MB).`
  );

  // Copy WASM & WOFF font assets into data/ so Vercel Serverless Function includeFiles ("data/**") always bundles them
  const runtimeAssets = [
    ['node_modules/@resvg/resvg-wasm/index_bg.wasm', 'resvg.wasm'],
    ['node_modules/@fontsource/inter/files/inter-latin-400-normal.woff', 'inter-400.woff'],
    ['node_modules/@fontsource/inter/files/inter-latin-700-normal.woff', 'inter-700.woff'],
    ['node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-600-normal.woff', 'mono-600.woff']
  ];
  for (const [srcRel, destName] of runtimeAssets) {
    const srcPath = path.resolve(process.cwd(), srcRel);
    if (fs.existsSync(srcPath)) {
      fs.copyFileSync(srcPath, path.join(DATA_DIR, destName));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
