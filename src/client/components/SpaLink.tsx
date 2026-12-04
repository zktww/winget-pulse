import type { CSSProperties, ReactNode } from 'react';
import type { Locale } from '../i18n';
import { buildHref, type RouteState, withLocaleParam } from '../lib/router';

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
