import { releaseFocus, type ReleaseFocus } from '../../shared/release';
import { packParams, readPackIds } from '../../shared/packIds';
import { useCallback, useEffect, useState } from 'react';
import { sanitizeAnalyticsLocation } from '../../shared/analyticsPrivacy';
import { findPresetPackByKey } from '../../shared/presetPacks';

export type RouteState =
  | { name: 'home' }
  | { name: 'following' }
  | { name: 'updates' }
  | { name: 'guides'; slug?: string }
  | {
      name: 'packages';
      q?: string;
      category?: string;
      mode?: string;
      publisher?: string;
      command?: string;
      page?: number;
    }
  | ({ name: 'package'; id: string } & ReleaseFocus)
  | { name: 'pr'; num: number }
  | { name: 'queue'; filter?: string; sort?: string; q?: string; page?: number }
  | { name: 'author'; handle: string }
  | {
      name: 'pack';
      ids: string[];
      rejected?: number;
      title?: string;
      mode?: 'install' | 'upgrade';
      preset?: string;
    };

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseCurrentRoute(pathname: string, search: string): RouteState {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);

  if (clean === '/updates') return { name: 'updates' };
  if (clean === '/guides') return { name: 'guides' };
  if (clean.startsWith('/guides/')) return { name: 'guides', slug: clean.slice(8) };

  if (clean === '/following' || (clean === '/' && params.get('view') === 'following')) return { name: 'following' };

  if (clean.startsWith('/p/') || clean.startsWith('/pkg/')) {
    const prefixLen = clean.startsWith('/pkg/') ? 5 : 3;
    const id = safeDecode(clean.slice(prefixLen)).trim();
    if (id) return { name: 'package', id, ...releaseFocus(params) };
  }

  if (clean.startsWith('/pr/')) {
    const num = Number(clean.slice(4).replace(/[^0-9]/g, ''));
    if (Number.isInteger(num) && num > 0) return { name: 'pr', num };
  }

  if (clean.startsWith('/@')) {
    const handle = safeDecode(clean.slice(2)).replace(/[^A-Za-z0-9-]/g, '');
    if (handle) return { name: 'author', handle };
  }

  if (clean === '/queue') {
    const rawPage = Number(params.get('page') ?? '1');
    return {
      name: 'queue',
      filter: params.get('filter') ?? undefined,
      sort: params.get('sort') ?? undefined,
      q: params.get('q') ?? undefined,
      page: Number.isInteger(rawPage) && rawPage > 1 ? rawPage : undefined
    };
  }

  if (clean === '/packages') {
    const rawPage = Number(params.get('page') ?? '1');
    return {
      name: 'packages',
      q: params.get('q') ?? undefined,
      category: params.get('category') ?? undefined,
      mode: params.get('mode') ?? undefined,
      publisher: params.get('publisher') ?? undefined,
      command: params.get('command') ?? undefined,
      page: Number.isInteger(rawPage) && rawPage > 1 ? rawPage : undefined
    };
  }

  if (clean === '/pack') {
    const parsed = readPackIds(params);
    let ids = parsed.ids;
    const rawPreset = (params.get('preset') ?? '').trim() || undefined;
    const matchedPreset = findPresetPackByKey(rawPreset);
    if (ids.length === 0 && matchedPreset) {
      ids = [...matchedPreset.ids];
    }
    const rawTitle = (params.get('title') ?? '').trim();
    const effectiveTitle =
      rawTitle ||
      (matchedPreset
        ? params.get('lang')?.toLowerCase() === 'en'
          ? matchedPreset.titleEn
          : matchedPreset.titleZh
        : '');
    const rawMode = params.get('mode') === 'upgrade' ? 'upgrade' : undefined;
    return {
      name: 'pack',
      ids,
      rejected: parsed.rejected,
      title: effectiveTitle ? effectiveTitle.slice(0, 48) : undefined,
      mode: rawMode,
      preset: matchedPreset?.key
    };
  }

  return { name: 'home' };
}

export function buildHref(route: RouteState): string {
  switch (route.name) {
    case 'home':
      return '/';
    case 'updates':
      return '/updates';
    case 'guides':
      return route.slug ? `/guides/${encodeURIComponent(route.slug)}` : '/guides';
    case 'following':
      return '/?view=following';
    case 'package': {
      const params = new URLSearchParams();
      if (route.target) params.set('target', route.target);
      if (route.pr) params.set('pr', String(route.pr));
      return `/p/${encodeURIComponent(route.id)}${params.size ? '?' + params.toString() : ''}`;
    }
    case 'pr':
      return `/pr/${route.num}`;
    case 'author':
      return `/@${encodeURIComponent(route.handle)}`;
    case 'queue': {
      const sp = new URLSearchParams();
      if (route.filter && route.filter !== 'all') sp.set('filter', route.filter);
      if (route.sort && route.sort !== 'rank') sp.set('sort', route.sort);
      if (route.q) sp.set('q', route.q);
      if (route.page && route.page > 1) sp.set('page', String(route.page));
      const qs = sp.toString();
      return qs ? `/queue?${qs}` : '/queue';
    }
    case 'packages': {
      const sp = new URLSearchParams();
      if (route.q) sp.set('q', route.q);
      if (route.category && route.category !== 'all') sp.set('category', route.category);
      if (route.mode && route.mode !== 'all') sp.set('mode', route.mode);
      if (route.publisher) sp.set('publisher', route.publisher);
      if (route.command) sp.set('command', route.command);
      if (route.page && route.page > 1) sp.set('page', String(route.page));
      const qs = sp.toString();
      return qs ? `/packages?${qs}` : '/packages';
    }
    case 'pack': {
      const sp = new URLSearchParams();
      if (route.preset && route.ids.length === 0) {
        sp.set('preset', route.preset);
      } else if (route.ids.length > 0) {
        const presetObj = route.preset ? findPresetPackByKey(route.preset) : null;
        if (
          presetObj &&
          presetObj.ids.join(',') === route.ids.join(',') &&
          route.mode !== 'upgrade'
        ) {
          sp.set('preset', presetObj.key);
        } else {
          packParams(route.ids, sp);
          if (route.title && route.title.trim()) sp.set('title', route.title.trim().slice(0, 48));
        }
      } else if (route.title && route.title.trim()) {
        sp.set('title', route.title.trim().slice(0, 48));
      }
      if (route.mode === 'upgrade') sp.set('mode', 'upgrade');
      const qs = sp.toString();
      return qs ? `/pack?${qs}` : '/pack';
    }
  }
}

export function getRoutePattern(route: RouteState): { route: string; path: string } {
  switch (route.name) {
    case 'following':
      return { route: '/following', path: '/following' };
    case 'updates':
      return { route: '/updates', path: '/updates' };
    case 'guides':
      return { route: route.slug ? '/guides/[slug]' : '/guides',
        path: sanitizeAnalyticsLocation(buildHref(route)).pagePath };
    case 'home':
      return { route: '/', path: '/' };
    case 'package':
      return {
        route: '/p/[id]',
        path: sanitizeAnalyticsLocation(`/p/${encodeURIComponent(route.id)}`).pagePath
      };
    case 'pr':
      return { route: '/pr/[num]', path: `/pr/${route.num}` };
    case 'author':
      return {
        route: '/@[handle]',
        path: sanitizeAnalyticsLocation(`/@${encodeURIComponent(route.handle)}`).pagePath
      };
    case 'queue':
      return { route: '/queue', path: '/queue' };
    case 'packages':
      return { route: '/packages', path: '/packages' };
    case 'pack':
      return { route: '/pack', path: '/pack' };
  }
}

export function withLocaleParam(href: string, locale: 'zh' | 'en'): string {
  const u = new URL(href, 'https://winget.zktww.cn');
  if (locale === 'en') {
    u.searchParams.set('lang', 'en');
  } else {
    u.searchParams.delete('lang');
  }
  const qs = u.searchParams.toString();
  return qs ? `${u.pathname}?${qs}` : u.pathname;
}

export function useRouter() {
  const [route, setRoute] = useState<RouteState>(() =>
    parseCurrentRoute(window.location.pathname, window.location.search)
  );

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseCurrentRoute(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((next: RouteState | string, opts?: { replace?: boolean }) => {
    const rawTarget = typeof next === 'string' ? next : buildHref(next);
    const parsedTarget = new URL(rawTarget, window.location.origin);
    const explicitLang = parsedTarget.searchParams.get('lang')?.toLowerCase();
    const currentLang =
      new URLSearchParams(window.location.search).get('lang')?.toLowerCase() === 'en'
        ? 'en'
        : 'zh';
    const effectiveLang: 'zh' | 'en' =
      explicitLang === 'en' ? 'en' : explicitLang === 'zh' ? 'zh' : currentLang;
    const targetUrl = withLocaleParam(rawTarget, effectiveLang);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (targetUrl !== currentUrl) {
      if (opts?.replace) {
        window.history.replaceState(null, '', targetUrl);
      } else {
        window.history.pushState(null, '', targetUrl);
      }
    }
    const u = new URL(targetUrl, window.location.origin);
    setRoute(parseCurrentRoute(u.pathname, u.search));
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  return { route, navigate };
}
