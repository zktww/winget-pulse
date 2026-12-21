import type { CSSProperties, ReactNode } from 'react';
import type { Locale } from '../i18n';
import { buildHref, type RouteState, withLocaleParam } from '../lib/router';

// Match the generated URL, since a preset can carry its full list of IDs
// in memory but still link to an indexable /pack?preset=… landing page.
function isInteractiveQuery(href: string): boolean {
  if (!href.startsWith('/packages?') && !href.startsWith('/pack?')) return false;
  const query = new URLSearchParams(href.slice(href.indexOf('?') + 1));
  if (href.startsWith('/packages?')) {
    return ['q', 'command', 'publisher'].some(k => query.get(k)?.trim())
      || (query.get('mode') || 'all') !== 'all';
  }
  return query.has('id') || query.has('ids') || query.has('title') || query.get('mode') === 'upgrade';
}

export interface SpaLinkProps<T extends RouteState | string = RouteState> {
  to: T;
  locale: Locale;
  onNavigate: (next: T) => void;
  onBeforeNavigate?: () => void;
  stopPropagation?: boolean;
  className?: string;
  style?: CSSProperties;
  title?: string;
  children: ReactNode;
}

export function SpaLink<T extends RouteState | string = RouteState>({
  to,
  locale,
  onNavigate,
  onBeforeNavigate,
  stopPropagation,
  className,
  style,
  title,
  children
}: SpaLinkProps<T>) {
  const rawHref = typeof to === 'string' ? to : buildHref(to);
  const href = withLocaleParam(rawHref, locale);

  return (
    <a
      href={href}
      rel={isInteractiveQuery(href) ? 'nofollow' : undefined}
      title={title}
      className={className}
      style={style}
      onClick={(e) => {
        if (stopPropagation) {
          e.stopPropagation();
        }
        if (
          e.defaultPrevented ||
          e.button !== 0 ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey
        ) {
          return;
        }
        e.preventDefault();
        onBeforeNavigate?.();
        onNavigate(to);
      }}
    >
      {children}
    </a>
  );
}
