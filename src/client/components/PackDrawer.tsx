import { useState } from 'react';
import {
  generatePackScript,
  triggerTextDownload,
  type PackExportFormat
} from '../lib/packGenerator';
import { PRESET_PACKS, type Locale } from '../i18n';
import { CopyButton } from './CopyButton';
import { trackEvent } from '../lib/analytics';
import type { RouteState } from '../lib/router';

interface PackDrawerProps {
  open: boolean;
  locale: Locale;
  selectedPack: string[];
  onRemoveItem: (id: string) => void;
  onLoadPreset: (ids: string[]) => void;
  onClearAll: () => void;
  onNavigate: (route: RouteState) => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}

export function PackDrawer({
  open,
  locale,
  selectedPack,
  onRemoveItem,
  onLoadPreset,
  onClearAll,
  onNavigate,
  onToast,
  onClose
}: PackDrawerProps) {
  const [format, setFormat] = useState<PackExportFormat>('dsc');
  const [silent, setSilent] = useState(true);

  if (!open) return null;

  const shareUrl =
    selectedPack.length > 0
      ? `${window.location.origin}/pack?ids=${encodeURIComponent(selectedPack.join(','))}`
      : `${window.location.origin}/pack`;
  const generated =
    selectedPack.length > 0 ? generatePackScript(selectedPack, format, silent, shareUrl) : null;
  const ps1Params = new URLSearchParams({ ids: selectedPack.join(',') });
  if (!silent) ps1Params.set('silent', '0');
  const oneLinerCmd = `irm "${window.location.origin}/pack.ps1?${ps1Params.toString()}" | iex`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={locale === 'zh' ? '批量装机清单抽屉' : 'Install Pack Drawer'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end"
      style={{ background: 'rgba(5, 16, 38, 0.45)', backdropFilter: 'blur(3px)' }}
    >
      <div
        className="w-full sm:w-[460px] max-h-[88dvh] sm:max-h-none sm:h-full flex flex-col rounded-t-3xl sm:rounded-none overflow-hidden shadow-2xl"
        style={{
          background: 'var(--s0)',
          borderLeft: '1px solid var(--line)'
        }}
      >
        {/* Mobile Handle */}
        <div
          className="w-10 h-1 rounded-full mx-auto mt-2.5 sm:hidden shrink-0"
          style={{ background: 'var(--line)' }}
        />

        {/* Header */}
        <div
          className="px-5 py-4 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--line)' }}
        >
          <div>
            <h3 className="text-[16px] font-bold tracking-[-0.01em]">
              {locale === 'zh'
                ? `装机清单 (${selectedPack.length})`
                : `Install Pack (${selectedPack.length})`}
            </h3>
            <p className="text-[12px] mt-0.5" style={{ color: 'var(--muted)' }}>
              {locale === 'zh'
                ? '导出声明式 .winget 配置或生成可分享装机链接'
                : 'Export .winget DSC script or shareable pack link'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-lg grid place-items-center text-[15px] cursor-pointer"
            style={{ background: 'var(--s1)', color: 'var(--muted)' }}
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-5 pb-safe">
          {selectedPack.length === 0 ? (
            <div className="space-y-4">
              <div className="rounded-2xl p-5 text-center" style={{ background: 'var(--s1)' }}>
                <div className="text-[14px] font-semibold">
                  {locale === 'zh' ? '装机单还是空的' : 'Your install pack is empty'}
                </div>
                <p className="text-[12px] mt-1" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh'
                    ? '你可以从软件库任意添加，或先载入一套热门装机模板：'
                    : 'Pick apps from the catalog or start with a popular preset:'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigate({ name: 'packages' });
                  }}
                  className="mt-3 h-9 px-4 rounded-xl text-[13px] font-semibold text-white cursor-pointer"
                  style={{ background: 'var(--brand)' }}
                >
                  {locale === 'zh' ? '前往软件库挑选 →' : 'Browse Software →'}
                </button>
              </div>

              <div className="space-y-2">
                <div className="text-[12px] font-semibold" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh' ? '一键载入热门模板' : 'Starter Presets'}
                </div>
                {PRESET_PACKS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() => {
                      trackEvent('load_preset_pack', {
                        preset_key: preset.key,
                        count: preset.ids.length,
                        source: 'drawer'
                      });
                      onLoadPreset(preset.ids);
                    }}
                    className="w-full text-left rounded-2xl p-3.5 card-hover cursor-pointer"
                    style={{ background: 'var(--s1)' }}
                  >
                    <div className="flex items-center justify-between">
                      <b className="text-[13px]">
                        {preset.emoji} {locale === 'zh' ? preset.titleZh : preset.titleEn}
                      </b>
                      <span className="text-[11px] mono tint-brand px-2 py-0.5 rounded-full">
                        {locale === 'zh' ? '载入' : 'Load'}
                      </span>
                    </div>
                    <div className="mt-1.5 text-[11px] mono truncate" style={{ color: 'var(--muted)' }}>
                      {preset.summary}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {/* Selected Chips */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[12px] font-semibold" style={{ color: 'var(--muted)' }}>
                    {locale === 'zh' ? '已选软件包' : 'Selected Packages'}
                  </span>
                  <button
                    type="button"
                    onClick={onClearAll}
                    className="text-[12px] cursor-pointer hover:underline"
                    style={{ color: 'var(--err)' }}
                  >
                    {locale === 'zh' ? '清空全部' : 'Clear all'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedPack.map((id) => (
                    <span
                      key={id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] mono"
                      style={{ background: 'var(--s1)' }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onNavigate({ name: 'package', id });
                        }}
                        className="truncate max-w-[200px] hover:underline cursor-pointer text-left"
                      >
                        {id}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemoveItem(id)}
                        aria-label={`Remove ${id}`}
                        className="opacity-60 hover:opacity-100 cursor-pointer"
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              {/* Shareable Pack URL Box */}
              <div className="rounded-2xl p-3.5 space-y-2" style={{ background: 'var(--s1)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold">
                    {locale === 'zh' ? '🔗 分享这套装机单' : '🔗 Share This Install Pack'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigate({ name: 'pack', ids: selectedPack });
                    }}
                    className="text-[12px] font-medium cursor-pointer hover:underline"
                    style={{ color: 'var(--brand)' }}
                  >
                    {locale === 'zh' ? '打开独立页面 →' : 'Open Pack Page →'}
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <div
                    className="flex-1 min-w-0 truncate mono text-[11px] px-2.5 py-1.5 rounded-lg"
                    style={{ background: 'var(--s0)', color: 'var(--muted)' }}
                  >
                    {shareUrl}
                  </div>
                  <CopyButton
                    text={shareUrl}
                    label={locale === 'zh' ? '复制链接' : 'Copy URL'}
                    locale={locale}
                    onCopied={() =>
                      onToast(locale === 'zh' ? '装机单分享链接已复制' : 'Shareable pack link copied')
                    }
                    className="h-8 px-3 rounded-lg text-[12px] font-semibold shrink-0 tint-brand"
                  />
                </div>
              </div>

              {/* Zero-Download PowerShell One-Liner */}
              <div className="rounded-2xl p-3.5 space-y-2" style={{ background: 'var(--s1)' }}>
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold">
                    ⚡ {locale === 'zh' ? '免下载一行直装（PowerShell）' : 'PowerShell One-Liner'}
                  </span>
                  <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    {locale === 'zh' ? '终端粘贴即装' : 'Paste & run'}
                  </span>
                </div>
                <div
                  className="rounded-xl p-2 pl-3 flex items-center justify-between gap-2"
                  style={{ background: '#051026', color: '#F1F5F9' }}
                >
                  <code className="mono text-[11.5px] truncate select-all">{oneLinerCmd}</code>
                  <CopyButton
                    text={oneLinerCmd}
                    label={locale === 'zh' ? '复制' : 'Copy'}
                    locale={locale}
                    analyticsEvent="copy_pack_oneliner"
                    analyticsParams={{
                      source: 'drawer',
                      mode: 'install',
                      count: selectedPack.length
                    }}
                    onCopied={() =>
                      onToast(
                        locale === 'zh'
                          ? '已复制一行直装命令，在 PowerShell 粘贴回车即可'
                          : 'PowerShell one-liner copied'
                      )
                    }
                    className="h-7 px-2.5 rounded-lg text-[11px] font-semibold text-white bg-[#155CE8] hover:bg-[#318EFD] shrink-0"
                  />
                </div>
              </div>

              {/* Format Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="inline-flex flex-wrap p-1 rounded-xl gap-1 text-[11.5px]"
                  style={{ background: 'var(--s1)' }}
                >
                  {(
                    [
                      ['dsc', 'DSC (.winget)'],
                      ['ps1', 'PS1'],
                      ['cmd', 'BAT'],
                      ['json', 'JSON'],
                      ['ubundle', 'UniGetUI']
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setFormat(key)}
                      className="px-2.5 py-1 rounded-lg font-medium cursor-pointer transition-colors"
                      style={{
                        background: format === key ? 'var(--brand)' : 'transparent',
                        color: format === key ? '#FFFFFF' : 'var(--muted)'
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {format === 'ps1' || format === 'cmd' || format === 'ubundle' ? (
                  <label
                    className="inline-flex items-center gap-1.5 text-[12px] cursor-pointer"
                    style={{ color: 'var(--muted)' }}
                  >
                    <input
                      type="checkbox"
                      checked={silent}
                      onChange={(e) => setSilent(e.target.checked)}
                      className="accent-[var(--brand)]"
                    />
                    <span>--silent</span>
                  </label>
                ) : null}
              </div>

              {/* Script Preview & Actions */}
              {generated ? (
                <div className="space-y-3">
                  <div className="rounded-2xl p-3.5" style={{ background: '#051026', color: '#E2E8F0' }}>
                    <pre className="mono text-[11.5px] overflow-x-auto whitespace-pre leading-relaxed max-h-60">
                      {generated.code}
                    </pre>
                  </div>
                  <div className="text-[11px] mono break-all" style={{ color: 'var(--muted)' }}>
                    {locale === 'zh' ? generated.usageHintZh : generated.usageHintEn}
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        triggerTextDownload(generated.filename, generated.code);
                        trackEvent('export_pack_file', {
                          format,
                          mode: 'install',
                          action: 'download',
                          count: selectedPack.length,
                          source: 'drawer'
                        });
                      }}
                      className="h-10 px-3 rounded-xl text-[13px] font-semibold cursor-pointer truncate"
                      style={{ background: 'var(--s1)', color: 'var(--ink)' }}
                    >
                      ⬇ {generated.filename}
                    </button>
                    <CopyButton
                      text={generated.code}
                      label={
                        format === 'json' || format === 'ubundle'
                          ? locale === 'zh'
                            ? '复制 JSON'
                            : 'Copy JSON'
                          : locale === 'zh'
                            ? '一键复制脚本'
                            : 'Copy Script'
                      }
                      locale={locale}
                      analyticsEvent="export_pack_file"
                      analyticsParams={{
                        format,
                        mode: 'install',
                        action: 'copy',
                        count: selectedPack.length,
                        source: 'drawer'
                      }}
                      className="h-10 px-4 rounded-xl text-[13px] font-semibold text-white bg-[var(--brand)]"
                      onCopied={() =>
                        onToast(locale === 'zh' ? '装机配置已复制' : 'Install pack copied')
                      }
                    />
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
