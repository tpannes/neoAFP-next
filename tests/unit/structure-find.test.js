/**
 * Structure view search (findFields): fields are found by type and by the text the tree shows
 * for them: names of page groups and pages, TLE names and values (us2-structure fixture).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { buildBytes } from '../fixtures/synthetic/us2-structure.fixture.js';

async function open() {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(buildBytes(), 'struc.afp')], 'file');
  return { ws, id: f.id };
}


test('finds TLEs by name and by value, case-insensitive', async () => {
  const { ws, id } = await open();
  const byName = await ws.findFields(id, 'account');
  assert.ok(byName.length >= 1);
  assert.deepEqual(new Set(ws.getFields(id).filter((f) => byName.includes(f.index)).map((f) => f.idHex)), new Set(['D3A090']));
  const byValue = await ws.findFields(id, 'A-100');
  assert.deepEqual(byValue, byName, 'name and value are in the same TLE');
  assert.ok((await ws.findFields(id, 'nord')).length >= 1, 'value REGION = NORD');
});

test('finds page groups and pages by the name they carry, and fields by type as before', async () => {
  const { ws, id } = await open();
  const groups = await ws.findFields(id, 'GROUP001');
  const kinds = ws.getFields(id).filter((f) => groups.includes(f.index)).map((f) => f.shortName);
  assert.deepEqual(kinds.sort(), ['BNG', 'ENG']);
  const pages = await ws.findFields(id, 'page0002');
  assert.deepEqual(ws.getFields(id).filter((f) => pages.includes(f.index)).map((f) => f.shortName).sort(), ['BPG', 'EPG']);
  const tles = await ws.findFields(id, 'TLE');
  const byType = ws.getFields(id, undefined, { text: 'TLE' }).map((f) => f.index);
  assert.ok(byType.length > 0 && byType.every((r) => tles.includes(r)), 'every field found by type is still found');
  assert.ok(tles.every((r, i) => i === 0 || r > tles[i - 1]), 'file order');
  assert.deepEqual(await ws.findFields(id, 'no such text'), []);
  assert.deepEqual(await ws.findFields(id, '  '), []);
});
