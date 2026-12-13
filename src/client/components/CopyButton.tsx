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
  const [failed, setFailed] = useState(false);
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
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      let copied = false;
      try {
        ta.select();
        copied = document.execCommand('copy');
      } catch { /* A restricted clipboard also blocks the legacy API. */ }
      finally { ta.remove(); }
      if (!copied) {
        setFailed(true);
        if (timerRef.current) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => { setFailed(false); setDone(false); }, 2200);
        return;
      }
    }
    setFailed(false);
    setDone(true);
    if (analyticsEvent) {
      trackEvent(analyticsEvent, analyticsParams);
    } else {
      trackEvent('copy_text');
    }
    onCopied?.(text);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setDone(false), 1600);
  };

  const doneText = copiedLabel ?? (locale === 'zh' ? '✓ 已复制' : '✓ Copied');

  return (
    <button
      type="button"
      aria-live="polite"
      onClick={handleClick}
      title={title}
      className={`cursor-pointer select-none transition-all ${className}`}
    >
      {failed ? (locale === 'zh' ? '复制失败' : 'Copy failed') : done ? doneText : label}
    </button>
  );
}
