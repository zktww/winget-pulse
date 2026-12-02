import { useEffect, useState } from 'react';
import type { PackageSummary } from '../../shared/types';
import {
  generatePackScript,
  triggerTextDownload,
  type PackExportFormat
} from '../lib/packGenerator';
import { PRESET_PACKS, type Locale } from '../i18n';
import { AppAvatar } from '../components/AppAvatar';
import { CopyButton } from '../components/CopyButton';
import type { RouteState } from '../lib/router';

interface PackPageViewProps {
  urlIds: string[];
  selectedPack: string[];
  locale: Locale;
  onReplacePack: (ids: string[]) => void;
  onRemoveFromPack: (id: string) => void;
  onNavigate: (route: RouteState, opts?: { replace?: boolean }) => void;
  onOpenPalette: () => void;
  onToast: (msg: string) => void;
}

export function PackPageView({
  urlIds,
  selectedPack,
  locale,
  onReplacePack,
  onRemoveFromPack,
  onNavigate,
  onOpenPalette,
  onToast
}: PackPageViewProps) {
  const activeIds = urlIds.length > 0 ? urlIds : selectedPack;
  const [resolved, setResolved] = useState<PackageSummary[]>([]);
  const [format, setFormat] = useState<PackExportFormat>('dsc');
  const [silent, setSilent] = useState(true);

  useEffect(() => {
    if (urlIds.length > 0) {
      onReplacePack(urlIds);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlIds.join(',')]);

  useEffect(() => {
    if (activeIds.length === 0) {
      setResolved([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/packages/batch?ids=${encodeURIComponent(activeIds.join(','))}`
        );
        if (!res.ok) return;
        const json = (await res.json()) as { items: PackageSummary[] };
        if (!cancelled) setResolved(json.items);
      } catch {
        // Ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeIds]);

  const generated = activeIds.length > 0 ? generatePackScript(activeIds, format, silent) : null;
  const shareUrl =
    activeIds.length > 0
      ? `${window.location.origin}/pack?ids=${encodeURIComponent(activeIds.join(','))}`
      : `${window.location.origin}/pack`;

  const applyIds = (nextIds: string[]) => {
    onReplacePack(nextIds);
    onNavigate({ name: 'pack', ids: nextIds }, { replace: true });
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">
            {locale === 'zh' ? '批量装机清单' : 'Shareable Install Pack'}
          </h1>
          <p className="text-[13px] mt-1" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? '组合常用 Windows 软件，生成微软官方声明式 .winget 配置或把专属链接分享给朋友。'
              : 'Combine essential Windows apps into a declarative .winget DSC file or shareable link.'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate({ name: 'packages' })}
            className="h-9 px-4 rounded-xl text-[13px] font-semibold cursor-pointer"
            style={{ background: 'var(--s1)' }}
          >
            + {locale === 'zh' ? '去软件库挑软件' : 'Add Apps'}
          </button>
          {activeIds.length > 0 ? (
            <CopyButton
              text={shareUrl}
              label={locale === 'zh' ? '🔗 复制分享链接' : '🔗 Copy Share Link'}
              locale={locale}
              onCopied={() =>
                onToast(locale === 'zh' ? '装机单分享链接已复制' : 'Share link copied')
              }
              className="h-9 px-4 rounded-xl text-[13px] font-semibold text-white bg-[var(--brand)]"
            />
          ) : null}
        </div>
      </div>

      {/* Starter Presets */}
      <div className="mt-6 grid sm:grid-cols-3 gap-3">
        {PRESET_PACKS.map((preset) => (
          <button
            key={preset.key}
            type="button"
            onClick={() => applyIds(preset.ids)}
            className="text-left rounded-2xl p-4 card-hover cursor-pointer"
            style={{ background: 'var(--s1)' }}
          >
            <div className="flex items-center justify-between">
              <b className="text-[14px]">
                {preset.emoji} {locale === 'zh' ? preset.titleZh : preset.titleEn}
              </b>
              <span className="text-[11px] px-2 py-0.5 rounded-full tint-brand">
                {locale === 'zh' ? '一键载入' : 'Load'}
              </span>
            </div>
            <div className="mt-1.5 text-[12px] mono truncate" style={{ color: 'var(--muted)' }}>
              {preset.summary}
            </div>
          </button>
        ))}
      </div>

      {activeIds.length === 0 ? (
        <div
          className="mt-8 rounded-3xl p-10 text-center space-y-3"
          style={{ background: 'var(--s1)' }}
        >
          <div className="text-[16px] font-semibold">
            {locale === 'zh' ? '还没有选择任何软件' : 'No packages selected yet'}
          </div>
          <p className="text-[13px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? '点击上方任意模板快速体验，或按 ⌘K 搜索软件加入清单。'
              : 'Choose a preset above or press ⌘K to search the catalog.'}
          </p>
          <button
            type="button"
            onClick={onOpenPalette}
            className="h-10 px-5 rounded-xl text-[13px] font-semibold text-white cursor-pointer"
            style={{ background: 'var(--brand)' }}
          >
            {locale === 'zh' ? '搜索软件 (⌘K)' : 'Search Apps (⌘K)'}
          </button>
        </div>
      ) : (
        <div className="mt-8 grid lg:grid-cols-5 gap-6">
          {/* Left: Resolved Package Cards */}
          <div className="lg:col-span-2 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold">
                {locale === 'zh'
                  ? `包含软件 (${activeIds.length})`
                  : `Included Packages (${activeIds.length})`}
              </h2>
              <button
                type="button"
                onClick={() => applyIds([])}
                className="text-[12px] cursor-pointer hover:underline"
                style={{ color: 'var(--err)' }}
              >
                {locale === 'zh' ? '清空' : 'Clear'}
              </button>
            </div>

            {(resolved.length > 0
              ? resolved
              : activeIds.map((id) => ({
                  id,
                  name: id.split('.').slice(1).join(' ') || id,
                  publisher: id.split('.')[0],
                  moniker: null,
                  latestVersion: null,
                  tags: [],
                  commands: [],
                  category: 'other' as const,
                  inflight: null
                }))
            ).map((pkg) => (
              <div
                key={pkg.id}
                className="rounded-2xl p-3.5 flex items-center justify-between gap-3"
                style={{ background: 'var(--s1)' }}
              >
                <button
                  type="button"
                  onClick={() => onNavigate({ name: 'package', id: pkg.id })}
                  className="flex items-center gap-3 min-w-0 text-left cursor-pointer flex-1"
                >
                  <AppAvatar id={pkg.id} name={pkg.name} size="sm" />
                  <div className="min-w-0">
                    <b className="text-[13.5px] block truncate hover:underline">{pkg.name}</b>
                    <span className="mono text-[11px] block truncate" style={{ color: 'var(--muted)' }}>
                      {pkg.id} {pkg.latestVersion ? `· v${pkg.latestVersion}` : ''}
                    </span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = activeIds.filter((x) => x !== pkg.id);
                    onRemoveFromPack(pkg.id);
                    onNavigate({ name: 'pack', ids: next });
                  }}
                  aria-label={`Remove ${pkg.id}`}
                  className="w-7 h-7 rounded-lg grid place-items-center text-[12px] cursor-pointer"
                  style={{ background: 'var(--s0)', color: 'var(--muted)' }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>

          {/* Right: Generated Script */}
          <div className="lg:col-span-3 rounded-3xl p-5 sm:p-6 space-y-4" style={{ background: 'var(--s1)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex p-1 rounded-xl gap-1 text-[12px]"
                style={{ background: 'var(--s0)' }}
              >
                {(
                  [
                    ['dsc', 'WinGet DSC (.winget)'],
                    ['ps1', 'PowerShell (.ps1)'],
                    ['cmd', 'CMD (.bat)']
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFormat(key)}
                    className="px-3 py-1.5 rounded-lg font-medium cursor-pointer transition-colors"
                    style={{
                      background: format === key ? 'var(--brand)' : 'transparent',
                      color: format === key ? '#FFFFFF' : 'var(--muted)'
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {format !== 'dsc' ? (
                <label className="inline-flex items-center gap-1.5 text-[12px] cursor-pointer" style={{ color: 'var(--muted)' }}>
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

            {generated ? (
              <>
                <div className="rounded-2xl p-4" style={{ background: '#051026', color: '#E2E8F0' }}>
                  <pre className="mono text-[12px] overflow-x-auto whitespace-pre leading-relaxed max-h-80">
                    {generated.code}
                  </pre>
                </div>
                <div className="text-[12px] mono break-all" style={{ color: 'var(--muted)' }}>
                  {locale === 'zh' ? generated.usageHintZh : generated.usageHintEn}
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => triggerTextDownload(generated.filename, generated.code)}
                    className="h-10 px-4 rounded-xl text-[13px] font-semibold cursor-pointer"
                    style={{ background: 'var(--s0)' }}
                  >
                    ⬇ {generated.filename}
                  </button>
                  <CopyButton
                    text={generated.code}
                    label={locale === 'zh' ? '一键复制脚本' : 'Copy Script'}
                    locale={locale}
                    onCopied={() =>
                      onToast(locale === 'zh' ? '装机脚本已复制' : 'Script copied')
                    }
                    className="h-10 px-5 rounded-xl text-[13px] font-semibold text-white bg-[var(--brand)]"
                  />
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
