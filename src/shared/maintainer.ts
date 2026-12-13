import { releaseFocus } from './release.js';
import { upstreamSource } from './upstream.js';
import { installCommand, queryVersionsCommand } from './wingetCommand.js';

export function maintainerSnippets(options: {
  packageId: string;
  catalogVersion: string | null;
  targetVersion?: string | null;
  prNumber?: number;
  locale: 'zh' | 'en';
}) {
  const { packageId, catalogVersion, targetVersion, prNumber, locale } = options;
  const query = queryVersionsCommand(packageId);
  if (!query) return null;
  const zh = locale === 'zh';
  const origin = 'https://winget.zktww.cn';
  const id = encodeURIComponent(packageId);
  const packageUrl = `${origin}/p/${id}`;
  const readmeUrl = `${packageUrl}?ref=readme`;
  const badge = (kind: 'pkg' | 'compare') =>
    `[![WinGet${kind === 'compare' ? ' vs GitHub' : ''}](${origin}/badge/${kind}/${id}.svg)](${readmeUrl})`;
  const block = (cmd: string) => ['```powershell', cmd, '```'].join('\n');
  const latest = catalogVersion ? installCommand(packageId) : null;
  const baseReadme = `${badge('pkg')}\n\n${block(latest ?? query)}`;
  const compare = upstreamSource(packageId) ? badge('compare') : null;

  // Never substitute a different version when a maintainer shares a particular release.
  const focus = releaseFocus(new URLSearchParams({
    target: targetVersion ?? '', pr: String(prNumber ?? '')
  }));
  if (!focus.target || focus.target !== targetVersion) return { readme: baseReadme, compare, release: null, pinned: false };
  const params = new URLSearchParams({ target: focus.target });
  if (focus.pr) params.set('pr', String(focus.pr));
  params.set('ref', 'readme');
  // The package badge always follows the catalog. A PR link retains the specific target.
  const readme = focus.pr && focus.target !== catalogVersion
    ? `${badge('pkg')} · [${zh ? '目标版本' : 'Target'} ${focus.target} · PR #${focus.pr}](${packageUrl}?${params})\n\n${zh ? '查询本机可用版本' : 'Check available versions'}\n\n${block(query)}`
    : baseReadme;
  params.set('ref', 'release');
  const link = `[WinGet ${focus.target} · ${zh ? '查看收录状态' : 'Check availability'}](${packageUrl}?${params})`;
  const pin = catalogVersion === focus.target ? installCommand(packageId, catalogVersion) : null;
  const label = pin ? (zh ? '安装此版本' : 'Install this version')
    : (zh ? '查询本机可用版本' : 'Check available versions');
  const observed = catalogVersion && catalogVersion !== focus.target &&
    releaseFocus(new URLSearchParams({ target: catalogVersion })).target === catalogVersion
    ? ` · ${zh ? '分享时目录版本' : 'Catalog at sharing time'} ${catalogVersion}` : '';
  return {
    readme, compare, release: `${link}${observed}\n\n${label}\n\n${block(pin ?? query)}`,
    pinned: Boolean(pin)
  };
}
