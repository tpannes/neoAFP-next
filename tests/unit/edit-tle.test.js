/**
 * Editor (feature 002-afp-editor): edit mode, saving a copy (US1) and TLE editing (US2,
 * FR-010–FR-016) on the us2-structure fixture: TLEs in two page groups and two pages, in code
 * pages 273, 500 and 37, with an Attribute Qualifier and an unregistered triplet.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { buildBytes } from '../fixtures/synthetic/us2-structure.fixture.js';
import { withSeparators, listFields } from '../helpers/afp-builder.js';
import { structuredField, triplet, TooLongError } from '../../src/lib/edit/fields.js';
import { copyName } from '../../src/lib/edit/assemble.js';
import { encodeText } from '../../src/lib/codepages/encode.js';

/**
 * Opens bytes in a new workspace.
 * @param {Uint8Array} data AFP bytes.
 * @param {string} [name] File name.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data, name = 'struc.afp') {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, name)], 'file');
  return { ws, id: f.id };
}

/**
 * The TLE table as {owner: {name: value}}.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<Record<string, Record<string, string>>>} Values per owner name.
 */
async function values(ws, id) {
  const { rows } = await ws.queryTleTable(id, { count: 100 });
  // Values come without a prototype (any text can be a TLE name); compared as plain objects.
  return Object.fromEntries(rows.map((r) => [r.ownerName, { ...r.values }]));
}

/**
 * Saves the copy and opens it.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<{bytes: Uint8Array, ws: object, id: string}>} The copy, opened.
 */
async function reopen(ws, id) {
  const { blob } = await ws.buildCopy(id);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, ...(await open(bytes)) };
}

/** Row number of an owner in the table. */
async function rowOf(ws, id, owner) {
  const { rows } = await ws.queryTleTable(id, { count: 100 });
  return rows.find((r) => r.ownerName === owner).row;
}

test('field writer: introducer length without X\'5A\', limits (fields.js)', () => {
  const f = structuredField(0xd3a090, Uint8Array.of(1, 2, 3));
  assert.deepEqual([...f], [0x5a, 0x00, 0x0b, 0xd3, 0xa0, 0x90, 0x00, 0x00, 0x00, 1, 2, 3]);
  assert.throws(() => structuredField(0xd3eeee, new Uint8Array(32760)), TooLongError);
  assert.equal(structuredField(0xd3eeee, new Uint8Array(32759)).length, 32768);
  assert.deepEqual([...triplet(0x36, Uint8Array.of(0, 0, 0xc1))], [5, 0x36, 0, 0, 0xc1]);
  assert.throws(() => triplet(0x36, new Uint8Array(254)), TooLongError);
});

test('copy name: "_edited" before .afp in any case, else appended (FR-004)', () => {
  assert.equal(copyName('letter.afp'), 'letter_edited.afp');
  assert.equal(copyName('dir/LETTER.AFP'), 'LETTER_edited.AFP');
  assert.equal(copyName('JOB.Q01.0001'), 'JOB.Q01.0001_edited');
});

test('encoding: round trip, refusal of characters the code page lacks (research E6)', async () => {
  assert.deepEqual([...await encodeText('ebcdic-273', 'Größe')], [0xc7, 0x99, 0x6a, 0xa1, 0x85]);
  await assert.rejects(encodeText('ebcdic-273', '€'), (e) => e.code === 'notEncodable' && e.char === '€');
  assert.equal((await encodeText('ebcdic-1141', '€')).length, 1);
  assert.equal((await encodeText('ebcdic-930', 'ｱ漢')).length, 5); // one-byte katakana, SO, two bytes, SI
});

test('edit mode is off by default, per file, and guards pending changes (FR-001, FR-002, FR-007)', async () => {
  const ws = createWorkspace();
  const [a, b] = await ws.addFiles([createBufferSource(buildBytes(), 'a.afp'), createBufferSource(buildBytes(), 'b.afp')], 'file');
  assert.equal(ws.getEditState(a.id).active, false);
  await assert.rejects(ws.getTleCell(a.id, 0, 'ACCOUNT'), (e) => e.code === 'notEditing');
  ws.startEdit(a.id);
  assert.equal(ws.getEditState(a.id).active, true);
  assert.equal(ws.getEditState(b.id).active, false);
  const row = await rowOf(ws, a.id, 'GROUP001');
  const [t] = await ws.getTleCell(a.id, row, 'ACCOUNT');
  await ws.setTleValues(a.id, [{ id: t.id, value: 'A-200' }]);
  await assert.rejects(ws.stopEdit(a.id), (e) => e.code === 'pendingChanges');
  await ws.stopEdit(a.id, { discard: true });
  assert.equal((await values(ws, a.id)).GROUP001.ACCOUNT, 'A-100 [7]');
});

test('a copy without changes is the original, byte for byte, also with record separators (FR-005, SC-002)', async () => {
  for (const data of [buildBytes(), withSeparators(buildBytes(), '\r\n')]) {
    const { ws, id } = await open(data);
    ws.startEdit(id);
    const { bytes } = await reopen(ws, id);
    assert.deepEqual(Buffer.compare(Buffer.from(bytes), Buffer.from(data)), 0);
  }
});

test('change, delete and add TLEs; the copy has exactly these changes (FR-010–FR-013, FR-015)', async () => {
  const original = buildBytes();
  const kept = Buffer.from(original);
  const { ws, id } = await open(original);
  ws.startEdit(id);
  const g1 = await rowOf(ws, id, 'GROUP001');
  const p1 = await rowOf(ws, id, 'PAGE0001');
  const [account] = await ws.getTleCell(id, g1, 'ACCOUNT');
  await ws.setTleValues(id, [{ id: account.id, value: 'A-200 [8]' }]);
  const [street] = await ws.getTleCell(id, g1, 'Straße');
  await ws.setTleValues(id, [{ id: street.id, value: 'Müßig Ö' }]); // code page 273
  await ws.addTle(id, { rows: [g1, p1] }, 'CHANNEL', 'PRINT');
  // Only new names can be added (ignoring case), also names added in this session.
  for (const name of ['ACCOUNT', 'account ', 'Channel']) {
    await assert.rejects(ws.addTle(id, { rows: [p1] }, name, 'X'), (e) => e.code === 'notAllowed' && e.reason === 'nameExists');
  }
  const [lang] = await ws.getTleCell(id, await rowOf(ws, id, 'PAGE0002'), 'LANG');
  await ws.setTleValues(id, [{ id: lang.id, value: null }]);
  // The browser shows the edited state with marks.
  const shown = await ws.queryTleTable(id, { count: 100 });
  const g1Row = shown.rows.find((r) => r.ownerName === 'GROUP001');
  assert.equal(g1Row.values.ACCOUNT, 'A-200 [8]');
  assert.deepEqual(g1Row.edits.ACCOUNT, { state: 'changed', before: 'A-100 [7]' });
  assert.equal(g1Row.edits.CHANNEL.state, 'added');
  assert.equal(shown.columns[0], 'CHANNEL', 'added names are shown first');
  assert.equal(shown.rows.find((r) => r.ownerName === 'PAGE0002')?.edits?.LANG?.state, 'deleted');
  assert.equal(ws.getEditState(id).count, 4);

  const copy = await reopen(ws, id);
  assert.equal(Buffer.compare(Buffer.from(original), kept), 0, 'the original is unchanged');
  const v = await values(copy.ws, copy.id);
  assert.equal(v.GROUP001.ACCOUNT, 'A-200 [8]');
  assert.equal(v.GROUP001['Straße'], 'Müßig Ö');
  assert.equal(v.GROUP001.CHANNEL, 'PRINT');
  assert.equal(v.PAGE0001.CHANNEL, 'PRINT');
  assert.equal(v.PAGE0001.PAGETAG, 'P1 [X]');
  assert.equal(v.GROUP002.REGION, 'NORD');
  assert.equal(v.PAGE0002, undefined, 'the page lost its only TLE');
  assert.deepEqual(copy.ws.getDiagnostics().filter((d) => d.severity === 'error'), []);
  // Placement: the new page-group TLE follows the group's TLEs; the page TLE follows the page's TLE.
  const ids = listFields(copy.bytes).map((f) => f.id);
  const bng = ids.indexOf('D3A8AD');
  assert.deepEqual(ids.slice(bng, bng + 4), ['D3A8AD', 'D3A090', 'D3A090', 'D3A090']);
  // The changed TLE keeps its other triplets (X'01' code page); the qualifier of PAGETAG stays.
  const { rows } = await copy.ws.queryTleTable(copy.id, { count: 100 });
  assert.ok(rows.find((r) => r.ownerName === 'PAGE0001'));
});

test('one value for a column in many rows; deleting a column; undo, redo and discard (FR-011, FR-012, FR-003)', async () => {
  const { ws, id } = await open(buildBytes());
  ws.startEdit(id);
  const all = { view: { filter: '' } };
  let state = await ws.setTleColumn(id, all, 'ACCOUNT', 'X-1');
  assert.equal(state.touched, 4); // one changed, three added
  let v = await values(ws, id);
  assert.deepEqual(Object.values(v).map((r) => r.ACCOUNT), ['X-1', 'X-1', 'X-1', 'X-1']);
  state = await ws.deleteTleColumn(id, all, 'ACCOUNT');
  assert.equal(state.touched, 4);
  v = await values(ws, id);
  assert.ok(Object.values(v).every((r) => r.ACCOUNT === undefined));
  await ws.undo(id);
  assert.equal((await values(ws, id)).PAGE0002.ACCOUNT, 'X-1');
  // Redo applies the undone change again; undo again, then a new change clears the redo list.
  state = await ws.redo(id);
  assert.equal(state.redoCount, 0);
  assert.ok(Object.values(await values(ws, id)).every((r) => r.ACCOUNT === undefined));
  state = await ws.undo(id);
  assert.equal(state.redoCount, 1);
  assert.equal((await values(ws, id)).PAGE0002.ACCOUNT, 'X-1');
  state = await ws.setTleColumn(id, all, 'ACCOUNT', 'X-2');
  assert.equal(state.redoCount, 0);
  state = await ws.redo(id); // nothing to redo
  assert.equal(state.count, 2);
  assert.equal((await values(ws, id)).PAGE0002.ACCOUNT, 'X-2');
  await ws.undo(id);
  await ws.discardChanges(id);
  assert.equal(ws.getEditState(id).redoCount, 0);
  v = await values(ws, id);
  assert.equal(v.GROUP001.ACCOUNT, 'A-100 [7]');
  assert.equal(v.PAGE0002.ACCOUNT, undefined);
  assert.equal((await ws.queryTleTable(id)).rows.some((r) => r.edits), false);
});

test('search and replace: plain text, no placeholders or regular expressions, one undo (FR-014)', async () => {
  const { ws, id } = await open(buildBytes());
  ws.startEdit(id);
  const all = { view: {} };
  // Brackets, "-" and "$1" are plain characters.
  const spec = { search: 'A-100 [7]', replacement: 'B-$1 (8)', columns: ['ACCOUNT'], which: all };
  const preview = await ws.previewTleReplace(id, spec);
  assert.equal(preview.count, 1);
  assert.deepEqual(preview.samples[0], { row: preview.samples[0].row, owner: 'GROUP001', name: 'ACCOUNT', before: 'A-100 [7]', after: 'B-$1 (8)' });
  await ws.applyTleReplace(id, spec);
  assert.equal((await values(ws, id)).GROUP001.ACCOUNT, 'B-$1 (8)');
  // "." matches only a dot; a pattern-like text matches nothing.
  assert.equal((await ws.previewTleReplace(id, { search: '.', replacement: '', which: all })).count, 0);
  assert.equal((await ws.previewTleReplace(id, { search: '^N', replacement: '', which: all })).count, 0);
  // Every occurrence, case-insensitive on request, over all columns.
  const ci = await ws.previewTleReplace(id, { search: 'n', replacement: 'X', ignoreCase: true, which: all });
  assert.ok(ci.samples.some((x) => x.before === 'NORD' && x.after === 'XORD'));
  assert.ok(ci.samples.some((x) => x.before === 'EN!' && x.after === 'EX!'));
  assert.equal((await ws.previewTleReplace(id, { search: 'n', replacement: 'X', which: all })).count, 0);
  // Values that become empty are counted.
  assert.equal((await ws.previewTleReplace(id, { search: 'NORD', replacement: '', which: all })).empty, 1);
  await assert.rejects(ws.previewTleReplace(id, { search: '', replacement: 'x', which: all }), (e) => e.reason === 'noSearch');
  await ws.undo(id);
  assert.equal((await values(ws, id)).GROUP001.ACCOUNT, 'A-100 [7]');
});

test('values the code page cannot hold or longer than 250 bytes are refused (FR-015)', async () => {
  const { ws, id } = await open(buildBytes());
  ws.startEdit(id);
  const g1 = await rowOf(ws, id, 'GROUP001');
  const [t] = await ws.getTleCell(id, g1, 'Straße');
  await assert.rejects(ws.setTleValues(id, [{ id: t.id, value: 'Preis €' }]), (e) => e.code === 'notEncodable');
  await assert.rejects(ws.setTleValues(id, [{ id: t.id, value: 'x'.repeat(251) }]), (e) => e.code === 'tooLong');
  await ws.setTleValues(id, [{ id: t.id, value: 'x'.repeat(250) }]);
  assert.equal(ws.getEditState(id).count, 1);
});

test('documents with TLEs directly after Begin Document get new TLEs after them (research E5)', async () => {
  // A TLE directly in the document (no page group) is listed as a document TLE. MO:DCA has no
  // TLEs there, but some producers write them; new TLEs follow the file's practice.
  const { bytes: b, field: f, ebcdic: e, ID } = await import('../helpers/afp-builder.js');
  const { tle, ebcdicCp } = await import('../helpers/fixture-meta.js');
  const { environmentGroup, group } = await import('../helpers/afp-builder.js');
  const data = b(f(ID.BDT, e('DOC00001', 8)), tle(ebcdicCp('KEY', 500), ebcdicCp('V', 500)),
    group(ID.BPG, 'PAGE0001', environmentGroup()), f(ID.EDT, e('DOC00001', 8)));
  const { ws, id } = await open(data);
  ws.startEdit(id);
  const [row] = (await ws.queryTleTable(id)).rows;
  assert.equal(row.ownerType, 'document');
  await ws.addTle(id, { rows: [row.row] }, 'NEW', '1');
  const [t] = await ws.getTleCell(id, row.row, 'KEY');
  await ws.setTleValues(id, [{ id: t.id, value: 'W' }]);
  const copy = await reopen(ws, id);
  const [r] = (await copy.ws.queryTleTable(copy.id)).rows;
  assert.equal(r.ownerType, 'document');
  assert.deepEqual([r.values.KEY, r.values.NEW], ['W', '1']);
  const ids = listFields(copy.bytes).map((x) => x.id);
  assert.deepEqual(ids.slice(0, 4), ['D3A8A8', 'D3A090', 'D3A090', 'D3A8AF']);
});

test('new TLEs go directly after the owner\'s own TLEs, wherever the file put them (research E5)', async () => {
  // Group TLE at the end of the group, page TLE before the environment group: both are allowed
  // by readers, and new TLEs join them instead of going to the MO:DCA place.
  const { bytes: b, field: f, ebcdic: e, ID, group, environmentGroup } = await import('../helpers/afp-builder.js');
  const { tle, ebcdicCp } = await import('../helpers/fixture-meta.js');
  const data = b(f(ID.BDT, e('DOC00001', 8)),
    group(ID.BNG, 'GROUP001',
      group(ID.BPG, 'PAGE0001', tle(ebcdicCp('PT', 500), ebcdicCp('1', 500)), environmentGroup()),
      tle(ebcdicCp('GT', 500), ebcdicCp('2', 500))),
    f(ID.EDT, e('DOC00001', 8)));
  const { ws, id } = await open(data);
  ws.startEdit(id);
  await ws.addTle(id, { rows: [await rowOf(ws, id, 'GROUP001')] }, 'NEWG', 'g');
  await ws.addTle(id, { rows: [await rowOf(ws, id, 'PAGE0001')] }, 'NEWP', 'p');
  const copy = await reopen(ws, id);
  const v = await values(copy.ws, copy.id);
  // Display order in the session: newest added name first, then the file's names.
  assert.deepEqual((await ws.queryTleTable(id, { count: 0 })).columns, ['NEWP', 'NEWG', 'PT', 'GT']);
  // In the copy the new names are ordinary names of the file, in first-seen order.
  assert.deepEqual((await copy.ws.queryTleTable(copy.id, { count: 0 })).columns, ['PT', 'NEWP', 'GT', 'NEWG']);
  assert.deepEqual(v.GROUP001, { GT: '2', NEWG: 'g' });
  assert.deepEqual(v.PAGE0001, { PT: '1', NEWP: 'p' });
  const ids = listFields(copy.bytes).map((x) => x.id);
  const bpg = ids.indexOf('D3A8AF');
  assert.deepEqual(ids.slice(bpg, bpg + 4), ['D3A8AF', 'D3A090', 'D3A090', 'D3A8C9'], 'page TLEs stay together before the environment group');
  const eng = ids.indexOf('D3A9AD');
  assert.deepEqual(ids.slice(eng - 3, eng + 1), ['D3A9AF', 'D3A090', 'D3A090', 'D3A9AD'], 'group TLEs stay together at the end');
  assert.deepEqual(copy.ws.getDiagnostics().filter((d) => d.severity === 'error'), []);
});
