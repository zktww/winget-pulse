import { MigrationPanel, type MigrationImport } from '../components/MigrationPanel';
import { parseInventory } from '../lib/migration';
import { SavedPacks } from '../components/SavedPacks';
import { normalizeIds, packParams, PACK_LIMIT } from '../../shared/packIds';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PackageSummary } from '../../shared/types';
import {
  generatePackScript,
  parseWingetImportText,
  triggerTextDownload,
  type PackActionMode,
  type PackExportFormat
} from '../lib/packGenerator';
import {
  findPresetPackByKey,
  PRESET_PACKS,
  type Locale,
  type PresetPack,
  type PresetPackGroup
} from '../i18n';
import { AppAvatar } from '../components/AppAvatar';
import { CopyButton } from '../components/CopyButton';
import { trackEvent } from '../lib/analytics';
import { buildHref, withLocaleParam, type RouteState } from '../lib/router';

interface PackPageViewProps {
  urlIds: string[];
  urlTitle?: string;
  urlMode?: PackActionMode;
  urlPreset?: string;
  selectedPack: string[];
  locale: Locale;
  onReplacePack: (ids: string[]) => boolean;
  previousPack: string[] | null;
  rejected?: number;
  onNavigate: (route: RouteState, opts?: { replace?: boolean }) => void;
  onOpenPalette: () => void;
  onToast: (msg: string) => void;
}

export function PackPageView({
  urlIds,
  urlTitle = '',
  urlMode = 'install',
  urlPreset,
  selectedPack,
  locale,
  onReplacePack,
  previousPack,
  rejected = 0,
  onNavigate,
  onOpenPalette,
  onToast
}: PackPageViewProps) {
  const [batches, setBatches] = useState<string[][]>([]);
  const [batchIndex, setBatchIndex] = useState(0);
  const [importNote, setImportNote] = useState('');
  const preview = urlIds.length > 0 || rejected > 0;
  const sourceIds = preview ? urlIds : selectedPack;
  const activeIds = useMemo(() => sourceIds.length > PACK_LIMIT
    ? sourceIds.slice(batchIndex * PACK_LIMIT, (batchIndex + 1) * PACK_LIMIT)
    : sourceIds, [sourceIds, batchIndex]);
  const mergedIds = normalizeIds([...selectedPack, ...activeIds]).ids;
  const added = mergedIds.length - selectedPack.length;
  const removed = mergedIds.length - activeIds.length;
  const changed = added > 0 || removed > 0;
  const [resolved, setResolved] = useState<PackageSummary[]>([]);
  const [actionMode, setActionMode] = useState<PackActionMode>(urlMode || 'install');
  const [format, setFormat] = useState<PackExportFormat>(() =>
    urlMode === 'upgrade' ? 'ps1' : 'dsc'
  );
  const [packTitle, setPackTitle] = useState<string>(urlTitle || '');
  const [activePresetKey, setActivePresetKey] = useState<string | undefined>(urlPreset);
  const [galleryGroup, setGalleryGroup] = useState<'all' | PresetPackGroup>('all');
  const [galleryExpanded, setGalleryExpanded] = useState<boolean>(() => activeIds.length === 0);
  const [silent, setSilent] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const [migrationImport, setMigrationImport] = useState<MigrationImport | null>(null);
  const [importText, setImportText] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setActivePresetKey(urlPreset);
  }, [urlPreset]);

  useEffect(() => {
    if (activeIds.length === 0) {
      setResolved([]);
      setGalleryExpanded(true);
      return;
    }
    setResolved([]);
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/packages/batch?${packParams(activeIds)}`, { signal: controller.signal }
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
      controller.abort();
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

  // Keep the local editor at /pack. Only an explicit preview mirrors its IDs into the URL.
  useEffect(() => {
    if (sourceIds.length > PACK_LIMIT || rejected > 0) return;
    const trimmedTitle = packTitle.trim().slice(0, 48);
    const matchedPreset = activePresetKey ? findPresetPackByKey(activePresetKey) : null;
    const isExactPreset =
      Boolean(matchedPreset) &&
      matchedPreset!.ids.join(',') === activeIds.join(',') &&
      (trimmedTitle === '' ||
        trimmedTitle === matchedPreset!.titleZh ||
        trimmedTitle === matchedPreset!.titleEn);

    const targetHref = withLocaleParam(
      buildHref({
        name: 'pack',
        ids: activeIds,
        title: trimmedTitle || undefined,
        mode: actionMode === 'upgrade' ? 'upgrade' : undefined,
        preset: isExactPreset ? matchedPreset!.key : undefined
      }),
      locale
    );
    const currentHref = `${window.location.pathname}${window.location.search}`;
    if (preview && targetHref !== currentHref) {
      window.history.replaceState(null, '', targetHref);
    }
    if (trimmedTitle) {
      document.title = `${trimmedTitle} (${activeIds.length}) — WinGet Pulse`;
    }
  }, [activeIds, packTitle, actionMode, activePresetKey, locale, preview]);

  const cleanTitle = packTitle.trim().slice(0, 48);
  const matchedPresetForShare = activePresetKey ? findPresetPackByKey(activePresetKey) : null;
  const isExactPresetForShare =
    Boolean(matchedPresetForShare) &&
    matchedPresetForShare!.ids.join(',') === activeIds.join(',') &&
    actionMode !== 'upgrade' &&
    (cleanTitle === '' ||
      cleanTitle === matchedPresetForShare!.titleZh ||
      cleanTitle === matchedPresetForShare!.titleEn);

  const sharePath = buildHref({
    name: 'pack',
    ids: activeIds,
    title: cleanTitle || undefined,
    mode: actionMode === 'upgrade' ? 'upgrade' : undefined,
    preset: isExactPresetForShare ? matchedPresetForShare!.key : undefined
  });
  const shareUrl = `${window.location.origin}${sharePath}`;
  const generated =
    activeIds.length > 0
      ? generatePackScript(activeIds, format, silent, shareUrl, {
          actionMode,
          packTitle: cleanTitle,
          resolvedPackages: resolved
        })
      : null;

  const ps1Params = packParams(activeIds);
  if (actionMode === 'upgrade') ps1Params.set('mode', 'upgrade');
  if (!silent) ps1Params.set('silent', '0');
  if (cleanTitle) ps1Params.set('title', cleanTitle);
  const oneLinerUrl = `${window.location.origin}/pack.ps1?${ps1Params.toString()}`;
  const oneLinerCmd = `irm "${oneLinerUrl}" | iex`;

  const applyIds = (nextIds: string[], presetTitle?: string, presetKey?: string) => {
    setBatchIndex(0);
    const nextTitle = presetTitle !== undefined ? presetTitle : cleanTitle;
    if (presetTitle !== undefined) setPackTitle(presetTitle);
    setActivePresetKey(presetKey);

    onNavigate(
      {
        name: 'pack',
        ids: nextIds,
        title: nextTitle || undefined,
        mode: actionMode === 'upgrade' ? 'upgrade' : undefined,
        preset: presetKey
      },
      { replace: true }
    );
  };

  const applyPresetPack = (preset: PresetPack) => {
    const title = locale === 'zh' ? preset.titleZh : preset.titleEn;
    trackEvent('load_preset_pack', {
      preset_key: preset.key,
      count: preset.ids.length,
      source: 'pack_gallery'
    });
    applyIds(preset.ids, title, preset.key);
    onToast(
      locale === 'zh'
        ? `已载入「${preset.titleZh}」(${preset.ids.length} 款软件)`
        : `Loaded "${preset.titleEn}" (${preset.ids.length} apps)`
    );
    window.setTimeout(() => {
      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  };

  const handleImportContent = (raw: string, mergeWithExisting = false) => {
    // Review versioned WinGet exports locally before putting IDs into the share URL.
    const inventory = parseInventory(raw);
    if (inventory && !inventory.items.length && inventory.skipped > 0) {
      onToast(locale === 'zh' ? '清单中没有支持的 WinGet 项' : 'No supported WinGet entries');
      return;
    }
    if (inventory && (inventory.hasVersions || inventory.skipped > 0)) {
      trackEvent('migration_preview');
      setMigrationImport({
        inventory,
        importIdsOnly: () => handleImportContent(
          JSON.stringify(inventory.items.map(item => item.id)), mergeWithExisting
        )
      });
      setImportOpen(false);
      return;
    }
    const { ids, skippedInvalidCount, skippedSystemCount, skippedOtherManagerCount, detectedFormat } =
      parseWingetImportText(raw);
    if (ids.length === 0) {
      onToast(
        locale === 'zh'
          ? '未识别到有效的 WinGet 包 ID，请上传 winget export JSON / UniGetUI .ubundle 或粘贴包 ID'
          : 'No valid WinGet package IDs found in input'
      );
      return;
    }
    const merged = mergeWithExisting
      ? normalizeIds([...activeIds, ...ids]).ids
      : ids;
    trackEvent('import_pack_file', {
      detected_format: detectedFormat,
      count: ids.length,
      merged: mergeWithExisting
    });
    const groups: string[][] = [];
    for (let i = 0; i < merged.length; i += PACK_LIMIT) groups.push(merged.slice(i, i + PACK_LIMIT));
    setBatchIndex(0);
    setBatches(groups.length > 1 ? groups : []);
    applyIds(groups[0], mergeWithExisting ? cleanTitle : '', undefined);
    setImportOpen(false);
    setImportText('');
    const notes: string[] = [];
    if (skippedSystemCount > 0) {
      notes.push(
        locale === 'zh'
          ? `已过滤 ${skippedSystemCount} 个系统运行库`
          : `filtered ${skippedSystemCount} runtimes`
      );
    }
    if (skippedOtherManagerCount > 0) {
      notes.push(
        locale === 'zh'
          ? `已跳过 ${skippedOtherManagerCount} 个非 WinGet 源包`
          : `skipped ${skippedOtherManagerCount} non-WinGet entries`
      );
    }
    if (skippedInvalidCount) notes.push(locale === 'zh' ? `无效 ID ${skippedInvalidCount} 项` : `${skippedInvalidCount} invalid IDs`);
    setImportNote(notes.join(' · '));
    const sourceBadge =
      detectedFormat === 'ubundle'
        ? 'UniGetUI .ubundle'
        : detectedFormat === 'winget-json'
          ? 'winget JSON'
          : '';
    onToast(
      locale === 'zh'
        ? `成功${sourceBadge ? `从 ${sourceBadge} ` : ''}导入 ${ids.length} 款软件${notes.length > 0 ? `（${notes.join('，')}）` : ''}`
        : `Imported ${ids.length} packages${sourceBadge ? ` from ${sourceBadge}` : ''}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`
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

  const filteredPresets = PRESET_PACKS.filter((p) =>
    galleryGroup === 'all' ? true : p.group === galleryGroup
  );
  const visiblePresets =
    galleryGroup === 'all' && !galleryExpanded && activeIds.length > 0
      ? filteredPresets.slice(0, 3)
      : filteredPresets;

  const groupTabs: Array<{ key: 'all' | PresetPackGroup; zh: string; en: string }> = [
    { key: 'all', zh: `全部方案 (${PRESET_PACKS.length})`, en: `All (${PRESET_PACKS.length})` },
    { key: 'starter', zh: '🚀 日常与新机', en: '🚀 Daily & Starter' },
    { key: 'dev', zh: '🧑‍💻 开发与 AI', en: '🧑‍💻 Dev & AI' },
    { key: 'creator', zh: '🎮 游戏与创作', en: '🎮 Gaming & Creator' },
    { key: 'power', zh: '⌨️ 终端与运维', en: '⌨️ CLI & DevOps' }
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-5 py-8 sm:py-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.02em]">
            {locale === 'zh' ? '批量装机清单' : 'Windows setup packs'}
          </h1>
          <p className="text-[13px] mt-1" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? '核对软件与版本，保存、分享或导出安装脚本。'
              : 'Review your apps, save a copy or export an install script.'}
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
            📥 {locale === 'zh' ? '导入 JSON / .ubundle' : 'Import JSON / .ubundle'}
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

      <MigrationPanel locale={locale} activeIds={activeIds} preview={preview}
        incoming={migrationImport} setIncoming={setMigrationImport} />

      <div className="rounded-2xl p-4 mt-5 text-[13px] space-y-3" style={{ background: 'var(--s1)' }}>
        <div className="flex flex-wrap gap-3 items-center">
          <b>{locale === 'zh' ? `本机清单 · ${selectedPack.length} 项` : `Saved locally · ${selectedPack.length} apps`}</b>
          {previousPack && <button type="button" className="underline cursor-pointer" onClick={() => {
            if (onReplacePack(previousPack)) onNavigate({ name: 'pack', ids: [] }, { replace: true });
          }}>{locale === 'zh' ? '撤销上次保存' : 'Undo last save'}</button>}
        </div>
        <SavedPacks ids={activeIds} locale={locale} preview={applyIds} notify={onToast} />
        {sourceIds.length > PACK_LIMIT && <div className="flex gap-3 flex-wrap">
          {locale === 'zh' ? '每批最多 100 项，请逐批导出' : 'Export each batch separately, up to 100 apps each'}
          {Array.from({ length: Math.ceil(sourceIds.length / PACK_LIMIT) }, (_, index) =>
            <button className="cursor-pointer underline" key={index} onClick={() => setBatchIndex(index)}>#{index+1}</button>)}
        </div>}
        {preview && changed && activeIds.length > 0 && <>
          {mergedIds.length > PACK_LIMIT && <p role="alert">{locale === 'zh' ? '合并后超过 100 项，请先保存副本或分批导出。' : 'Over 100 apps after merging. Save a copy or export separately.'}</p>}
          <p>{locale === 'zh' ? `正在预览，尚未保存。新增 ${added} 项，已有 ${activeIds.length - added} 项。替换将移除 ${removed} 项。`
            : `Unsaved preview · ${added} new · ${activeIds.length - added} already saved · replacing removes ${removed}.`}</p>
          {removed > 0 && <details>
            <summary className="cursor-pointer">{locale === 'zh' ? '查看替换时移除的项目' : 'Review removals'}</summary>
            <p className="mt-2 break-all">{selectedPack.filter(id => !activeIds.some(active => active.toLowerCase() === id.toLowerCase())).join(' · ')}</p>
          </details>}
          <div className="flex gap-2 flex-wrap">
            <button disabled={added === 0 || mergedIds.length > PACK_LIMIT} className="rounded-xl px-4 py-2 text-white cursor-pointer disabled:opacity-45" style={{ background: 'var(--brand)' }} onClick={() => {
              if (onReplacePack(mergedIds)) onNavigate({ name: 'pack', ids: mergedIds, title: cleanTitle, mode: actionMode }, { replace: true });
            }}>{locale === 'zh' ? '合并到我的清单' : 'Merge into my pack'}</button>
            <button className="rounded-xl px-4 py-2 cursor-pointer" style={{ background: 'var(--s0)' }} onClick={() => onReplacePack(activeIds)}>
              {locale === 'zh' ? '替换本机清单' : 'Replace saved pack'}
            </button>
            <button className="px-2 cursor-pointer" onClick={() => onNavigate({ name: 'pack', ids: [] }, { replace: true })}>{locale === 'zh' ? '放弃预览' : 'Discard preview'}</button>
          </div>
        </>}
        {rejected > 0 && <p role="alert">{locale === 'zh' ? `跳过 ${rejected} 个无效 ID` : `Skipped ${rejected} invalid IDs`}</p>}
        {importNote && <p role="status">{importNote}</p>}
        {resolved.some(p => !p.latestVersion) && <p role="status" className="break-all">
          {locale === 'zh' ? '目录未收录，请在运行前核对 ' : 'Unlisted, verify before running '}
          {resolved.filter(p => !p.latestVersion).map(p => p.id).join(' · ')}
        </p>}
        {batches.length > 1 && <div className="flex gap-2 flex-wrap items-center">
          {locale === 'zh' ? '已分批，请逐批导出后再离开' : 'Export each batch before leaving'}
          {batches.map((batch, index) => <button key={index} className="cursor-pointer underline" onClick={() => applyIds(batch)}>#{index+1} ({batch.length})</button>)}
        </div>}
      </div>
      {/* Import winget export JSON / UniGetUI .ubundle / text drawer */}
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
                  ? '普通导入只保留包 ID，带版本的 WinGet 清单会先在换机助手中预览'
                  : 'Regular packs keep IDs only. Versioned WinGet exports open in PC migration for review.'}
              </b>
              <div className="text-[12px] mt-0.5 flex flex-wrap items-center gap-2" style={{ color: 'var(--muted)' }}>
                <span>
                  {locale === 'zh' ? '支持本机导出：' : 'Export from PC:'}{' '}
                  <code className="mono px-1.5 py-0.5 rounded" style={{ background: 'var(--s0)' }}>
                    winget export -o apps.json
                  </code>{' '}
                  {locale === 'zh' ? '或直接拖入 .ubundle 文件' : 'or drop a .ubundle file'}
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
                accept=".json,.ubundle,.winget,.yaml,.yml,.txt,.ps1"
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
                📂 {locale === 'zh' ? '选择 .json / .ubundle 文件' : 'Upload .json / .ubundle'}
              </button>
            </div>
          </div>

          <textarea
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            rows={4}
            placeholder={
              locale === 'zh'
                ? '直接把 apps.json / .ubundle 文件拖到这里，或粘贴 JSON / .winget / 每行一个包 ID（例如 Git.Git、Obsidian.Obsidian）…'
                : 'Drop apps.json or .ubundle here, or paste JSON / .winget / package IDs (e.g. Git.Git, Obsidian.Obsidian)…'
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

      {activeIds.length === 0 ? (
        <div
          className="mt-8 rounded-3xl p-10 text-center space-y-3"
          style={{ background: 'var(--s1)' }}
        >
          <div className="text-[16px] font-semibold">
            {locale === 'zh' ? '普通装机单尚未选择软件' : 'No apps in the regular pack yet'}
          </div>
          <p className="text-[13px]" style={{ color: 'var(--muted)' }}>
            {locale === 'zh'
              ? '选择下方方案，或按 ⌘K 搜索软件。'
              : 'Choose a preset below or press ⌘K to search for apps.'}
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
        <div ref={editorRef} className="mt-8 grid lg:grid-cols-5 gap-6">
          {/* Left: Resolved Package Cards */}
          <div className="lg:col-span-2 space-y-2.5 max-h-[54vh] lg:max-h-[74vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold">
                {locale === 'zh'
                  ? `包含软件 (${activeIds.length})`
                  : `Included Packages (${activeIds.length})`}
              </h2>
              <button
                type="button"
                onClick={() => { if ((!preview || !changed) && !onReplacePack([])) return; applyIds([], '', undefined); }}
                className="text-[12px] cursor-pointer hover:underline"
                style={{ color: 'var(--err)' }}
              >
                {preview && changed ? (locale === 'zh' ? '关闭预览' : 'Close preview') : (locale === 'zh' ? '清空' : 'Clear')}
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
                    const next = activeIds.filter(x => x.toLowerCase() !== pkg.id.toLowerCase());
                    if (!next.length && !changed && !onReplacePack([])) return;
                    applyIds(next);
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

          {/* Right: Custom Pack Title + Install/Upgrade Mode + One-Liner + Multi-Format Export */}
          <div className="lg:col-span-3 min-w-0 rounded-3xl p-5 sm:p-6 space-y-4" style={{ background: 'var(--s1)' }}>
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
                  analyticsEvent="copy_pack_oneliner"
                  analyticsParams={{
                    source: 'editor',
                    mode: actionMode,
                    count: activeIds.length
                  }}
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
                      ['ubundle', 'UniGetUI (.ubundle)'],
                      ['json', 'winget (.json)'],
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
                      ['cmd', 'CMD (.bat)'],
                      ['json', 'winget (.json)'],
                      ['ubundle', 'UniGetUI (.ubundle)']
                    ] as const)
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFormat(key)}
                    className="px-2.5 py-1.5 rounded-lg font-medium cursor-pointer transition-colors"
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

            {actionMode === 'upgrade' && (format === 'dsc' || format === 'json') ? (
              <div className="rounded-2xl px-4 py-3 text-[12.5px] leading-relaxed tint-warn">
                ⚠️{' '}
                {locale === 'zh'
                  ? format === 'dsc'
                    ? '注意：微软官方 Microsoft.WinGet.DSC 为声明式期望状态（Ensure: Present + useLatest: true），本机尚未安装的软件也会被自动安装。若只需更新本机已装软件，请切换为 PowerShell (.ps1)、CMD (.bat) 或使用上方一行命令（均调用 winget upgrade）。'
                    : '注意：winget import 会安装本机缺失的软件包。若只需更新本机已装软件，请切换为 PowerShell (.ps1)、CMD (.bat)、UniGetUI (.ubundle) 或使用上方一行命令。'
                  : format === 'dsc'
                    ? 'Note: Microsoft.WinGet.DSC enforces declarative desired state (Ensure: Present + useLatest: true), so missing packages will also be installed. Use PowerShell (.ps1), CMD (.bat), or the one-liner above for strict winget upgrade.'
                    : 'Note: winget import also installs missing packages. Use PowerShell (.ps1), CMD (.bat), UniGetUI (.ubundle), or the one-liner above for strict upgrade-only behavior.'}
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
                    onClick={() => {
                      triggerTextDownload(generated.filename, generated.code);
                      trackEvent('export_pack_file', {
                        format,
                        mode: actionMode,
                        action: 'download',
                        count: activeIds.length
                      });
                    }}
                    className="h-10 px-4 rounded-xl text-[13px] font-semibold cursor-pointer"
                    style={{ background: 'var(--s0)' }}
                  >
                    ⬇ {generated.filename}
                  </button>
                  <CopyButton
                    text={generated.code}
                    label={
                      format === 'json' || format === 'ubundle'
                        ? locale === 'zh'
                          ? '复制 JSON 内容'
                          : 'Copy JSON'
                        : locale === 'zh'
                          ? '一键复制脚本'
                          : 'Copy Script'
                    }
                    locale={locale}
                    analyticsEvent="export_pack_file"
                    analyticsParams={{
                      format,
                      mode: actionMode,
                      action: 'copy',
                      count: activeIds.length
                    }}
                    onCopied={() =>
                      onToast(locale === 'zh' ? '配置内容已复制' : 'Configuration copied')
                    }
                    className="h-10 px-5 rounded-xl text-[13px] font-semibold text-white bg-[var(--brand)]"
                  />
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
      {/* Curated Scenario Pack Gallery */}
      <section className="mt-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 text-[12px]">
            {groupTabs.map((tab) => {
              const active = galleryGroup === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setGalleryGroup(tab.key);
                    setGalleryExpanded(true);
                  }}
                  className="px-3 py-1.5 rounded-full whitespace-nowrap font-medium cursor-pointer transition-colors"
                  style={{
                    background: active ? 'var(--brand)' : 'var(--s1)',
                    color: active ? '#FFFFFF' : 'var(--ink)'
                  }}
                >
                  {locale === 'zh' ? tab.zh : tab.en}
                </button>
              );
            })}
          </div>

          {galleryGroup === 'all' && activeIds.length > 0 ? (
            <button
              type="button"
              onClick={() => setGalleryExpanded((v) => !v)}
              className="text-[12px] font-semibold cursor-pointer hover:underline"
              style={{ color: 'var(--brand)' }}
            >
              {galleryExpanded
                ? locale === 'zh'
                  ? '收起方案广场 ▴'
                  : 'Collapse Gallery ▴'
                : locale === 'zh'
                  ? `展开全部 ${PRESET_PACKS.length} 套精选方案 ▾`
                  : `View all ${PRESET_PACKS.length} curated packs ▾`}
            </button>
          ) : null}
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {visiblePresets.map((preset) => {
            const isSelectedPreset =
              activePresetKey === preset.key && preset.ids.join(',') === activeIds.join(',');
            const presetTitle = locale === 'zh' ? preset.titleZh : preset.titleEn;
            const presetOneLinerSp = new URLSearchParams({
              ids: preset.ids.join(','),
              title: presetTitle
            });
            const presetOneLiner = `irm "${window.location.origin}/pack.ps1?${presetOneLinerSp.toString()}" | iex`;

            return (
              <div
                key={preset.key}
                onClick={() => applyPresetPack(preset)}
                className="rounded-2xl p-4 flex flex-col justify-between gap-3 card-hover cursor-pointer transition-all"
                style={{
                  background: 'var(--s1)',
                  border: isSelectedPreset ? '1.5px solid var(--brand)' : '1px solid transparent'
                }}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <b className="text-[14px] truncate">
                      {preset.emoji} {presetTitle}
                    </b>
                    <span className="text-[11px] px-2 py-0.5 rounded-full tint-brand shrink-0">
                      {preset.ids.length} {locale === 'zh' ? '款软件' : 'apps'}
                    </span>
                  </div>

                  {/* App Icon Stack */}
                  <div className="flex items-center gap-1.5">
                    {preset.ids.slice(0, 5).map((id) => (
                      <AppAvatar
                        key={`${preset.key}-${id}`}
                        id={id}
                        name={id.split('.').pop() || id}
                        size="sm"
                      />
                    ))}
                    {preset.ids.length > 5 ? (
                      <span
                        className="h-8 px-2 rounded-xl text-[11px] mono font-semibold inline-flex items-center justify-center"
                        style={{ background: 'var(--s0)', color: 'var(--muted)' }}
                      >
                        +{preset.ids.length - 5}
                      </span>
                    ) : null}
                  </div>

                  <p className="text-[12px] leading-relaxed line-clamp-2" style={{ color: 'var(--muted)' }}>
                    {locale === 'zh' ? preset.descZh : preset.descEn}
                  </p>
                </div>

                <div className="pt-1 flex items-center justify-between gap-2">
                  <span
                    className="text-[11.5px] font-semibold"
                    style={{ color: isSelectedPreset ? 'var(--ok)' : 'var(--brand)' }}
                  >
                    {isSelectedPreset
                      ? locale === 'zh'
                        ? '✓ 当前已载入'
                        : '✓ Active Pack'
                      : locale === 'zh'
                        ? '载入并微调 →'
                        : 'Load & Customize →'}
                  </span>
                  <div onClick={(e) => e.stopPropagation()}>
                    <CopyButton
                      text={presetOneLiner}
                      label={locale === 'zh' ? '⚡ 一行直装' : '⚡ One-Liner'}
                      locale={locale}
                      title={presetOneLiner}
                      analyticsEvent="copy_pack_oneliner"
                      analyticsParams={{
                        source: 'preset_card',
                        preset_key: preset.key,
                        count: preset.ids.length
                      }}
                      onCopied={() =>
                        onToast(
                          locale === 'zh'
                            ? `已复制「${preset.titleZh}」PowerShell 一行直装命令`
                            : `Copied "${preset.titleEn}" PowerShell one-liner`
                        )
                      }
                      className="h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-[var(--s0)] hover:opacity-90"
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
