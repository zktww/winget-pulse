import { useEffect, useRef, useState } from 'react';
import type { Locale } from '../i18n';
import { trackEvent } from '../lib/analytics';

interface CopyButtonProps {
  text: string;
  label: string;
  copiedLabel?: string;
  locale: Locale;
  className?: string;
  onCopied?: (text: string) => void;
  title?: string;
  analyticsEvent?: string;
  analyticsParams?: Record<string, string | number | boolean>;
}

export function CopyButton({
  text,
  label,
  copiedLabel,
  locale,
  className = '',
  onCopied,
  title,
  analyticsEvent,
  analyticsParams
}: CopyButtonProps) {
  const [done, setDone] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    if (analyticsEvent) {
      trackEvent(analyticsEvent, analyticsParams);
    } else {
      trackEvent('copy_text', {
        snippet_prefix: text.slice(0, 32)
      });
    }
    onCopied?.(text);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setDone(false), 1600);
  };

  const doneText = copiedLabel ?? (locale === 'zh' ? '✓ 已复制' : '✓ Copied');

  return (
    <button
      type="button"
      onClick={handleClick}
      title={title}
      className={`cursor-pointer select-none transition-all ${className}`}
    >
      {done ? doneText : label}
    </button>
  );
}
