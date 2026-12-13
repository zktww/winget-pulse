#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildCatalogDbFromMsixBytes } from '../src/server/catalog/builder.ts';
import { PRESET_PACKS } from '../src/shared/presetPacks.ts';

const CDN_URL =
  process.env.WINGET_CDN_MSIX_URL || 'https://cdn.winget.microsoft.com/cache/source2.msix';
const SITE_ORIGIN = (process.env.SITE_ORIGIN || 'https://winget.zktww.cn').replace(/\/+$/, '');
const DATA_DIR = path.resolve(process.cwd(), process.argv.includes('--fixture') ? 'tmp/test-data' : 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

async function main() {
  if (typeof DatabaseSync.prototype.deserialize !== 'function') {
    throw new Error('SQLite serialization is required. Use Node.js 26.12.1 or later in the 26.x line.');
  }
  const fixture = process.argv.includes('--fixture');
  if (fixture && process.env.VERCEL) throw new Error('Fixtures are for local tests only');
  const res = fixture
    ? new Response((await import('../tests/catalog-fixture.mjs')).fixture(), { headers: { etag: 'fixture' } })
    : await fetch(CDN_URL, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'WinGet-Pulse-Build' } });
  if (!res.ok) throw new Error(`Failed to download source2.msix: HTTP ${res.status}`);
  const etag = (res.headers.get('etag') ?? '').replace(/"/g, '');
  const lastModified = res.headers.get('last-modified') ?? new Date().toUTCString();
  const sourceVersion = res.headers.get('x-ms-meta-sourceversion') ?? (fixture ? 'fixture' : 'live');
  const { db: outDb, totalPackages } = buildCatalogDbFromMsixBytes(new Uint8Array(await res.arrayBuffer()));
  const sortedIds = outDb.prepare('SELECT id FROM packages ORDER BY id').all().map(p => p.id);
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

  // The deployed sitemap is served from the runtime catalog. This copy is for the IndexNow CLI.
  const presetKeys = PRESET_PACKS.map(p => p.key);
  const coreUrls = [
    `${SITE_ORIGIN}/`,
    `${SITE_ORIGIN}/queue`,
    `${SITE_ORIGIN}/packages`,
    `${SITE_ORIGIN}/pack`,
    ...presetKeys.map((k) => `${SITE_ORIGIN}/pack?preset=${encodeURIComponent(k)}`)
  ];
  const packageUrls = sortedIds.map((id) => `${SITE_ORIGIN}/p/${encodeURIComponent(id)}`);
  const allTxtUrls = [...coreUrls, ...packageUrls];

  fs.mkdirSync('tmp', { recursive: true });
  if (!fixture) fs.writeFileSync('tmp/indexnow-urls.txt', allTxtUrls.join('\n') + '\n');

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

  // On Vercel production builds, ping IndexNow with core & top seed URLs (non-blocking)
  if (process.env.VERCEL_ENV === 'production') {
    const indexNowKey = process.env.INDEXNOW_KEY || 'a4f8b92e1c7d43059e6a8b1f2c3d4e5f';
    const host = new URL(SITE_ORIGIN).host;
    const seedUrls = allTxtUrls.slice(0, 200);
    fetch('https://api.indexnow.org/IndexNow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host,
        key: indexNowKey,
        keyLocation: `${SITE_ORIGIN}/${indexNowKey}.txt`,
        urlList: seedUrls
      })
    })
      .then((r) => console.log(`[prepare-catalog] IndexNow seed ping -> HTTP ${r.status}`))
      .catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
