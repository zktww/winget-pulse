import { DatabaseSync } from 'node:sqlite';
import { unzipSync } from 'fflate';
import { inferPackageCategory } from '../classifier.js';

export function buildCatalogDbFromMsixBytes(msixBytes: Uint8Array): {
  db: DatabaseSync;
  totalPackages: number;
} {
  const extracted = unzipSync(msixBytes, {
    filter: (file) => file.name === 'Public/index.db'
  });
  const indexBytes = extracted['Public/index.db'];
  if (!indexBytes) {
    throw new Error('Public/index.db not found inside source2.msix');
  }

  const rawDb = new DatabaseSync(':memory:');
  rawDb.deserialize(indexBytes);

  const pkgRows = rawDb
    .prepare(`SELECT rowid, id, name, moniker, latest_version FROM packages ORDER BY rowid ASC`)
    .all() as Array<{
    rowid: number;
    id: string;
    name: string;
    moniker: string | null;
    latest_version: string;
  }>;

  const tagMapRows = rawDb
    .prepare(
      `SELECT m.package AS pkg_rowid, t.tag AS tag FROM tags2_map m JOIN tags2 t ON t.rowid = m.tag`
    )
    .all() as Array<{ pkg_rowid: number; tag: string }>;

  const cmdMapRows = rawDb
    .prepare(
      `SELECT m.package AS pkg_rowid, c.command AS cmd FROM commands2_map m JOIN commands2 c ON c.rowid = m.command`
    )
    .all() as Array<{ pkg_rowid: number; cmd: string }>;

  let normNameRows: Array<{ pkg_rowid: number; val: string }> = [];
  let normPubRows: Array<{ pkg_rowid: number; val: string }> = [];
  try {
    normNameRows = rawDb
      .prepare(`SELECT package AS pkg_rowid, norm_name AS val FROM norm_names2`)
      .all() as Array<{ pkg_rowid: number; val: string }>;
    normPubRows = rawDb
      .prepare(`SELECT package AS pkg_rowid, norm_publisher AS val FROM norm_publishers2`)
      .all() as Array<{ pkg_rowid: number; val: string }>;
  } catch {
    // Fallback if upstream index omits norm_names2 / norm_publishers2
  }

  rawDb.close();

  const tagsByRow = new Map<number, string[]>();
  const allTagsByRow = new Map<number, string[]>();
  for (const r of tagMapRows) {
    let uiList = tagsByRow.get(r.pkg_rowid);
    if (!uiList) {
      uiList = [];
      tagsByRow.set(r.pkg_rowid, uiList);
    }
    if (uiList.length < 12) uiList.push(r.tag);

    let fullList = allTagsByRow.get(r.pkg_rowid);
    if (!fullList) {
      fullList = [];
      allTagsByRow.set(r.pkg_rowid, fullList);
    }
    if (fullList.length < 64) fullList.push(r.tag);
  }

  const cmdsByRow = new Map<number, string[]>();
  for (const r of cmdMapRows) {
    let list = cmdsByRow.get(r.pkg_rowid);
    if (!list) {
      list = [];
      cmdsByRow.set(r.pkg_rowid, list);
    }
    if (list.length < 16) list.push(r.cmd);
  }

  const normNamesByRow = new Map<number, string[]>();
  for (const r of normNameRows) {
    if (!r.val) continue;
    let list = normNamesByRow.get(r.pkg_rowid);
    if (!list) {
      list = [];
      normNamesByRow.set(r.pkg_rowid, list);
    }
    if (list.length < 16) list.push(String(r.val).toLowerCase());
  }

  const normPubsByRow = new Map<number, string[]>();
  for (const r of normPubRows) {
    if (!r.val) continue;
    let list = normPubsByRow.get(r.pkg_rowid);
    if (!list) {
      list = [];
      normPubsByRow.set(r.pkg_rowid, list);
    }
    if (list.length < 8) list.push(String(r.val).toLowerCase());
  }

  if (pkgRows.length === 0) throw new Error('Empty source catalog');
  const targetDb = new DatabaseSync(':memory:');
  targetDb.exec(`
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
      name COLLATE NOCASE, id
    );
    CREATE INDEX idx_packages_cat_sort ON packages(
      category,
      CASE WHEN moniker IS NOT NULL AND moniker != '' THEN 0 ELSE 1 END,
      name COLLATE NOCASE, id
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

  const insertStmt = targetDb.prepare(`
    INSERT INTO packages (id, name, publisher, moniker, latest_version, tags_json, commands_json, category, search_blob)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  targetDb.exec('BEGIN');
  for (const p of pkgRows) {
    const publisher = p.id.includes('.') ? p.id.split('.')[0] : 'Community';
    const uiTags = tagsByRow.get(p.rowid) ?? [];
    const allTags = allTagsByRow.get(p.rowid) ?? uiTags;
    const cmds = cmdsByRow.get(p.rowid) ?? [];
    const normNames = normNamesByRow.get(p.rowid) ?? [];
    const normPubs = normPubsByRow.get(p.rowid) ?? [];
    const category = inferPackageCategory(p.id, p.name, allTags);
    const normNameToken = normNames.length > 0 ? `|${normNames.join('|')}|` : '';
    const searchBlob = [normNameToken, ...normPubs, ...allTags, ...cmds].filter(Boolean).join(' ');
    insertStmt.run(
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
  targetDb.exec(`INSERT INTO packages_fts(packages_fts) VALUES('rebuild')`);
  targetDb.exec('COMMIT');

  if (targetDb.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
    targetDb.close();
    throw new Error('Invalid catalog');
  }
  return { db: targetDb, totalPackages: pkgRows.length };
}
