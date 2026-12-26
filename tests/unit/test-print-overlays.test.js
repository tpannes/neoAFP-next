/**
 * The word "TEST" drawn from strokes in overlays that the form definition puts on pages and sheets
 * (FR-023): marked like on the page itself, so that the viewer can hide it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, ID, group, documentOf, environmentGroup, uint, triplet, ebcdic, resource, resourceGroup, listFields } from '../helpers/afp-builder.js';
import { AMI, AMB, cs, mapCodedFont } from '../helpers/fixture-text.js';

/** Bars of the solid letters T, E, S, T, 1000 high: x, y, length, whether upright. */
const WORD = [
  [0, 0, 700], [275, 0, 1000, true],
  [850, 0, 600], [850, 425, 450], [850, 850, 600], [850, 0, 1000, true],
  [1600, 0, 600], [1600, 425, 600], [1600, 850, 600], [1600, 0, 575, true], [2050, 425, 575, true],
  [2350, 0, 700], [2625, 0, 1000, true],
];
const word = field(ID.PTX, bytes(...WORD.map(([x, y, length, upright]) => bytes(AMI(6000 + x), AMB(500 + y), cs(upright ? 0xe6 : 0xe4, uint(length, 2), uint(150, 2), 0)))));

test('an overlay of a Page Modification Control', async () => {
  const { buildBytes } = await import('../fixtures/synthetic/us1-formdef-modifications.fixture.js');
  // The fixture's overlay "B" gives way to the word.
  const fixture = buildBytes();
  const fields = listFields(fixture);
  const name = Buffer.from(ebcdic('O1PMCOVL', 8));
  const begin = fields.findIndex((f) => f.id === ID.BMO && Buffer.from(fixture.subarray(f.offset, f.offset + 40)).includes(name));
  const at = fields.findIndex((f, i) => i > begin && f.id === ID.PTX);
  const changed = bytes(fixture.subarray(0, fields[at].offset), word, fixture.subarray(fields[at + 1].offset));
  const ws = createWorkspace({});
  const [f] = await ws.addFiles([createBufferSource(changed, 'm.afp')], 'file');
  const { items } = await ws.getRenderModel(f.id, 1);
  assert.equal(items.filter((i) => i.pmcOverlay && i.testPrint).length, WORD.length);
});

test('a medium overlay (test report, finding F-08)', async () => {
  const units = bytes(0, 0, uint(14400, 2), uint(14400, 2));
  const environment = environmentGroup(11906, 16838, mapCodedFont());
  const overlay = resource('O1TEST', 0xfc, group(ID.BMO, 'O1TEST', environment, field(ID.BPT), word, field(ID.EPT)));
  const form = resource('F1FORM', 0xfe, group('D3A8CD', 'F1FORM',
    group('D3A8C4', 'DEG00001', field('D3A688', bytes(units, uint(11906, 3), uint(16838, 3), 0))),
    group('D3A8CC', 'M1MAP', field('D3A288', bytes(uint(1, 2), uint(1, 2), 0, 1)),
      field('D3B1DF', bytes(12, 0, 0, 0, 1, 0, 0, 0, ebcdic('O1TEST', 8))),
      field('D3A788', bytes(1, 0xff, 0xf4, 1, 0xf2, 1)),
      field('D3ABD8', bytes(uint(18, 2), triplet(0x02, 0x84, 0, ebcdic('O1TEST', 8)), triplet(0x24, 0x02, 1))))));
  const ws = createWorkspace({});
  const [f] = await ws.addFiles([createBufferSource(bytes(resourceGroup(overlay, form), documentOf('DOC', group(ID.BPG, 'P1', environment))), 'm.afp')], 'file');
  const medium = (await ws.getSheetRenderModel(f.id, 1, 'front')).items.filter((i) => i.mediumOverlay);
  assert.deepEqual([medium.length, medium.filter((i) => i.testPrint).length], [WORD.length, WORD.length]);
});
