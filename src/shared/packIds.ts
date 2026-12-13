export const PACK_LIMIT = 100;

// Structured IDs can contain punctuation, commas and non-ASCII letters.
export function validPackId(id: string): boolean {
  return id.length <= 128 && /^[\p{L}\p{N}_!&@+,-]+(?:\.[\p{L}\p{N}_!&@+,-]+)+$/u.test(id)
    && /\p{L}/u.test(id) && id.toLowerCase() !== 'unknown.prtitle';
}

export function normalizeIds(input: readonly string[]) {
  const seen = new Set<string>();
  const ids: string[] = [];
  let rejected = 0;
  for (const value of input) {
    const id = value.trim();
    if (!validPackId(id)) { rejected++; continue; }
    const key = id.toLowerCase();
    if (!seen.has(key)) ids.push(id);
    seen.add(key);
  }
  return { ids, rejected };
}

export function readPackIds(params: URLSearchParams) {
  return normalizeIds(params.has('id') ? params.getAll('id') : (params.get('ids') ?? '').split(',').filter(Boolean));
}

export function packParams(ids: string[], params = new URLSearchParams()) {
  if (ids.some(id => id.includes(','))) {
    for (const id of ids) params.append('id', id);
  } else {
    params.set('ids', ids.join(','));
  }
  return params;
}
