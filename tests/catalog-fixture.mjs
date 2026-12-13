import { DatabaseSync } from 'node:sqlite';
import { zipSync } from 'fflate';
import { PRESET_PACKS } from '../src/shared/presetPacks.ts';

// Deliberately tiny source index. Exercise the same unzip, normalization and FTS path as production.
export function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE packages (id TEXT, name TEXT, moniker TEXT, latest_version TEXT);
    CREATE TABLE tags2 (tag TEXT);
    CREATE TABLE tags2_map (package INTEGER, tag INTEGER);
    CREATE TABLE commands2 (command TEXT);
    CREATE TABLE commands2_map (package INTEGER, command INTEGER);
    CREATE TABLE norm_names2 (package INTEGER, norm_name TEXT);
    CREATE TABLE norm_publishers2 (package INTEGER, norm_publisher TEXT);`);
  const examples = {
    'Tencent.WeChat': '微信', 'ByteDance.Feishu': '飞书', 'Alibaba.DingTalk.Desktop': '钉钉',
    'Tencent.TencentMeeting': '腾讯会议', 'NetEase.CloudMusic': '网易云音乐',
    'Sogou.SogouInput': '搜狗输入法', 'Git.Git': 'git', '7zip.7zip': '7z',
    'Anthropic.Claude': 'claude', 'Microsoft.WindowsTerminal': 'wt',
    'Microsoft.VCRedist.2015+.x64': 'vcredist', 'BurntSushi.ripgrep.MSVC': 'rg',
    'OpenJS.NodeJS': 'nodejs', 'OpenJS.NodeJS.LTS': 'nodejs-lts', 'OpenJS.NodeJS.24': 'nodejs-24',
    'OpenJS.NodeJS.4': 'nodejs-4', 'Volta.Volta': 'node',
    'Python.Python.3.0': 'python3.0', 'Python.Python.3.9': 'python3.9', 'Python.Python.3.12': 'python3.12',
    'Python.Python.3.15': 'python3', 'Python.Python.3.14': 'python3',
    'Mozilla.Firefox': 'firefox', 'Mozilla.Firefox.zh-CN': 'firefox', 'Mozilla.Firefox.af': 'firefox',
    'Mozilla.Firefox.ESR': 'firefox-esr', 'Mozilla.Firefox.ESR.zh-CN': 'firefox-esr',
    'Mozilla.Firefox.DeveloperEdition.zh-CN': 'firefox-dev',
    'Tencent.WeChat.Universal': '微信', 'Tencent.WeType': '微信输入法',
    'Obsidian.Obsidian': 'obsidian', 'Microsoft.VisualStudioCode': 'vscode'
  };
  const versions = {
    'Tencent.WeChat.Universal': '4.2.1.52', 'Tencent.WeChat': '3.9.12.57', 'OpenJS.NodeJS.LTS': '26.15.0',
    'Python.Python.3.15': '3.15.2', 'Python.Python.3.14': '3.14.10', 'Python.Python.3.12': '3.12.10'
  };
  for (const id of new Set([...Object.keys(examples), ...PRESET_PACKS.flatMap(p => p.ids)])) {
    const alias = examples[id] ?? null;
    const { lastInsertRowid } = db.prepare('INSERT INTO packages VALUES (?,?,?,?)')
      .run(id, id.split('.').at(-1), alias && /^[a-z]/.test(alias) ? alias : null, versions[id] ?? '2.56.1.2');
    if (alias) db.prepare('INSERT INTO norm_names2 VALUES (?,?)').run(lastInsertRowid, alias);
  }
  const bytes = db.serialize();
  db.close();
  return zipSync({ 'Public/index.db': bytes });
}
