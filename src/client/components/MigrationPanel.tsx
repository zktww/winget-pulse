import { trackEvent } from '../lib/analytics';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, Monitor, Upload } from 'lucide-react';
import { generateWingetJson } from '../../shared/packParser';
import type { Locale } from '../i18n';
import {
  compareInventory, exportPackages, loadMigration, mergeMigration, parseInventory, saveMigration,
  type Inventory, type MigrationItem, type VersionChoice
} from '../lib/migration';
import { triggerTextDownload } from '../lib/packGenerator';
import { CopyButton } from './CopyButton';

const button = 'inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-default font-semibold px-3 min-h-9 rounded-xl';
const primary = `${button} text-white bg-[var(--brand)]`;
const secondary = `${button} tint-brand`;
const muted = 'text-[12px] text-[var(--muted)]';
const fileName = 'winget-restore.json';
const inventoryCommand = 'winget export -o apps.json --include-versions';
const pageSize = 40;

export interface MigrationImport {
  inventory: Inventory;
  importIdsOnly?: () => void;
}

interface MigrationProps {
  locale: Locale;
  activeIds: string[];
  preview: boolean;
  incoming: MigrationImport | null;
  setIncoming: (draft: MigrationImport | null) => void;
}

export function MigrationPanel({ locale, activeIds, preview, incoming, setIncoming }: MigrationProps) {
  const zh = locale === 'zh';
  const [items, setItems] = useState(loadMigration);
  const [open, setOpen] = useState(!preview && items.length > 0);
  const [result, setResult] = useState<Inventory | null>(null);
  const [diffOnly, setDiffOnly] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const [unsaved, setUnsaved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const section = useRef<HTMLElement>(null);
  const oldPC = useRef<HTMLInputElement>(null);
  const newPC = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (incoming) {
      setOpen(true);
      setError('');
      section.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [incoming]);

  const selected = exportPackages(items);
  const pins = selected.filter(p => p.Version).length;
  const rows = compareInventory(items, result?.items ?? []);
  const issues = rows.filter(row => ['different', 'missing', 'unknown'].includes(row.status));
  const missing = issues.filter(row => row.status === 'missing').length;
  const displayed = result && diffOnly ? issues : rows;
  const labels = {
    skipped: zh ? '已跳过' : 'Skipped',
    missing: zh ? '新机清单缺失' : 'Missing in export',
    present: zh ? '已找到' : 'Present',
    match: zh ? '版本一致' : 'Version matches',
    unknown: zh ? '版本待核对' : 'Version unknown',
    different: zh ? '版本不同' : 'Version differs'
  };

  function persist(next: MigrationItem[]) {
    setItems(next);
    const saved = saveMigration(next);
    setUnsaved(!saved);
    return saved;
  }

  function apply(next: MigrationItem[]) {
    if (persist(next) && next.length) trackEvent('migration_save');
    setResult(null);
    setDiffOnly(false);
    setIncoming(null);
    setError('');
    setLimit(pageSize);
  }

  async function read(file: File | undefined, compare: boolean) {
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      const inventory = parseInventory(await file.text());
      if (!inventory || (!inventory.items.length && (!compare || inventory.skipped))) {
        setError(zh ? '未识别到可用的 WinGet 清单，请检查文件格式和软件源。'
          : 'No supported WinGet export found. Check the file format and source.');
        return;
      }
      if (compare) {
        trackEvent('migration_compare');
        setResult(inventory);
        setDiffOnly(false);
        setLimit(pageSize);
      } else {
        trackEvent('migration_preview');
        setIncoming({ inventory });
      }
    } catch {
      setError(zh ? '读取失败，请重新选择文件。' : 'Could not read the file. Choose it again.');
    } finally { setBusy(false); }
  }

  function command(value: string) {
    return <div className="flex items-center flex-wrap gap-2 mt-1">
      <code className="mono text-[12px] [overflow-wrap:anywhere]">{value}</code>
      <CopyButton text={value} locale={locale} label={zh ? '复制命令' : 'Copy command'}
        className="text-[12px] font-semibold text-[var(--brand)]" />
    </div>;
  }

  const draft = incoming?.inventory;
  const combined = draft ? mergeMigration(items, draft.items) : items;
  const expanded = open || !!incoming;
  return (
    <section ref={section} className="mt-5 rounded-2xl border border-[var(--line)] p-4 sm:p-5 text-[13px]">
      <button type="button" className="w-full flex gap-3 items-center text-left cursor-pointer"
        aria-expanded={expanded} onClick={() => { setIncoming(null); setOpen(!expanded); }}>
        <span className="p-2 rounded-xl tint-brand"><Monitor size={18} /></span>
        <span className="min-w-0 flex-1">
          <b className="text-[15px]">{zh ? '换机助手' : 'PC migration'}</b>
          {items.length > 0 && <span className="ml-2 tint-brand rounded-lg px-2 py-0.5">{items.length}</span>}
          <span className={`block mt-0.5 ${muted}`}>
            {zh ? '保留指定版本，核对新机还缺哪些软件。方案仅保存在此浏览器。'
              : 'Keep versions and compare PCs. Plans are saved only in this browser.'}
          </span>
        </span>
        <ChevronDown size={18} className={expanded ? 'rotate-180' : ''} />
      </button>
      {expanded && <div className="space-y-4 mt-4">
        <input ref={oldPC} type="file" className="hidden" accept=".json,application/json"
          aria-label={zh ? '旧机 JSON' : 'Old PC JSON'}
          onChange={e => { void read(e.target.files?.[0], false); e.target.value = ''; }} />
        <input ref={newPC} type="file" className="hidden" accept=".json,application/json"
          aria-label={zh ? '新机 JSON' : 'New PC JSON'}
          onChange={e => { void read(e.target.files?.[0], true); e.target.value = ''; }} />
        {unsaved && <p role="alert" className="tint-warn rounded-xl p-3">
          {zh ? '本机保存失败，更改仅在当前页面有效。离开前请下载还原文件。'
            : 'Could not save locally. Download your restore file before leaving.'}
        </p>}
        {error && <p className="tint-err rounded-xl p-3" role="alert">{error}</p>}
        {incoming && draft ? <div className="rounded-xl bg-[var(--s1)] p-4 space-y-3">
          <b>{zh ? `导入预览 · ${draft.items.length} 项，${draft.items.filter(i => i.choice === 'pin').length} 项带版本`
            : `Import preview · ${draft.items.length} apps, ${draft.items.filter(i => i.choice === 'pin').length} with versions`}</b>
          <p className={muted}>{zh ? `仅保留包 ID 与版本。跳过 ${draft.skipped} 个无效或其他来源的条目。${draft.assumedSource} 项未注明来源，按 winget 处理。`
            : `Only IDs and versions are kept. Skipped ${draft.skipped} unsupported entries. ${draft.assumedSource} entries without a source assume winget.`}</p>
          <div className="max-h-36 overflow-y-auto mono break-all text-[12px]">
            {draft.items.map(item => <p key={item.id}>{item.id} · {item.version || (item.needsReview
              ? zh ? '版本待核对' : 'Check version' : zh ? '跟随最新' : 'Latest')}</p>)}
          </div>
          <div className="flex flex-wrap gap-2">
            {items.length > 0 && <button type="button" className={primary} disabled={combined.length === items.length}
              onClick={() => apply(combined)}>
              {zh ? `只追加新项目 (+${combined.length - items.length})` : `Add new apps only (+${combined.length - items.length})`}
            </button>}
            <button type="button" className={items.length ? secondary : primary} onClick={() => {
              if (!items.length || window.confirm(zh ? '替换当前换机方案及版本选择？' : 'Replace this migration plan and its version choices?')) {
                apply(draft.items);
              }
            }}>{items.length ? zh ? '替换换机方案' : 'Replace plan' : zh ? '保存到换机助手' : 'Save to migration plan'}</button>
            {incoming.importIdsOnly && <button type="button" className={button} onClick={() => {
              setIncoming(null);
              setOpen(false);
              incoming.importIdsOnly?.();
            }}>{zh ? '转为普通装机单，仅导入 ID' : 'Import IDs only as a regular pack'}</button>}
            <button type="button" className={button} onClick={() => setIncoming(null)}>{zh ? '取消' : 'Cancel'}</button>
          </div>
        </div> : <>
          <div className="flex flex-wrap gap-3 justify-between items-center">
            <div>
              <b>{zh ? '1 · 在旧电脑导出软件和版本' : '1 · Export apps and versions on the old PC'}</b>
              {command(inventoryCommand)}
            </div>
            <div className="flex gap-2 flex-wrap">
              <button type="button" className={secondary} disabled={busy} onClick={() => oldPC.current?.click()}>
                <Upload size={14}/>{zh ? '导入旧机 JSON' : 'Load old PC JSON'}</button>
              {activeIds.length > 0 && <button type="button" className={button} disabled={busy}
                onClick={() => setIncoming({ inventory: {
                  items: activeIds.map(id => ({ id, choice: 'latest' })), hasVersions: false,
                  skipped: 0, assumedSource: 0
                } })}>
                {zh ? '从当前装机单添加' : 'Add from this pack'}
              </button>}
            </div>
          </div>
          {items.length > 0 && <>
            <div className="space-y-2">
              <div className="flex justify-between flex-wrap items-center gap-2">
                <b>{zh ? '2 · 核对要还原的版本' : '2 · Review restore targets'}</b>
                <button type="button" className={`${muted} cursor-pointer underline`} onClick={() => {
                  if (window.confirm(zh ? '清空这台设备上的换机方案？' : 'Clear the migration plan on this device?')) apply([]);
                }}>{zh ? '清空换机方案' : 'Clear plan'}</button>
              </div>
              <p className={muted}>
                {zh ? '仅换机 JSON 保留版本。普通装机单、分享链接和脚本独立生成。旧版本能否安装取决于新机上的 WinGet 源。'
                  : 'Version choices only apply to the restore JSON. Regular packs, links and scripts are separate. Check older versions in the new PC’s WinGet source.'}
              </p>
              {result && <div className="rounded-xl p-3 bg-[var(--s1)] flex flex-wrap gap-2 items-center justify-between">
                <p role="status">{zh ? `新机清单缺失 ${missing} 项，版本不同或未知 ${issues.length - missing} 项。`
                  : `${missing} missing, ${issues.length - missing} different or unknown versions.`}
                  {result.skipped > 0 && (zh ? ` 已忽略 ${result.skipped} 个不支持的条目。` : ` Ignored ${result.skipped} unsupported entries.`)}
                </p>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={diffOnly} onChange={e => { setDiffOnly(e.target.checked); setLimit(pageSize); }}/>
                  {zh ? '只看差异' : 'Differences only'}
                </label>
              </div>}
              <div className="max-h-80 overflow-auto rounded-xl border border-[var(--line)] divide-y divide-[var(--line)]">
                {displayed.slice(0, limit).map(({ item, status, installedVersion }) =>
                  <div className="flex flex-wrap gap-2 items-center p-3" key={item.id}>
                    <div className="min-w-0 flex-1 basis-44">
                      <b className="mono text-[12px] break-all">{item.id}</b>
                      {item.version && <p className={`${muted} break-all`}>{item.version}</p>}
                      {item.needsReview && <p className="text-[12px] text-[var(--warn)]">
                        {zh ? '原版本冲突或无法识别' : 'Conflicting or unreadable version'}</p>}
                    </div>
                    {result && <span className={`break-all text-[12px] rounded-lg px-2 py-1 ${
                      status === 'skipped' ? 'tint-muted' : status === 'match' || status === 'present' ? 'tint-ok' : 'tint-warn'}`}>
                      {labels[status]} {installedVersion}
                    </span>}
                    <select aria-label={item.id} value={item.choice} className="rounded-lg p-2 bg-[var(--s1)] text-[12px]"
                      onChange={e => persist(items.map(row => row === item ? { ...row, choice: e.target.value as VersionChoice } : row))}>
                      {item.version && <option value="pin">{zh ? '保留指定版' : 'Keep version'}</option>}
                      <option value="latest">{zh ? '跟随最新' : 'Use latest'}</option>
                      <option value="skip">{zh ? '跳过' : 'Skip'}</option>
                    </select>
                  </div>)}
                {!displayed.length && <p className="p-3">{zh ? '所选项目未发现差异' : 'No differences for selected apps'}</p>}
                {displayed.length > limit && <button type="button" className={button} onClick={() => setLimit(n => n + pageSize)}>
                  {zh ? '显示更多' : 'Show more'}
                </button>}
              </div>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <p className={muted}>{zh ? `指定版本 ${pins} · 跟随最新 ${selected.length - pins} · 跳过 ${items.length - selected.length}`
                  : `${pins} pinned · ${selected.length - pins} latest · ${items.length - selected.length} skipped`}</p>
                <button type="button" className={primary} disabled={!selected.length}
                  onClick={() => {
                    triggerTextDownload(fileName, generateWingetJson(selected));
                    trackEvent('migration_export');
                  }}>
                  <Download size={15}/>{zh ? '下载还原 JSON' : 'Download restore JSON'} ({selected.length})
                </button>
              </div>
            </div>
            <div className="rounded-xl bg-[var(--s1)] p-4 space-y-3">
              <div><b>{zh ? '3 · 将文件发送到新电脑，在文件所在目录执行' : '3 · Copy the file to the new PC and run in its folder'}</b>
                {command(`winget import -i ${fileName}`)}</div>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div><b>{zh ? '4 · 安装后再次导出，核对版本和缺失项' : '4 · Export again after installing to check differences'}</b>
                  {command('winget export -o new-pc.json --include-versions')}</div>
                <button type="button" className={secondary} disabled={busy} onClick={() => newPC.current?.click()}>
                  <Upload size={14}/>{zh ? '核对新机 JSON' : 'Compare new PC JSON'}</button>
              </div>
              <p className={muted}>{zh ? '新机文件仅在本页核对。跟随最新的项目只核对是否出现。' : 'The new inventory stays in this tab. Unpinned apps are checked for presence only.'}</p>
            </div>
          </>}
        </>}
      </div>}
    </section>
  );
}
