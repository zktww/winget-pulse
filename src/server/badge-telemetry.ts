import { metric, waitUntil } from '@vercel/functions';

export type BadgeKind = 'pr' | 'pkg';

export interface ClassifiedBadgeSource {
  shouldTrack: boolean;
  source: string;
}

const OWN_HOST_RE =
  /(?:^|\.)(?:winget\.zktww\.cn|winget-pulse[^\s/]*\.vercel\.app|localhost|127\.0\.0\.1)$/i;

const SEARCH_CRAWLER_RE =
  /Googlebot|bingbot|Baiduspider|YandexBot|DuckDuckBot|Applebot|Bytespider|PetalBot|SemrushBot|AhrefsBot|MJ12bot/i;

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

  // 1. GitHub's official README/Issue/PR image proxy (`camo.githubusercontent.com`)
  if (/github-camo/i.test(ua)) {
    return { shouldTrack: true, source: 'github-camo' };
  }

  // 2. Filter out same-origin preview images rendered on winget.zktww.cn itself
  if (secFetchSite === 'same-origin' || secFetchSite === 'same-site') {
    if (!referer) {
      return { shouldTrack: false, source: 'self-preview' };
    }
  }

  if (referer) {
    try {
      const refHost = new URL(referer).hostname.toLowerCase().replace(/^www\./, '');
      if (OWN_HOST_RE.test(refHost)) {
        return { shouldTrack: false, source: 'self-preview' };
      }
      if (refHost) {
        return { shouldTrack: true, source: refHost };
      }
    } catch {
      // Fall through if Referer is malformed
    }
  }

  // 3. Filter out generic search engine crawlers & local test runners
  if (!ua || SEARCH_CRAWLER_RE.test(ua) || /vitest|node-fetch|undici/i.test(ua)) {
    return { shouldTrack: false, source: 'crawler-or-test' };
  }

  // 4. Recognize non-Referer unfurlers / desktop Markdown clients (Gitee/GitLab camo, Discord, Slack, Feishu, Obsidian)
  if (/camo/i.test(ua)) return { shouldTrack: true, source: 'git-camo-proxy' };
  if (/Discordbot/i.test(ua)) return { shouldTrack: true, source: 'discord' };
  if (/Slack/i.test(ua)) return { shouldTrack: true, source: 'slack' };
  if (/Lark|Feishu/i.test(ua)) return { shouldTrack: true, source: 'feishu' };
  if (/TelegramBot/i.test(ua)) return { shouldTrack: true, source: 'telegram' };
  if (/Obsidian|Typora|VSCode/i.test(ua)) return { shouldTrack: true, source: 'markdown-editor' };

  return { shouldTrack: false, source: 'direct-unknown' };
}

async function deriveAnonymousClientId(seed: string): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  const bytes = new TextEncoder().encode(`wp-badge:${day}:${seed}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const partA =
    (((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0) % 900000000 +
    100000000;
  const partB =
    (((digest[4] << 24) | (digest[5] << 16) | (digest[6] << 8) | digest[7]) >>> 0) % 900000000 +
    100000000;
  return `${partA}.${partB}`;
}

export function trackBadgeImpression(opts: {
  kind: BadgeKind;
  target: string;
  state: string;
  requestHeaders: Headers;
}): void {
  const measurementId = (
    process.env.GA_MEASUREMENT_ID ||
    process.env.VITE_GA_MEASUREMENT_ID ||
    ''
  ).trim();
  const apiSecret = (process.env.GA_MP_API_SECRET || '').trim();
  if (!measurementId || !apiSecret) return;

  const classified = classifyBadgeEmbedRequest({
    userAgent: opts.requestHeaders.get('user-agent'),
    referer: opts.requestHeaders.get('referer'),
    secFetchSite: opts.requestHeaders.get('sec-fetch-site')
  });
  if (!classified.shouldTrack) return;

  const ipHint =
    opts.requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    opts.requestHeaders.get('user-agent') ||
    opts.target;

  const task = (async () => {
    try {
      try {
        metric('pulse.badge.external_embed', 1, {
          kind: opts.kind,
          source: classified.source
        });
      } catch {
        // Ignore outside Vercel runtime
      }

      const clientId = await deriveAnonymousClientId(`${ipHint}:${classified.source}`);
      const endpoint = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(
        measurementId
      )}&api_secret=${encodeURIComponent(apiSecret)}`;

      // Omit session_id & engagement_time_msec on passive external README <img> loads so GA4
      // records badge_view events, users, and custom dimensions without creating Unassigned web sessions.
      await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: clientId,
          non_personalized_ads: true,
          events: [
            {
              name: 'badge_view',
              params: {
                badge_kind: opts.kind,
                badge_target: opts.target,
                badge_key: `${opts.kind}:${opts.target}`,
                badge_source: classified.source,
                badge_state: opts.state
              }
            }
          ]
        }),
        signal: AbortSignal.timeout(2000)
      });
    } catch {
      // Never impact badge rendering if telemetry network fails
    }
  })();

  try {
    waitUntil(task);
  } catch {
    // Outside Vercel Fluid Compute runtime, promise runs detached
  }
}
