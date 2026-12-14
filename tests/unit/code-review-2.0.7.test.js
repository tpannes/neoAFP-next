/**
 * The findings of the code review on 2.0.7 (docs/neoAFP-Pruefbericht-2.0.7.md, F-01–F-10) as tests,
 * built from its reproductions with the expected behaviour.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes as b, field as f, uint as u, ebcdic as e, triplet as t, page, ID, utf16be } from '../helpers/afp-builder.js';
import { ccsid as cp, iccProfile } from '../helpers/fixture-meta.js';
import { AMB, AMI, cs } from '../helpers/fixture-text.js';
import { dataMatrix, DATA_MATRIX_SIZES, placement } from '../../src/lib/bcoca/symbologies/datamatrix.js';
import { rsEncode, DATA_MATRIX_RS } from '../../src/lib/bcoca/symbologies/reed-solomon.js';
import { aztec } from '../../src/lib/bcoca/symbologies/aztec.js';
import { runPtoca } from '../../src/lib/ptoca/ptoca.js';
import { decodeBeginName } from '../../src/lib/modca/structures.js';
import { readDocument } from '../../src/lib/modca/document-model.js';
import { imagePixelSpace, imageColorModel } from '../../src/lib/resources/color-model.js';

const P = 'PAGE0001';
const D = 'DOC00001';
const BPF = 'D3A8A5';
const EPF = 'D3A9A5';
const BRG = 'D3A8C6';
const ERG = 'D3A9C6';
const BRS = 'D3A8CE';
const ERS = 'D3A9CE';
const IMM = 'D3ABCC';
const doc = (...fields) => b(f(ID.BDT, b(e(D), 0, 0, cp(500))), ...fields, f(ID.EDT, e(D)));

/**
 * Opens bytes as a file.
 * @param {Uint8Array} data File.
 * @returns {Promise<{w: object, id: string, file: () => object}>} Workspace, id and file record.
 */
async function open(data) {
  const w = createWorkspace();
  const [{ id }] = await w.addFiles([createBufferSource(data, 'test.afp')], 'file');
  return { w, id, file: () => w.getFileRecord(id) };
}

test('F-01: a segmented Begin Print File does not hide the document', async () => {
  const x = await open(b(f(BPF, e('PRINTF01', 8), { segmented: true }), f(BPF, cp(500)), doc(page(P)), f(EPF, e('PRINTF01', 8))));
  assert.deepEqual(x.w.listDocuments().map((d) => [d.pageCount, d.documentCount]), [[1, 1]]);
});

test('F-02: Data Matrix 144 × 144 interleaves the error correction from block 9 on', () => {
  const size = DATA_MATRIX_SIZES.find((s) => s.rows === 144 && s.cols === 144);
  const sym = dataMatrix([{ eci: null, bytes: new Uint8Array(1500).fill(0x41) }], { rows: 144, cols: 144 });
  // Read the codewords back from the modules (ISO/IEC 16022 Annex F).
  const vr = Math.round(size.rows / (size.rh + 2));
  const hr = Math.round(size.cols / (size.rw + 2));
  const nrow = vr * size.rh;
  const ncol = hr * size.rw;
  const map = placement(nrow, ncol);
  const cw = new Array(size.data + size.ecc).fill(0);
  for (let r = 0; r < nrow; r++) {
    for (let c = 0; c < ncol; c++) {
      const v = map[r * ncol + c];
      if (v < 0) continue;
      const sr = Math.floor(r / size.rh) * (size.rh + 2) + 1 + (r % size.rh);
      const sc = Math.floor(c / size.rw) * (size.rw + 2) + 1 + (c % size.rw);
      if (sym.modules[sr * size.cols + sc]) cw[v >> 3] |= 1 << (7 - (v & 7));
    }
  }
  // Block j of the error correction region belongs to block (j + 8) mod 10 (ISO/IEC 16022).
  const per = size.ecc / 10;
  for (let blk = 0; blk < 10; blk++) {
    const data = cw.slice(0, size.data).filter((_, i) => i % 10 === blk);
    const slot = (blk + 2) % 10;
    const ecc = Array.from({ length: per }, (_, k) => cw[size.data + slot + k * 10]);
    assert.deepEqual(ecc, [...rsEncode(data, per, DATA_MATRIX_RS)], `block ${blk}`);
  }
});

test('F-03: an empty Aztec Code has one data word, like a one-word message', () => {
  const core = (s) => {
    const mid = (s.rows - 1) / 2;
    const out = [];
    for (let r = mid - 5; r <= mid + 5; r++) for (let c = mid - 5; c <= mid + 5; c++) out.push(s.modules[r * s.cols + c]);
    return out;
  };
  const empty = aztec([], { format: 'compact' });
  const one = aztec([0x41], { format: 'compact' });
  assert.equal(empty.rows, one.rows);
  assert.deepEqual(core(empty), core(one));
});

/** Builds a font collection whose fonts carry only a name table with their full names. */
function collection(...names) {
  const fonts = [];
  let at = 12 + 4 * names.length;
  const offsets = [];
  for (const name of names) {
    const text = utf16be(name);
    const table = b(u(0, 2), u(1, 2), u(18, 2), u(3, 2), u(1, 2), u(0x409, 2), u(4, 2), u(text.length, 2), u(0, 2), text);
    const font = b(u(0x10000, 4), u(1, 2), u(0, 6), ...[...'name'].map((ch) => ch.charCodeAt(0)), u(0, 4), u(at + 28, 4), u(table.length, 4), table);
    offsets.push(at);
    fonts.push(font);
    at += font.length;
  }
  return b(...[...'ttcf'].map((ch) => ch.charCodeAt(0)), u(0x10000, 4), u(names.length, 4), ...offsets.map((o) => u(o, 4)), ...fonts);
}

test('F-04: the fonts of an inline font collection are found by their full names', async () => {
  const oid = t(0x10, 0, 1, 0, 0, 0, 0, 6, 7, 0x2b, 0x12, 0, 4, 1, 1, 0x35, 0, 0, 0, 0, 0, 0, 0);
  const base = (n) => t(2, 0x6e, 0, utf16be(n));
  const brs = b(f(BRS, b(e('TTC00001', 8), 0, 0, oid, base('Font Alpha')), { segmented: true }), f(BRS, base('Font Beta')));
  const res = b(f(BRG, e('RESGRP', 8)), brs, f(ID.BOC, b(e('TTC00001', 8), oid)), f(ID.OCD, collection('Font Alpha', 'Font Beta')), f(ID.EOC, e('TTC00001', 8)), f(ERS, e('TTC00001', 8)), f(ERG, e('RESGRP', 8)));
  const x = await open(b(f(BPF, e('PRINTF01', 8)), res, doc(page(P)), f(EPF, e('PRINTF01', 8))));
  const alpha = await x.w.catalog.lookup('truetypeFont', 'Font Alpha', { documentFileId: x.id });
  const beta = await x.w.catalog.lookup('truetypeFont', 'Font Beta', { documentFileId: x.id });
  assert.deepEqual([alpha?.fontIndex, beta?.fontIndex], [0, 1]);
});

const FONT = {
  split: (bytes) => [...bytes].map((code) => ({ code })),
  glyph: (code) => ({ id: `g${code}`, unicode: String.fromCharCode(code), advance: 10, variableSpace: false }),
  baselineIncrement: 240,
  underscore: { position: 20, width: 10 },
};
const runText = (...data) => runPtoca([b(AMB(500), AMI(100), ...data)], { k: 1, font: () => FONT, report: () => {} });
const chained = (type, ...p) => { const d = b(...p); return b(d.length + 2, type, d); };
const glc = (advance, name = null) => {
  const n = name ? utf16be(name) : new Uint8Array(0);
  const oid = name ? b(1, 2, 3, 4) : new Uint8Array(0);
  const d = b(u(advance, 2), oid.length, n.length, 0, 0, 0, 0, oid, n);
  return b(0x2b, 0xd3, d.length + 2, 0x6d, d);
};
const gir = chained(0x8b, u(0, 2), u(5, 2));
const garEnd = chained(0x8c, u(0, 2), u(0, 2));

test('F-05: underscore does not cover a GLC chain', () => {
  const { rules } = runText(cs(0x76, 0x01), glc(100), gir, garEnd, 0xc1, cs(0x76, 0x00));
  assert.deepEqual(rules.map((r) => [r.i, r.length]), [[200, 10]]);
});

test('F-06: a GLC without font OID uses the font of the previous GLC', () => {
  const runs = runText(glc(50, 'LinkedFont'), gir, garEnd, glc(50), gir, garEnd).segments.filter((s) => s.type === 'glyphRun');
  assert.deepEqual(runs.map((s) => s.glyphRun.name), ['LinkedFont', 'LinkedFont']);
});

test('F-07: a control sequence chained after GAR ends the GLC chain first', () => {
  const garChained = chained(0x8d, u(0, 2), u(0, 2));
  const segs = runText(glc(70), gir, garChained, chained(0xda, 0xe3)).segments;
  const text = segs.find((s) => s.type === 'text');
  const run = segs.find((s) => s.type === 'glyphRun');
  assert.deepEqual([run.i, text.i], [100, 170]);
});

test('F-08: FQN names follow an X\'01\' in GCSGID and CPGID form', () => {
  const d = b(e('RES00001', 8), t(1, u(697, 2), u(819, 2)), t(2, 1, 0, ...Buffer.from('Hello')));
  assert.equal(decodeBeginName(d, 8).fullName, 'Hello');
});

test('F-09: segmented BDT and IMM count once; medium maps of resources are left out', async () => {
  const bdt = b(f(ID.BDT, e(D, 8), { segmented: true }), f(ID.BDT, b(0, 0, cp(500))));
  const imm = b(f(IMM, e('MAP00001', 8), { segmented: true }), f(IMM, t(2, 1, 0, e('MAPFULL1'))));
  const res = b(f(BRG, e('RESGRP', 8)), f(BRS, b(e('RES00001', 8), 0, 0)), f(ID.BDT, e('RESDOC01', 8)), f(IMM, e('MAPRES01', 8)), page('RESPAGE1'), f(ID.EDT, e('RESDOC01', 8)), f(ERS, e('RES00001', 8)), f(ERG, e('RESGRP', 8)));
  const x = await open(b(f(BPF, e('PRINTF01', 8)), res, bdt, imm, page(P), f(ID.EDT, e(D, 8)), f(EPF, e('PRINTF01', 8))));
  assert.equal(x.w.listDocuments()[0].documentCount, 2);
  const details = await x.w.getFileDetails(x.id);
  assert.deepEqual(details.documents, ['RESDOC01', D]);
  assert.deepEqual((await readDocument(x.file())).mediumMapInvocations.map((m) => m.name), ['MAP00001']);
});

test('F-10: JPEG color after fill bytes, TIFF palette and ICCLab, ICC profile in small data fields', async () => {
  const seg = (marker, ...data) => { const d = b(...data); return b(0xff, marker, u(d.length + 2, 2), d); };
  const jpg = b(0xff, 0xd8, 0xff, seg(0xc0, 8, u(10, 2), u(10, 2), 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0), 0xff, 0xd9);
  assert.equal(imagePixelSpace(jpg, 'jpeg'), 'rgb');
  const tiff = (photometric) => b(0x4d, 0x4d, 0, 42, u(8, 4), u(1, 2), u(262, 2), u(3, 2), u(1, 4), u(photometric, 2), 0, 0, u(0, 4));
  assert.equal(imagePixelSpace(tiff(9), 'tiff'), 'lab');
  assert.equal(imageColorModel(tiff(3), 'tiff'), 'rgb');
  const profile = iccProfile({ version: 0x02100000, deviceClass: 'prtr', colorSpace: 'CMYK', pcs: 'Lab ', intent: 0, description: 'Split' });
  const res = b(f(BRG, e('RESGRP', 8)), f(BRS, b(e('ICC00001', 8), 0, 0)), f(ID.BOC, e('ICC00001', 8)), f(ID.OCD, profile.slice(0, 64)), f(ID.OCD, profile.slice(64)), f(ID.EOC, e('ICC00001', 8)), f(ERS, e('ICC00001', 8)), f(ERG, e('RESGRP', 8)));
  const x = await open(b(f(BPF, e('PRINTF01', 8)), res, doc(page(P)), f(EPF, e('PRINTF01', 8))));
  const found = (await x.w.getResources()).filter((r) => r.name === 'ICC00001');
  assert.deepEqual(found.map((r) => r.type), ['iccProfile']);
});
