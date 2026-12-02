import { useState } from 'react';
import { Copy, Download, X } from 'lucide-react';
import {
  generatePackScript,
  triggerTextDownload,
  type PackExportFormat
} from '../lib/packGenerator';
import type { Locale } from '../i18n';

interface Props {
  open: boolean;
  locale: Locale;
  selectedPack: Set<string>;
  onRemoveItem: (id: string) => void;
  onCopy: (text: string) => void;
  onClose: () => void;
}

export function PackExportModal({
  open,
  locale,
  selectedPack,
  onRemoveItem,
  onCopy,
  onClose
}: Props) {
  const [format, setFormat] = useState<PackExportFormat>('dsc');
  const [silent, setSilent] = useState(true);

  if (!open || selectedPack.size === 0) return null;

  const ids = Array.from(selectedPack);
  const generated = generatePackScript(ids, format, silent);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Export Batch Install Script"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-40 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-2xl p-4 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h3 className="text-base font-semibold">
              {locale === 'zh' ? '导出批量装机配置与脚本' : 'Export Batch Install Script & DSC'}
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              {locale === 'zh'
                ? '支持微软新一代声明式 WinGet Configuration (.winget) 及传统 PowerShell / CMD 脚本'
                : 'Supports declarative WinGet Configuration (.winget YAML), PowerShell (.ps1), and CMD (.bat)'}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 rounded-lg border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Selected Chips */}
        <div className="flex flex-wrap gap-2">
          {ids.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--subtle)] text-xs font-mono"
            >
              <span>{id}</span>
              <button
                onClick={() => onRemoveItem(id)}
                className="text-[var(--muted)] hover:text-[var(--error)] cursor-pointer"
              >
                ✕
              </button>
            </span>
          ))}
        </div>

        {/* Format Tabs & Options */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--subtle)] border border-[var(--border)] text-xs">
            {(
              [
                ['dsc', 'WinGet DSC (.winget)'],
                ['ps1', 'PowerShell (.ps1)'],
                ['cmd', 'CMD (.bat)']
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setFormat(key)}
                className={`px-2.5 py-1 rounded font-medium transition-colors cursor-pointer ${
                  format === key
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)]'
                    : 'text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {format !== 'dsc' && (
            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] cursor-pointer">
              <input
                type="checkbox"
                checked={silent}
                onChange={(e) => setSilent(e.target.checked)}
                className="accent-[var(--primary)]"
              />
              <span>{locale === 'zh' ? '静默无弹窗 (--silent)' : 'Silent install (--silent)'}</span>
            </label>
          )}
        </div>

        {/* Code Preview */}
        <div className="rounded-xl bg-[var(--subtle)] border border-[var(--border)] p-3.5">
          <pre className="text-xs font-mono text-[var(--code-fg)] overflow-x-auto whitespace-pre leading-relaxed max-h-64">
            {generated.code}
          </pre>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span className="text-xs text-[var(--muted)] font-mono">
            {locale === 'zh' ? generated.usageHintZh : generated.usageHintEn}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => triggerTextDownload(generated.filename, generated.code)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] text-xs font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{generated.filename}</span>
            </button>
            <button
              onClick={() => onCopy(generated.code)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{locale === 'zh' ? '一键复制' : 'Copy Script'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
