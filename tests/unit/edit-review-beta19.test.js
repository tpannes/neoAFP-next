/**
 * The findings of the test report on 3.0.0-beta.19 (01 … 06), each as the behaviour the copy must
 * have now.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import {
  bytes, field, uint, ebcdic, page, documentOf, pageGroup, group, environmentGroup, listFields, nop, triplet, ID,
} from '../helpers/afp-builder.js';
import { tle, metadataObject } from '../helpers/fixture-meta.js';

const IEL = 'D3B2A7';
const root = new URL('../../', import.meta.url);

/**
 * Opens AFP bytes with edit mode on.
 * @param {Uint8Array} data File.
 * @returns {Promise<object>} Workspace, file id and helpers.
 */
async function open(data) {
  const ws = createWorkspace();
  const [{ id }] = await ws.addFiles([createBufferSource(data, 'a.afp')], 'file');
  ws.startEdit(id);
  return { ws, id, save: async () => Buffer.from(await (await ws.buildCopy(id)).blob.arrayBuffer()) };
}

const ids = (data) => listFields(data).map((f) => f.id);
const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));
const fqn = (type, name) => triplet(0x02, type, 0, ebcdic(name));
const trn = (s) => bytes(0x2b, 0xd3, s.length + 2, 0xda, ebcdic(s));
const table = async (x) => (await x.ws.queryTleTable(x.id, { count: 10 })).rows.map((r) => [r.ownerName, r.firstPage, r.values]);

/**
 * A document of three pages (or page groups of one page) behind an index with an IEL and a TLE each.
 * @param {object} o Options: `type` FQN type, `size` offset bytes, `explicit` own reference on the
 *   TLEs, `outside` number of the IEL marked outside the document (0: none).
 * @returns {{src: Uint8Array, name: (n: number) => string, value: (n: number) => Uint8Array}} File and parts.
 */
function indexed({ type, size = 4, explicit, outside = 0 }) {
  const name = (n) => (type === 0x87 ? 'PAGE000' : 'GROUP00') + n;
  const object = (n) => (type === 0x87 ? page(name(n)) : pageGroup(name(n), page(`PAGE000${n}`)));
  const iel = (n) => field(IEL, bytes(fqn(0xca, `ITEM000${n}`), fqn(type, name(n)),
    triplet(0x2d, uint(n === outside ? 0xffffffff : 17 + (n - 1) * object(1).length, 4), new Uint8Array(size - 4))));
  const value = (n) => tle(ebcdic(`KEY${n}`), ebcdic(`SECRET${n}`), { extra: explicit ? [fqn(type, name(n))] : [] });
  const src = bytes(field(ID.BDI, bytes(ebcdic('INDEX001'), fqn(0x83, 'DOC00001'))), ...[1, 2, 3].flatMap((n) => [iel(n), value(n)]),
    field(ID.EDI, ebcdic('INDEX001')), documentOf('DOC00001', object(1), object(2), object(3)));
  return { src, name, value };
}

test('01 and 02: an index TLE goes exactly when the index entry it belongs to goes', async () => {
  for (const type of [0x87, 0x0d]) for (const size of [4, 8]) for (const explicit of [true, false]) for (const outside of [false, true]) for (const gone of [1, 2, 3]) {
    if (outside && size === 8) continue;
    const what = JSON.stringify({ type, size, explicit, outside, gone });
    const { src, name, value } = indexed({ type, size, explicit, outside: outside ? gone : 0 });
    const x = await open(src);
    await x.ws.removePages(x.id, [gone]);
    const out = await x.save();
    assert.equal(ids(out).filter((i) => i === IEL).length, outside ? 3 : 2, what);
    assert.equal(out.includes(value(gone)), outside, what);
    // Every value that stays is still its own object's.
    for (const [owner, , values] of await table(await open(out))) {
      for (const [key, v] of Object.entries(values)) if (v) assert.equal(owner, name(Number(key.at(-1))), what);
    }
    await x.ws.undo(x.id);
    assert.ok(same(await x.save(), src), what);
    await x.ws.redo(x.id);
    assert.ok(same(await x.save(), out), what);
    await x.ws.restoreRemoved(x.id, [{ page: gone }]);
    assert.ok(same(await x.save(), src), what);
  }
});

test('02: a TLE naming another object than the entry outside the document before it goes with that object', async () => {
  const { src } = indexed({ type: 0x87, explicit: false, outside: 2 });
  const other = tle(ebcdic('OTHER'), ebcdic('THIRD'), { extra: [fqn(0x87, 'PAGE0003')] });
  const at = listFields(src).filter((f) => f.id === IEL)[2].offset;
  const x = await open(bytes(src.subarray(0, at), other, src.subarray(at)));
  await x.ws.removePages(x.id, [3]);
  const out = await x.save();
  assert.ok(!out.includes(other));
  assert.ok(out.includes(Buffer.from(ebcdic('SECRET2'))) && !out.includes(Buffer.from(ebcdic('SECRET3'))));
});

test('03: activating a text object and its PTX field one after the other gives the file back', async () => {
  const src = documentOf('DOC00001', page('PAGE0001', group(ID.BPT, 'TEXT', field(ID.PTX, trn('FIRST')), field(ID.PTX, trn('SECOND')))));
  const { ws, id, save } = await open(src);
  const states = async () => (await ws.getPageContent(id, 1)).elements.map((e) => e.state);
  await ws.deactivateContent(id, 1, [7]);
  const child = await save();
  await ws.deactivateContent(id, 1, [6]);
  // Inside the deactivated object the field cannot come back alone.
  assert.equal((await ws.activateContent(id, 1, [7])).touched, 0);
  await ws.activateContent(id, 1, [6]);
  assert.ok(same(await save(), child));
  assert.deepEqual(await states(), [null, 'deactivated', null]);
  await ws.activateContent(id, 1, [7]);
  assert.ok(same(await save(), src));
  assert.deepEqual(await states(), [null, null, null]);
  // Both at once.
  await ws.deactivateContent(id, 1, [7]);
  await ws.deactivateContent(id, 1, [6]);
  await ws.activateContent(id, 1, [6, 7]);
  assert.ok(same(await save(), src));
});

/**
 * A page with a long PTX (row 29 in the text object at row 28) corrected so that it is split.
 * @returns {Promise<object>} Workspace helpers and `check(n)`: preview and copy show n letters C.
 */
async function splitCorrection() {
  const a = await readFile(new URL('tests/fixtures/synthetic/us1-text.afp', root));
  const i = listFields(a).find((z) => z.id === ID.PTX);
  const long = field(ID.PTX, bytes(a.subarray(i.offset + 9, i.offset + 32), ...Array(3600).fill(trn('ABCAB'))));
  const x = await open(bytes(a.subarray(0, i.offset), long, field(ID.PTX, trn('AAA')), a.subarray(i.offset + i.length)));
  const runs = async (y) => (await y.ws.getRenderModel(y.id, 1)).items.filter((r) => r.type === 'glyphRun');
  const count = async (y) => (await runs(y)).filter((r) => /^C+$/.test(r.text)).reduce((n, r) => n + r.text.length, 0);
  const hit = (await runs(x)).filter((r) => r.textField === 29).at(-1);
  await x.ws.setText(x.id, 1, await x.ws.getTextPiece(x.id, hit, hit.at.length - 1), 'C'.repeat(600));
  const check = async (n, step) => {
    assert.deepEqual((await x.ws.prepareCopy(x.id)).problems, [], step);
    assert.equal(await count(x), n, `${step}: preview`);
    assert.equal(await count(await open(await x.save())), n, `${step}: copy`);
  };
  return { ...x, check };
}

test('03: the parts of a split text correction follow their field through every state', async () => {
  const { ws, id, save, check } = await splitCorrection();
  await check(600, 'corrected');
  const corrected = await save();
  await ws.deactivateContent(id, 1, [29]);
  await check(0, 'field off');
  await ws.deactivateContent(id, 1, [28]);
  await check(0, 'object off');
  await ws.activateContent(id, 1, [28]);
  await check(0, 'object on');
  await ws.activateContent(id, 1, [29]);
  await check(600, 'field on');
  assert.ok(same(await save(), corrected));
  await ws.undo(id);
  await check(0, 'undone');
  await ws.redo(id);
  await check(600, 'redone');
});

test('03: a deleted field stays away while its text object goes off and on, and comes back whole', async () => {
  const { ws, id, save, check } = await splitCorrection();
  const corrected = await save();
  await ws.deleteContent(id, 1, [29]);
  await check(0, 'deleted');
  await ws.deactivateContent(id, 1, [28]);
  await ws.activateContent(id, 1, [28]);
  await check(0, 'object off and on');
  await ws.restoreRemoved(id, [{ content: { page: 1, id: 29 } }]);
  await check(600, 'restored');
  assert.ok(same(await save(), corrected));
});

/**
 * A Metadata Object with one AFPTag.
 * @param {string} kind AFPId.
 * @param {number} n Count of its BeginIndex.
 * @returns {Uint8Array} Fields.
 */
function tagging(kind, n) {
  const xml = '<DocumentObjectModel xmlns="https://www.afpconsortium.org/schemas/metadata/metadata-2/1.0" version="1.0" method="Index"><DOMNode did="1"><SemanticProperties><NodeType>P</NodeType></SemanticProperties>'
    + `<AFPTag tid="1" page="1"><BeginIndex AFPId="${kind}" count="${n}"/><EndIndex AFPId="${kind}" count="1"/></AFPTag></DOMNode></DocumentObjectModel>`;
  const oid = triplet(0x10, 0, 1, 0, 0, 0, 0, 6, 7, 43, 18, 0, 4, 1, 1, 67, ...Array(7).fill(0));
  return bytes(field(ID.BOC, bytes(ebcdic('MO000001'), oid)), field(ID.OCD, metadataObject(xml, { format: 'AFPT' })), field(ID.EOC, ebcdic('MO000001')));
}

test('04 and 05: AFP Tagging counts controls over segment boundaries and every NOP of deactivated text', async () => {
  // Each control with a letter after it; the first may be cut anywhere by the segment boundary.
  const controls = { AMB: (v) => bytes(0x2b, 0xd3, 4, 0xd2, uint(v, 2)), SCFL: (v) => bytes(0x2b, 0xd3, 3, 0xf0, v & 0xff) };
  const text = trn('A');
  for (const kind of ['AMB', 'SCFL', 'NOP']) {
    const control = controls[kind] ?? controls.AMB;
    for (let cut = 0; cut <= control(1).length; cut++) {
      const what = `${kind}, ${cut} bytes`;
      const first = bytes(control(1), text);
      const segmented = bytes(field(ID.PTX, bytes(new Uint8Array(32759 - cut).fill(0xc1), first.slice(0, cut)), { segmented: true }), field(ID.PTX, first.slice(cut)));
      const x = await open(documentOf('DOC00001', pageGroup('GROUP001', tagging(kind, kind === 'NOP' ? 1 : 2),
        page('PAGE0001', group(ID.BPT, 'TEXT', segmented, field(ID.PTX, bytes(control(2), text)), field(ID.PTX, bytes(control(3), text))), nop('TAGGED')))));
      const tag = async (y) => (await y.ws.getXmp(y.id))[0].tagging.nodes[0].tags[0];
      const before = (await tag(x)).target.fromRow;
      const [, el] = (await x.ws.getPageContent(x.id, 1)).elements;
      if (kind === 'NOP') await x.ws.deactivateContent(x.id, 1, [el.id]);
      else await x.ws.deleteContent(x.id, 1, [el.id]);
      const now = await tag(await open(await x.save()));
      assert.equal(now.begin.count, kind === 'NOP' ? 3 : 1, what);
      // The same field as before: two rows up when the segments are deleted.
      assert.equal(now.target.fromRow, kind === 'NOP' ? before : before - 2, what);
    }
  }
});

test('05: a segmented field that stays counts once', async () => {
  const seg = bytes(field(ID.NOP, ebcdic('ONE'), { segmented: true }), field(ID.NOP, ebcdic('TWO')));
  const x = await open(documentOf('DOC00001', pageGroup('GROUP001', tagging('NOP', 2),
    page('PAGE0001', group(ID.BPT, 'TEXT', field(ID.PTX, trn('A'))), seg, nop('TAGGED')))));
  const [el] = (await x.ws.getPageContent(x.id, 1)).elements;
  await x.ws.deactivateContent(x.id, 1, [el.id]);
  const y = await open(await x.save());
  const tag = (await y.ws.getXmp(y.id))[0].tagging.nodes[0].tags[0];
  // Begin, text and End of the object as NOPs, the segmented NOP, the tagged one.
  assert.equal(tag.begin.count, 5);
  assert.equal(tag.target.error, undefined);
});

test('06: text in a code page neoAFP does not have is not edited', async () => {
  const letter = await readFile(new URL('samples/neoAFP-Geschaeftsbrief.afp', root));
  const fields = listFields(letter);
  const resources = letter.subarray(0, fields.find((r) => r.id === ID.BDT).offset);
  const at = fields.find((r) => r.id === 'D3ABC3').offset + 9;
  const base = letter.subarray(at + 2, at + letter.readUInt16BE(at));
  const cases = [
    [triplet(0x20, 255, 255, uint(850, 2)), [0x41, 0x42], null],
    [fqn(0x85, 'NOSUCHCP'), [0x41, 0x42], null],
    [triplet(0x20, 255, 255, uint(273, 2)), [0xc1, 0xc2], '2bd303f0012bd303dac1'],
    [[], [0, 0x42], '2bd303f0012bd304da0041'],
  ];
  for (const [extra, code, expected] of cases) {
    const parts = bytes(base, extra);
    const mdr = field('D3ABC3', bytes(uint(parts.length + 2, 2), parts));
    const text = field(ID.PTX, bytes(0x2b, 0xd3, 3, 0xf0, 1, 0x2b, 0xd3, 4, 0xda, code));
    const src = bytes(resources, documentOf('DOC00001', group(ID.BPG, 'PAGE0001', environmentGroup(11906, 16838, mdr), group(ID.BPT, 'TEXT', text))));
    const { ws, id, save } = await open(src);
    const item = (await ws.getRenderModel(id, 1)).items.find((i) => i.type === 'glyphRun');
    if (!expected) {
      await assert.rejects(ws.getTextPiece(id, item, 0), { reason: 'unknownEncoding' });
      await assert.rejects(ws.setText(id, 1, { field: item.textField, start: 9, end: 11, fontRef: item.font.ref }, 'A'), { reason: 'unknownEncoding' });
      assert.ok(same(await save(), src));
      continue;
    }
    await ws.setText(id, 1, await ws.getTextPiece(id, item, 0), 'A');
    const out = await save();
    const last = listFields(out).filter((r) => r.id === ID.PTX).at(-1);
    assert.equal(out.subarray(last.offset + 9, last.offset + last.length).toString('hex'), expected);
  }
});
