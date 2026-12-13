import { validPackId } from '../../shared/packIds';

export const LIBRARY_KEY = 'wp-app-library:v1';
export interface LibraryEntry {
  id: string;
  name: string;
  // For a favorite, this is the explicitly acknowledged catalog version.
  version: string;
  favorite: boolean;
  latestVersion?: string;
  catalogUpdatedAt?: string;
}

export function getLibrary(): LibraryEntry[] {
  try {
    const entries: LibraryEntry[] = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? '[]');
    return entries.filter(entry => typeof entry?.id === 'string' && validPackId(entry.id)
      && typeof entry.name === 'string' && typeof entry.version === 'string'
      && typeof entry.favorite === 'boolean'
      && (entry.latestVersion == null || typeof entry.latestVersion === 'string'));
  } catch { return []; }
}

export function saveLibrary(entries: LibraryEntry[]): boolean {
  try {
    let recent = 0;
    const next = entries.filter(entry => entry.favorite || ++recent <= 5);
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(next));
    return true;
  } catch { return false; }
}

export function recordVisit(id: string, name: string, version: string): boolean {
  const library = getLibrary();
  const favorite = library.find(item => item.id === id && item.favorite);
  const next = favorite ? { ...favorite, name } : { id, name, version, favorite: false };
  saveLibrary([next, ...library.filter(item => item.id !== id)]);
  return !!favorite;
}

export function mergeCatalogVersion(entry: LibraryEntry, version: string, updatedAt?: string): LibraryEntry {
  if (!entry.favorite || !version) return entry;
  if (entry.catalogUpdatedAt && (!updatedAt || Date.parse(updatedAt) < Date.parse(entry.catalogUpdatedAt))) {
    return entry;
  }
  return { ...entry, latestVersion: version, catalogUpdatedAt: updatedAt };
}
