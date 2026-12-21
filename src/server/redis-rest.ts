type Store = { url: string; token: string };

// Optional Redis REST storage for counters and monitoring. Never forward request headers or credentials to
// redirects. Deployment secrets are server-only and unrelated to GA.
export function sharedStore(scope: 'usage' | 'monitor'): Store | null {
  // A counter-only endpoint may not implement sorted sets or atomic leases.
  // Never borrow either credential from the other store.
  const url = (scope === 'monitor' ? process.env.PULSE_MONITOR_REST_URL : process.env.PULSE_USAGE_REST_URL)?.trim();
  const token = (scope === 'monitor' ? process.env.PULSE_MONITOR_REST_TOKEN : process.env.PULSE_USAGE_REST_TOKEN)?.trim();
  if (!url && !token) return null;
  if (!url || !token) throw new Error('Incomplete Redis configuration');
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new Error('Invalid Redis endpoint');
  return { url: endpoint.origin, token };
}

export async function transaction(store: Store, commands: (string | number)[][]) {
  const res = await fetch(store.url + '/multi-exec', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
    headers: { Authorization: 'Bearer ' + store.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands)
  });
  if (!res.ok) throw new Error('Usage storage unavailable');
  const results = await res.json();
  if (!Array.isArray(results) || results.length !== commands.length ||
      results.some(row => !row || row.error || row.result === undefined)) throw new Error('Incomplete usage response');
  return results.map(row => row.result as unknown);
}
