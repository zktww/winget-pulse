import { validPackId } from './packIds.js';

// Accept only literal arguments that round-trip in both PowerShell and cmd.
function idArgument(id: string) {
  if (!validPackId(id) || id.startsWith('-')) return null;
  return /^[a-z0-9_.+-]+$/i.test(id) ? id : `"${id}"`;
}

export function queryVersionsCommand(id: string): string | null {
  const arg = idArgument(id);
  return arg ? `winget show -e --id ${arg} --source winget --versions` : null;
}

export function installCommand(
  id: string, version?: string | null,
  opts: { upgrade?: boolean; user?: boolean; silent?: boolean; location?: string } = {}
): string | null {
  const arg = idArgument(id);
  if (!arg) return null;
  const parts = ['winget', opts.upgrade ? 'upgrade' : 'install', '-e', '--id', arg, '--source', 'winget'];
  if (version != null) {
    if (!/^[a-z0-9][a-z0-9 ._+,()#@-]{0,79}$/i.test(version)) return null;
    parts.push('-v', /^[a-z0-9._+-]+$/i.test(version) ? version : `"${version}"`);
  }
  if (opts.user) parts.push('--scope', 'user');
  if (opts.silent) parts.push('--silent', '--accept-package-agreements', '--accept-source-agreements');
  if (opts.location !== undefined) {
    const dir = opts.location.trim();
    if (!/^[a-z]:\\[\p{L}\p{N}\\ .,()_-]+$/iu.test(dir) || dir.endsWith('\\')) return null;
    parts.push('--location', `"${dir}"`);
  }
  return parts.join(' ');
}
