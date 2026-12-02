import { useState } from 'react';
import { Copy, Download, Trash2, X } from 'lucide-react';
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
  onClearAll: () => void;
  onCopy: (text: string) => void;
  onBrowsePackages: () => void;
  onClose: () => void;
}

export function PackExportModal({
  open,
  locale,
  selectedPack,
  onRemoveItem,
  onClearAll,
  onCopy,
  onBrowsePackages,
  onClose
}: Props) {
  const [format, setFormat] = useState<PackExportFormat>('dsc');
  const [silent, setSilent] = useState(true);

  if (!open) return null;

  const ids = Array.from(selectedPack);
  const generated = ids.length > 0 ? generatePackScript(ids, format, silent) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Export Batch Install Script"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full max-w-2xl max-h-[88dvh] sm:max-h-[90vh] flex flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-2xl">
        {/* Mobile Grab Handle */}
        <div className="w-10 h-1 rounded-full bg-[var(--border-strong)] mx-auto mt-2.5 mb-0.5 shrink-0 sm:hidden" />

        {/* Sticky Header */}
        <div className="shrink-0 px-4 sm:px-6 pt-2.5 sm:pt-5 pb-3.5 border-b border-[var(--border)] flex items-start justify-between gap-3 bg-[var(--card)]">
          <div>
            <h3 className="text-base font-semibold">
              {locale === 'zh'
                ? `批量装机清单 (${ids.length})`
                : `Batch Install Pack (${ids.length})`}
            </h3>
            <p className="text-xs text-[var(--muted)] mt-0.5">
              {locale === 'zh'
                ? '导出声明式 WinGet Configuration (.winget) 或一键脚本'
                : 'Export declarative WinGet DSC (.winget) or shell script'}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-lg border border-[var(--border)] flex items-center justify-center text-[var(--muted)] hover:text-[var(--fg)] shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-4 pb-safe">
          {ids.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-sm text-[var(--muted)]">
                {locale === 'zh'
                  ? '装机清单还是空的，去软件库挑选常用软件吧'
                  : 'Your install pack is empty. Pick packages from the catalog first.'}
              </p>
              <button
                onClick={() => {
                  onClose();
                  onBrowsePackages();
                }}
                className="px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer"
              >
                {locale === 'zh' ? '前往软件库挑选 →' : 'Browse Packages →'}
              </button>
            </div>
          ) : (
            <>
              {/* Selected Chips + Clear */}
              <div className="flex flex-wrap items-center gap-2">
                {ids.map((id) => (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--subtle)] text-xs font-mono"
                  >
                    <span className="truncate max-w-[210px]">{id}</span>
                    <button
                      onClick={() => onRemoveItem(id)}
                      className="text-[var(--muted)] hover:text-[var(--error)] cursor-pointer"
                      aria-label={`Remove ${id}`}
                    >
                      ✕
                    </button>
                  </span>
                ))}
                <button
                  onClick={onClearAll}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs text-[var(--muted)] hover:text-[var(--error)] cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{locale === 'zh' ? '清空' : 'Clear'}</span>
                </button>
              </div>

              {/* Format Tabs & Options */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--subtle)] border border-[var(--border)] text-xs overflow-x-auto no-scrollbar max-w-full">
                  {(
                    [
                      ['dsc', '.winget DSC'],
                      ['ps1', 'PowerShell (.ps1)'],
                      ['cmd', 'CMD (.bat)']
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setFormat(key)}
                      className={`px-2.5 py-1 rounded font-medium whitespace-nowrap transition-colors cursor-pointer ${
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
                    <span>{locale === 'zh' ? '静默安装 (--silent)' : 'Silent (--silent)'}</span>
                  </label>
                )}
              </div>

              {/* Code Preview */}
              {generated && (
                <>
                  <div className="rounded-xl bg-[var(--subtle)] border border-[var(--border)] p-3.5">
                    <pre className="text-xs font-mono text-[var(--code-fg)] overflow-x-auto whitespace-pre leading-relaxed max-h-56">
                      {generated.code}
                    </pre>
                  </div>

                  {/* Footer Actions */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                    <span className="text-xs text-[var(--muted)] font-mono break-all">
                      {locale === 'zh' ? generated.usageHintZh : generated.usageHintEn}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => triggerTextDownload(generated.filename, generated.code)}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--subtle)] text-xs font-medium cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{generated.filename}</span>
                      </button>
                      <button
                        onClick={() => onCopy(generated.code)}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-medium cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>{locale === 'zh' ? '一键复制' : 'Copy Script'}</span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
