import { expect, it } from 'vitest';
import { guidePaths } from '../../shared/guides';
import { buildHref, getRoutePattern, parseCurrentRoute } from './router';

it('round-trips all discovery pages and keeps Following separate in analytics', () => {
  for (const path of [...guidePaths(), '/updates']) {
    const route = parseCurrentRoute(path, '?lang=en');
    expect(buildHref(route)).toBe(path);
    expect(getRoutePattern(route).path).toBe(path);
  }
  expect(getRoutePattern(parseCurrentRoute('/', '?view=following')).path).toBe('/following');
  expect(buildHref(parseCurrentRoute('/following', '?lang=en'))).toBe('/?view=following');
});
