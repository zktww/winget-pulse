import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyBadgeEmbedRequest, trackBadgeImpression } from './badge-telemetry';

const { metric, waitUntil } = vi.hoisted(() => ({ metric: vi.fn(), waitUntil: vi.fn() }));
vi.mock('@vercel/functions', () => ({ metric, waitUntil }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn());
  // Simulate a deployment where the previous Measurement Protocol settings still exist.
  vi.stubEnv('GA_MEASUREMENT_ID', 'G-TESTGA');
  vi.stubEnv('GA_MP_API_SECRET', 'fake-test-value');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('badge embed telemetry', () => {
  it.each(['pr', 'pkg', 'compare'] as const)('counts %s only as an aggregate even with GA configured', kind => {
    trackBadgeImpression({
      kind, requestHeaders: new Headers({
        'User-Agent': 'github-camo/1.0',
        Referer: 'https://github.com/private/example?token=unused',
        'X-Forwarded-For': '192.0.2.1'
      })
    });
    expect(metric.mock.calls).toEqual([['pulse.badge.external_embed', 1, { kind, source: 'github-camo' }]]);
    expect(waitUntil).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['Googlebot github-camo', 'bingbot camo', 'Reflectionbot/1.0', 'HeadlessChrome/130', 'undici', ''])(
    'ignores crawler or test user agent %s even with an external referrer', userAgent => {
      const referer = 'https://gitlab.com/owner/repo';
      expect(classifyBadgeEmbedRequest({ userAgent, referer })).toEqual({ shouldTrack: false, source: 'crawler-or-test' });
      trackBadgeImpression({ kind: 'pkg', requestHeaders: new Headers({ 'user-agent': userAgent, referer }) });
      expect(metric).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    });

  it.each([
    ['sec-fetch-site', 'same-origin'], ['sec-fetch-site', 'same-site'],
    ['referer', 'https://winget.zktww.cn/p/Git.Git'],
    ['referer', 'https://winget-pulse-preview.vercel.app/pr/482214'],
    ['referer', 'http://localhost:5173/']
  ])('ignores site previews with %s %s', (header, value) => {
    const requestHeaders = new Headers({ 'user-agent': 'Mozilla/5.0', [header]: value });
    trackBadgeImpression({ kind: 'compare', requestHeaders });
    expect(metric).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['Mozilla/5.0', 'https://www.github.com/org/project', 'github.com'],
    ['Mozilla/5.0', 'https://gitlab.com/group', 'gitlab.com'],
    ['Mozilla/5.0', 'https://gitee.com/group', 'gitee.com'],
    ['Mozilla/5.0', 'https://github.com.example.org/private?q=user', 'external'],
    ['Mozilla/5.0', 'https://docs.example.org/private?q=user', 'external'],
    ['GitLab-Camo', '', 'git-camo-proxy'],
    ['Discordbot', '', 'discord'],
    ['Slackbot', '', 'slack'],
    ['Lark', '', 'feishu'],
    ['TelegramBot', '', 'telegram'],
    ['Obsidian', '', 'markdown-editor']
  ])('limits %s %s to the source enum %s', (userAgent, referer, source) => {
    expect(classifyBadgeEmbedRequest({ userAgent, referer })).toEqual({ shouldTrack: true, source });
  });
});
