import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { generatePackScript, parseWingetImportText } from '../src/shared/packParser.ts';
import { packParams, readPackIds } from '../src/shared/packIds.ts';

const db = new DatabaseSync('data/catalog.sqlite', { readOnly: true });
const rows = db.prepare('SELECT id FROM packages ORDER BY id').all();
db.close();
let runtimes = 0;
for (const { id } of rows) {
  assert.deepEqual(readPackIds(new URLSearchParams(packParams([id]).toString())).ids, [id]);
  const result = parseWingetImportText(generatePackScript([id], 'json', false).code);
  if (result.skippedSystemCount) runtimes++;
  else assert.deepEqual(result.ids, [id], `Could not import ${id}`);
}
console.log(`${rows.length} package IDs checked, ${runtimes} explicitly filtered runtimes, no silent losses`);
