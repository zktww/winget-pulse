export const ALLOWED_UI_EVENTS = new Set([
  'select_search_result',
  'search_query',
  'search_zero_result',
  'queue_pr_jump',
  'discovery_view',
  'discovery_click',
  'copy_install_cmd',
  'copy_badge_code',
  'copy_pack_oneliner',
  'download_installer',
  'switch_version',
  'load_preset_pack',
  'export_pack_file',
  'import_pack_file',
  'copy_maintainer_ci',
  'copy_query_cmd',
  'copy_release_link',
  'copy_release_snippet',
  'copy_readme_snippet',
  'open_upstream_release',
  'copy_updates_feed',
  'migration_preview',
  'migration_save',
  'migration_export',
  'migration_compare',
  'watch_target',
  'watch_retarget',
  'unwatch_target',
  'watch_package',
  'unwatch_package',
  'watch_first',
  'watch_read',
  'watch_change_seen',
  'share_return_7d',
  'watch_return_7d',
  'watch_action_7d',
  'watch_change_action'
]);

export type SearchSource = 'global' | 'catalog' | 'queue';
type Placement = 'home' | 'home_search' | 'pr' | 'package';
export type DetailEntry = SearchSource | Placement;
export type UiEvent = {
  event: string;
  source?: SearchSource;
  action?: 'download' | 'copy';
  placement?: Placement;
  detail_entry?: DetailEntry;
  destination?: 'guide' | 'updates' | 'package' | 'pack' | 'search';
};

const isSource = (value: unknown): value is SearchSource =>
  value === 'global' || value === 'catalog' || value === 'queue';
const isPlacement = (value: unknown): value is Placement =>
  value === 'home' || value === 'home_search' || value === 'pr' || value === 'package';

export const DETAIL_ACTIONS = ['copy_install_cmd', 'copy_query_cmd', 'watch_target', 'watch_package'] as const;

// Build a fresh payload on both sides. A client cannot add a free-text metric
// dimension, including via the richer parameters used by other analytics tools.
export function normalizeUiEvent(value: unknown): UiEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { event, source, placement, destination, action, detail_entry } = value as Record<string, unknown>;
  if (typeof event !== 'string' || !ALLOWED_UI_EVENTS.has(event)) return null;
  if (detail_entry !== undefined && DETAIL_ACTIONS.some(name => event === name)) {
    if (!isSource(detail_entry) && !isPlacement(detail_entry)) return null;
    return { event, detail_entry };
  }
  if (event === 'export_pack_file') {
    if (action === undefined) return { event };
    return action === 'download' || action === 'copy' ? { event, action } : null;
  }
  if (event === 'search_query' || event === 'search_zero_result' || event === 'select_search_result') {
    if (source === undefined) return { event }; // Cached clients predate per-surface reporting.
    if (!isSource(source)) return null;
    return { event, source };
  }
  if (event === 'discovery_view' || event === 'discovery_click') {
    if (!isPlacement(placement)) return null;
    if (event === 'discovery_view') return { event, placement };
    if (destination !== 'guide' && destination !== 'updates' && destination !== 'package' &&
        destination !== 'pack' && destination !== 'search') return null;
    return { event, placement, destination };
  }
  return { event };
}
