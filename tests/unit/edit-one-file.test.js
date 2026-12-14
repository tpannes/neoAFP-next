/**
 * Editing one file at a time (feature 002-afp-editor, version 3.0): only one file has pending
 * changes (FR-002a), the saved copy opens like any file (FR-004a), names of copies (FR-004b).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { buildBytes } from '../fixtures/synthetic/us2-structure.fixture.js';
import { copyName } from '../../src/lib/edit/assemble.js';
import { bytes, field, uint, group, resource, resourceGroup, ID, documentOf, environmentGroup } from '../helpers/afp-builder.js';

/**
 * Opens the fixture under several names.
 * @param {string[]} names File names.
 * @returns {Promise<{ws: object, ids: string[]}>} Workspace and file ids.
 */
async function open(...names) {
  const ws = createWorkspace();
  const files = await ws.addFiles(names.map((n) => createBufferSource(buildBytes(), n.split('/').pop(), n)), names[0].includes('/') ? 'folder' : 'file');
  return { ws, ids: files.map((f) => f.id) };
}

/** Changes every TLE of the file's first TLE column; returns its name. */
async function change(ws, id, value) {
  const { columns } = await ws.queryTleTable(id, { count: 1 });
  const { rows } = await ws.queryTleTable(id, { count: 100 });
  await ws.setTleColumn(id, { rows: rows.map((r) => r.row) }, columns[0], value);
  return columns[0];
}

/** Values of a TLE column. */
async function column(ws, id, name) {
  return (await ws.queryTleTable(id, { count: 100 })).rows.map((r) => r.values[name] ?? null);
}

test('names of copies: running number instead of a second "_edited", names in use skipped', () => {
  assert.equal(copyName('letter.afp'), 'letter_edited.afp');
  assert.equal(copyName('letter_edited.afp'), 'letter_edited(1).afp');
  assert.equal(copyName('letter_edited(1).afp'), 'letter_edited(2).afp');
  assert.equal(copyName('letter_edited(9).AFP'), 'letter_edited(10).AFP');
  assert.equal(copyName('JOB.Q01.0001_edited'), 'JOB.Q01.0001_edited(1)');
  assert.equal(copyName('letter(1).afp'), 'letter(1)_edited.afp');
  assert.equal(copyName('letter.afp', ['letter.afp', 'LETTER_edited.afp']), 'letter_edited(1).afp');
  assert.equal(copyName('letter_edited.afp', ['letter_edited(1).afp', 'letter_edited(2).afp']), 'letter_edited(3).afp');
});

test('only one file has pending changes; the next is free after discarding or undoing', async () => {
  const { ws, ids: [a, b] } = await open('a.afp', 'b.afp');
  ws.startEdit(a);
  ws.startEdit(b); // no changes yet: edit mode just moves on
  assert.equal(ws.getEditState(a).active, false);
  ws.startEdit(a);
  await change(ws, a, 'X1');
  assert.throws(() => ws.startEdit(b), (e) => e.code === 'otherFileEditing' && e.fileId === a && e.fileName === 'a.afp' && e.count === 1);
  await assert.rejects(change(ws, b, 'X2'), { code: 'notEditing' });
  assert.equal(ws.startEdit(a).count, 1, 'the edited file keeps its changes');
  await ws.undo(a);
  assert.equal(ws.startEdit(b).active, true);
  await change(ws, b, 'X3');
  await ws.stopEdit(b, { discard: true });
  assert.equal(ws.startEdit(a).count, 0);
});

test('the saved copy opens beside the original, which is as it was', async () => {
  const { ws, ids: [a, b] } = await open('job/a.afp', 'job/b.afp');
  ws.startEdit(a);
  const name = (await ws.queryTleTable(a, { count: 1 })).columns[0];
  const before = await column(ws, a, name);
  await change(ws, a, 'NEW');
  const edited = await column(ws, a, name);
  const { blob, name: copy } = await ws.buildCopy(a);
  const file = await ws.openCopy(a, blob, copy);
  assert.equal(file.path, 'job/a_edited.afp');
  assert.deepEqual(ws.listDocuments().map((d) => d.name), ['a.afp', 'b.afp', 'a_edited.afp']);
  assert.deepEqual(await column(ws, file.id, name), edited);
  assert.deepEqual(await column(ws, a, name), before);
  assert.equal(ws.getEditState(a).active, false);
  // The copy can be edited at once; its copy gets a number, as does a second one of the original.
  assert.equal(ws.startEdit(file.id).copyName, 'a_edited(1).afp');
  assert.equal(ws.startEdit(a).copyName, 'a_edited(1).afp');
  assert.equal(ws.startEdit(b).copyName, 'b_edited.afp');
});

test('a copy that cannot be read is not added, and the changes stay', async () => {
  const { ws, ids: [a] } = await open('a.afp');
  ws.startEdit(a);
  await change(ws, a, 'NEW');
  await assert.rejects(ws.openCopy(a, new Blob(['no AFP']), 'a_edited.afp'), { code: 'copyUnreadable' });
  assert.equal(ws.getEditState(a).count, 1);
  assert.equal(ws.listDocuments().length, 1);
  assert.equal(ws.listFiles?.().length ?? 1, 1);
});

test('the copy uses the form definition chosen for the original', async () => {
  const units = bytes(0x00, 0x00, uint(14400, 2), uint(14400, 2));
  const formdef = (name, width) => resourceGroup(resource(name, 0xfe, group('D3A8CD', name,
    group('D3A8C4', 'DEG00001', field('D3A688', bytes(units, uint(width, 3), uint(16838, 3), 0x00))),
    group('D3A8CC', 'MAP00001', field('D3A288', bytes(uint(1, 2), uint(1, 2), 0x00, 0x01)), field('D3A788', bytes(0x01, 0x00, 0xf4, 0x01))))));
  const ws = createWorkspace();
  const doc = documentOf('DOC00001', group(ID.BPG, 'PAGE0001', environmentGroup(11906, 16838)));
  const [d] = await ws.addFiles([createBufferSource(doc, 'd.afp'), createBufferSource(formdef('F1FIRST1', 12000), 'f1.afp'), createBufferSource(formdef('F1SECOND', 13000), 'f2.afp')], 'file');
  const { candidates, choiceNeeded } = ws.listFormDefinitions(d.id);
  assert.equal(choiceNeeded, true);
  await ws.chooseFormDefinition(d.id, candidates[1].id);
  ws.startEdit(d.id);
  const { blob, name } = await ws.buildCopy(d.id);
  const copy = await ws.openCopy(d.id, blob, name);
  assert.equal(ws.listFormDefinitions(copy.id).chosenId, candidates[1].id);
  assert.equal((await ws.getSheet(copy.id, 1)).mediumSize.width, 13000);
});
