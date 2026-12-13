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
    'Tencent.WeChat': '微信', 'ByteDance.Feishu': '飞书', 'Alibaba.DingTalk.Mainland': '钉钉',
    'Tencent.TencentMeeting': '腾讯会议', 'NetEase.CloudMusic': '网易云音乐',
    'Sogou.SogouInput': '搜狗输入法', 'Git.Git': 'git', '7zip.7zip': '7zip',
    'Anthropic.Claude': 'claude', 'Microsoft.WindowsTerminal': 'terminal', 'timvw.wt': 'wt',
    'BurntSushi.ripgrep.GNU': 'rg', 'OBSProject.OBSStudio': 'obs',
    'Microsoft.VCRedist.2015+.x64': 'vcredist', 'BurntSushi.ripgrep.MSVC': 'rg',
    'OpenJS.NodeJS': 'nodejs', 'OpenJS.NodeJS.LTS': 'nodejs-lts', 'OpenJS.NodeJS.24': 'nodejs-24',
    'OpenJS.NodeJS.4': 'nodejs-4', 'OpenJS.NodeJS.20': 'nodejs-20', 'OpenJS.NodeJS.21': 'nodejs-21',
    'OpenJS.NodeJS.22': 'nodejs-22', 'Volta.Volta': 'node',
    'Python.Python.3.0': 'python3.0', 'Python.Python.3.9': 'python3.9', 'Python.Python.3.12': 'python3.12',
    'Python.Python.3.15': 'python3', 'Python.Python.3.14': 'python3',
    'Mozilla.Firefox': 'firefox', 'Mozilla.Firefox.zh-CN': 'firefox', 'Mozilla.Firefox.af': 'firefox',
    'Mozilla.Firefox.ESR': 'firefox-esr', 'Mozilla.Firefox.ESR.zh-CN': 'firefox-esr',
    'Mozilla.Firefox.DeveloperEdition.zh-CN': 'firefox-dev', 'Mozilla.Firefox.DeveloperEdition': 'firefox-dev',
    'Mozilla.Firefox.zh-TW': 'firefox', 'Mozilla.Firefox.fr': 'firefox',
    'Tencent.WeChat.Universal': '微信', 'Tencent.WeType': '微信输入法',
    'Obsidian.Obsidian': 'obsidian', 'Microsoft.VisualStudioCode': 'vscode',
    'Microsoft.VisualStudioCode.Insiders': 'code-insiders', 'Microsoft.PowerShell': 'pwsh',
    'Microsoft.VCRedist.2015+.x86': 'vcredistx86', 'Microsoft.VCRedist.2015+.arm64': 'vcredistarm64',
    'Microsoft.OpenJDK.11': 'openjdk-11', 'Microsoft.OpenJDK.17': 'openjdk', 'Microsoft.OpenJDK.21': 'ms-openjdk-21',
    'EclipseAdoptium.Temurin.8.JDK': 'temurin-jdk-8', 'EclipseAdoptium.Temurin.17.JDK': 'temurin-jdk-17',
    'EclipseAdoptium.Temurin.21.JDK': 'temurin-jdk-21', 'EclipseAdoptium.Temurin.21.JRE': 'temurin-jre-21',
    'Oracle.JDK.21': 'oracle-jdk-21', 'Amazon.Corretto.21.JDK': 'corretto-21',
    'Microsoft.DotNet.SDK.8': 'dotnet-sdk-8', 'Microsoft.DotNet.Runtime.8': 'dotnet-runtime-8',
    'Microsoft.DotNet.DesktopRuntime.8': 'dotnet-desktop-8',
    'Git.SDK': null, 'GitHub.cli': 'gh', 'GitHub.GitHubDesktop': 'github-desktop',
    'GitHub.GitLFS': 'git-lfs', 'AuthorSoftware.NVMWindows': 'nvm', 'Notepad++.Notepad++': 'notepad++',
    'Microsoft.Edge': 'edge', 'Google.Chrome': 'chrome', 'Tencent.QQ.NT': 'qqnt',
    'Tencent.QQMusic': 'QQ音乐', 'Baidu.BaiduNetdisk': '百度网盘', 'Bilibili.Bilibili': '哔哩哔哩',
    'Anthropic.ClaudeCode': 'claude-code', 'OpenAI.Codex': 'codex', 'OpenAI.ChatGPT': 'chatgpt'
  };
  const names = {
    '7zip.7zip': '7-Zip', 'Git.SDK': 'Git for Windows SDK', 'OBSProject.OBSStudio': 'OBS Studio',
    'Microsoft.WindowsTerminal': 'Windows Terminal', 'OpenJS.NodeJS.21': 'Node.js 21',
    'Docker.DockerDesktop': 'Docker Desktop', 'Microsoft.VisualStudioCode': 'Microsoft Visual Studio Code'
  };
  const versions = {
    'Tencent.WeChat.Universal': '4.2.1.52', 'Tencent.WeChat': '3.9.12.57', 'OpenJS.NodeJS.LTS': '26.15.0',
    'Python.Python.3.15': '3.15.2', 'Python.Python.3.14': '3.14.10', 'Python.Python.3.12': '3.12.10',
    'Python.Python.3.9': '3.9.13', 'OpenJS.NodeJS': '26.12.1', 'OpenJS.NodeJS.24': '24.22.3',
    'OpenJS.NodeJS.22': '22.24.0', 'OpenJS.NodeJS.21': '21.7.3', 'OpenJS.NodeJS.20': '20.20.2',
    'OpenJS.NodeJS.4': '4.8.7', 'Microsoft.OpenJDK.11': '11.0.33.102', 'Microsoft.OpenJDK.17': '17.0.21.103',
    'Microsoft.OpenJDK.21': '21.0.13.103', 'EclipseAdoptium.Temurin.8.JDK': '8.0.514.1',
    'EclipseAdoptium.Temurin.17.JDK': '17.0.21.102', 'EclipseAdoptium.Temurin.21.JDK': '21.0.13.102',
    'EclipseAdoptium.Temurin.21.JRE': '21.0.13.102', 'Oracle.JDK.21': '21.0.12.0',
    'Amazon.Corretto.21.JDK': '21.0.13.1', 'Microsoft.DotNet.SDK.8': '8.0.428',
    'Microsoft.DotNet.Runtime.8': '8.0.34', 'Microsoft.DotNet.DesktopRuntime.8': '8.0.34'
  };
  for (const id of new Set([...Object.keys(examples), ...PRESET_PACKS.flatMap(p => p.ids)])) {
    const alias = examples[id] ?? null;
    const { lastInsertRowid } = db.prepare('INSERT INTO packages VALUES (?,?,?,?)')
      .run(id, names[id] ?? id.split('.').at(-1), alias && /^[a-z]/.test(alias) ? alias : null, versions[id] ?? '2.56.1.2');
    if (alias) db.prepare('INSERT INTO norm_names2 VALUES (?,?)').run(lastInsertRowid, alias);
    if (id === 'Microsoft.WindowsTerminal') {
      const command = db.prepare('INSERT INTO commands2 VALUES (?)').run('wt');
      db.prepare('INSERT INTO commands2_map VALUES (?,?)').run(lastInsertRowid, command.lastInsertRowid);
    }
    if (id === 'OpenJS.NodeJS.21') {
      const tag = db.prepare('INSERT INTO tags2 VALUES (?)').run('javascript');
      db.prepare('INSERT INTO tags2_map VALUES (?,?)').run(lastInsertRowid, tag.lastInsertRowid);
    }
  }
  const bytes = db.serialize();
  db.close();
  return zipSync({ 'Public/index.db': bytes });
}
