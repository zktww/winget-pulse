import { expect, it } from 'vitest';
import { normalizeUiEvent } from './events';

it('keeps only small enumerated dimensions for search and discovery', () => {
  const extras = { terms: 'private', package_id: 'private', email: 'private' };
  expect(normalizeUiEvent({ ...extras, event: 'copy_install_cmd', source: 'catalog_card' }))
    .toEqual({ event: 'copy_install_cmd' });
  expect(normalizeUiEvent({ ...extras, event: 'search_query' })).toEqual({ event: 'search_query' });
  expect(normalizeUiEvent({ ...extras, event: 'search_zero_result', source: 'queue', placement: 'home' }))
    .toEqual({ event: 'search_zero_result', source: 'queue' });
  expect(normalizeUiEvent({ ...extras, event: 'discovery_view', placement: 'home', destination: 'pack' }))
    .toEqual({ event: 'discovery_view', placement: 'home' });
  expect(normalizeUiEvent({ ...extras, event: 'discovery_click', placement: 'package', destination: 'pack' }))
    .toEqual({ event: 'discovery_click', placement: 'package', destination: 'pack' });
});

it('rejects arbitrary names, free-form dimensions and incomplete discovery events', () => {
  for (const input of [null, [], 'watch_target', { event: 'page_view' }, { event: 'unknown' },
    { event: 'search_query', source: 'private' }, { event: 'search_query', source: ['catalog'] },
    { event: 'discovery_view' }, { event: 'discovery_view', placement: 'private' },
    { event: 'discovery_click', placement: 'home' },
    { event: 'discovery_click', placement: 'home', destination: 'private' }]) {
    expect(normalizeUiEvent(input)).toBeNull();
  }
});

it('allows only recognized entry points on command copies and new watches', () => {
  const action = { event: 'watch_target', detail_entry: 'queue' };
  expect(normalizeUiEvent({ ...action, id: 'secret', source: 'private', target: 'private' })).toEqual(action);
  expect(normalizeUiEvent({ ...action, event: 'watch_first' })).toEqual({ event: 'watch_first' });
  for (const detail_entry of ['untrusted', 'https://example.test', ['pr'], 1]) {
    expect(normalizeUiEvent({ ...action, detail_entry })).toBeNull();
  }
});

it('keeps script copies distinct from downloads, including cached clients', () => {
  for (const action of ['download', 'copy']) {
    const event = { event: 'export_pack_file', action };
    expect(normalizeUiEvent({ ...event, filename: 'ignored' })).toEqual(event);
  }
  expect(normalizeUiEvent({ event: 'export_pack_file' })).toEqual({ event: 'export_pack_file' });
  expect(normalizeUiEvent({ event: 'export_pack_file', action: 'secret' })).toBeNull();
});
