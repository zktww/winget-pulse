// Authenticated Cloudflare Worker relay for WinGet Pulse (`winget-pulse-gh-proxy`).
// - Slims large GitHub REST PR / Search JSON payloads (~400x smaller over cross-border links)
// - Edge-caches immutable WinGet YAML manifests (`/_raw/...`)
// - Relays and edge-caches public domain favicons & GitHub avatars (`/_icon/...`) without SSRF exposure

const FORWARDED_HEADERS = [
  'authorization',
  'accept',
  'content-type',
  'user-agent',
  'x-github-api-version',
  'if-none-match',
  'if-modified-since'
];

const RESPONSE_PASSTHROUGH_HEADERS = [
  'content-type',
  'etag',
  'last-modified',
  'location',
  'link',
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-used',
  'x-ratelimit-resource',
  'x-github-request-id'
];

const MAX_SLIM_BYTES = 25 * 1024 * 1024;
const PULLS_LIST_RE = /^\/repos\/[^/]+\/[^/]+\/pulls$/;
const SINGLE_PULL_RE = /^\/repos\/[^/]+\/[^/]+\/pulls\/\d+$/;
const RAW_MANIFEST_RE = /^\/_raw\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/master\/manifests\/.+\.ya?ml)$/;
const PUBLIC_DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;
const RESERVED_DOMAIN_SUFFIX_RE = /\.(?:local|internal|localhost|arpa|invalid|test|onion)$/i;
const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

async function verifyToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) {
    return false;
  }
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected))
  ]);
  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function hasDotDot(pathname) {
  if (pathname.includes('..')) return true;
  try {
    return decodeURIComponent(pathname).includes('..');
  } catch {
    return true;
  }
}

export function isValidPublicDomain(domain) {
  if (typeof domain !== 'string' || domain.length < 4 || domain.length > 253) return false;
  if (!PUBLIC_DOMAIN_RE.test(domain)) return false;
  if (RESERVED_DOMAIN_SUFFIX_RE.test(domain)) return false;
  return true;
}

function slimPr(pr) {
  if (!pr || typeof pr !== 'object') return pr;
  const out = {
    number: pr.number,
    title: pr.title,
    state: pr.state,
    draft: Boolean(pr.draft),
    merged: typeof pr.merged === 'boolean' ? pr.merged : Boolean(pr.merged_at),
    html_url: pr.html_url,
    created_at: pr.created_at,
    updated_at: pr.updated_at,
    closed_at: pr.closed_at ?? null,
    merged_at: pr.merged_at ?? null,
    user: pr.user && typeof pr.user.login === 'string' ? { login: pr.user.login } : null,
    labels: Array.isArray(pr.labels)
      ? pr.labels
          .map((l) => (l && typeof l.name === 'string' ? { name: l.name } : null))
          .filter(Boolean)
      : []
  };
  if (pr.pull_request && typeof pr.pull_request === 'object') {
    out.pull_request = { merged_at: pr.pull_request.merged_at ?? null };
  }
  return out;
}

function copyResponseHeaders(upstreamHeaders, cacheControl = 'no-store') {
  const out = new Headers({
    'Cache-Control': cacheControl,
    'X-Robots-Tag': 'noindex'
  });
  for (const key of RESPONSE_PASSTHROUGH_HEADERS) {
    const val = upstreamHeaders.get(key);
    if (val !== null) out.set(key, val);
  }
  return out;
}

export default {
  async fetch(request, env) {
    const inUrl = new URL(request.url);
    try {
      if (inUrl.pathname === '/_health' && (request.method === 'GET' || request.method === 'HEAD')) {
        return Response.json(
          { ok: true, service: 'winget-pulse-gh-proxy' },
          { headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } }
        );
      }

      if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST') {
        return Response.json(
          { error: 'method_not_allowed' },
          { status: 405, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      const providedKey = request.headers.get('x-pulse-proxy-key') ?? '';
      const authed = await verifyToken(providedKey, env.PROXY_TOKEN ?? '');
      if (!authed) {
        return Response.json(
          { error: 'unauthorized' },
          { status: 401, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      if (hasDotDot(inUrl.pathname)) {
        return Response.json({ error: 'invalid_path' }, { status: 400 });
      }

      if (inUrl.pathname.startsWith('/_raw/')) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return Response.json({ error: 'method_not_allowed' }, { status: 405 });
        }
        const rawMatch = RAW_MANIFEST_RE.exec(inUrl.pathname);
        if (!rawMatch) {
          return Response.json({ error: 'invalid_raw_path' }, { status: 400 });
        }
        const rawUpstream = await fetch('https://raw.githubusercontent.com/' + rawMatch[1], {
          method: request.method,
          headers: { 'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)' },
          redirect: 'error',
          cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 86400, '404': 600 } }
        });
        const ttlHeader = rawUpstream.status === 200 ? 'private, max-age=86400' : 'no-store';
        return new Response(rawUpstream.body, {
          status: rawUpstream.status,
          headers: copyResponseHeaders(rawUpstream.headers, ttlHeader)
        });
      }

      if (inUrl.pathname === '/_icon/domain') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return Response.json({ error: 'method_not_allowed' }, { status: 405 });
        }
        const domain = (inUrl.searchParams.get('d') ?? '').trim().toLowerCase();
        if (!isValidPublicDomain(domain)) {
          return Response.json({ error: 'invalid_domain' }, { status: 400 });
        }
        const iconCf = { cacheEverything: true, cacheTtlByStatus: { '200-299': 604800, '404': 21600 } };
        const sources = [
          `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`,
          `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`
        ];
        for (const srcUrl of sources) {
          const iconRes = await fetch(srcUrl, {
            method: request.method,
            headers: { 'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)' },
            redirect: 'follow',
            cf: iconCf
          });
          const ct = iconRes.headers.get('content-type') ?? '';
          if (iconRes.status === 200 && ct.startsWith('image/')) {
            return new Response(iconRes.body, {
              status: 200,
              headers: new Headers({
                'Content-Type': ct,
                'Cache-Control': 'private, max-age=604800',
                'X-Robots-Tag': 'noindex'
              })
            });
          }
          await iconRes.body?.cancel().catch(() => {});
        }
        return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }

      if (inUrl.pathname === '/_icon/github') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return Response.json({ error: 'method_not_allowed' }, { status: 405 });
        }
        const owner = (inUrl.searchParams.get('u') ?? '').trim();
        if (!GITHUB_OWNER_RE.test(owner)) {
          return Response.json({ error: 'invalid_owner' }, { status: 400 });
        }
        const avatarRes = await fetch(
          `https://avatars.githubusercontent.com/${encodeURIComponent(owner)}?size=128`,
          {
            method: request.method,
            headers: { 'User-Agent': 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)' },
            redirect: 'follow',
            cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 604800, '404': 21600 } }
          }
        );
        const ct = avatarRes.headers.get('content-type') ?? '';
        if (avatarRes.status === 200 && ct.startsWith('image/')) {
          return new Response(avatarRes.body, {
            status: 200,
            headers: new Headers({
              'Content-Type': ct,
              'Cache-Control': 'private, max-age=604800',
              'X-Robots-Tag': 'noindex'
            })
          });
        }
        await avatarRes.body?.cancel().catch(() => {});
        return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }

      if (request.method === 'POST' && inUrl.pathname !== '/graphql') {
        return Response.json({ error: 'forbidden_post_target' }, { status: 403 });
      }

      const upstreamHeaders = new Headers();
      for (const key of FORWARDED_HEADERS) {
        const val = request.headers.get(key);
        if (val !== null) upstreamHeaders.set(key, val);
      }
      if (!upstreamHeaders.has('user-agent')) {
        upstreamHeaders.set('user-agent', 'WinGet-Pulse/2.0 (+https://winget.zktww.cn)');
      }

      const upstreamUrl = 'https://api.github.com' + inUrl.pathname + inUrl.search;
      const upstreamRes = await fetch(upstreamUrl, {
        method: request.method,
        headers: upstreamHeaders,
        body: request.method === 'POST' ? request.body : undefined,
        redirect: 'manual'
      });

      const outHeaders = copyResponseHeaders(upstreamRes.headers);
      const wantSlim = request.headers.get('x-pulse-slim-pulls') === '1';
      const contentLen = Number(upstreamRes.headers.get('content-length') ?? 0);
      const isJson = (upstreamRes.headers.get('content-type') ?? '').includes('json');

      if (
        wantSlim &&
        request.method === 'GET' &&
        upstreamRes.status === 200 &&
        isJson &&
        !(contentLen > MAX_SLIM_BYTES)
      ) {
        if (PULLS_LIST_RE.test(inUrl.pathname)) {
          const data = await upstreamRes.json();
          if (Array.isArray(data)) {
            outHeaders.set('content-type', 'application/json; charset=utf-8');
            return new Response(JSON.stringify(data.map(slimPr)), {
              status: 200,
              headers: outHeaders
            });
          }
        } else if (SINGLE_PULL_RE.test(inUrl.pathname)) {
          const data = await upstreamRes.json();
          outHeaders.set('content-type', 'application/json; charset=utf-8');
          return new Response(JSON.stringify(slimPr(data)), {
            status: 200,
            headers: outHeaders
          });
        } else if (inUrl.pathname === '/search/issues') {
          const data = await upstreamRes.json();
          if (data && typeof data === 'object' && Array.isArray(data.items)) {
            outHeaders.set('content-type', 'application/json; charset=utf-8');
            return new Response(
              JSON.stringify({
                total_count: data.total_count,
                incomplete_results: Boolean(data.incomplete_results),
                items: data.items.map(slimPr)
              }),
              { status: 200, headers: outHeaders }
            );
          }
        }
      }

      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        headers: outHeaders
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({
          message: 'gh_proxy_error',
          method: request.method,
          path: inUrl.pathname,
          error: message
        })
      );
      return Response.json(
        { error: 'upstream_fetch_failed' },
        { status: 502, headers: { 'Cache-Control': 'no-store' } }
      );
    }
  }
};
