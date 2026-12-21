import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { picks } from '../../shared/discovery';
import { PRESET_PACKS } from '../../shared/presetPacks';
import type { RouteState } from '../lib/router';
import { DiscoveryShelf } from './DiscoveryShelf';
import { SpaLink } from './SpaLink';

function anchor(to: RouteState | string) {
  return renderToStaticMarkup(<SpaLink to={to} locale="en" onNavigate={() => {}}>Open</SpaLink>);
}

it('keeps temporary query links navigable but marks them nofollow after hydration', () => {
  for (const query of [{ publisher: 'A & B' }, { command: 'git' }, { q: 'node' }, { mode: 'inflight' }]) {
    const html = anchor({ name: 'packages', category: 'dev', page: 2, ...query });
    expect(html).toContain('rel="nofollow"');
    expect(html).toContain('page=2&amp;lang=en');
  }
  expect(anchor({ name: 'pack', ids: ['Git.Git'] })).toContain('href="/pack?ids=Git.Git&amp;lang=en" rel="nofollow"');
  expect(anchor('/pack?id=Example.A%2CB')).toContain('rel="nofollow"');
  expect(anchor('/pack?mode=upgrade')).toContain('rel="nofollow"');
});

it('keeps categories, normal pagination, guide and preset links discoverable', () => {
  expect(anchor({ name: 'packages', category: 'dev', page: 2 })).not.toContain('nofollow');
  expect(anchor('/packages?page=4')).not.toContain('nofollow');
  expect(anchor('/guides/git-for-windows')).not.toContain('nofollow');
  expect(anchor({ name: 'pack', ids: [] })).not.toContain('nofollow');
  for (const preset of PRESET_PACKS) {
    const html = anchor({ name: 'pack', ids: preset.ids, preset: preset.key });
    expect(html).toContain(`href="/pack?preset=${preset.key}&amp;lang=en"`);
    expect(html).not.toContain('nofollow');
  }
});

it.each(['zh', 'en'] as const)('retains all home guide links after React mounts in %s', locale => {
  const suffix = locale === 'en' ? '?lang=en' : '';
  const home = renderToStaticMarkup(<DiscoveryShelf placement="home" locale={locale} onNavigate={() => {}} />);
  for (const { guide } of picks) {
    expect(home).toContain(`href="/guides/${guide[0]}${suffix}"`);
  }
  const detail = renderToStaticMarkup(<DiscoveryShelf placement="pr" packageId="Sample.LLM" locale={locale} onNavigate={() => {}} />);
  expect(detail.match(/href="\/guides\//g)).toHaveLength(1);
  expect(detail).toContain(`href="/guides/python-minor${suffix}"`);
});
