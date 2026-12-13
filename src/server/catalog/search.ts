import type { DatabaseSync } from 'node:sqlite';
import type { PackageCategory } from '../../shared/types';

export interface DbPackageRow {
  id: string;
  name: string;
  publisher: string;
  moniker: string | null;
  latest_version: string;
  tags_json: string;
  commands_json: string;
  search_blob: string;
  category: PackageCategory;
}

function sanitizeFtsQuery(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/\bvc\+\+/gi, 'vcredist')
    .replace(/\bc\+\+\s*redist/gi, 'vcredist');
  const tokens = normalized
    .replace(/["'()*^:+-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .slice(0, 5);
  if (tokens.length === 0) return '';
  return tokens
    .map((t) => {
      if (t.toLowerCase() === '7z') {
        return '("7z"* OR "7zip"*)';
      }
      return `"${t}"*`;
    })
    .join(' AND ');
}

function normalizeLookupNameToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s|"%_\\]+/g, '');
}

// The official package ID is the identity of a branch. Resolve these hints against
// this catalog before paginating, keeping unknown variants searchable via FTS.
function numberedBranches(db: DatabaseSync, prefix: string): string[] {
  const matches = db.prepare('SELECT id FROM packages WHERE id LIKE ?').all(prefix + '%');
  return matches
    .map(row => String(row.id))
    .filter(id => /^\d{1,3}$/.test(id.slice(prefix.length)))
    .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)));
}

function preferredIds(db: DatabaseSync, query: string, locale: 'en' | 'zh'): string[] {
  const q = query.toLowerCase().replace(/\s+/g, ' ');
  const python = q.match(/^python(?:\s*3(?:\.(\d{1,3}))?)?$/);
  if (python) {
    return python[1] ? ['Python.Python.3.' + python[1]] : numberedBranches(db, 'Python.Python.3.');
  }
  const node = q.match(/^node(?:\.?js)?(?:[ -]?(lts|\d{1,3}))?$/);
  if (node) {
    const base = 'OpenJS.NodeJS';
    if (node[1]) return [base + '.' + node[1]];
    return [base + '.LTS', base, ...numberedBranches(db, base + '.')];
  }
  if (/^(微信|wechat|weixin)$/.test(q)) return ['Tencent.WeChat.Universal', 'Tencent.WeChat', 'Tencent.WeType'];
  if (/^(微信|wechat) ?[34](?:\.x)?$/.test(q)) {
    // Keep the two IDs distinct, and only boost the requested major if it still matches.
    return db.prepare("SELECT id FROM packages WHERE id IN ('Tencent.WeChat.Universal','Tencent.WeChat') AND latest_version LIKE ?")
      .all(q.includes('4') ? '4.%' : '3.%').map(row => String(row.id));
  }
  if (q === '微信输入法') return ['Tencent.WeType'];
  const firefox = q.match(/^(?:mozilla )?(?:firefox|火狐)(?:[ -]?(esr|dev|developer edition))?(?:[ -]?(中文|简体中文|繁体中文|英文|[a-z]{2,3}(?:-[a-z]{2,4})?))?$/);
  if (!firefox) return [];
  const channel = firefox[1] === 'esr' ? '.ESR' : firefox[1] ? '.DeveloperEdition' : '';
  const lang = firefox[2];
  const base = 'Mozilla.Firefox' + channel;
  if (lang) {
    if (/^(英文|en|en-us)$/.test(lang)) return [base];
    if (/^(中文|简体中文|zh)$/.test(lang)) return [base + '.zh-CN'];
    return [base + '.' + (lang === '繁体中文' ? 'zh-TW' : lang)];
  }
  const suffix = locale === 'zh' ? '.zh-CN' : '';
  const result = [base + suffix, base + (suffix ? '' : '.zh-CN')];
  if (!channel) result.push(base + '.ESR' + suffix, base + '.DeveloperEdition' + suffix);
  return result;
}

interface SearchOptions {
  locale?: 'en' | 'zh';
  category?: string | null;
  publisher?: string | null;
  limit: number;
  offset?: number;
  count?: boolean;
}

export function searchCatalogRows(db: DatabaseSync, q: string, opts: SearchOptions) {
  const { limit, offset = 0, locale = 'en' } = opts;
  const filters: string[] = [];
  const args: string[] = [];
  if (opts.category) {
    filters.push('p.category = ?');
    args.push(opts.category);
  }
  if (opts.publisher) {
    filters.push('p.publisher = ? COLLATE NOCASE');
    args.push(opts.publisher);
  }
  const filterSql = filters.length ? ' AND ' + filters.join(' AND ') : '';
  const priority = preferredIds(db, q, locale);
  if (q.includes('.') && !/\s/.test(q)) priority.unshift(q);
  const first: DbPackageRow[] = [];
  if (priority.length) {
    const lookup = db.prepare(`SELECT p.* FROM packages p WHERE p.id = ? COLLATE NOCASE${filterSql}`);
    for (const id of new Set(priority.map(id => id.toLowerCase()))) {
      const row = lookup.get(id, ...args) as unknown as DbPackageRow | undefined;
      if (row) first.push(row);
    }
  }

  const rows = first.slice(offset, offset + limit);
  const ftsQuery = sanitizeFtsQuery(q);
  if (!ftsQuery || (!opts.count && rows.length === limit)) return { rows, total: first.length };

  // Exclude boosted IDs from both count and fallback to prevent duplicates at page boundaries.
  const omit = first.length ? ` AND p.id NOT IN (${first.map(() => '?').join(',')})` : '';
  const from = `FROM packages_fts f JOIN packages p ON p.rowid = f.rowid
    WHERE packages_fts MATCH ?${filterSql}${omit}`;
  const params = [ftsQuery, ...args, ...first.map(row => row.id)];
  const total = opts.count
    ? first.length + Number(db.prepare(`SELECT COUNT(*) AS cnt ${from}`).get(...params)?.cnt)
    : undefined;
  if (rows.length === limit) return { rows, total };

  const normNameQ = normalizeLookupNameToken(q);
  const safeCmdQ = q.toLowerCase().replace(/["%_\\]/g, '').replace(/\.exe$/i, '');
  const rest = db.prepare(
    `SELECT p.* ${from}
     ORDER BY
       CASE
         WHEN LOWER(p.id) = LOWER(?) THEN 0
         WHEN LOWER(p.moniker) = LOWER(?) THEN 1
         WHEN LOWER(p.name) = LOWER(?) THEN 2
         WHEN ? != '' AND p.search_blob LIKE '%|' || ? || '|%' THEN 3
         WHEN ? != '' AND LOWER(p.commands_json) LIKE '%"' || ? || '"%' THEN 4
         WHEN LOWER(p.id) LIKE LOWER('%.' || ?) THEN 5
         WHEN LOWER(p.name) LIKE LOWER(? || '%') THEN 6
         WHEN ? != '' AND p.search_blob LIKE '%|' || ? || '%|%' THEN 7
         WHEN LOWER(p.id) LIKE LOWER(? || '%') THEN 8
         ELSE 9
       END,
       CASE
         WHEN LOWER(p.publisher) = LOWER(SUBSTR(p.id, INSTR(p.id, '.') + 1)) THEN 0
         WHEN p.moniker IS NOT NULL AND p.moniker != '' THEN 1
         ELSE 2
       END,
       LENGTH(p.name) ASC,
       LENGTH(p.id) ASC,
       bm25(packages_fts, 8.0, 10.0, 4.0, 10.0, 1.5), p.id
     LIMIT ? OFFSET ?`
  ).all(
    ...params,
    q, q, q, normNameQ, normNameQ, safeCmdQ, safeCmdQ, q, q, normNameQ, normNameQ, q,
    limit - rows.length, Math.max(0, offset - first.length)
  ) as unknown as DbPackageRow[];
  return { rows: rows.concat(rest), total };
}
