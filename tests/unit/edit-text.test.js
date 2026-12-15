/**
 * Correcting text on the page (feature 002-afp-editor, US6 stage A, FR-045–FR-049, tasks
 * T241/T242): pieces of a Presentation Text Data field (TRN, free-standing code points; RPS not
 * editable), writing a piece with the font's code page (same, shorter and longer text, TRN split
 * at 253 bytes), characters the font lacks refused by name, all other bytes unchanged, the page
 * showing the pending text with a mark, warnings for overlap and the page edge, text of resources
 * not editable, undo.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { textPieces, replacePiece } from '../../src/lib/edit/text-edit.js';
import { listFields } from '../helpers/afp-builder.js';

const fixture = (name) => readFile(new URL(`../fixtures/synthetic/${name}`, import.meta.url)).then((b) => new Uint8Array(b));

/**
 * Opens a fixture with edit mode on.
 * @param {string} name Fixture file.
 * @returns {Promise<{ws: object, id: string, data: Uint8Array}>} Workspace, id and bytes.
 */
async function open(name) {
  const data = await fixture(name);
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, name)], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id, data };
}

/** The glyph runs of a page. */
const runsOf = async (ws, id, p = 1) => (await ws.getRenderModel(id, p)).items.filter((i) => i.type === 'glyphRun');

/**
 * Builds and opens the copy.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<{bytes: Uint8Array, ws: object, id: string}>} Copy.
 */
async function reopen(ws, id) {
  const { blob } = await ws.buildCopy(id);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const copy = createWorkspace();
  const [f] = await copy.addFiles([createBufferSource(bytes, 'copy.afp')], 'file');
  return { bytes, ws: copy, id: f.id };
}

test('pieces: TRNs and free-standing code points; chained sequences; RPS', () => {
  // Code points "AB", then a chain: SIM (unchained … here chained X'C1'), TRN "CD" (X'DB'
  // chained), RPS (X'EF'), TRN "E" (X'DA', ends the chain), then code points "F".
  const d = Uint8Array.of(0xc1, 0xc2, 0x2b, 0xd3, 0x04, 0xc1, 0x00, 0x10, 0x04, 0xdb, 0xc3, 0xc4, 0x05, 0xef, 0x00, 0x03, 0xc5, 0x03, 0xda, 0xc5, 0xc6);
  assert.deepEqual(textPieces(d).map((p) => [p.kind, p.start, p.end]), [
    ['codePoints', 0, 2], ['other', 2, 4], ['other', 4, 8], ['trn', 10, 12], ['repeat', 14, 17], ['trn', 19, 20], ['codePoints', 20, 21],
  ]);
  // A long text is split into chained TRNs; the last keeps the old type, the rest stays.
  const trn = textPieces(d).find((p) => p.start === 19);
  const long = new Uint8Array(300).fill(0xc1);
  const out = replacePiece(d, trn, long);
  const after = textPieces(out);
  const trns = after.filter((p) => p.kind === 'trn');
  assert.deepEqual(trns.map((p) => p.end - p.start), [2, 253, 47]);
  assert.equal(out[trns[1].head + 1], 0xdb, 'first part chained');
  assert.equal(out[trns[2].head + 1], 0xda, 'last part as before');
  assert.deepEqual([...out.subarray(0, 17)], [...d.subarray(0, 17)]);
  assert.deepEqual([...out.subarray(out.length - 1)], [0xc6]);
  // Free-standing code points: replaced in place.
  assert.deepEqual([...replacePiece(d, textPieces(d)[0], Uint8Array.of(0xc3))].slice(0, 3), [0xc3, 0x2b, 0xd3]);
});

test('a piece of text: the characters of one TRN, with its text', async () => {
  const { ws, id } = await open('us1-text.afp');
  const runs = await runsOf(ws, id);
  const bac = runs.find((r) => r.text === 'BAC');
  const piece = await ws.getTextPiece(id, bac, 1);
  assert.equal(piece.text, 'BAC');
  assert.deepEqual(piece.chars, [0, 2]);
  assert.equal(piece.end - piece.start, 3);
});

test('same length: only the text bytes change; the page shows the new text, marked, until undo', async () => {
  const { ws, id, data } = await open('us1-text.afp');
  const bac = (await runsOf(ws, id)).find((r) => r.text === 'BAC');
  const piece = await ws.getTextPiece(id, bac, 0);
  const r = await ws.setText(id, 1, piece, 'CCA', 'fix');
  assert.equal(r.touched, 1);
  const shown = await runsOf(ws, id);
  const changed = shown.filter((x) => x.edited).map((x) => x.text);
  assert.deepEqual(shown.find((x) => x.text === 'CCA').edited, [[0, 3]], 'only the new characters are marked');
  assert.ok(!shown.find((x) => x.text === 'ABC CAB').edited, 'other text of the field is not marked');
  assert.ok(changed.includes('CCA') && !shown.some((x) => x.text === 'BAC'), JSON.stringify(shown.map((x) => x.text)));
  const copy = await reopen(ws, id);
  assert.equal(copy.bytes.length, data.length);
  const diff = [];
  for (let i = 0; i < data.length; i++) if (data[i] !== copy.bytes[i]) diff.push(i);
  assert.equal(diff.length, 3);
  assert.ok((await runsOf(copy.ws, copy.id)).some((x) => x.text === 'CCA'));
  // Unchanged text: nothing happens.
  const again = await ws.getTextPiece(id, (await runsOf(ws, id)).find((x) => x.text === 'CCA' && x.edited), 0);
  assert.equal((await ws.setText(id, 1, again, 'CCA')).touched, 0);
  await ws.undo(id);
  const back = await runsOf(ws, id);
  assert.ok(back.some((x) => x.text === 'BAC') && !back.some((x) => x.edited));
});

test('longer and shorter text: the field length follows; other fields stay as they are', async () => {
  const { ws, id, data } = await open('us1-text.afp');
  const ccc = (await runsOf(ws, id)).find((r) => r.text === 'CCC');
  await ws.setText(id, 1, await ws.getTextPiece(id, ccc, 0), 'CCCABCABC');
  const ab = (await runsOf(ws, id)).find((r) => r.text === 'AB');
  await ws.setText(id, 1, await ws.getTextPiece(id, ab, 0), 'B');
  const copy = await reopen(ws, id);
  assert.equal(copy.bytes.length, data.length + 6 - 1);
  const texts = (await runsOf(copy.ws, copy.id)).map((x) => x.text);
  assert.ok(texts.includes('CCCABCABC') && texts.includes('B'), texts.join('|'));
  // Every other field is the same.
  const a = listFields(data);
  const b = listFields(copy.bytes);
  assert.equal(a.length, b.length);
  const ptx = (await runsOf(ws, id))[0].textField;
  for (let k = 0; k < a.length; k++) {
    if (k === ptx) continue;
    assert.deepEqual([...copy.bytes.subarray(b[k].offset, b[k].offset + b[k].length)], [...data.subarray(a[k].offset, a[k].offset + a[k].length)], `field ${k}`);
  }
  assert.deepEqual((await copy.ws.getDiagnostics({ fileId: copy.id })).filter((d) => d.severity !== 'info').length,
    (await ws.getDiagnostics({ fileId: id })).filter((d) => d.severity !== 'info').length, 'no new messages');
});

test('characters the font lacks are refused by name; an overlap and the page edge are reported', async () => {
  const { ws, id } = await open('us1-text.afp');
  const ab = (await runsOf(ws, id)).find((r) => r.text === 'AB');
  const piece = await ws.getTextPiece(id, ab, 0);
  await assert.rejects(ws.setText(id, 1, piece, 'AXBZ'), (e) => e.code === 'notEncodable' && e.chars.join('') === 'XZ');
  // "AB" is followed on its line by "A" (moved inline): a longer text runs into it.
  const r = await ws.setText(id, 1, piece, 'ABABAB');
  assert.equal(r.overlap, true);
  assert.equal(r.outside, false);
  const right = (await runsOf(ws, id)).filter((x) => x.text === 'ABC').at(-1);
  const wide = await ws.setText(id, 1, await ws.getTextPiece(id, right, 0), 'ABC'.repeat(40));
  assert.equal(wide.outside, true);
});

test('text of resources, glyph runs and unknown fonts is not editable', async () => {
  const { ws, id } = await open('us1-overlay-segment.afp');
  const runs = await runsOf(ws, id);
  const inOverlay = runs.find((r) => r.via?.length);
  await assert.rejects(ws.getTextPiece(id, inOverlay, 0), (e) => e.reason === 'resourceText');
  const own = runs.find((r) => !r.via?.length);
  await assert.rejects(ws.getTextPiece(id, { ...own, glc: true }, 0), (e) => e.reason === 'glyphRun');
  await assert.rejects(ws.getTextPiece(id, { ...own, font: { ref: 'nope' } }, 0), (e) => e.reason === 'missingFont');
  await assert.rejects(ws.getTextPiece(id, { ...own, at: own.at.map(() => -1) }, 0), (e) => e.reason === 'repeatString');
});
