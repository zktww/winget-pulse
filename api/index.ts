import { app } from '../src/server/app.js';

function normalizeRewrittenRequest(request: Request): Request {
  const url = new URL(request.url);
  const rewrittenPath = url.searchParams.get('__path');
  if (rewrittenPath === null) return request;

  url.pathname = `/api/${rewrittenPath.replace(/^\/+/, '')}`;
  url.searchParams.delete('__path');
  return new Request(url.toString(), request);
}

export async function GET(request: Request): Promise<Response> {
  try {
    return await app.fetch(normalizeRewrittenRequest(request));
  } catch (err) {
    console.error(
      JSON.stringify({
        message: 'vercel GET handler error',
        error: err instanceof Error ? err.message : String(err)
      })
    );
    return Response.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function HEAD(request: Request): Promise<Response> {
  const normalized = normalizeRewrittenRequest(request);
  const getReq = new Request(normalized.url, { headers: normalized.headers, method: 'GET' });
  const res = await GET(getReq);
  return new Response(null, { status: res.status, headers: res.headers });
}

export async function POST(request: Request): Promise<Response> {
  try {
    return await app.fetch(normalizeRewrittenRequest(request));
  } catch (err) {
    console.error(
      JSON.stringify({
        message: 'vercel POST handler error',
        error: err instanceof Error ? err.message : String(err)
      })
    );
    return Response.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function OPTIONS(request: Request): Promise<Response> {
  return app.fetch(normalizeRewrittenRequest(request));
}
