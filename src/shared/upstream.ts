import { newerVersion } from './publication.js';

// An installer manifest is evidence of both the upstream project and its tag convention.
// Do not infer a repository from a package name, website or URL parameter.
const sources = [
  ['Git.Git', 'git-for-windows/git', '2.56.1.2', 'git'],
  ['GitHub.cli', 'cli/cli', '2.75.0', 'v'],
  ['Neovim.Neovim', 'neovim/neovim', '0.13.0', 'v'],
  ['sharkdp.fd', 'sharkdp/fd', '10.2.0', 'v'],
  ['sharkdp.bat', 'sharkdp/bat', '0.25.0', 'v'],
  ['BurntSushi.ripgrep.MSVC', 'BurntSushi/ripgrep', '14.1.1', ''],
  ['astral-sh.uv', 'astral-sh/uv', '0.13.15', ''],
  ['jqlang.jq', 'jqlang/jq', '1.8.1', 'jq-']
] as const;

const mapping = (id: string) => sources.find(([key]) => key.toLowerCase() === id.toLowerCase());

export function upstreamSource(packageId: string) {
  const entry = mapping(packageId);
  if (!entry) return null;
  const [id, repo, example] = entry;
  const path = `${id[0].toLowerCase()}/${id.replaceAll('.', '/')}/${example}/${id}.installer.yaml`;
  return {
    id, repo, url: `https://github.com/${repo}/releases`,
    manifestUrl: `https://github.com/microsoft/winget-pkgs/blob/master/manifests/${path}`
  };
}

export function upstreamVersion(id: string, tag: string): string | null {
  const prefix = mapping(id)?.[3];
  if (prefix === undefined) return null;
  if (prefix === 'git') {
    // Git for Windows omits the first Windows build number in its WinGet manifest.
    const parts = /^v(\d+\.\d+\.\d+)\.windows\.([1-9]\d*)$/.exec(tag);
    if (!parts) return null;
    return parts[2] === '1' ? parts[1] : `${parts[1]}.${parts[2]}`;
  }
  const version = tag.slice(prefix.length);
  return tag.startsWith(prefix) && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
}

export function compareUpstream(upstream: string | null, catalog: string | null) {
  if (!upstream || !catalog) return 'unknown';
  if (catalog === upstream) return 'match';
  if (newerVersion(upstream, catalog)) return 'upstream-newer';
  if (newerVersion(catalog, upstream)) return 'catalog-newer';
  return 'unknown';
}

export interface UpstreamRelease {
  tag: string;
  version: string | null;
  publishedAt: string;
  checkedAt: string;
}

export interface UpstreamResponse {
  source: NonNullable<ReturnType<typeof upstreamSource>>;
  release: UpstreamRelease;
  stale: boolean;
  catalogVersion: string | null;
  catalogUpdatedAt: string;
  comparison: ReturnType<typeof compareUpstream>;
}
