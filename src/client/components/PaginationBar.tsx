import { useState } from 'react';
import { catalogPageNumbers } from '../../shared/catalog';
import type { Locale } from '../i18n';

interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems: number;
  locale: Locale;
  loading?: boolean;
  note?: string;
  onPageChange: (nextPage: number) => void;
  pageHref?: (nextPage: number) => string;
}

function PageControl({ href, rel, disabled, onSelect, children, ...props }: {
  href?: string;
  rel?: 'prev' | 'next';
  'aria-current'?: 'page';
  disabled?: boolean;
  className: string;
  style: React.CSSProperties;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  if (!href || disabled) {
    return <button type="button" disabled={disabled} onClick={onSelect} {...props}>{children}</button>;
  }
  return (
    <a
      href={href}
      rel={rel}
      {...props}
      onClick={event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey
          || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onSelect();
      }}
    >
      {children}
    </a>
  );
}

function buildPageTokens(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const tokens: Array<number | 'ellipsis'> = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);

  if (left > 2) tokens.push('ellipsis');
  for (let p = left; p <= right; p++) {
    tokens.push(p);
  }
  if (right < total - 1) tokens.push('ellipsis');
  tokens.push(total);
  return tokens;
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  locale,
  loading = false,
  note,
  pageHref,
  onPageChange
}: PaginationBarProps) {
  const [jumpVal, setJumpVal] = useState('');

  if (totalItems <= 0) return null;

  const safeTotalPages = Math.max(1, totalPages);
  const tokens = pageHref
    ? catalogPageNumbers(page, safeTotalPages)
    : buildPageTokens(page, safeTotalPages);

  const handleJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number(jumpVal.trim());
    if (Number.isInteger(n) && n >= 1 && n <= safeTotalPages) {
      setJumpVal('');
      onPageChange(n);
    }
  };

  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1 text-[12px]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1" style={{ color: 'var(--muted)' }}>
        <span>
          {locale === 'zh' ? (
            <>
              共 <b className="mono text-[var(--ink)]">{totalItems.toLocaleString('en-US')}</b> 条 · 第{' '}
              <b className="mono text-[var(--ink)]">{page}</b> /{' '}
              <span className="mono">{safeTotalPages.toLocaleString('en-US')}</span> 页
            </>
          ) : (
            <>
              <b className="mono text-[var(--ink)]">{totalItems.toLocaleString('en-US')}</b> total · Page{' '}
              <b className="mono text-[var(--ink)]">{page}</b> of{' '}
              <span className="mono">{safeTotalPages.toLocaleString('en-US')}</span>
            </>
          )}
        </span>
        {note ? <span className="opacity-80">({note})</span> : null}
      </div>

      {safeTotalPages > 1 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <PageControl
            href={page > 1 ? pageHref?.(page - 1) : undefined}
            rel="prev"
            disabled={page <= 1 || loading}
            onSelect={() => onPageChange(page - 1)}
            className="inline-flex items-center h-8 px-2.5 rounded-lg font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
          >
            {locale === 'zh' ? '← 上一页' : '← Prev'}
          </PageControl>

          <div className="flex flex-wrap items-center gap-1">
            {tokens.map((tok, idx) =>
              tok === 'ellipsis' ? (
                <span
                  key={`el-${idx}`}
                  className="px-1.5 mono select-none"
                  style={{ color: 'var(--muted)' }}
                >
                  …
                </span>
              ) : (
                <PageControl
                  key={tok}
                  href={tok !== page ? pageHref?.(tok) : undefined}
                  aria-current={tok === page ? 'page' : undefined}
                  disabled={loading}
                  onSelect={() => onPageChange(tok)}
                  className="inline-flex items-center justify-center min-w-8 h-8 px-2 rounded-lg mono font-semibold cursor-pointer transition-colors"
                  style={{
                    background: tok === page ? 'var(--brand)' : 'var(--s0)',
                    color: tok === page ? '#FFFFFF' : 'var(--ink)',
                    border: tok === page ? 'none' : '1px solid var(--line)'
                  }}
                >
                  {tok}
                </PageControl>
              )
            )}
          </div>

          <PageControl
            href={page < safeTotalPages ? pageHref?.(page + 1) : undefined}
            rel="next"
            disabled={page >= safeTotalPages || loading}
            onSelect={() => onPageChange(page + 1)}
            className="inline-flex items-center h-8 px-2.5 rounded-lg font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
          >
            {locale === 'zh' ? '下一页 →' : 'Next →'}
          </PageControl>

          {safeTotalPages > 7 ? (
            <form onSubmit={handleJumpSubmit} className="hidden md:inline-flex items-center gap-1 ml-1">
              <input
                value={jumpVal}
                onChange={(e) => setJumpVal(e.target.value)}
                placeholder={locale === 'zh' ? '页码' : 'Page'}
                aria-label="Jump to page"
                className="w-14 h-8 px-2 rounded-lg text-center mono outline-none"
                style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
              />
              <button
                type="submit"
                className="h-8 px-2.5 rounded-lg font-medium cursor-pointer"
                style={{ background: 'var(--s0)', border: '1px solid var(--line)', color: 'var(--brand)' }}
              >
                GO
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
