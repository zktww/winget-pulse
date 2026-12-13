import { useState } from 'react';
import { normalizeIds, PACK_LIMIT } from '../../shared/packIds';
import type { Locale } from '../i18n';

const STORAGE_KEY = 'wp-pack-library:v1';
interface SavedPack { name: string; ids: string[] }

function loadLibrary(): SavedPack[] {
  try {
    const items: SavedPack[] = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return items.filter(item => typeof item.name === 'string' && Array.isArray(item.ids)
      && item.ids.length > 0 && item.ids.length <= PACK_LIMIT
      && normalizeIds(item.ids).ids.length === item.ids.length);
  } catch { return []; }
}

export function SavedPacks({ ids, locale, preview, notify }: {
  ids: string[];
  locale: Locale;
  preview: (ids: string[], name: string) => void;
  notify: (message: string) => void;
}) {
  const [library, setLibrary] = useState(loadLibrary);
  const [name, setName] = useState('');
  const zh = locale === 'zh';
  function persist(next: SavedPack[]) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      setLibrary(next);
      setName('');
    } catch {
      notify(zh ? '本机存储不可用，请先下载清单' : 'Storage unavailable. Download a copy first.');
    }
  }
  return (
    <details className="text-[13px]">
      <summary className="font-medium cursor-pointer">{zh ? '本机收藏夹' : 'Saved packs'} ({library.length})</summary>
      {ids.length > 0 && <form className="flex gap-2 flex-wrap mt-3" onSubmit={event => {
        event.preventDefault();
        const clean = name.trim();
        if (!clean || library.some(pack => pack.name === clean)) {
          notify(zh ? '请输入未使用的名称' : 'Enter a unique name');
          return;
        }
        persist([...library, {name: clean, ids}]);
      }}>
        <input className="px-3 h-9 rounded-xl" style={{background: 'var(--s0)'}}
          placeholder={zh ? '例如 办公电脑' : 'e.g. Work laptop'} aria-label={zh ? '清单名称' : 'Pack name'}
          value={name} onChange={e => setName(e.target.value)} maxLength={48} />
        <button className="px-3 h-9 rounded-xl tint-brand cursor-pointer">{zh ? '保存当前副本' : 'Save a copy'}</button>
      </form>}
      {library.map(pack => <div className="flex gap-3 items-center justify-between mt-3" key={pack.name}>
        <button className="truncate text-left cursor-pointer underline" onClick={() => preview(pack.ids, pack.name)}>
          {pack.name} ({pack.ids.length})
        </button>
        <button className="cursor-pointer shrink-0" onClick={() => {
          if (window.confirm(zh ? `删除「${pack.name}」的副本？` : `Delete “${pack.name}”?`)) {
            persist(library.filter(item => item !== pack));
          }
        }}>{zh ? '删除副本' : 'Delete copy'}</button>
      </div>)}
    </details>
  );
}
