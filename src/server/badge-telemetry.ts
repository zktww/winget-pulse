import { metric } from '@vercel/functions';
import { recordUsage } from './usage.js';

export type BadgeKind = 'pr' | 'pkg' | 'compare';

export interface ClassifiedBadgeSource {
  shouldTrack: boolean;
  source: string;
}

const OWN_HOST_RE =
  /(?:^|\.)(?:winget\.zktww\.cn|winget-pulse[^\s/]*\.vercel\.app|localhost|127\.0\.0\.1)$/i;

const SEARCH_CRAWLER_RE =
  /GPTBot|OAI-SearchBot|ChatGPT-User|Google-InspectionTool|ClaudeBot|PerplexityBot|Googlebot|bingbot|Baiduspider|YandexBot|DuckDuckBot|Applebot|Bytespider|PetalBot|SemrushBot|AhrefsBot|MJ12bot/i;

/**
 * Classifies an incoming `/badge/*` HTTP request so we ONLY record genuine external
 * README / website / doc embeds (e.g. `github-camo`, external `Referer`, chat/doc unfurlers)
 * and never pollute stats with our own site's preview `<img>` tags or search spiders.
 */
export function classifyBadgeEmbedRequest(headers: {
  userAgent?: string | null;
  referer?: string | null;
  secFetchSite?: string | null;
}): ClassifiedBadgeSource {
  const ua = (headers.userAgent ?? '').trim();
  const referer = (headers.referer ?? '').trim();
  const secFetchSite = (headers.secFetchSite ?? '').trim().toLowerCase();

  if (!ua || SEARCH_CRAWLER_RE.test(ua) || /vitest|node-fetch|undici|headlesschrome/i.test(ua)) {
    return { shouldTrack: false, source: 'crawler-or-test' };
  }
  if (secFetchSite === 'same-origin' || secFetchSite === 'same-site') {
    return { shouldTrack: false, source: 'self-preview' };
  }
  if (/github-camo/i.test(ua)) return { shouldTrack: true, source: 'github-camo' };

  if (referer) {
    try {
      const refHost = new URL(referer).hostname.toLowerCase().replace(/^www\./, '');
      if (OWN_HOST_RE.test(refHost)) {
        return { shouldTrack: false, source: 'self-preview' };
      }
      if (refHost) {
        const source = ['github.com', 'gitee.com', 'gitlab.com'].includes(refHost) ? refHost : 'external';
        return { shouldTrack: true, source };
      }
    } catch {
      // Fall through if Referer is malformed
    }
  }

  // Recognize non-Referer unfurlers / desktop Markdown clients (Gitee/GitLab camo, Discord, Slack, Feishu, Obsidian)
  if (/camo/i.test(ua)) return { shouldTrack: true, source: 'git-camo-proxy' };
  if (/Discordbot/i.test(ua)) return { shouldTrack: true, source: 'discord' };
  if (/Slack/i.test(ua)) return { shouldTrack: true, source: 'slack' };
  if (/Lark|Feishu/i.test(ua)) return { shouldTrack: true, source: 'feishu' };
  if (/TelegramBot/i.test(ua)) return { shouldTrack: true, source: 'telegram' };
  if (/Obsidian|Typora|VSCode/i.test(ua)) return { shouldTrack: true, source: 'markdown-editor' };

  return { shouldTrack: false, source: 'direct-unknown' };
}

// A cached image request is not a visit. Keep this aggregate separate from web analytics.
export function trackBadgeImpression({ kind, target, requestHeaders }: {
  kind: BadgeKind;
  target?: string;
  requestHeaders: Headers;
}): void {
  const { shouldTrack, source } = classifyBadgeEmbedRequest({
    userAgent: requestHeaders.get('user-agent'),
    referer: requestHeaders.get('referer'),
    secFetchSite: requestHeaders.get('sec-fetch-site')
  });
  if (!shouldTrack) return;
  // Only canonical IDs resolved by the catalog / upstream are passed in.
  recordUsage({ kind, source, target: target ?? 'other' });
  try {
    metric('pulse.badge.external_embed', 1, { kind, source });
  } catch {
    // Metrics may be unavailable outside Vercel.
  }
}
