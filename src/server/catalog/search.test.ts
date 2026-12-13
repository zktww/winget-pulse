import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { github } from '../../../tests/github';
import { app } from '../app';
import { searchCatalogRows } from './search';
import type { PackageSummary, UnifiedSearchResponse } from '../../shared/types';

beforeAll(() => { vi.stubGlobal('fetch', async (url: string) => github(url)); });
afterAll(() => { vi.unstubAllGlobals(); });

async function responseFor(q: string, lang = 'zh', limit = 1) {
  const query = new URLSearchParams({ q, lang, local: '1', limit: String(limit) });
  const response = await app.request(`/api/search?${query}`);
  expect(response.status).toBe(200);
  return await response.json() as UnifiedSearchResponse;
}

async function search(q: string, lang = 'zh', limit = 1) {
  return (await responseFor(q, lang, limit)).packages;
}

async function catalog(q: string, limit: number, offset = 0, publisher = '', lang = 'zh') {
  const query = new URLSearchParams({ q, publisher, lang, limit: String(limit), offset: String(offset) });
  const response = await app.request(`/api/packages?${query}`);
  expect(response.status).toBe(200);
  return await response.json() as { items: PackageSummary[]; total: number };
}

describe('package selection before pagination', () => {
  it.each([
    // Runtime branches, channels and package identities.
    ['python 3.9', 'Python.Python.3.9'],
    ['python3.12', 'Python.Python.3.12'],
    ['PYTHON 3.14', 'Python.Python.3.14'],
    ['python.python.3.0', 'Python.Python.3.0'],
    ['python 3.12.10', 'Python.Python.3.12'],
    ['py 3.12', 'Python.Python.3.12'],
    ['python v3.9.x', 'Python.Python.3.9'],
    ['python.python.3.12 3.12.10', 'Python.Python.3.12'],
    ['node', 'OpenJS.NodeJS.LTS'],
    ['node lts', 'OpenJS.NodeJS.LTS'],
    ['node.js lts', 'OpenJS.NodeJS.LTS'],
    ['nodejs-lts', 'OpenJS.NodeJS.LTS'],
    ['node.js 24', 'OpenJS.NodeJS.24'],
    ['node 4', 'OpenJS.NodeJS.4'],
    ['node current', 'OpenJS.NodeJS'],
    ['nodejs 20', 'OpenJS.NodeJS.20'],
    ['node v22', 'OpenJS.NodeJS.22'],
    ['node.js 21.x', 'OpenJS.NodeJS.21'],
    ['openjs.nodejs', 'OpenJS.NodeJS'],
    ['java 8', 'EclipseAdoptium.Temurin.8.JDK'],
    ['java 11', 'Microsoft.OpenJDK.11'],
    ['java 21', 'Microsoft.OpenJDK.21'],
    ['jdk17', 'Microsoft.OpenJDK.17'],
    ['openjdk-21', 'Microsoft.OpenJDK.21'],
    ['microsoft openjdk 17', 'Microsoft.OpenJDK.17'],
    ['oracle jdk 21', 'Oracle.JDK.21'],
    ['temurin jdk 17', 'EclipseAdoptium.Temurin.17.JDK'],
    ['temurin 21 jre', 'EclipseAdoptium.Temurin.21.JRE'],
    ['jre 21', 'EclipseAdoptium.Temurin.21.JRE'],
    ['corretto 21', 'Amazon.Corretto.21.JDK'],
    ['.net sdk 8', 'Microsoft.DotNet.SDK.8'],
    ['dotnet runtime 8', 'Microsoft.DotNet.Runtime.8'],
    ['.net desktop runtime 8', 'Microsoft.DotNet.DesktopRuntime.8'],
    ['vc++ 运行库', 'Microsoft.VCRedist.2015+.x64'],
    ['c++ redist x86', 'Microsoft.VCRedist.2015+.x86'],
    ['vcredist arm64', 'Microsoft.VCRedist.2015+.arm64'],
    // Browser variants, language preferences and local app names.
    ['firefox', 'Mozilla.Firefox.zh-CN'],
    ['firefox en-us', 'Mozilla.Firefox'],
    ['firefox 英文', 'Mozilla.Firefox'],
    ['firefox af', 'Mozilla.Firefox.af'],
    ['firefox esr', 'Mozilla.Firefox.ESR.zh-CN'],
    ['firefox dev', 'Mozilla.Firefox.DeveloperEdition.zh-CN'],
    ['Mozilla.Firefox', 'Mozilla.Firefox'],
    ['Mozilla.Firefox.ESR', 'Mozilla.Firefox.ESR'],
    ['firefox developer edition en', 'Mozilla.Firefox.DeveloperEdition'],
    ['firefox fr', 'Mozilla.Firefox.fr'],
    ['火狐浏览器', 'Mozilla.Firefox.zh-CN'],
    ['火狐 繁体中文', 'Mozilla.Firefox.zh-TW'],
    ['火狐 ESR 英文', 'Mozilla.Firefox.ESR'],
    ['谷歌浏览器', 'Google.Chrome'],
    ['google chrome', 'Google.Chrome'],
    ['微软浏览器', 'Microsoft.Edge'],
    ['edge', 'Microsoft.Edge'],
    ['微信', 'Tencent.WeChat.Universal'],
    ['微信 3', 'Tencent.WeChat'],
    ['WeChat 4', 'Tencent.WeChat.Universal'],
    ['微信输入法', 'Tencent.WeType'],
    ['Tencent.WeChat', 'Tencent.WeChat'],
    ['weixin', 'Tencent.WeChat.Universal'],
    ['QQ', 'Tencent.QQ.NT'],
    ['QQ音乐', 'Tencent.QQMusic'],
    ['钉钉', 'Alibaba.DingTalk.Mainland'],
    ['腾讯会议', 'Tencent.TencentMeeting'],
    ['网易云', 'NetEase.CloudMusic'],
    ['搜狗输入法', 'Sogou.SogouInput'],
    ['百度网盘', 'Baidu.BaiduNetdisk'],
    ['哔哩哔哩', 'Bilibili.Bilibili'],
    ['飞书', 'ByteDance.Feishu'],
    // Windows developer tools, commands and common aliases.
    ['git.git', 'Git.Git'],
    ['git for windows', 'Git.Git'],
    ['git bash', 'Git.Git'],
    ['git sdk', 'Git.SDK'],
    ['git lfs', 'GitHub.GitLFS'],
    ['github desktop', 'GitHub.GitHubDesktop'],
    ['github cli', 'GitHub.cli'],
    ['gh', 'GitHub.cli'],
    ['nvm windows', 'AuthorSoftware.NVMWindows'],
    ['7z', '7zip.7zip'],
    ['7-zip', '7zip.7zip'],
    ['vscode', 'Microsoft.VisualStudioCode'],
    ['vs code', 'Microsoft.VisualStudioCode'],
    ['vs code insiders', 'Microsoft.VisualStudioCode.Insiders'],
    ['notepad plus plus', 'Notepad++.Notepad++'],
    ['docker desktop', 'Docker.DockerDesktop'],
    ['pwsh', 'Microsoft.PowerShell'],
    ['wt', 'Microsoft.WindowsTerminal'],
    ['windows terminal', 'Microsoft.WindowsTerminal'],
    ['微软终端', 'Microsoft.WindowsTerminal'],
    ['burntsushi.ripgrep.msvc', 'BurntSushi.ripgrep.MSVC'],
    ['Microsoft.WindowsTerminal', 'Microsoft.WindowsTerminal'],
    ['postman', 'Postman.Postman'],
    ['dbeaver', 'DBeaver.DBeaver.Community'],
    ['uv', 'astral-sh.uv'],
    ['fzf', 'junegunn.fzf'],
    ['jq', 'jqlang.jq'],
    ['kubectl', 'Kubernetes.kubectl'],
    ['lazygit', 'JesseDuffield.lazygit'],
    // Everyday desktop apps and AI tools.
    ['claude', 'Anthropic.Claude'],
    ['claude code', 'Anthropic.ClaudeCode'],
    ['codex', 'OpenAI.Codex'],
    ['chatgpt', 'OpenAI.ChatGPT'],
    ['ollama', 'Ollama.Ollama'],
    ['obsidian', 'Obsidian.Obsidian'],
    ['powertoys', 'Microsoft.PowerToys'],
    ['everything', 'voidtools.Everything'],
    ['vlc', 'VideoLAN.VLC'],
    ['obs', 'OBSProject.OBSStudio'],
    ['discord', 'Discord.Discord'],
    ['steam', 'Valve.Steam'],
    ['bitwarden', 'Bitwarden.Bitwarden'],
    ['localsend', 'LocalSend.LocalSend'],
    ['blender', 'BlenderFoundation.Blender'],
    ['krita', 'KDE.Krita'],
    ['sharex', 'ShareX.ShareX'],
    ['libreoffice', 'TheDocumentFoundation.LibreOffice']
  ])('resolves %s to %s even at limit 1', async (q, expected) => {
    expect((await search(q)).map(p => p.id)).toEqual([expected]);
    expect((await catalog(q, 1)).items.map(p => p.id)).toEqual([expected]);
  });

  it('matches actual Node releases as channels and numbered IDs change', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`CREATE TABLE packages (id TEXT, latest_version TEXT);
        INSERT INTO packages VALUES ('OpenJS.NodeJS.LTS', '26.15.0'), ('OpenJS.NodeJS', '26.12.1');`);
      const ids = (query: string) => searchCatalogRows(db, query, { limit: 5 }).rows.map(row => row.id);
      expect(ids('node 26')).toEqual(['OpenJS.NodeJS.LTS', 'OpenJS.NodeJS']);
      expect(ids('node lts 26')).toEqual(['OpenJS.NodeJS.LTS']);
      expect(ids('node.js v26.12.1')).toEqual(['OpenJS.NodeJS']);
      expect(ids('node 26.12.10')).toEqual([]);
      db.exec(`INSERT INTO packages VALUES ('OpenJS.NodeJS.26', '26.15.0');
        UPDATE packages SET latest_version = '28.0.0' WHERE id = 'OpenJS.NodeJS';`);
      expect(ids('node 26')).toEqual(['OpenJS.NodeJS.26', 'OpenJS.NodeJS.LTS']);
      expect(ids('node 26 current')).toEqual([]);
      expect(ids('node 28')).toEqual(['OpenJS.NodeJS']);
    } finally {
      db.close();
    }
  });

  it.each(['python 3.12.1', 'python 3.999', 'node 999', 'java 999', '微信 99', 'Git.Git 999.0.1'])(
    'never substitutes an unrelated catalog version for %s', async q => {
      expect(await search(q, 'zh', 8)).toEqual([]);
      expect(await catalog(q, 8)).toMatchObject({ items: [], total: 0 });
    }
  );

  it('separates Java runtimes from development kits and paginates filtered distributions', async () => {
    const jdk = await catalog('java 21', 20);
    const rest = await catalog('java 21', 19, 1);
    expect(jdk.items.map(item => item.id)).toContain('EclipseAdoptium.Temurin.21.JDK');
    expect(jdk.items.every(item => item.latestVersion?.startsWith('21.'))).toBe(true);
    expect(rest.items).toEqual(jdk.items.slice(1));
    expect(rest.total).toBe(jdk.total);
    expect((await catalog('jdk 21', 3, 0, 'Oracle')).items.map(item => item.id)).toEqual(['Oracle.JDK.21']);
    expect((await search('jre 21', 'en', 8)).every(item => item.id.endsWith('.JRE'))).toBe(true);
  });

  it.each([
    ['pyhton', 'python'], ['vscdoe', 'vscode'], ['firfox', 'firefox'],
    ['chorme', 'chrome'], ['gogle chrome', 'google chrome'], ['docker destop', 'docker desktop']
  ])('reports the spelling correction for %s', async (typo, correction) => {
    const corrected = await responseFor(typo, 'en', 4);
    expect(corrected.correction).toBe(correction);
    expect(corrected.packages.length).toBeGreaterThan(0);
    expect(corrected.packages).toEqual(await search(correction, 'en', 4));
  });

  it('keeps competing command names and variants discoverable', async () => {
    expect((await search('wt', 'zh', 3)).map(p => p.id)).toEqual(expect.arrayContaining(['Microsoft.WindowsTerminal', 'timvw.wt']));
    expect((await search('rg', 'zh', 3)).map(p => p.id)).toEqual(expect.arrayContaining(['BurntSushi.ripgrep.MSVC', 'BurntSushi.ripgrep.GNU']));
    expect((await search('git for windows', 'zh', 3)).map(p => p.id).slice(0, 2)).toEqual(['Git.Git', 'Git.SDK']);
  });

  it('uses UI language only if the query leaves it open', async () => {
    for (const [q, id] of [
      ['firefox', 'Mozilla.Firefox'],
      ['firefox zh-cn', 'Mozilla.Firefox.zh-CN'],
      ['firefox 中文', 'Mozilla.Firefox.zh-CN'],
      ['firefox esr zh-cn', 'Mozilla.Firefox.ESR.zh-CN']
    ]) {
      expect((await search(q, 'en'))[0].id).toBe(id);
      expect((await catalog(q, 1, 0, '', 'en')).items[0].id).toBe(id);
    }
  });

  it('orders Python minor branches numerically without assuming the newest catalog release', async () => {
    const branches = (await search('python', 'zh', 6)).map(p => p.id);
    expect(branches).toContain('Python.Python.3.12');
    const minors = branches.filter(id => /^Python\.Python\.3\.\d+$/.test(id)).map(id => Number(id.split('.').at(-1)));
    expect(minors).toEqual([...minors].sort((a, b) => b - a));
  });

  it('applies publisher filters to aliases and keeps counts stable through the FTS boundary', async () => {
    const all = await catalog('微信', 60);
    const first = await catalog('微信', 2);
    const rest = await catalog('微信', 58, 2);
    const ids = [...first.items, ...rest.items].map(p => p.id);
    expect(ids).toEqual(all.items.map(p => p.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(first.total).toBe(all.total);
    expect(rest.total).toBe(all.total);
    expect((await catalog('微信', 5, 0, 'OpenJS')).items).toEqual([]);
    expect((await catalog('微信', 5, 0, 'Tencent')).items[0].id).toBe('Tencent.WeChat.Universal');
    expect((await search('微信', 'zh', 6)).map(p => p.id)).toEqual(ids.slice(0, 6));
  });
});
