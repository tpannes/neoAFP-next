/**
 * Document index rewrite for the edited copy (task T093, FR-006a, SC-008; MO:DCA "Document
 * Indexing", "Index Element (IEL)", triplets X'2D', X'57', X'58', X'59'): TLE changes that move
 * bytes or change the number of fields get the Index Elements adjusted in the copy; entries that
 * were already wrong in the original stay as they are and are reported.
 *
 * The test documents have two page groups with TLEs and three pages. Their index is either in
 * front of the document (as ACIF writes it: the BDI has the document's name) or inside it,
 * right after the Begin Document.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, uint, ebcdic, triplet, group, page, pageGroup, listFields, withSeparators, ID } from '../helpers/afp-builder.js';
import { tle } from '../helpers/fixture-meta.js';

const IEL = 'D3B2A7';
const POS = [0x2d, 0x57, 0x58, 0x59];

/**
 * An Index Element for a page (X'87') or page group (X'0D').
 * @param {string} name Object name.
 * @param {number} type FQN type.
 * @param {Record<number, number>} values Position triplet values.
 * @param {number} size 4 or 8 bytes per value.
 * @returns {Uint8Array} The IEL field.
 */
function iel(name, type, values, size) {
  const value = (v) => (size === 8 ? bytes(uint(v % 2 ** 32, 4), uint(Math.floor(v / 2 ** 32), 4)) : uint(v, 4));
  return field(IEL, bytes(
    triplet(0x02, 0xca, 0x00, ebcdic(`I${name}`.slice(0, 8), 8)),
    triplet(0x02, type, 0x00, ebcdic(name, 8)),
    ...POS.map((id) => triplet(id, value(values[id] ?? 0)))));
}

/** The indexed objects, in document order. */
const OBJECTS = [['GROUP001', 0x0d], ['PAGE0001', 0x87], ['PAGE0002', 0x87], ['GROUP002', 0x0d], ['PAGE0003', 0x87]];

/**
 * Builds a file with a document index whose values are those of the file itself.
 * @param {{inside?: boolean, size?: number, indexTle?: boolean, separator?: number[]}} [options]
 *   Index inside the document; value size; a TLE inside the index; bytes after every field.
 * @returns {Uint8Array} The file.
 */
function build(options = {}) {
  const { inside = false, size = 4, indexTle = false, separator = null } = options;
  const compose = (values) => {
    const index = group(ID.BDI, 'DOC00001',
      ...OBJECTS.map(([name, type], i) => iel(name, type, values[i] ?? {}, size)),
      ...(indexTle ? [tle(ebcdic('RUN'), ebcdic('R1'))] : []));
    const pages = [
      pageGroup('GROUP001', tle(ebcdic('ACCOUNT'), ebcdic('A-100')), page('PAGE0001'), page('PAGE0002')),
      pageGroup('GROUP002', tle(ebcdic('ACCOUNT'), ebcdic('B-200')), page('PAGE0003')),
    ];
    const doc = inside ? group(ID.BDT, 'DOC00001', index, ...pages) : group(ID.BDT, 'DOC00001', ...pages);
    const file = inside ? doc : bytes(index, doc);
    return separator ? withSeparators(file, separator) : file;
  };
  const draft = compose([]);
  return compose(actualValues(draft));
}

/**
 * The fields of a file, skipping separators (line breaks, padding) between them.
 * @param {Uint8Array} data File.
 * @returns {{offset: number, length: number, id: string}[]} Fields.
 */
function fieldsOf(data) {
  const out = [];
  let pos = 0;
  while (pos < data.length) {
    if (data[pos] !== 0x5a) {
      pos++;
      continue;
    }
    const length = ((data[pos + 1] << 8) | data[pos + 2]) + 1;
    out.push({ offset: pos, length, id: Buffer.from(data.subarray(pos + 3, pos + 6)).toString('hex').toUpperCase() });
    pos += length;
  }
  return out;
}

/**
 * The position values each indexed object has in a file.
 * @param {Uint8Array} data File.
 * @returns {Record<number, number>[]} Values per object of OBJECTS.
 */
function actualValues(data) {
  const fields = fieldsOf(data);
  const bdt = fields.findIndex((f) => f.id === ID.BDT);
  return OBJECTS.map(([name, type]) => {
    const beginId = type === 0x87 ? ID.BPG : ID.BNG;
    const endId = type === 0x87 ? ID.EPG : ID.ENG;
    const key = Buffer.from(ebcdic(name, 8)).toString('hex');
    const begin = fields.findIndex((f) => f.id === beginId && Buffer.from(data.subarray(f.offset + 9, f.offset + 17)).toString('hex') === key);
    const end = fields.findIndex((f, i) => i > begin && f.id === endId);
    return {
      0x2d: fields[begin].offset - fields[bdt].offset,
      0x57: fields[end].offset + fields[end].length - fields[begin].offset,
      0x58: begin - bdt,
      0x59: end - begin + 1,
    };
  });
}

/**
 * The position values the IELs of a file hold.
 * @param {Uint8Array} data File.
 * @returns {Record<number, number>[]} Values per IEL, in order.
 */
function indexValues(data) {
  return fieldsOf(data).filter((f) => f.id === IEL).map((f) => {
    const d = data.subarray(f.offset + 9, f.offset + f.length);
    const out = {};
    for (let at = 0; at < d.length; at += d[at]) {
      if (!POS.includes(d[at + 1])) continue;
      const word = (p) => d[p] * 2 ** 24 + (d[p + 1] << 16) + (d[p + 2] << 8) + d[p + 3];
      out[d[at + 1]] = word(at + 2) + (d[at] === 10 ? word(at + 6) * 2 ** 32 : 0);
    }
    return out;
  });
}

/**
 * Opens a file in edit mode.
 * @param {Uint8Array} data File.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'indexed.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/**
 * Row of a TLE owner in the TLE table.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @param {string} owner Owner name.
 * @returns {Promise<number>} Row.
 */
async function rowOf(ws, id, owner) {
  const { rows } = await ws.queryTleTable(id, { count: 100 });
  return rows.find((r) => r.ownerName === owner).row;
}

/**
 * Sets a TLE value.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @param {string} owner Owner name.
 * @param {string} name TLE name.
 * @param {string} value New value.
 * @returns {Promise<void>} Resolves when set.
 */
async function setValue(ws, id, owner, name, value) {
  const [t] = await ws.getTleCell(id, await rowOf(ws, id, owner), name);
  await ws.setTleValues(id, [{ id: t.id, value }]);
}

/**
 * Builds the copy.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<Uint8Array>} The copy.
 */
async function copyOf(ws, id) {
  const { blob } = await ws.buildCopy(id);
  return new Uint8Array(await blob.arrayBuffer());
}

test('the test files carry a correct index', () => {
  for (const options of [{}, { inside: true }, { size: 8 }, { inside: true, indexTle: true }]) {
    const data = build(options);
    assert.deepEqual(indexValues(data), actualValues(data), JSON.stringify(options));
  }
});

test('a longer and a shorter TLE value: offsets and extents follow, field counts stay', async () => {
  for (const inside of [false, true]) {
    const { ws, id } = await open(build({ inside }));
    await setValue(ws, id, 'GROUP001', 'ACCOUNT', 'A-100 with a much longer value');
    await setValue(ws, id, 'GROUP002', 'ACCOUNT', 'B');
    const prepared = await ws.prepareCopy(id);
    assert.equal(prepared.indexUpdates.length, 5, 'GROUP001 extent, the offsets of all objects after its TLE, GROUP002 extent');
    const copy = await copyOf(ws, id);
    assert.deepEqual(indexValues(copy), actualValues(copy), `inside ${inside}`);
    assert.deepEqual(prepared.unsatisfiedRefs, []);
  }
});

test('an added and a deleted TLE change the structured field offsets and extents', async () => {
  const { ws, id } = await open(build());
  await ws.addTle(id, { rows: [await rowOf(ws, id, 'GROUP001')] }, 'CHANNEL', 'PRINT');
  await ws.deleteTleColumn(id, { rows: [await rowOf(ws, id, 'GROUP002')] }, 'ACCOUNT');
  const copy = await copyOf(ws, id);
  const values = indexValues(copy);
  assert.deepEqual(values, actualValues(copy));
  assert.equal(values[0][0x59], actualValues(build())[0][0x59] + 1, 'GROUP001 has one field more');
  assert.equal(values[3][0x59], actualValues(build())[3][0x59] - 1, 'GROUP002 has one field less');
});

test('the copy differs from the original only in the edited TLE and the index elements', async () => {
  const data = build();
  const { ws, id } = await open(data);
  await setValue(ws, id, 'GROUP001', 'ACCOUNT', 'A-1000');
  const copy = await copyOf(ws, id);
  const before = listFields(data);
  const after = listFields(copy);
  assert.equal(after.length, before.length);
  const changed = after
    .map((f, i) => (Buffer.compare(Buffer.from(copy.subarray(f.offset, f.offset + f.length)), Buffer.from(data.subarray(before[i].offset, before[i].offset + before[i].length))) ? f.id : null))
    .filter(Boolean);
  assert.deepEqual([...new Set(changed)].sort(), [ID.TLE, IEL].sort());
  assert.equal(changed.filter((x) => x === IEL).length, 5, 'GROUP001 (extent) and the four objects after its TLE');
});

test('a TLE inside an index inside the document moves every indexed object', async () => {
  const { ws, id } = await open(build({ inside: true, indexTle: true }));
  const { rows } = await ws.queryTleTable(id, { count: 100 });
  const indexRow = rows.find((r) => r.values.RUN !== undefined);
  assert.ok(indexRow, 'the index TLE is in the table');
  const [t] = await ws.getTleCell(id, indexRow.row, 'RUN');
  await ws.setTleValues(id, [{ id: t.id, value: 'R1-LONGER' }]);
  const copy = await copyOf(ws, id);
  assert.deepEqual(indexValues(copy), actualValues(copy));
  assert.equal((await ws.prepareCopy(id)).indexUpdates.length, 5);
});

test('8-byte values are written in the 8-byte form', async () => {
  const { ws, id } = await open(build({ size: 8 }));
  await setValue(ws, id, 'GROUP001', 'ACCOUNT', 'A-100 longer');
  const copy = await copyOf(ws, id);
  assert.deepEqual(indexValues(copy), actualValues(copy));
  assert.equal(copy.length - build({ size: 8 }).length, 'A-100 longer'.length - 'A-100'.length);
});

test('an entry already wrong in the original is kept unchanged and reported', async () => {
  const data = build();
  // Spoil PAGE0002's byte offset (second position value of the third IEL).
  const iels = listFields(data).filter((f) => f.id === IEL);
  const spoiled = new Uint8Array(data);
  const f = iels[2];
  const d = spoiled.subarray(f.offset + 9, f.offset + f.length);
  for (let at = 0; at < d.length; at += d[at]) if (d[at + 1] === 0x2d) d[at + 5] ^= 0x01;
  const { ws, id } = await open(spoiled);
  await setValue(ws, id, 'GROUP001', 'ACCOUNT', 'A-100 longer');
  const prepared = await ws.prepareCopy(id);
  assert.deepEqual(prepared.unsatisfiedRefs.map((r) => [r.kind, r.name, r.reason]), [['indexEntry', 'PAGE0002', 'mismatch']]);
  const copy = await copyOf(ws, id);
  const kept = listFields(copy).filter((x) => x.id === IEL)[2];
  assert.deepEqual(copy.subarray(kept.offset, kept.offset + kept.length), spoiled.subarray(f.offset, f.offset + f.length));
  const right = actualValues(copy);
  const got = indexValues(copy);
  for (const i of [0, 1, 3, 4]) assert.deepEqual(got[i], right[i], OBJECTS[i][0]);
});

test('an entry whose page is not in the document is reported', async () => {
  const data = build();
  const renamed = new Uint8Array(data);
  const f = listFields(data).filter((x) => x.id === IEL)[4];
  // Last character of the X'87' name in the fifth IEL: PAGE0003 → PAGE0009, and its byte offset
  // off by one (an offset that hits the page would identify it whatever the name says).
  const d = renamed.subarray(f.offset + 9, f.offset + f.length);
  const at = d.indexOf(0x87);
  d[at + 9] = 0xf9;
  for (let t = 0; t < d.length; t += d[t]) if (d[t + 1] === 0x2d) d[t + 5] ^= 0x01;
  const { ws, id } = await open(renamed);
  await setValue(ws, id, 'GROUP001', 'ACCOUNT', 'A-100 longer');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs.map((r) => [r.name, r.reason]), [['PAGE0009', 'notFound']]);
});

test('without changes nothing is rewritten, and the copy is the original', async () => {
  const data = build();
  const { ws, id } = await open(data);
  assert.deepEqual(await ws.prepareCopy(id), { name: 'indexed_edited.afp', indexUpdates: [], taggingUpdates: 0, unsatisfiedRefs: [], problems: [], orphanResources: [] });
  assert.equal(Buffer.compare(Buffer.from(await copyOf(ws, id)), Buffer.from(data)), 0);
});

test('with record separators and padding: offsets count the separators, the index keeps its padding', async () => {
  const separator = [0x40, 0x40, 0x0d, 0x0a];
  const data = build({ separator });
  const { ws, id } = await open(data);
  await setValue(ws, id, 'GROUP001', 'ACCOUNT', 'A-100 longer');
  const copy = await copyOf(ws, id);
  assert.deepEqual(indexValues(copy), actualValues(copy));
  // The edited TLE loses its padding (core FR-006); every IEL keeps it.
  assert.equal(copy.length - data.length, 'A-100 longer'.length - 'A-100'.length - 2);
});

test('an index that does not count the record separators of its file is reported, not rewritten', async () => {
  const data = withSeparators(build(), [0x0d, 0x0a]);
  const { ws, id } = await open(data);
  const before = await ws.prepareCopy(id);
  assert.deepEqual(before.unsatisfiedRefs, []);
  await setValue(ws, id, 'GROUP001', 'ACCOUNT', 'A-100 longer');
  const prepared = await ws.prepareCopy(id);
  // The index was written for the file without separators, so every entry is reported as wrong.
  assert.equal(prepared.indexUpdates.length, 0);
  assert.equal(prepared.unsatisfiedRefs.length, 5);
  assert.ok(prepared.unsatisfiedRefs.every((r) => r.reason === 'mismatch'));
});

test('an index whose document is not in the file is reported once', async () => {
  // The index follows the document and has another name: it belongs to no document of the file.
  const data = build();
  const fields = listFields(data);
  const bdt = fields.find((f) => f.id === ID.BDT).offset;
  const index = data.subarray(0, bdt);
  const renamed = new Uint8Array(index);
  for (const f of listFields(renamed).filter((x) => x.id === ID.BDI || x.id === ID.EDI)) renamed.set(ebcdic('OTHERDOC', 8), f.offset + 9);
  // Offsets that hit no page either (an offset hitting a page would identify the document).
  for (const f of listFields(renamed).filter((x) => x.id === IEL)) {
    const d = renamed.subarray(f.offset + 9, f.offset + f.length);
    for (let t = 0; t < d.length; t += d[t]) if (d[t + 1] === 0x2d) d[t + 5] ^= 0x01;
  }
  const { ws, id } = await open(bytes(data.subarray(bdt), renamed));
  await setValue(ws, id, 'GROUP001', 'ACCOUNT', 'A-100 longer');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs.map((r) => r.reason), ['noDocument']);
});

test('3.0 (T043): a removed page leaves the index, the other entries get the copy values', async () => {
  for (const inside of [false, true]) {
    const { ws, id } = await open(build({ inside }));
    await ws.removePages(id, [1]);
    const prepared = await ws.prepareCopy(id);
    assert.deepEqual(prepared.problems, []);
    assert.deepEqual(prepared.unsatisfiedRefs.filter((r) => r.kind === 'indexEntry'), [], `inside ${inside}`);
    const copy = await copyOf(ws, id);
    const values = indexValues(copy);
    assert.equal(values.length, OBJECTS.length - 1, 'one IEL less');
    // The remaining entries in order, compared with the objects the copy still has.
    const fields = fieldsOf(copy);
    const bdt = fields.findIndex((f) => f.id === ID.BDT);
    const begins = fields.map((f, i) => [f, i]).filter(([f]) => f.id === ID.BPG || f.id === ID.BNG);
    assert.deepEqual(values.map((v) => v[0x58]).sort((a, b) => a - b), begins.map(([, i]) => i - bdt), `inside ${inside}`);
    for (const [k, v] of values.entries()) {
      const [f] = begins.find(([, i]) => i - bdt === v[0x58]);
      assert.equal(v[0x2d], f.offset - fields[bdt].offset, `entry ${k}`);
    }
  }
});

test('3.0 (T043): removing the only page of a group takes the group and its entry along', async () => {
  const { ws, id } = await open(build());
  await ws.removePages(id, [3]);
  const copy = await copyOf(ws, id);
  const values = indexValues(copy);
  // GROUP002 had only PAGE0003: the group and its page leave the index.
  assert.equal(values.length, OBJECTS.length - 2);
  assert.deepEqual(values, actualValues(build()).slice(0, 3), 'GROUP001 and its pages lie before the removal: unchanged');
});
