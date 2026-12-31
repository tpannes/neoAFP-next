/**
 * Segmented presentation text (T417, external review B1): a PTX split over several fields
 * (segmentation flag X'20', split at any byte) gives the same page as the unsplit field; the
 * runs still know their physical fields, and AFP Tagging byte ranges in a later segment mark the
 * right characters. The same holds for text that goes on in the next field without the flag.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBytes } from '../fixtures/synthetic/us1-text.fixture.js';
import { bytes, field, uint, ebcdic, group, page as pageOf, documentOf, environmentGroup, ID } from '../helpers/afp-builder.js';
import { mapCodedFont } from '../helpers/fixture-text.js';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { textGoesOn } from '../../src/lib/ptoca/ptoca.js';

/**
 * Splits the first PTX of us1-text at a byte of its data.
 * @param {number} at Split position in the field's data.
 * @returns {Uint8Array} The changed document.
 */
function split(at) {
  const original = Buffer.from(buildBytes());
  const start = original.indexOf(Buffer.from([0xd3, 0xee, 0x9b])) - 3;
  const end = start + 1 + original.readUInt16BE(start + 1);
  const ptx = original.subarray(start + 9, end);
  return bytes(original.subarray(0, start), field(ID.PTX, ptx.subarray(0, at), { segmented: true }), field(ID.PTX, ptx.subarray(at)), original.subarray(end));
}

/**
 * Renders page 1.
 * @param {Uint8Array} data Document.
 * @returns {Promise<{ws: object, id: string, items: object[]}>} Workspace, file id and items.
 */
async function page(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'probe.afp')], 'file');
  return { ws, id: f.id, items: (await ws.getRenderModel(f.id, 1)).items };
}

const drawn = (items) => items.map(({ textField, textSegments, sourceField, ...rest }) => rest);

test('a PTX split after the prefix byte or inside a control draws the same page', async () => {
  const { items: plain } = await page(Buffer.from(buildBytes()));
  for (const at of [1, 3, 9]) {
    const { items } = await page(split(at));
    assert.deepEqual(drawn(items), drawn(plain), `split at ${at}`);
    assert.equal(items[0].textSegments.length, 2);
  }
});

test('marking a later segment finds its characters', async () => {
  const { ws, id, items } = await page(split(1));
  const [[row2, start2]] = items[0].textSegments.slice(1);
  const run = items.findIndex((i) => i.type === 'glyphRun');
  const first = items[run].at[0];
  const mark = await ws.getTaggingHighlight(id, [{ pageNumber: 1, row: row2, start: first - start2, end: first - start2 + 3 }]);
  assert.deepEqual(mark.runs, [[run, 0, 3]]);
  assert.ok(ws.getFileRecord(id).index.flags[items[0].textSegments[0][0]] & 0x20);
});

test('text data split over several PTX fields at any byte is read as one (PTOCA "Presentation Text Data (PTX)")', async () => {
  const chained = (type, ...params) => { const p = bytes(...params); return bytes(p.length + 2, type | 1, p); };
  // Two chains, free-standing code points between and after them, a rule and a color.
  const data = bytes(0x2b, 0xd3, chained(0xc6, uint(700, 2)), chained(0xd2, uint(900, 2)), chained(0xda, ebcdic('ABC')), bytes(4, 0x74, uint(2, 2)),
    ebcdic('CAB'), 0x2b, 0xd3, chained(0xc8, uint(150, 2)), chained(0xe4, uint(500, 2), uint(20, 2), 0), bytes(5, 0xda, ebcdic('BCA')), ebcdic('AB'));
  const itemsOf = async (parts) => {
    const afp = documentOf('DOC', pageOf('PAGE0001', environmentGroup(11906, 16838, mapCodedFont()), group(ID.BPT, 'TXT1', ...parts.map((p) => field(ID.PTX, p)))));
    const ws = createWorkspace();
    const [f] = await ws.addFiles([createBufferSource(afp, 'split.afp')], 'file');
    return { ws, id: f.id, items: (await ws.getRenderModel(f.id, 1)).items };
  };
  const plain = ({ at, controlAt, textField, textSegments, sourceField, fileId, font, ...rest }) => ({ ...rest, family: font?.name });
  const whole = await itemsOf([data]);
  assert.deepEqual(whole.items.map((i) => i.text ?? i.type), ['ABC', 'CAB', 'BCA', 'AB', 'rule']);
  assert.ok(whole.items.every((i) => !i.textSegments));
  for (let cut = 1; cut < data.length; cut++) {
    const { items } = await itemsOf([data.subarray(0, cut), data.subarray(cut)]);
    assert.deepEqual(items.map(plain), whole.items.map(plain), `split after byte ${cut}`);
  }
  // One field per byte.
  const single = await itemsOf([...data].map((b) => Uint8Array.of(b)));
  assert.deepEqual(single.items.map(plain), whole.items.map(plain));
  // The characters know their field, and text over several fields is not edited.
  const { ws, id, items } = await itemsOf([data.subarray(0, 14), data.subarray(14)]);
  assert.deepEqual([items[0].textSegments.length, items[0].at], [2, whole.items[0].at]);
  ws.startEdit(id);
  await assert.rejects(ws.getTextPiece(id, items[0], 0), (e) => e.reason === 'segmentedText');
});

test('a PTX that begins with an escape sequence starts anew, also after a damaged one', () => {
  const next = bytes(0x2b, 0xd3, 4, 0xc6, 0, 1);
  for (const d of [bytes(0x2b, 0xd3, 4, 0xc7, 0, 1), bytes(0x2b, 0xd3, 90, 0xda, 0xc1), ebcdic('ABC')]) {
    assert.equal(textGoesOn(d, next), false);
    assert.equal(textGoesOn(d, ebcdic('AB')), true);
  }
  assert.equal(textGoesOn(next, ebcdic('AB')), false, 'the field before ended with its chain');
  assert.equal(textGoesOn(new Uint8Array(0), ebcdic('AB')), false);
  // Unicode Complex Text: its code points may lie in the next field.
  const uct = bytes(0x2b, 0xd3, 6, 0x6a, 0, 0, uint(4, 2), 0, 0x41);
  assert.deepEqual([textGoesOn(uct, bytes(0, 0x42)), textGoesOn(bytes(uct, 0, 0x42), bytes(0, 0x42))], [true, false]);
});
