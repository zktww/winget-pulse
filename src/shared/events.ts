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
export type UiEvent = {
  event: string;
  source?: SearchSource;
  action?: 'download' | 'copy';
  placement?: 'home' | 'home_search' | 'pr' | 'package';
  destination?: 'guide' | 'updates' | 'package' | 'pack' | 'search';
};

// Build a fresh payload on both sides. A client cannot add a free-text metric
// dimension, including via the richer parameters used by other analytics tools.
export function normalizeUiEvent(value: unknown): UiEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { event, source, placement, destination, action } = value as Record<string, unknown>;
  if (typeof event !== 'string' || !ALLOWED_UI_EVENTS.has(event)) return null;
  if (event === 'export_pack_file') {
    if (action === undefined) return { event };
    return action === 'download' || action === 'copy' ? { event, action } : null;
  }
  if (event === 'search_query' || event === 'search_zero_result' || event === 'select_search_result') {
    if (source === undefined) return { event }; // Cached clients predate per-surface reporting.
    if (source !== 'global' && source !== 'catalog' && source !== 'queue') return null;
    return { event, source };
  }
  if (event === 'discovery_view' || event === 'discovery_click') {
    if (placement !== 'home' && placement !== 'home_search' && placement !== 'pr' && placement !== 'package') return null;
    if (event === 'discovery_view') return { event, placement };
    if (destination !== 'guide' && destination !== 'updates' && destination !== 'package' &&
        destination !== 'pack' && destination !== 'search') return null;
    return { event, placement, destination };
  }
  return { event };
}
