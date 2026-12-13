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

// Derive numbered branches from this snapshot instead of assuming a current release.
function numberedBranches(db: DatabaseSync, prefix: string): string[] {
  const matches = db.prepare('SELECT id FROM packages WHERE id LIKE ?').all(prefix + '%');
  return matches
    .map(row => String(row.id))
    .filter(id => /^\d{1,3}$/.test(id.slice(prefix.length)))
    .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)));
}

// These aliases only change ranking. Exact IDs and other FTS matches remain available.
const aliases = new Map(Object.entries({
  'git': 'Git.Git', 'git for windows': 'Git.Git', 'git bash': 'Git.Git',
  'git bash for windows': 'Git.Git', 'git sdk': 'Git.SDK', 'git for windows sdk': 'Git.SDK',
  'git lfs': 'GitHub.GitLFS', 'github desktop': 'GitHub.GitHubDesktop', 'github cli': 'GitHub.cli',
  'vs code': 'Microsoft.VisualStudioCode', 'vscode': 'Microsoft.VisualStudioCode',
  'vs code insiders': 'Microsoft.VisualStudioCode.Insiders', 'vscode insiders': 'Microsoft.VisualStudioCode.Insiders',
  'windows terminal': 'Microsoft.WindowsTerminal', '微软终端': 'Microsoft.WindowsTerminal',
  'windows 终端': 'Microsoft.WindowsTerminal', 'wt': 'Microsoft.WindowsTerminal',
  'nvm windows': 'AuthorSoftware.NVMWindows', 'nvm for windows': 'AuthorSoftware.NVMWindows',
  'docker desktop': 'Docker.DockerDesktop', 'notepad plus plus': 'Notepad++.Notepad++',
  '谷歌浏览器': 'Google.Chrome', '谷歌 chrome': 'Google.Chrome', 'chrome': 'Google.Chrome',
  '微软浏览器': 'Microsoft.Edge', 'qq': 'Tencent.QQ.NT', 'qq音乐': 'Tencent.QQMusic',
  '百度网盘': 'Baidu.BaiduNetdisk', '哔哩哔哩': 'Bilibili.Bilibili'
}));

// Correct a small set of unambiguous slips only if the original query has no catalog hit.
const corrections = new Map(Object.entries({
  pyhton: 'python', ptyhon: 'python', pyton: 'python', phyton: 'python',
  vscdoe: 'vscode', vsocde: 'vscode', firfox: 'firefox', firefx: 'firefox',
  chorme: 'chrome', 'gogle chrome': 'google chrome', 'docker destop': 'docker desktop'
}));

function correctionFor(db: DatabaseSync, q: string) {
  const replacement = corrections.get(q);
  if (!replacement || db.prepare('SELECT 1 FROM packages_fts WHERE packages_fts MATCH ? LIMIT 1')
    .get(sanitizeFtsQuery(q))) return;
  return replacement;
}

// Version requests must match a published catalog version, not an unrelated tag or
// a different release that happens to use the same rolling package ID.
function versionIntent(q: string) {
  const python = q.match(/^(?:python|py)[ -]?v?(\d{1,3}(?:\.\d+){0,3})(?:\.x)?$/);
  if (python && python[1] !== '3') {
    const [major, minor] = python[1].split('.');
    const branch = major === '3' ? '3.' + minor : major;
    return { version: python[1], ids: ['Python.Python.' + branch] };
  }
  const node = q.match(/^node(?:\.?js)?[ -]?(?:(lts|current)[ -]?)?v?(\d{1,3}(?:\.\d+){0,2})(?:\.x)?(?:[ -]?(lts|current))?$/);
  if (node) {
    const channel = node[1] || node[3];
    const ids = channel ? [channel === 'lts' ? 'OpenJS.NodeJS.LTS' : 'OpenJS.NodeJS']
      : ['OpenJS.NodeJS.' + node[2].split('.')[0], 'OpenJS.NodeJS.LTS', 'OpenJS.NodeJS'];
    return { version: node[2], ids };
  }
  const java = q.match(/^(java|jdk|jre|openjdk|microsoft openjdk|oracle jdk|temurin|corretto)(?:[ -](jdk|jre))?[ -]?v?(\d{1,3}(?:\.\d+){0,3})(?: (jdk|jre))?$/);
  if (java) {
    const [, family, prefix, version, suffix] = java;
    const major = version.split('.')[0];
    const runtime = family === 'jre' || prefix === 'jre' || suffix === 'jre';
    if (runtime && (family.endsWith('jdk') || prefix === 'jdk' || suffix === 'jdk')) return { version, ids: [] };
    const temurin = `EclipseAdoptium.Temurin.${major}.${runtime ? 'JRE' : 'JDK'}`;
    const microsoft = 'Microsoft.OpenJDK.' + major;
    const oracle = 'Oracle.JDK.' + major;
    const corretto = `Amazon.Corretto.${major}.JDK`;
    if (family === 'temurin') return { version, ids: [temurin] };
    if (family === 'microsoft openjdk') return { version, ids: [microsoft] };
    if (family === 'oracle jdk') return { version, ids: [oracle, oracle + '.x64', oracle + '.x86'] };
    if (family === 'corretto') return { version, ids: runtime ? [] : [corretto] };
    if (runtime) return { version, ids: [temurin, `OpenLogic.OpenJDK.${major}.JRE`, `Azul.Zulu.${major}.JRE`] };
    const ids = [microsoft, temurin, corretto, `Azul.Zulu.${major}.JDK`, 'BellSoft.LibericaJDK.' + major];
    if (family !== 'openjdk') ids.push(oracle);
    return { version, ids };
  }
  const dotnet = q.match(/^(?:dotnet|\.net) (sdk|runtime|desktop runtime) (\d{1,3}(?:\.\d+){0,2})$/);
  if (dotnet) {
    const type = dotnet[1] === 'sdk' ? 'SDK' : dotnet[1] === 'runtime' ? 'Runtime' : 'DesktopRuntime';
    return { version: dotnet[2], ids: [`Microsoft.DotNet.${type}.${dotnet[2].split('.')[0]}`] };
  }
  const wechat = q.match(/^(?:微信|wechat|weixin) ?v?(\d{1,3}(?:\.\d+){0,3})(?:\.x)?$/);
  if (wechat) return { version: wechat[1], ids: ['Tencent.WeChat.Universal', 'Tencent.WeChat'] };
  const explicit = q.match(/^(.+) v?(\d+(?:\.\d+){1,3})$/);
  if (explicit) {
    const id = aliases.get(explicit[1]) ?? (/^[^ ]+\.[^ ]+$/.test(explicit[1]) ? explicit[1] : null);
    if (id) return { version: explicit[2], ids: [id] };
  }
}

function preferredIds(db: DatabaseSync, q: string, locale: 'en' | 'zh'): string[] {
  const alias = aliases.get(q);
  if (alias) return [alias];
  if (/^(?:python|py)(?:[ -]?v?3(?:\.x)?)?$/.test(q)) return numberedBranches(db, 'Python.Python.3.');
  const node = q.match(/^node(?:\.?js)?(?:[ -]?(lts|current))?$/);
  if (node) {
    if (node[1]) return [node[1] === 'lts' ? 'OpenJS.NodeJS.LTS' : 'OpenJS.NodeJS'];
    return ['OpenJS.NodeJS.LTS', 'OpenJS.NodeJS', ...numberedBranches(db, 'OpenJS.NodeJS.')];
  }
  if (/^(jdk|openjdk|microsoft openjdk)$/.test(q)) return numberedBranches(db, 'Microsoft.OpenJDK.');
  const vc = q.match(/^(?:vc\+\+|vcredist|c\+\+ redist)(?: ?(?:运行库|redist))?(?: (x64|x86|arm64))?$/);
  if (vc) return (vc[1] ? [vc[1]] : ['x64', 'x86', 'arm64']).map(arch => 'Microsoft.VCRedist.2015+.' + arch);
  if (/^(微信|wechat|weixin)$/.test(q)) return ['Tencent.WeChat.Universal', 'Tencent.WeChat', 'Tencent.WeType'];
  if (q === '微信输入法') return ['Tencent.WeType'];
  const firefox = q.match(/^(?:mozilla )?(?:firefox|火狐(?:浏览器)?)(?:[ -]?(esr|dev|developer(?: edition)?))?(?:[ -]?(中文|简体中文|繁体中文|英文|[a-z]{2,3}(?:-[a-z]{2,4})?))?$/);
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

export function searchCatalogRows(db: DatabaseSync, query: string, opts: SearchOptions) {
  const { limit, offset = 0, locale = 'en' } = opts;
  const normalized = query.trim().toLowerCase().replace(/\s+/g, ' ');
  const correction = correctionFor(db, normalized);
  const q = correction ?? normalized;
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
  const requested = versionIntent(q);
  const priority = requested?.ids ?? preferredIds(db, q, locale);
  if (q.includes('.') && !/\s/.test(q)) priority.unshift(q);
  const first: DbPackageRow[] = [];
  if (priority.length) {
    const lookup = db.prepare(`SELECT p.* FROM packages p WHERE p.id = ? COLLATE NOCASE${filterSql}`);
    for (const id of new Set(priority.map(id => id.toLowerCase()))) {
      const row = lookup.get(id, ...args) as unknown as DbPackageRow | undefined;
      if (!row) continue;
      if (requested && row.id.toLowerCase() !== q) {
        const version = row.latest_version.replace(/^v/i, '');
        if (version !== requested.version && !version.startsWith(requested.version + '.')) continue;
      }
      first.push(row);
    }
  }

  const rows = first.slice(offset, offset + limit);
  const ftsQuery = sanitizeFtsQuery(q);
  if (requested || !ftsQuery || (!opts.count && rows.length === limit)) return { rows, total: first.length, correction };

  // Exclude boosted IDs from both count and fallback to prevent duplicates at page boundaries.
  const omit = first.length ? ` AND p.id NOT IN (${first.map(() => '?').join(',')})` : '';
  const from = `FROM packages_fts f JOIN packages p ON p.rowid = f.rowid
    WHERE packages_fts MATCH ?${filterSql}${omit}`;
  const params = [ftsQuery, ...args, ...first.map(row => row.id)];
  const total = opts.count
    ? first.length + Number(db.prepare(`SELECT COUNT(*) AS cnt ${from}`).get(...params)?.cnt)
    : undefined;
  if (rows.length === limit) return { rows, total, correction };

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
  return { rows: rows.concat(rest), total, correction };
}
