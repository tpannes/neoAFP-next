/**
 * Bar code presentation space (conformance review finding 1, task T072): the BSD gives its X and Y
 * extents in L-units (BCOCA Table 8, bytes 6–9; X'FFFF' = the controlling environment's area). A
 * symbol reaching outside it is EC-1100: the bar code object is not processed further and no part
 * of that symbol is presented (BCOCA "Exception Conditions", EC-1100). The HRI is not checked: its
 * size depends on the device font.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bytes, field, uint, ebcdic, documentOf, page, group } from '../helpers/afp-builder.js';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';

/**
 * A Code 39 bar code object (1440 L-units per inch) with one symbol per entry of `symbols`.
 * @param {number} width X extent (X'FFFF': the area's).
 * @param {number} height Y extent.
 * @param {{x: number, y: number, flags?: number, text: string}[]} symbols Symbols with their origin.
 * @returns {Uint8Array} Begin Bar Code Object … End Bar Code Object.
 */
function code39(width, height, symbols) {
  const bsd = bytes(0x00, 0x00, uint(14400, 2), uint(14400, 2), uint(width, 2), uint(height, 2), uint(0, 2),
    0x01, 0x02, 0xff, uint(0xff07, 2), 0xff, uint(720, 2), 1, uint(0xffff, 2));
  return group('D3A8EB', 'BC000001', group('D3A8C7', 'OEG00001', field('D3A6EB', bsd)),
    ...symbols.map((s) => field('D3EEEB', bytes(s.flags ?? 0, uint(s.x, 2), uint(s.y, 2), ebcdic(s.text)))));
}

/**
 * Renders a one-page document.
 * @param {Uint8Array} content Page content.
 * @returns {Promise<{paths: object[], placeholders: object[], reasons: string[]}>} Result.
 */
async function render(content) {
  const ws = createWorkspace();
  await ws.addFiles([createBufferSource(documentOf('DOC00001', page('PAGE0001', content)), 'bc.afp')], 'file');
  const model = await ws.getRenderModel(ws.listDocuments()[0].id, 1);
  return {
    paths: model.items.filter((i) => i.type === 'path'),
    placeholders: model.items.filter((i) => i.type === 'placeholder'),
    reasons: ws.getDiagnostics().map((d) => d.params?.reason ?? ''),
  };
}

test('a symbol inside its presentation space is drawn', async () => {
  for (const [w, h] of [[0xffff, 0xffff], [6000, 1200]]) {
    const r = await render(code39(w, h, [{ x: 100, y: 100, text: 'AB' }]));
    assert.equal(r.paths.length, 1, `${w} × ${h}`);
    assert.equal(r.placeholders.length, 0);
    assert.ok(!r.reasons.some((x) => x.includes('EC-1100')));
  }
});

test('a symbol outside its presentation space is not drawn and reports EC-1100', async () => {
  const r = await render(code39(1, 1, [{ x: 300, y: 300, text: 'AB' }]));
  assert.equal(r.paths.length, 0);
  assert.equal(r.placeholders.length, 1);
  assert.ok(r.reasons.some((x) => x.includes('outside the bar code presentation space (EC-1100)')));
});

test('a symbol reaching over one edge only is not drawn either', async () => {
  assert.equal((await render(code39(6000, 300, [{ x: 100, y: 100, text: 'AB' }]))).paths.length, 0, 'too low');
  assert.equal((await render(code39(400, 1200, [{ x: 100, y: 100, text: 'AB' }]))).paths.length, 0, 'too narrow');
});

test('EC-1100 ends the object: symbols before it stay, symbols after it are not drawn', async () => {
  const r = await render(code39(6000, 1200, [{ x: 100, y: 100, text: 'AB' }, { x: 5900, y: 100, text: 'CD' }, { x: 100, y: 100, text: 'EF' }]));
  assert.equal(r.paths.length, 1);
  assert.equal(r.placeholders.length, 1);
});

test('an HRI above the symbol does not count for the check', async () => {
  // Bars from y = 0; the HRI above (BSA position B'10') lies at negative y.
  const r = await render(code39(6000, 1200, [{ x: 100, y: 0, flags: 0x40, text: 'AB' }]));
  assert.equal(r.paths.length, 1);
  assert.equal(r.placeholders.length, 0);
});
