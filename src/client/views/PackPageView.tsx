import { useEffect, useRef, useState } from 'react';
import type { PackageSummary } from '../../shared/types';
import {
  generatePackScript,
  parseWingetImportText,
  triggerTextDownload,
  type PackActionMode,
  type PackExportFormat
} from '../lib/packGenerator';
import { PRESET_PACKS, type Locale } from '../i18n';
import { AppAvatar } from '../components/AppAvatar';
import { CopyButton } from '../components/CopyButton';
import { buildHref, withLocaleParam, type RouteState } from '../lib/router';

interface PackPageViewProps {
  urlIds: string[];
  urlTitle?: string;
  urlMode?: PackActionMode;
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
  urlTitle = '',
  urlMode = 'install',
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
  const [actionMode, setActionMode] = useState<PackActionMode>(urlMode || 'install');
  const [format, setFormat] = useState<PackExportFormat>(() =>
    urlMode === 'upgrade' ? 'ps1' : 'dsc'
  );
  const [packTitle, setPackTitle] = useState<string>(urlTitle || '');
  const [silent, setSilent] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

  useEffect(() => {
    setPackTitle(urlTitle || '');
  }, [urlTitle]);

  useEffect(() => {
    const nextMode = urlMode || 'install';
    setActionMode(nextMode);
    if (nextMode === 'upgrade') {
      setFormat((prev) => (prev === 'dsc' ? 'ps1' : prev));
    }
  }, [urlMode]);

  // Mirror custom pack title & install/upgrade mode to URL so share links preserve both
  useEffect(() => {
    const trimmedTitle = packTitle.trim().slice(0, 48);
    const targetHref = withLocaleParam(
      buildHref({
        name: 'pack',
        ids: activeIds,
        title: trimmedTitle || undefined,
        mode: actionMode === 'upgrade' ? 'upgrade' : undefined
      }),
      locale
    );
    const currentHref = `${window.location.pathname}${window.location.search}`;
    if (targetHref !== currentHref) {
      window.history.replaceState(null, '', targetHref);
    }
    if (trimmedTitle) {
      document.title = `${trimmedTitle} (${activeIds.length}) — WinGet Pulse`;
    }
  }, [activeIds, packTitle, actionMode, locale]);

  const cleanTitle = packTitle.trim().slice(0, 48);
  const sharePath = buildHref({
    name: 'pack',
    ids: activeIds,
    title: cleanTitle || undefined,
    mode: actionMode === 'upgrade' ? 'upgrade' : undefined
  });
  const shareUrl = `${window.location.origin}${sharePath}`;
  const generated =
    activeIds.length > 0
      ? generatePackScript(activeIds, format, silent, shareUrl, {
          actionMode,
          packTitle: cleanTitle
        })
      : null;

  const ps1Params = new URLSearchParams({ ids: activeIds.join(',') });
  if (actionMode === 'upgrade') ps1Params.set('mode', 'upgrade');
  if (!silent) ps1Params.set('silent', '0');
  if (cleanTitle) ps1Params.set('title', cleanTitle);
  const oneLinerUrl = `${window.location.origin}/pack.ps1?${ps1Params.toString()}`;
  const oneLinerCmd = `irm "${oneLinerUrl}" | iex`;

  const applyIds = (nextIds: string[], presetTitle?: string) => {
    const nextTitle = presetTitle !== undefined ? presetTitle : cleanTitle;
    if (presetTitle !== undefined) setPackTitle(presetTitle);
    onReplacePack(nextIds);
    onNavigate(
      {
        name: 'pack',
        ids: nextIds,
        title: nextTitle || undefined,
        mode: actionMode === 'upgrade' ? 'upgrade' : undefined
      },
      { replace: true }
    );
  };

  const handleImportContent = (raw: string, mergeWithExisting = false) => {
    const { ids, skippedSystemCount } = parseWingetImportText(raw);
    if (ids.length === 0) {
      onToast(
        locale === 'zh'
          ? '未识别到有效的 WinGet 包 ID，请上传 winget export 生成的 JSON 或粘贴包 ID'
          : 'No valid WinGet package IDs found in input'
      );
      return;
    }
    const merged = mergeWithExisting
      ? Array.from(new Set([...activeIds, ...ids])).slice(0, 80)
      : ids;
    applyIds(merged);
    setImportOpen(false);
    setImportText('');
    onToast(
      locale === 'zh'
        ? `成功导入 ${ids.length} 款软件${skippedSystemCount > 0 ? `（已自动过滤 ${skippedSystemCount} 个系统运行库）` : ''}`
        : `Imported ${ids.length} packages${skippedSystemCount > 0 ? ` (filtered ${skippedSystemCount} system runtimes)` : ''}`
    );
  };

  const handleFilePicked = (file: File | undefined | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        handleImportContent(reader.result, activeIds.length > 0);
      }
    };
    reader.readAsText(file);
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

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setImportOpen((v) => !v)}
            className="h-9 px-3.5 rounded-xl text-[13px] font-semibold cursor-pointer"
            style={{
              background: importOpen ? 'var(--brand)' : 'var(--s1)',
              color: importOpen ? '#FFFFFF' : 'var(--ink)'
            }}
          >
            📥 {locale === 'zh' ? '导入本机软件' : 'Import winget export'}
          </button>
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

      {/* Import winget export JSON / text drawer */}
      {importOpen ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            handleFilePicked(e.dataTransfer.files?.[0]);
          }}
          className="mt-5 rounded-3xl p-5 sm:p-6 space-y-4 transition-colors"
          style={{
            background: 'var(--s1)',
            border: dragOver ? '2px dashed var(--brand)' : '1px solid var(--line)'
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <b className="text-[14px]">
                {locale === 'zh'
                  ? '导入旧电脑软件列表（自动过滤 VC++ / Xaml 等系统运行库噪音）'
                  : 'Import from winget export JSON, .winget DSC, or plain package IDs'}
              </b>
              <div className="text-[12px] mt-0.5 flex flex-wrap items-center gap-2" style={{ color: 'var(--muted)' }}>
                <span>
                  {locale === 'zh' ? '先在本机运行：' : 'Export from PC:'}{' '}
                  <code className="mono px-1.5 py-0.5 rounded" style={{ background: 'var(--s0)' }}>
                    winget export -o apps.json
                  </code>
                </span>
                <CopyButton
                  text="winget export -o apps.json"
                  label={locale === 'zh' ? '复制导出命令' : 'Copy'}
                  locale={locale}
                  className="text-[11px] font-semibold text-[var(--brand)] hover:underline"
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.winget,.yaml,.yml,.txt,.ps1"
                className="hidden"
                onChange={(e) => {
                  handleFilePicked(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-8 px-3.5 rounded-xl text-[12px] font-semibold cursor-pointer"
                style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
              >
                📂 {locale === 'zh' ? '选择 apps.json 文件' : 'Upload apps.json'}
              </button>
            </div>
          </div>

          <textarea
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            rows={4}
            placeholder={
              locale === 'zh'
                ? '直接把 apps.json 文件拖到这里，或粘贴 JSON / .winget / 每行一个包 ID（例如 Git.Git、Obsidian.Obsidian）…'
                : 'Drop apps.json here, or paste JSON / .winget / package IDs (e.g. Git.Git, Obsidian.Obsidian)…'
            }
            className="w-full rounded-2xl p-3.5 text-[12.5px] mono outline-none resize-y"
            style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
          />

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="h-8 px-3.5 rounded-xl text-[12px] cursor-pointer"
              style={{ color: 'var(--muted)' }}
            >
              {locale === 'zh' ? '取消' : 'Cancel'}
            </button>
            {activeIds.length > 0 ? (
              <button
                type="button"
                disabled={!importText.trim()}
                onClick={() => handleImportContent(importText, true)}
                className="h-8 px-3.5 rounded-xl text-[12px] font-semibold cursor-pointer disabled:opacity-45"
                style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
              >
                {locale === 'zh' ? '追加到当前清单' : 'Append to Pack'}
              </button>
            ) : null}
            <button
              type="button"
              disabled={!importText.trim()}
              onClick={() => handleImportContent(importText, false)}
              className="h-8 px-4 rounded-xl text-[12px] font-semibold text-white cursor-pointer disabled:opacity-45"
              style={{ background: 'var(--brand)' }}
            >
              {locale === 'zh' ? '解析并导入' : 'Parse & Load'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Starter Presets */}
      <div className="mt-6 grid sm:grid-cols-3 gap-3">
        {PRESET_PACKS.map((preset) => (
          <button
            key={preset.key}
            type="button"
            onClick={() => applyIds(preset.ids, locale === 'zh' ? preset.titleZh : preset.titleEn)}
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
                    onNavigate({
                      name: 'pack',
                      ids: next,
                      title: cleanTitle || undefined,
                      mode: actionMode === 'upgrade' ? 'upgrade' : undefined
                    });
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

          {/* Right: Custom Pack Title + Install/Upgrade Mode + One-Liner + Script */}
          <div className="lg:col-span-3 rounded-3xl p-5 sm:p-6 space-y-4" style={{ background: 'var(--s1)' }}>
            {/* Pack Title & Install / Upgrade Action Switcher */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <input
                value={packTitle}
                onChange={(e) => setPackTitle(e.target.value.slice(0, 48))}
                placeholder={
                  locale === 'zh'
                    ? '✏️ 给清单起个名字（如：前端开发必装 10 件套，分享自带专属卡片）…'
                    : '✏️ Name your pack (e.g. Frontend Dev Setup)…'
                }
                aria-label={locale === 'zh' ? '自定义装机清单标题' : 'Custom pack title'}
                className="flex-1 h-9 px-3.5 rounded-xl text-[13px] outline-none"
                style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
              />
              <div
                className="inline-flex p-1 rounded-xl gap-1 text-[12px] shrink-0"
                style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setActionMode('install');
                  }}
                  className="px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors"
                  style={{
                    background: actionMode === 'install' ? 'var(--brand)' : 'transparent',
                    color: actionMode === 'install' ? '#FFFFFF' : 'var(--muted)'
                  }}
                >
                  {locale === 'zh' ? '📦 全新装机' : '📦 Install'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActionMode('upgrade');
                    setFormat((prev) => (prev === 'dsc' ? 'ps1' : prev));
                  }}
                  className="px-3 py-1 rounded-lg font-medium cursor-pointer transition-colors"
                  style={{
                    background: actionMode === 'upgrade' ? 'var(--brand)' : 'transparent',
                    color: actionMode === 'upgrade' ? '#FFFFFF' : 'var(--muted)'
                  }}
                >
                  {locale === 'zh' ? '🔄 批量升级' : '🔄 Upgrade'}
                </button>
              </div>
            </div>

            {/* Zero-Download PowerShell One-Liner */}
            <div
              className="rounded-2xl p-3.5 space-y-2"
              style={{ background: 'var(--s0)', border: '1px solid var(--line)' }}
            >
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="font-semibold">
                  ⚡{' '}
                  {actionMode === 'upgrade'
                    ? locale === 'zh'
                      ? '免下载一行批量升级（PowerShell）'
                      : 'Zero-Download Batch Upgrade One-Liner'
                    : locale === 'zh'
                      ? '免下载一行直装（PowerShell）'
                      : 'Zero-Download PowerShell One-Liner'}
                </span>
                <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                  {actionMode === 'upgrade'
                    ? locale === 'zh'
                      ? '粘贴到终端一键更新清单内软件'
                      : 'Upgrade all listed packages'
                    : locale === 'zh'
                      ? '新电脑打开终端粘贴即装'
                      : 'Paste in Windows Terminal'}
                </span>
              </div>
              <div
                className="rounded-xl p-2 pl-3.5 flex items-center justify-between gap-2"
                style={{ background: '#051026', color: '#F1F5F9' }}
              >
                <code className="mono text-[12px] truncate select-all">{oneLinerCmd}</code>
                <CopyButton
                  text={oneLinerCmd}
                  label={locale === 'zh' ? '复制命令' : 'Copy'}
                  locale={locale}
                  onCopied={() =>
                    onToast(
                      actionMode === 'upgrade'
                        ? locale === 'zh'
                          ? '已复制一行批量升级命令（仅升级本机已装软件）'
                          : 'PowerShell upgrade one-liner copied'
                        : locale === 'zh'
                          ? '已复制一行直装命令，在 PowerShell 粘贴回车即可'
                          : 'PowerShell one-liner copied'
                    )
                  }
                  className="h-7 px-3 rounded-lg text-[11.5px] font-semibold text-white bg-[#155CE8] hover:bg-[#318EFD] shrink-0"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex flex-wrap p-1 rounded-xl gap-1 text-[12px]"
                style={{ background: 'var(--s0)' }}
              >
                {(actionMode === 'upgrade'
                  ? ([
                      ['ps1', 'PowerShell (.ps1)'],
                      ['cmd', 'CMD (.bat)'],
                      [
                        'dsc',
                        locale === 'zh'
                          ? 'WinGet DSC（缺失时会安装）'
                          : 'WinGet DSC (installs if missing)'
                      ]
                    ] as const)
                  : ([
                      ['dsc', 'WinGet DSC (.winget)'],
                      ['ps1', 'PowerShell (.ps1)'],
                      ['cmd', 'CMD (.bat)']
                    ] as const)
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

            {actionMode === 'upgrade' && format === 'dsc' ? (
              <div className="rounded-2xl px-4 py-3 text-[12.5px] leading-relaxed tint-warn">
                ⚠️{' '}
                {locale === 'zh'
                  ? '注意：微软官方 Microsoft.WinGet.DSC 为声明式期望状态（Ensure: Present + useLatest: true），本机尚未安装的软件也会被自动安装。若只需更新本机已装软件，请切换为 PowerShell (.ps1)、CMD (.bat) 或使用上方一行命令（均调用 winget upgrade）。'
                  : 'Note: Microsoft.WinGet.DSC enforces declarative desired state (Ensure: Present + useLatest: true), so missing packages will also be installed. Use PowerShell (.ps1), CMD (.bat), or the one-liner above for strict winget upgrade.'}
              </div>
            ) : null}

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
