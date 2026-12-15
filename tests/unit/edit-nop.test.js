/**
 * NOP editing (feature 002-afp-editor, US3, FR-020–FR-023, task T025): NOP text written in the
 * encoding the NOP is shown in (detected, written before, or chosen for NOPs), data up to 32,759
 * bytes, characters the code page lacks refused; new NOPs after a NOP, at a page start (after
 * Begin Page) or a document start (after Begin Document); the edited list with marks; the copy
 * draws every page as before (SC-003).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, documentOf, page, nop, field, ID, listFields, ebcdic } from '../helpers/afp-builder.js';
import { encodeText } from '../../src/lib/codepages/encode.js';

const NOP_ID = 'D3EEEE';
const ascii = (s) => new Uint8Array(Buffer.from(s, 'latin1'));

/** A document with NOPs at document level, on page 1 and on page 2, and page content. */
function sample() {
  return documentOf('NOPDOC01',
    nop('DOCUMENT NOTE'),
    nop(ascii('Created by test, ASCII')),
    page('PAGE0001', nop('PAGE ONE NOTE')),
    page('PAGE0002', nop('PAGE TWO NOTE'), nop('SECOND ON TWO')));
}

/**
 * Opens bytes in a new workspace with edit mode on.
 * @param {Uint8Array} data AFP bytes.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'nops.afp')], 'file');
  return { ws, id: f.id };
}

/**
 * Saves the copy and opens it.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<{bytes: Uint8Array, ws: object, id: string}>} The copy, opened.
 */
async function reopen(ws, id) {
  const { blob } = await ws.buildCopy(id);
  const out = new Uint8Array(await blob.arrayBuffer());
  return { bytes: out, ...(await open(out)) };
}

/** NOP texts of a file. */
const texts = async (ws, id) => (await ws.getNops(id)).map((n) => n.text);

/** The identifiers of the structured fields of bytes, in order. */
const ids = (data) => listFields(data).map((f) => f.id);

/** The data of the NOPs in bytes. */
const nopData = (data) => listFields(data).filter((f) => f.id === NOP_ID).map((f) => data.subarray(f.offset + 9, f.offset + f.length));

test('set text: each NOP in the encoding it is shown in; the copy has the new bytes', async () => {
  const { ws, id } = await open(sample());
  ws.startEdit(id);
  const nops = await ws.getNops(id);
  assert.deepEqual(nops.map((n) => n.codePage), ['ebcdic-273', 'windows-1252', 'ebcdic-273', 'ebcdic-273', 'ebcdic-273']);
  const r = await ws.setNopText(id, [nops[0].id, nops[1].id], 'Geprüft Ä');
  assert.equal(r.touched, 2);
  assert.equal(r.count, 1);
  const copy = await reopen(ws, id);
  const data = nopData(copy.bytes);
  assert.deepEqual([...data[0]], [...await encodeText('ebcdic-273', 'Geprüft Ä')]);
  assert.deepEqual([...data[1]], [...ascii('Geprüft Ä')]);
  assert.deepEqual(await texts(copy.ws, copy.id), ['Geprüft Ä', 'Geprüft Ä', 'PAGE ONE NOTE', 'PAGE TWO NOTE', 'SECOND ON TWO']);
});

test('set text: a code page chosen for NOPs is the one written; an edited NOP keeps the code page it was written in', async () => {
  const { ws, id } = await open(sample());
  ws.startEdit(id);
  ws.setCodePageOverride('nop', 'ebcdic-500');
  const [first] = await ws.getNops(id);
  await ws.setNopText(id, [first.id], 'A[B]');
  ws.setCodePageOverride('nop', null);
  const shown = (await ws.getNops(id))[0];
  assert.equal(shown.codePage, 'ebcdic-500');
  assert.equal(shown.text, 'A[B]');
  const copy = await reopen(ws, id);
  assert.deepEqual([...nopData(copy.bytes)[0]], [...await encodeText('ebcdic-500', 'A[B]')]);
});

test('limits: up to 32,759 bytes of data; longer text and characters the code page lacks are refused', async () => {
  const { ws, id } = await open(sample());
  ws.startEdit(id);
  const [first] = await ws.getNops(id);
  await ws.setNopText(id, [first.id], 'X'.repeat(32759));
  await assert.rejects(ws.setNopText(id, [first.id], 'X'.repeat(32760)), (e) => e.code === 'tooLong' && e.max === 32759);
  await assert.rejects(ws.setNopText(id, [first.id], 'Preis 5 €'), (e) => e.code === 'notEncodable' && e.char === '€');
  await assert.rejects(ws.addNop(id, { pageStart: 1 }, 'X'.repeat(32760), 'ebcdic-273'), (e) => e.code === 'tooLong');
  // An empty text is a NOP without data.
  await ws.setNopText(id, [first.id], '');
  const copy = await reopen(ws, id);
  assert.equal(nopData(copy.bytes)[0].length, 0);
});

test('delete: several NOPs across pages; marks until saved; undo brings them back', async () => {
  const { ws, id } = await open(sample());
  ws.startEdit(id);
  const nops = await ws.getNops(id);
  const r = await ws.deleteNops(id, [nops[0].id, nops[2].id, nops[4].id, nops[4].id]);
  assert.equal(r.touched, 3);
  const marked = await ws.getNops(id);
  assert.deepEqual(marked.map((n) => n.state ?? ''), ['deleted', '', 'deleted', '', 'deleted']);
  assert.equal(marked[0].before, 'DOCUMENT NOTE');
  await assert.rejects(ws.setNopText(id, [nops[0].id], 'again'), (e) => e.reason === 'unknownNop');
  const copy = await reopen(ws, id);
  assert.deepEqual(await texts(copy.ws, copy.id), ['Created by test, ASCII', 'PAGE TWO NOTE']);
  await ws.undo(id);
  assert.ok((await ws.getNops(id)).every((n) => !n.state));
});

test('add: after a NOP, at a page start (after Begin Page), at a document start (after Begin Document)', async () => {
  const { ws, id } = await open(sample());
  ws.startEdit(id);
  const nops = await ws.getNops(id);
  await ws.addNop(id, { pageStart: 2 }, 'START OF PAGE 2', 'ebcdic-273');
  await ws.addNop(id, { documentStart: null }, 'START OF DOCUMENT', 'ebcdic-273');
  await ws.addNop(id, { after: nops[2].id }, 'AFTER PAGE ONE NOTE', 'windows-1252');
  // A second NOP at the start of page 2 goes before the first one.
  const second = await ws.addNop(id, { pageStart: 2 }, 'EARLIER', 'ebcdic-273');
  // After an added NOP: directly after it.
  await ws.addNop(id, { after: second.id }, 'AFTER EARLIER', 'ebcdic-273');
  const list = await ws.getNops(id);
  assert.deepEqual(list.map((n) => [n.text, n.state ?? '']), [
    ['START OF DOCUMENT', 'added'],
    ['DOCUMENT NOTE', ''],
    ['Created by test, ASCII', ''],
    ['PAGE ONE NOTE', ''],
    ['AFTER PAGE ONE NOTE', 'added'],
    ['EARLIER', 'added'],
    ['AFTER EARLIER', 'added'],
    ['START OF PAGE 2', 'added'],
    ['PAGE TWO NOTE', ''],
    ['SECOND ON TWO', ''],
  ]);
  assert.deepEqual(list.map((n) => n.pageNumber), [null, null, null, 1, 1, 2, 2, 2, 2, 2]);
  assert.equal(list[4].codePage, 'windows-1252');
  const copy = await reopen(ws, id);
  const order = listFields(copy.bytes).map((f) => f.id);
  assert.equal(order[0], 'D3A8A8');
  assert.equal(order[1], NOP_ID); // directly after Begin Document
  const page2 = order.indexOf('D3A8AF', order.indexOf('D3A8AF') + 1);
  assert.deepEqual(order.slice(page2 + 1, page2 + 4), [NOP_ID, NOP_ID, NOP_ID]); // directly after Begin Page
  assert.deepEqual(await texts(copy.ws, copy.id), list.map((n) => n.text));
  // An added NOP can be changed and deleted again.
  await ws.setNopText(id, [second.id], 'CHANGED');
  assert.ok((await texts(ws, id)).includes('CHANGED'));
  await ws.deleteNops(id, [second.id]);
  assert.ok(!(await texts(ws, id)).includes('CHANGED'));
  await assert.rejects(ws.deleteNops(id, [second.id]), (e) => e.reason === 'unknownNop');
});

test('refused: unknown NOPs and pages, segmented NOPs, a file without document', async () => {
  const segmented = documentOf('SEGDOC01',
    field(ID.NOP, ebcdic('FIRST PART'), { segmented: true }), field(ID.NOP, ebcdic('SECOND PART')),
    page('PAGE0001'));
  const { ws, id } = await open(segmented);
  ws.startEdit(id);
  const nops = await ws.getNops(id);
  await assert.rejects(ws.setNopText(id, [nops[0].id], 'x'), (e) => e.reason === 'segmentedNop');
  await assert.rejects(ws.deleteNops(id, [nops[1].id]), (e) => e.reason === 'segmentedNop');
  await assert.rejects(ws.addNop(id, { after: nops[0].id }, 'x'), (e) => e.reason === 'segmentedNop');
  await assert.rejects(ws.setNopText(id, [0], 'x'), (e) => e.reason === 'unknownNop'); // Begin Document
  await assert.rejects(ws.setNopText(id, ['i99'], 'x'), (e) => e.reason === 'unknownNop');
  await assert.rejects(ws.addNop(id, { pageStart: 5 }, 'x'), (e) => e.reason === 'unknownPage');
  await assert.rejects(ws.addNop(id, {}, 'x'), (e) => e.reason === 'unknownNop');
  assert.equal(ws.getEditState(id).count, 0);
  const plain = await open(bytes(nop('ONLY A NOP')));
  plain.ws.startEdit(plain.id);
  await assert.rejects(plain.ws.addNop(plain.id, { documentStart: null }, 'x'), (e) => e.reason === 'noDocument');
});

test('the copy draws every page as before (SC-003)', async () => {
  const { ws, id } = await open(sample());
  ws.startEdit(id);
  const nops = await ws.getNops(id);
  await ws.setNopText(id, [nops[1].id], 'changed');
  await ws.deleteNops(id, [nops[3].id]);
  await ws.addNop(id, { pageStart: 1 }, 'new', 'ebcdic-273');
  await ws.addNop(id, { documentStart: 2 }, 'new', 'ebcdic-273');
  const copy = await reopen(ws, id);
  // Field rows and byte positions move; what is drawn does not.
  const drawn = (model) => JSON.stringify(model, (k, v) => (/^(row|rows|fieldRow|offset|offsets|index|sourceRow|sourceField|textField|id|fileId|documentId|ref|imageRef|objectRef)$/i.test(k) ? undefined : v));
  for (const n of [1, 2]) {
    assert.equal(drawn(await copy.ws.getRenderModel(copy.id, n)), drawn(await ws.getRenderModel(id, n)), `page ${n}`);
  }
  assert.equal(ids(copy.bytes).filter((f) => f !== NOP_ID).join(), ids(sample()).filter((f) => f !== NOP_ID).join());
});

test('a file with page text: the copy draws and reads every page as before (SC-003)', async () => {
  const { buildBytes } = await import('../fixtures/synthetic/us4-search.fixture.js');
  const original = buildBytes();
  const { ws, id } = await open(original);
  ws.startEdit(id);
  const nops = await ws.getNops(id);
  assert.ok(nops.length > 0);
  await ws.deleteNops(id, nops.map((n) => n.id));
  for (const n of [1, 2]) await ws.addNop(id, { pageStart: n }, `checked page ${n}`, 'windows-1252');
  await ws.addNop(id, { documentStart: 1 }, 'checked', 'ebcdic-273');
  const copy = await reopen(ws, id);
  assert.deepEqual(await texts(copy.ws, copy.id), ['checked', 'checked page 1', 'checked page 2']);
  const drawn = (model) => JSON.stringify(model, (k, v) => (/^(row|rows|fieldRow|offset|offsets|index|sourceRow|sourceField|textField|id|fileId|documentId|ref|imageRef|objectRef)$/i.test(k) ? undefined : v));
  for (const n of [1, 2]) {
    const before = await ws.getRenderModel(id, n);
    assert.ok(drawn(before).length > 200, 'the page has content');
    assert.equal(drawn(await copy.ws.getRenderModel(copy.id, n)), drawn(before), `page ${n}`);
    assert.deepEqual(await copy.ws.getPageText(copy.id, n), await ws.getPageText(id, n));
  }
});

test('editing keeps the value: text with control characters ($ISIS_TAG separators) reads and writes back unchanged', async () => {
  const isis = ascii('$ISIS_TAG\u0000TAG=P\u0000Lang=de\u0000Grüße\u0000\u0000');
  const { ws, id } = await open(documentOf('ISISDOC1', nop(isis), nop(bytes(0x41, 0x81, 0x42)), page('PAGE0001')));
  ws.startEdit(id);
  const [tag, odd] = await ws.getNops(id);
  assert.equal(tag.text.includes('·'), true);
  const edit = await ws.getNopText(id, tag.id);
  assert.equal(edit.exact, true);
  assert.equal(edit.text, '$ISIS_TAG\u0000TAG=P\u0000Lang=de\u0000Grüße\u0000\u0000');
  await ws.setNopText(id, [tag.id], edit.text.replace('Lang=de', 'Lang=en'));
  const copy = await reopen(ws, id);
  assert.deepEqual([...nopData(copy.bytes)[0]], [...ascii('$ISIS_TAG\u0000TAG=P\u0000Lang=en\u0000Grüße\u0000\u0000')]);
  assert.equal((await copy.ws.getNops(copy.id))[0].isisTag, true);
  // A byte the code page cannot read (a lone X'81' in UTF-8): writing the text back would change
  // the NOP.
  ws.setCodePageOverride('nop', 'utf-8');
  assert.equal((await ws.getNopText(id, odd.id)).exact, false);
});

test('control characters in the edit field: escapes and back (control-escapes.js)', async () => {
  const { escapeControls, unescapeControls, printableLabel } = await import('../../src/viewer/control-escapes.js');
  const text = '$ISIS_TAG\u0000A=1\u0000C:\\dir\u0001\u0085Grüße\u0000\u0000';
  const shown = escapeControls(text);
  assert.equal(shown, '$ISIS_TAG\\0A=1\\0C:\\\\dir\\x01\\x85Grüße\\0\\0');
  assert.equal(unescapeControls(shown), text);
  // A backslash that starts no escape stays; "\\0" is a backslash and a zero.
  assert.equal(unescapeControls('a\\b \\\\0 \\xZZ'), 'a\\b \\0 \\xZZ');
  assert.equal(printableLabel('a\u0000b'), 'a·b');
});
