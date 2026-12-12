#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { unzipSync } from 'fflate';

const CDN_URL =
  process.env.WINGET_CDN_MSIX_URL || 'https://cdn.winget.microsoft.com/cache/source2.msix';
const SITE_ORIGIN = (process.env.SITE_ORIGIN || 'https://winget.zktww.cn').replace(/\/+$/, '');
const SITEMAP_SHARD_SIZE = 5000;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const SITEMAPS_DIR = path.join(PUBLIC_DIR, 'sitemaps');
const TMP_MSIX = path.resolve(process.cwd(), 'tmp', 'source2.msix');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(SITEMAPS_DIR, { recursive: true });

function escXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function inferCategory(id, name, tags) {
  const h = `${id} ${name} ${tags.join(' ')}`.toLowerCase();
  if (
    /\b(git|sdk|cli|ide|code|compiler|python|node|nodejs|rust|golang|java|dotnet|docker|kubernetes|k8s|terminal|shell|vim|neovim|vscode|cursor|jetbrains|adb|postman|database|sql|postgres|redis|api|devtools|developer|programming)\b/.test(
      h
    )
  ) {
    return 'dev';
  }
  if (
    /\b(note|notes|markdown|office|pdf|document|obsidian|notion|logseq|todo|calendar|mail|email|chat|slack|discord|teams|zoom|writing|ebook|calibre|productivity|anki|mindmap)\b/.test(
      h
    )
  ) {
    return 'productivity';
  }
  if (
    /\b(video|audio|music|media|player|vlc|obs|ffmpeg|spotify|photo|image|blender|gimp|krita|inkscape|davinci|design|font|streaming|recorder|camera)\b/.test(
      h
    )
  ) {
    return 'media';
  }
  if (
    /\b(zip|7zip|archive|browser|chrome|firefox|edge|brave|zen|vpn|proxy|network|ssh|ftp|system|powertoys|driver|clean|monitor|cpu|gpu|disk|backup|password|bitwarden|keepass|security|antivirus|utility|utilities|launcher|clipboard|screenshot)\b/.test(
      h
    )
  ) {
    return 'utility';
  }
  return 'other';
}

async function main() {
  console.log('[prepare-catalog] Fetching Microsoft WinGet CDN source2.msix metadata...');
  const headRes = await fetch(CDN_URL, {
    method: 'HEAD',
    headers: { 'User-Agent': 'WinGet-Pulse-Build/0.2' }
  });
  const etag = (headRes.headers.get('etag') ?? '').replace(/"/g, '');
  const lastModified = headRes.headers.get('last-modified') ?? new Date().toUTCString();
  const sourceVersion = headRes.headers.get('x-ms-meta-sourceversion') ?? 'live';

  let msixBytes;
  if (fs.existsSync(TMP_MSIX)) {
    console.log('[prepare-catalog] Reusing local tmp/source2.msix cache...');
    msixBytes = new Uint8Array(fs.readFileSync(TMP_MSIX));
  } else {
    console.log('[prepare-catalog] Downloading source2.msix (~4.1 MB)...');
    const res = await fetch(CDN_URL, {
      headers: { 'User-Agent': 'WinGet-Pulse-Build/0.2' }
    });
    if (!res.ok) throw new Error(`Failed to download source2.msix: HTTP ${res.status}`);
    msixBytes = new Uint8Array(await res.arrayBuffer());
  }

  const extracted = unzipSync(msixBytes, {
    filter: (f) => f.name === 'Public/index.db'
  });
  const indexBytes = extracted['Public/index.db'];
  if (!indexBytes) throw new Error('Public/index.db missing inside source2.msix');

  const rawDb = new DatabaseSync(':memory:');
  rawDb.deserialize(indexBytes);

  const pkgRows = rawDb
    .prepare(`SELECT rowid, id, name, moniker, latest_version FROM packages ORDER BY rowid ASC`)
    .all();
  const tagMapRows = rawDb
    .prepare(`SELECT m.package AS pkg_rowid, t.tag AS tag FROM tags2_map m JOIN tags2 t ON t.rowid = m.tag`)
    .all();
  const cmdMapRows = rawDb
    .prepare(
      `SELECT m.package AS pkg_rowid, c.command AS cmd FROM commands2_map m JOIN commands2 c ON c.rowid = m.command`
    )
    .all();
  let normNameRows = [];
  let normPubRows = [];
  try {
    normNameRows = rawDb
      .prepare(`SELECT package AS pkg_rowid, norm_name AS val FROM norm_names2`)
      .all();
    normPubRows = rawDb
      .prepare(`SELECT package AS pkg_rowid, norm_publisher AS val FROM norm_publishers2`)
      .all();
  } catch {
    // Older/custom index without norm_names2 / norm_publishers2
  }
  rawDb.close();

  const tagsByRow = new Map();
  const allTagsByRow = new Map();
  for (const r of tagMapRows) {
    let uiArr = tagsByRow.get(r.pkg_rowid);
    if (!uiArr) {
      uiArr = [];
      tagsByRow.set(r.pkg_rowid, uiArr);
    }
    if (uiArr.length < 12) uiArr.push(r.tag);

    let fullArr = allTagsByRow.get(r.pkg_rowid);
    if (!fullArr) {
      fullArr = [];
      allTagsByRow.set(r.pkg_rowid, fullArr);
    }
    if (fullArr.length < 64) fullArr.push(r.tag);
  }

  const cmdsByRow = new Map();
  for (const r of cmdMapRows) {
    let arr = cmdsByRow.get(r.pkg_rowid);
    if (!arr) {
      arr = [];
      cmdsByRow.set(r.pkg_rowid, arr);
    }
    if (arr.length < 16) arr.push(r.cmd);
  }

  const normNamesByRow = new Map();
  for (const r of normNameRows) {
    if (!r.val) continue;
    let arr = normNamesByRow.get(r.pkg_rowid);
    if (!arr) {
      arr = [];
      normNamesByRow.set(r.pkg_rowid, arr);
    }
    if (arr.length < 16) arr.push(String(r.val).toLowerCase());
  }

  const normPubsByRow = new Map();
  for (const r of normPubRows) {
    if (!r.val) continue;
    let arr = normPubsByRow.get(r.pkg_rowid);
    if (!arr) {
      arr = [];
      normPubsByRow.set(r.pkg_rowid, arr);
    }
    if (arr.length < 8) arr.push(String(r.val).toLowerCase());
  }

  const outDb = new DatabaseSync(':memory:');
  outDb.exec(`
    CREATE TABLE packages (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      publisher TEXT NOT NULL,
      moniker TEXT,
      latest_version TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      commands_json TEXT NOT NULL,
      category TEXT NOT NULL,
      search_blob TEXT NOT NULL
    );
    CREATE INDEX idx_packages_id_nocase ON packages(id COLLATE NOCASE);
    CREATE INDEX idx_packages_publisher ON packages(publisher COLLATE NOCASE);
    CREATE INDEX idx_packages_category ON packages(category);
    CREATE INDEX idx_packages_moniker ON packages(moniker);
    CREATE INDEX idx_packages_all_sort ON packages(
      CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END,
      name COLLATE NOCASE
    );
    CREATE INDEX idx_packages_cat_sort ON packages(
      category,
      CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END,
      name COLLATE NOCASE
    );
    CREATE VIRTUAL TABLE packages_fts USING fts5(
      id,
      name,
      publisher,
      moniker,
      search_blob,
      content='packages',
      content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
  `);

  const insert = outDb.prepare(
    `INSERT INTO packages (id, name, publisher, moniker, latest_version, tags_json, commands_json, category, search_blob)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  outDb.exec('BEGIN');
  for (const p of pkgRows) {
    const publisher = p.id.includes('.') ? p.id.split('.')[0] : 'Community';
    const uiTags = tagsByRow.get(p.rowid) ?? [];
    const allTags = allTagsByRow.get(p.rowid) ?? uiTags;
    const cmds = cmdsByRow.get(p.rowid) ?? [];
    const normNames = normNamesByRow.get(p.rowid) ?? [];
    const normPubs = normPubsByRow.get(p.rowid) ?? [];
    const category = inferCategory(p.id, p.name, allTags);
    const normNameToken = normNames.length > 0 ? `|${normNames.join('|')}|` : '';
    const searchBlob = [normNameToken, ...normPubs, ...allTags, ...cmds].filter(Boolean).join(' ');
    insert.run(
      p.id,
      p.name,
      publisher,
      p.moniker || null,
      p.latest_version,
      JSON.stringify(uiTags),
      JSON.stringify(cmds),
      category,
      searchBlob
    );
  }
  outDb.exec(`INSERT INTO packages_fts(packages_fts) VALUES('rebuild')`);
  outDb.exec('COMMIT');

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
        totalPackages: pkgRows.length,
        builtAt: new Date().toISOString()
      },
      null,
      2
    )
  );

  console.log(
    `[prepare-catalog] Built data/catalog.sqlite (${pkgRows.length} packages, ${(
      serialized.byteLength /
      1024 /
      1024
    ).toFixed(2)} MB).`
  );

  // Pre-generate static /sitemap.txt, /sitemap.xml, and /sitemaps/*.xml for zero-cold-start Edge delivery
  const parsedMod = new Date(lastModified);
  const lastmodDate = Number.isNaN(parsedMod.getTime())
    ? new Date().toISOString().slice(0, 10)
    : parsedMod.toISOString().slice(0, 10);

  // Auto-extract curated preset keys from src/shared/presetPacks.ts so static core.xml & IndexNow stay 100% synced
  const presetSrcPath = path.resolve(process.cwd(), 'src', 'shared', 'presetPacks.ts');
  const presetKeys = [];
  if (fs.existsSync(presetSrcPath)) {
    const presetSrc = fs.readFileSync(presetSrcPath, 'utf8');
    for (const m of presetSrc.matchAll(/\bkey:\s*'([^']+)'/g)) {
      if (m[1]) presetKeys.push(m[1]);
    }
  }

  const sortedIds = pkgRows.map((p) => p.id).sort((a, b) => a.localeCompare(b));
  const coreUrls = [
    `${SITE_ORIGIN}/`,
    `${SITE_ORIGIN}/queue`,
    `${SITE_ORIGIN}/packages`,
    `${SITE_ORIGIN}/pack`,
    ...presetKeys.map((k) => `${SITE_ORIGIN}/pack?preset=${encodeURIComponent(k)}`)
  ];
  const packageUrls = sortedIds.map((id) => `${SITE_ORIGIN}/p/${encodeURIComponent(id)}`);
  const allTxtUrls = [...coreUrls, ...packageUrls];

  fs.writeFileSync(path.join(PUBLIC_DIR, 'sitemap.txt'), `${allTxtUrls.join('\n')}\n`, 'utf8');

  const coreXmlEntries = [
    `  <url><loc>${SITE_ORIGIN}/</loc><lastmod>${lastmodDate}</lastmod></url>`,
    `  <url><loc>${SITE_ORIGIN}/queue</loc><lastmod>${lastmodDate}</lastmod></url>`,
    `  <url><loc>${SITE_ORIGIN}/packages</loc><lastmod>${lastmodDate}</lastmod></url>`,
    `  <url><loc>${SITE_ORIGIN}/pack</loc><lastmod>${lastmodDate}</lastmod></url>`,
    ...presetKeys.map(
      (k) =>
        `  <url><loc>${escXml(`${SITE_ORIGIN}/pack?preset=${encodeURIComponent(k)}`)}</loc><lastmod>${lastmodDate}</lastmod></url>`
    )
  ];
  fs.writeFileSync(
    path.join(SITEMAPS_DIR, 'core.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${coreXmlEntries.join('\n')}\n</urlset>\n`,
    'utf8'
  );

  const shardCount = Math.max(1, Math.ceil(sortedIds.length / SITEMAP_SHARD_SIZE));
  const indexEntries = [
    `  <sitemap><loc>${SITE_ORIGIN}/sitemaps/core.xml</loc><lastmod>${lastmodDate}</lastmod></sitemap>`
  ];

  for (let i = 1; i <= shardCount; i++) {
    const slice = sortedIds.slice((i - 1) * SITEMAP_SHARD_SIZE, i * SITEMAP_SHARD_SIZE);
    const shardXmlUrls = slice.map(
      (id) =>
        `  <url><loc>${escXml(`${SITE_ORIGIN}/p/${encodeURIComponent(id)}`)}</loc><lastmod>${lastmodDate}</lastmod></url>`
    );
    fs.writeFileSync(
      path.join(SITEMAPS_DIR, `packages-${i}.xml`),
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${shardXmlUrls.join('\n')}\n</urlset>\n`,
      'utf8'
    );
    indexEntries.push(
      `  <sitemap><loc>${SITE_ORIGIN}/sitemaps/packages-${i}.xml</loc><lastmod>${lastmodDate}</lastmod></sitemap>`
    );
  }

  fs.writeFileSync(
    path.join(PUBLIC_DIR, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${indexEntries.join('\n')}\n</sitemapindex>\n`,
    'utf8'
  );

  console.log(
    `[prepare-catalog] Generated static public/sitemap.txt (${allTxtUrls.length} URLs) and public/sitemap.xml (${shardCount} package shards).`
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
