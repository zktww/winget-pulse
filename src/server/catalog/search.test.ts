import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { github } from '../../../tests/github';
import { app } from '../app';
import type { PackageSummary, UnifiedSearchResponse } from '../../shared/types';

beforeAll(() => { vi.stubGlobal('fetch', async (url: string) => github(url)); });
afterAll(() => { vi.unstubAllGlobals(); });

async function search(q: string, lang = 'zh', limit = 1) {
  const query = new URLSearchParams({ q, lang, local: '1', limit: String(limit) });
  const response = await app.request(`/api/search?${query}`);
  expect(response.status).toBe(200);
  return (await response.json() as UnifiedSearchResponse).packages;
}

async function catalog(q: string, limit: number, offset = 0, publisher = '', lang = 'zh') {
  const query = new URLSearchParams({ q, publisher, lang, limit: String(limit), offset: String(offset) });
  const response = await app.request(`/api/packages?${query}`);
  expect(response.status).toBe(200);
  return await response.json() as { items: PackageSummary[]; total: number };
}

describe('package selection before pagination', () => {
  it.each([
    ['python 3.9', 'Python.Python.3.9'],
    ['python3.12', 'Python.Python.3.12'],
    ['PYTHON 3.14', 'Python.Python.3.14'],
    ['python.python.3.0', 'Python.Python.3.0'],
    ['node', 'OpenJS.NodeJS.LTS'],
    ['node lts', 'OpenJS.NodeJS.LTS'],
    ['node.js lts', 'OpenJS.NodeJS.LTS'],
    ['nodejs-lts', 'OpenJS.NodeJS.LTS'],
    ['node.js 24', 'OpenJS.NodeJS.24'],
    ['node 4', 'OpenJS.NodeJS.4'],
    ['openjs.nodejs', 'OpenJS.NodeJS'],
    ['firefox', 'Mozilla.Firefox.zh-CN'],
    ['firefox en-us', 'Mozilla.Firefox'],
    ['firefox 英文', 'Mozilla.Firefox'],
    ['firefox af', 'Mozilla.Firefox.af'],
    ['firefox esr', 'Mozilla.Firefox.ESR.zh-CN'],
    ['firefox dev', 'Mozilla.Firefox.DeveloperEdition.zh-CN'],
    ['Mozilla.Firefox', 'Mozilla.Firefox'],
    ['Mozilla.Firefox.ESR', 'Mozilla.Firefox.ESR'],
    ['微信', 'Tencent.WeChat.Universal'],
    ['微信 3', 'Tencent.WeChat'],
    ['WeChat 4', 'Tencent.WeChat.Universal'],
    ['微信输入法', 'Tencent.WeType'],
    ['Tencent.WeChat', 'Tencent.WeChat'],
    ['git.git', 'Git.Git'],
    ['7z', '7zip.7zip'],
    ['vscode', 'Microsoft.VisualStudioCode'],
    ['burntsushi.ripgrep.msvc', 'BurntSushi.ripgrep.MSVC'],
    ['Microsoft.WindowsTerminal', 'Microsoft.WindowsTerminal'],
    ['飞书', 'ByteDance.Feishu']
  ])('resolves %s to %s even at limit 1', async (q, expected) => {
    expect((await search(q)).map(p => p.id)).toEqual([expected]);
  });

  it('keeps competing command names and variants discoverable', async () => {
    expect((await search('wt', 'zh', 3)).map(p => p.id)).toContain('Microsoft.WindowsTerminal');
    expect((await search('rg', 'zh', 3)).map(p => p.id)).toContain('BurntSushi.ripgrep.MSVC');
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
