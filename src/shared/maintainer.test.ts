import { describe, expect, it } from 'vitest';
import { maintainerSnippets } from './maintainer';

const example = { packageId: 'Git.Git', catalogVersion: '2.56.1.2', locale: 'en' as const };

describe('maintainer snippets', () => {
  it('distinguishes evergreen README links from release links pinned to the catalog evidence', () => {
    const snippets = maintainerSnippets({ ...example, targetVersion: example.catalogVersion, prNumber: 482214 });
    expect(snippets?.readme).toContain('/badge/pkg/Git.Git.svg');
    expect(snippets?.readme).toContain('/p/Git.Git?ref=readme');
    expect(snippets?.readme).not.toContain('2.56.1.2');
    expect(snippets?.compare).toContain('/badge/compare/Git.Git.svg');
    expect(snippets?.release).toContain('/p/Git.Git?target=2.56.1.2&pr=482214&ref=release');
    expect(snippets?.release).toContain('winget install -e --id Git.Git --source winget -v 2.56.1.2');
  });

  it.each(['2.56.1.1', '2.57.0', '1.0+fix#1'])('only offers a query for an unverified release %s', targetVersion => {
    const snippets = maintainerSnippets({ ...example, targetVersion });
    expect(snippets?.release).toContain(`?target=${encodeURIComponent(targetVersion)}&ref=release`);
    expect(snippets?.release).toContain('winget show -e --id Git.Git --source winget --versions');
    expect(snippets?.release).not.toContain('winget install');
  });

  it('pairs a catalog badge with the exact pending PR and a check command', () => {
    const card = maintainerSnippets({ ...example, targetVersion: '2.57.0', prNumber: 91 })!;
    expect(card.readme).toContain('/badge/pkg/Git.Git.svg');
    expect(card.readme).toContain('target=2.57.0&pr=91&ref=readme');
    expect(card.readme).toContain('winget show');
    expect(card.readme).not.toContain('winget install');
    expect(card.release).toContain('Catalog at sharing time 2.56.1.2');
  });

  it('can link to an unlisted PR without advertising an installation or an upstream mapping', () => {
    const snippets = maintainerSnippets({ packageId: 'Example.New', catalogVersion: null, targetVersion: '1.0',
      prNumber: 482214, locale: 'zh' });
    expect(snippets?.readme).toContain('winget show');
    expect(snippets?.release).toContain('target=1.0&pr=482214&ref=release');
    expect(snippets?.release).not.toContain('winget install');
    expect(snippets?.compare).toBeNull();
  });

  it('rejects unknown or malformed IDs and invalid release targets', () => {
    for (const packageId of ['Unknown.PRTitle', 'X.app\ninvalid', 'X.](bad)']) {
      expect(maintainerSnippets({ ...example, packageId })).toBeNull();
    }
    expect(maintainerSnippets({ ...example, targetVersion: '1.0\ninvalid' })?.release).toBeNull();
  });
});
