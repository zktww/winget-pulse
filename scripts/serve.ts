// Standalone production server for hosts outside Vercel (Docker / systemd).
// Reproduces the vercel.json pipeline: headers -> redirects -> static files ->
// rewrites, then hands /api/index?__path=... to the same Hono app as api/index.ts.
// An optional in-process scheduler replaces Vercel Schedules (/api/health/jobs).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { app } from '../src/server/app.js';

interface Condition { type: 'query' | 'header'; key: string; value?: string }
interface Rule { source: string; destination?: string; has?: Condition[]; missing?: Condition[]; permanent?: boolean;
  headers?: { key: string; value: string }[] }
export interface VercelConfig { headers?: Rule[]; redirects?: Rule[]; rewrites?: Rule[] }

export interface StandaloneOptions {
  distDir?: string;
  publicOrigin?: string;
  config?: VercelConfig;
  fetchApp?: (request: Request) => Response | Promise<Response>;
}

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const defaultDistDir = path.resolve(process.env.PULSE_DIST_DIR || 'dist');
const defaultOrigin = (process.env.SITE_ORIGIN || 'https://winget.zktww.cn').replace(/\/+$/, '');
const defaultConfig = JSON.parse(fs.readFileSync(path.resolve(process.env.PULSE_VERCEL_JSON || 'vercel.json'), 'utf8')) as VercelConfig;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm'
};

// path-to-regexp subset used by vercel.json: literals, (groups), :name(regex) and lookaheads.
function compile(source: string) {
  return new RegExp('^' + source.replace(/:(\w+)\(/g, '(?<$1>') + '$');
}
const compiled = <T extends Rule>(rules: T[] = []) => rules.map(rule => ({ rule, re: compile(rule.source) }));

// RFC 9110 §8.8.3.2 weak comparison for GET/HEAD If-None-Match (handles single, list, strong/weak and *).
export function etagMatches(ifNoneMatch: string | string[] | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const raw = (Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : ifNoneMatch).trim();
  if (!raw) return false;
  if (raw === '*') return true;
  const stripWeak = (v: string) => v.trim().replace(/^W\//i, '');
  const target = stripWeak(etag);
  const tokens = raw.match(/(?:W\/)?"[^"]*"/gi);
  return tokens ? tokens.some(tok => stripWeak(tok) === target) : false;
}

function conditionMatches(cond: Condition, url: URL, headers: Headers) {
  const input = cond.type === 'query' ? url.searchParams.get(cond.key) : headers.get(cond.key);
  return input != null && (cond.value === undefined || new RegExp('^(?:' + cond.value + ')$').test(input));
}

function matchRule(entries: { rule: Rule; re: RegExp }[], url: URL, headers: Headers) {
  for (const { rule, re } of entries) {
    const m = re.exec(url.pathname);
    if (!m) continue;
    if (rule.has && !rule.has.every(c => conditionMatches(c, url, headers))) continue;
    if (rule.missing?.some(c => conditionMatches(c, url, headers))) continue;
    return { rule, m };
  }
  return null;
}

const encodeQueryCapture = (v: string) => v.replace(/[+&#=]/g, (ch) => encodeURIComponent(ch));

export function substitute(destination: string, m: RegExpExecArray) {
  const qIdx = destination.indexOf('?');
  const pathPart = qIdx === -1 ? destination : destination.slice(0, qIdx);
  const queryPart = qIdx === -1 ? '' : destination.slice(qIdx);
  const apply = (tpl: string, inQuery: boolean) => {
    const fmt = (raw: string | undefined) => (inQuery ? encodeQueryCapture(raw ?? '') : (raw ?? ''));
    let out = tpl.replace(/\$(\d)/g, (_, i) => fmt(m[Number(i)]));
    for (const [name, value] of Object.entries(m.groups ?? {})) {
      out = out.replaceAll(':' + name, fmt(value));
    }
    return out;
  };
  return apply(pathPart, false) + (queryPart ? apply(queryPart, true) : '');
}

function configHeaders(headerRules: { rule: Rule; re: RegExp }[], url: URL, headers: Headers) {
  const out: [string, string][] = [];
  for (const { rule, re } of headerRules) {
    if (re.test(url.pathname) && (!rule.has || rule.has.every(c => conditionMatches(c, url, headers)))) {
      for (const h of rule.headers ?? []) out.push([h.key, h.value]);
    }
  }
  return out;
}

function staticFile(distDir: string, pathname: string) {
  if (pathname === '/' || pathname.endsWith('/')) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  const file = path.resolve(distDir, '.' + decoded);
  if (!file.startsWith(distDir + path.sep)) return null;
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? { file, stat } : null;
  } catch { return null; }
}

function toRequest(req: IncomingMessage, url: URL): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }
  const method = req.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  // Node's fetch requires duplex for streamed request bodies.
  const init: RequestInit & { duplex?: 'half' } = {
    method, headers,
    body: hasBody ? (Readable.toWeb(req) as unknown as ReadableStream) : undefined,
    duplex: hasBody ? 'half' : undefined
  };
  return new Request(url, init);
}

// The tunnel uplink is the bottleneck. Compress text before it leaves the host.
const acceptEncoding = new WeakMap<ServerResponse, string>();
const COMPRESSIBLE = /^(?:text\/|application\/(?:json|xml|javascript|manifest\+json|rss\+xml|atom\+xml|vnd\.oai\.openapi\+json)|image\/svg\+xml)/i;

async function send(res: ServerResponse, response: Response, extra: [string, string][], head: boolean) {
  const headers = new Headers(response.headers);
  for (const [key, value] of extra) headers.set(key, value);
  // RFC 9110 §8.6 / §15.4.5: 1xx, 204 and 304 responses MUST NOT carry Content-Length or Transfer-Encoding.
  // Non-zero Content-Length on 304 causes HTTP/2 proxies (such as cloudflared) to abort with HTTP 520.
  const bodylessStatus = response.status < 200 || response.status === 204 || response.status === 304;
  if (bodylessStatus) {
    headers.delete('content-length');
    headers.delete('content-encoding');
    headers.delete('transfer-encoding');
  }
  const accept = acceptEncoding.get(res) ?? '';
  const size = Number(headers.get('content-length') ?? NaN);
  const encoding = !bodylessStatus && response.body && !head && response.status === 200 && !headers.has('content-encoding') &&
    COMPRESSIBLE.test(headers.get('content-type') ?? '') && !(size < 1024)
    ? (/\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null) : null;
  if (encoding) {
    headers.set('content-encoding', encoding);
    headers.delete('content-length');
    headers.set('vary', headers.has('vary') ? headers.get('vary') + ', Accept-Encoding' : 'Accept-Encoding');
  }
  const out: Record<string, string | string[]> = {};
  headers.forEach((value, key) => { out[key] = value; });
  const cookies = headers.getSetCookie?.() ?? [];
  if (cookies.length) out['set-cookie'] = cookies;
  res.writeHead(response.status, out);
  if (bodylessStatus || head || !response.body) {
    await response.body?.cancel().catch(() => {});
    res.end();
    return;
  }
  const source = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
  const stages: NodeJS.ReadableStream[] = [source];
  if (encoding === 'br') {
    stages.push(zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }));
  } else if (encoding === 'gzip') {
    stages.push(zlib.createGzip({ level: 6 }));
  }
  try {
    await (pipeline as unknown as (...streams: unknown[]) => Promise<void>)(...stages, res);
  } catch {
    res.destroy();
  }
}

export function createStandaloneHandler(opts: StandaloneOptions = {}) {
  const distDir = path.resolve(opts.distDir ?? defaultDistDir);
  const publicOrigin = (opts.publicOrigin ?? defaultOrigin).replace(/\/+$/, '');
  const cfg = opts.config ?? defaultConfig;
  const fetchApp = opts.fetchApp ?? ((request: Request) => app.fetch(request));
  const headerRules = compiled(cfg.headers);
  const redirectRules = compiled(cfg.redirects);
  const rewriteRules = compiled(cfg.rewrites);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', publicOrigin);
    const head = req.method === 'HEAD';
    const reqHeaders = new Headers(Object.entries(req.headers).flatMap(([k, v]) =>
      v === undefined ? [] : [[k, Array.isArray(v) ? v.join(', ') : v] as [string, string]]));
    const extra = configHeaders(headerRules, url, reqHeaders);
    acceptEncoding.set(res, String(req.headers['accept-encoding'] ?? ''));

    // Vercel Web Analytics is not available here. Keep the client script quiet.
    if (url.pathname.startsWith('/_vercel/')) {
      const isScript = url.pathname.endsWith('.js');
      return send(res, new Response(isScript ? '' : null, {
        status: isScript ? 200 : 204,
        headers: isScript ? { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' } : {}
      }), [], head);
    }

    const redirect = matchRule(redirectRules, url, reqHeaders);
    if (redirect?.rule.destination) {
      const target = new URL(substitute(redirect.rule.destination, redirect.m), publicOrigin);
      if (!target.search) target.search = url.search;
      return send(res, new Response(null, { status: redirect.rule.permanent ? 308 : 307, headers: { location: target.pathname + target.search } }), extra, head);
    }

    if (req.method === 'GET' || head) {
      const hit = staticFile(distDir, url.pathname);
      if (hit) {
        const etag = `W/"${hit.stat.size.toString(16)}-${Math.floor(hit.stat.mtimeMs).toString(16)}"`;
        if (etagMatches(req.headers['if-none-match'], etag)) {
          return send(res, new Response(null, {
            status: 304,
            headers: { etag, 'cache-control': 'public, max-age=0, must-revalidate' }
          }), extra, true);
        }
        const base: Record<string, string> = {
          'content-type': MIME[path.extname(hit.file).toLowerCase()] ?? 'application/octet-stream',
          'content-length': String(hit.stat.size), etag,
          'cache-control': 'public, max-age=0, must-revalidate'
        };
        const body = head ? null : (Readable.toWeb(fs.createReadStream(hit.file)) as unknown as ReadableStream);
        return send(res, new Response(body, { status: 200, headers: base }), extra, head);
      }
    }

    const rewrite = matchRule(rewriteRules, url, reqHeaders);
    if (rewrite?.rule.destination) {
      const dest = new URL(substitute(rewrite.rule.destination, rewrite.m), publicOrigin);
      if (dest.pathname.endsWith('.html')) {
        const hit = staticFile(distDir, dest.pathname);
        if (hit) {
          const body = head ? null : (Readable.toWeb(fs.createReadStream(hit.file)) as unknown as ReadableStream);
          return send(res, new Response(body, { status: 200, headers: {
            'content-type': 'text/html; charset=utf-8',
            'content-length': String(hit.stat.size),
            'cache-control': 'public, max-age=0, must-revalidate'
          } }), extra, head);
        }
      } else {
        // Vercel merges the original query string into the rewritten destination.
        for (const [k, v] of url.searchParams) if (!dest.searchParams.has(k)) dest.searchParams.append(k, v);
        const rewritten = dest.searchParams.get('__path');
        if (dest.pathname === '/api/index' && rewritten !== null) {
          dest.pathname = '/api/' + rewritten.replace(/^\/+/, '');
          dest.searchParams.delete('__path');
        }
        const response = await fetchApp(toRequest(req, dest));
        return send(res, response, extra, head);
      }
    }

    return send(res, new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } }), extra, head);
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch(err => {
      console.error(JSON.stringify({ message: 'standalone handler error', error: err instanceof Error ? err.message : String(err) }));
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal Server Error' }));
    });
  };
}

if (!process.env.VITEST) {
  const server = createServer(createStandaloneHandler());
  server.keepAliveTimeout = 65_000;
  const warmOverview = () => {
    void Promise.resolve(app.fetch(new Request(defaultOrigin + '/api/v2/overview')))
      .then((r) => r.body?.cancel())
      .catch(() => {});
  };
  server.listen(port, host, () => {
    console.log(`[winget-pulse] listening on http://${host}:${port} (origin ${defaultOrigin})`);
    // Keep SQLite catalog, 5-minute PR snapshot and upstream TLS socket pool warm.
    warmOverview();
    setInterval(warmOverview, 4 * 60_000).unref();
  });

  // Replaces Vercel Schedules: GET /api/health/jobs every 15 minutes with the cron credentials.
  if (process.env.PULSE_INTERNAL_CRON === '1' && process.env.CRON_SECRET?.trim()) {
    const quarter = 15 * 60_000;
    const run = async () => {
      const scheduledAt = new Date(Math.floor(Date.now() / quarter) * quarter).toISOString();
      try {
        const response = await app.fetch(new Request(defaultOrigin + '/api/health/jobs', { headers: {
          'user-agent': 'vercel-cron/1.0', authorization: 'Bearer ' + process.env.CRON_SECRET!.trim(),
          'ce-vssscheduledat': scheduledAt, 'ce-id': 'standalone-' + scheduledAt
        } }));
        await response.body?.cancel().catch(() => {});
        console.log(JSON.stringify({ message: 'internal cron', scheduledAt, status: response.status }));
      } catch (err) {
        console.error(JSON.stringify({ message: 'internal cron failed', error: err instanceof Error ? err.message : String(err) }));
      }
    };
    const schedule = () => {
      const wait = quarter - (Date.now() % quarter) + 5_000;
      setTimeout(() => { void run(); schedule(); }, wait).unref();
    };
    schedule();
    // Give the first PR snapshot time to warm up before the post-deploy check.
    setTimeout(() => { void run(); }, 120_000).unref();
  }

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 10_000).unref();
    });
  }
}
