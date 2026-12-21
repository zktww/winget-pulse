import { readFileSync } from 'node:fs';

// Exercise the deployed rule order, not a second client routing policy.
// This covers only the exact document routes and predicates used below.
const { rewrites } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
export function destinationFor(url, headers = {}) {
  if (!['/pack', '/packages'].includes(url.pathname)) return null;
  function matches({ type, key, value }) {
    const input = type === 'query' ? url.searchParams.get(key) : headers[key];
    return input != null && (value === undefined || new RegExp('^(?:' + value + ')$').test(input));
  }
  const rule = rewrites.find(r =>
    (r.source === url.pathname || r.source === '/:docRoute(pack|packages)') &&
    (!r.has || r.has.every(matches)) && !r.missing?.some(matches));
  return rule?.destination.replace('/:docRoute', url.pathname);
}

export function entryFor(url, headers) {
  const dest = destinationFor(url, headers);
  return dest?.endsWith('.html') ? dest : null;
}
