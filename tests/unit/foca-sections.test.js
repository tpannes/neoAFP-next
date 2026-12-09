/**
 * Double-byte raster coded fonts with several sections (conformance review finding 2, task T073;
 * FOCA "Coded Font Index", byte 24 Section Number): the first byte of a two-byte character code
 * names the section; each section has its own font character set and code page. The test font
 * has two sections, X'41' and X'42', whose code pages give the same second byte X'C1' different
 * characters: section X'41' "A" (LA020000), section X'42' "B" (LB020000).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, uint, ebcdic, triplet, group, resource, documentOf, ID } from '../helpers/afp-builder.js';
import { fontCharacterSet, AMI, AMB, SCFL, cs } from '../helpers/fixture-text.js';

/**
 * A double-byte code page (CPI repeating groups of 11 bytes: GCGID, flags, two-byte code).
 * @param {string} name Resource name.
 * @param {[string, number][]} entries GCGID and code.
 * @returns {Uint8Array} Code page resource.
 */
function doubleByteCodePage(name, entries) {
  const cpd = bytes(ebcdic('NEOAFP SECTION TEST', 32), uint(8, 2), uint(entries.length, 4), uint(0, 2), uint(0, 2));
  const cpc = bytes(ebcdic('LC020000', 8), 0x00, 0x0b, 0x40, 0x40, 0x00);
  const cpi = bytes(...entries.map(([gcgid, code]) => bytes(ebcdic(gcgid, 8), 0x00, uint(code, 2))));
  return resource(name, 0x41, group(ID.BCP, name, field('D3A687', cpd), field('D3A787', cpc), field('D38C87', cpi)));
}

const cfiGroup = (fcs, cp, section) => bytes(ebcdic(fcs, 8), ebcdic(cp, 8), uint(0, 2), uint(0, 2), uint(0, 4), section);
const CODED_FONT = resource('X0SECTST', 0x42, group(ID.BCF, 'X0SECTST', field('D3A78A', bytes(0x19, 0x01)),
  field('D38C8A', bytes(cfiGroup('C0SEC041', 'T1SEC041', 0x41), cfiGroup('C0SEC042', 'T1SEC042', 0x42)))));

/** Map Coded Font: local id 1 → coded font X0SECTST. */
function mapCodedFont() {
  const rg = bytes(triplet(0x24, 0x05, 1), triplet(0x02, 0x8e, 0x00, ebcdic('X0SECTST', 8)), triplet(0x26, uint(0, 2)));
  return field('D3AB8A', bytes(uint(rg.length + 2, 2), rg));
}

/**
 * A document with the font resources inline and one page of text.
 * @param {number[]} codes Two-byte character codes.
 * @returns {Uint8Array} AFP file.
 */
function documentWith(codes) {
  const units = bytes(0x00, 0x00, uint(14400, 2), uint(14400, 2));
  const extent = bytes(uint(11906, 3), uint(16838, 3));
  const aeg = group(ID.BAG, 'AEG1', mapCodedFont(), field(ID.PGD, bytes(units, extent, uint(0, 3))), field(ID.PTD, bytes(units, extent, uint(0, 2))));
  const text = group(ID.BPT, 'PT000001', field(ID.PTX, bytes(SCFL(1), AMB(720), AMI(720), cs(0xda, ...codes.flatMap((c) => [c >> 8, c & 0xff])))));
  return bytes(
    group(ID.BRG, 'RESGRP',
      fontCharacterSet('C0SEC041'), fontCharacterSet('C0SEC042'),
      doubleByteCodePage('T1SEC041', [['LA020000', 0x41c1], ['LC020000', 0x41c3]]),
      doubleByteCodePage('T1SEC042', [['LB020000', 0x42c1], ['LC020000', 0x42c3]]),
      CODED_FONT),
    documentOf('DOC00001', group(ID.BPG, 'PAGE0001', aeg, text)));
}

test('each character takes the code page and character set of its section', async () => {
  const ws = createWorkspace();
  await ws.addFiles([createBufferSource(documentWith([0x41c1, 0x42c1, 0x41c1]), 'dbcs.afp')], 'file');
  const doc = ws.listDocuments()[0];
  const model = await ws.getRenderModel(doc.id, 1);
  const [run] = model.items.filter((i) => i.type === 'glyphRun');
  assert.equal(run.font.kind, 'raster');
  assert.deepEqual(run.ids, ['LA020000', 'LB020000', 'LA020000']);
  assert.equal(run.text, 'ABA');
  assert.deepEqual(ws.getDiagnostics().filter((d) => d.code === 'missingResource'), []);
});

test('the glyph bitmaps of every section are found', async () => {
  const ws = createWorkspace();
  await ws.addFiles([createBufferSource(documentWith([0x41c1, 0x42c1]), 'dbcs.afp')], 'file');
  const model = await ws.getRenderModel(ws.listDocuments()[0].id, 1);
  const [run] = model.items.filter((i) => i.type === 'glyphRun');
  const glyphs = await ws.getGlyphs(run.font.ref, run.ids);
  assert.deepEqual(glyphs.glyphs.map((g) => g.id).sort(), ['LA020000', 'LB020000']);
});
