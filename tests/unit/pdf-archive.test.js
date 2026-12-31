/**
 * PDF/A-2b checked by an independent validator (specs/004-pdf-export). veraPDF is a local test tool that needs
 * Java and takes seconds, so the test runs only when asked for: NEOAFP_VERAPDF=1 npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportPdf } from '../../src/lib/export/pdf/pdf-export.js';
import { createWorkspace } from '../../src/lib/workspace.js';
import { createBlobSource } from '../../src/lib/io/byte-source.js';
import { readFontMetrics } from '../../src/lib/foca/opentype.js';
import { FONT, fontObjects, onePage, packed, stream } from '../helpers/pdf-documents.js';

const ROOT = new URL('../../', import.meta.url);
const FONTS = { serif: 'FoxitSerif.pfb', 'sans-serif': 'LiberationSans-Regular.ttf', monospace: 'FoxitFixed.pfb' };
const substituteFont = async (family) => ({ name: family, bytes: new Uint8Array(await readFile(new URL(`vendor/pdfjs/standard_fonts/${FONTS[family]}`, ROOT))) });
const drawChar = () => ({ width: 8, height: 8, rowBytes: 1, bits: new Uint8Array(8).fill(0xff), a: 0, baseOffset: 8, advance: 10, emPels: 10 });
const pixelsOf = async () => ({ width: 40, height: 40, rgba: new Uint8ClampedArray(6400).map((_, i) => i % 251) });

test('veraPDF accepts the PDF/A-2b files and refuses damaged ones', { skip: !process.env.NEOAFP_VERAPDF }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'neoafp-pdfa-'));
  const write = async (name, options) => {
    const chunks = [];
    await exportPdf({ archive: true, sink: (b) => chunks.push(Buffer.from(b)), ...options });
    const file = Buffer.concat(chunks);
    await writeFile(join(folder, name), file);
    return file;
  };
  try {
    for (const sample of (await readdir(new URL('samples/', ROOT))).filter((n) => n.endsWith('.afp'))) {
      const workspace = createWorkspace();
      await workspace.addFiles([createBlobSource(new Blob([await readFile(new URL(`samples/${sample}`, ROOT))]), sample)], 'file');
      const [{ id, pageCount }] = workspace.listDocuments();
      await write(`good-${sample}.pdf`, { pages: Array.from({ length: Math.min(pageCount, 10) }, (_, i) => i + 1), model: (n) => workspace.getRenderModel(id, n),
        source: { call: (method, ...args) => workspace[method](...args), substituteFont, drawChar, pixelsOf } });
    }
    const text = (chars, y, more) => ({ type: 'glyphRun', x: 1440, y, rotation: 0, color: '#c00000', chars: [...chars], text: chars, dx: [...chars].map((_, i) => i * 120),
      font: { kind: 'substitute', family: 'serif', size: 200, name: 'X' }, ...more });
    const area = { type: 'path', commands: [['M', 0, 0], ['L', 3000, 0], ['L', 3000, 3000], ['Z']], fill: '#00ff00', stroke: '#0000ff', lineWidth: 20 };
    const tile = { width: 90, height: 90, matrix: [1, 0, 0, 1, 0, 0], items: [{ ...area, opacity: 0.4 }] };
    const items = [{ ...text('fi', 900, { glc: true, chars: [''], ids: [1], dx: [0] }), font: { kind: 'outline', ref: 'g', name: 'G', size: 200 } }, text('A\u00a0b €漢', 1440), text('x'.repeat(40000), 3000, { rotation: 90 }), area, { ...area, opacity: 0.5 }, { ...area, tile }, { ...area, pattern: 9 },
      { ...area, gradient: { kind: 'linear', p0: [0, 0], p1: [900, 0], outside: ['none', 'pad'], stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] } },
      { ...area, blend: 'multiply' }, { type: 'image', imageRef: 'i', rect: { x: 0, y: 0, width: 900, height: 900 } },
      { type: 'placeholder', rect: { x: 4000, y: 100, width: 2000, height: 900 }, resourceName: 'S1', reason: 'missing' }];
    const call = async (method) => (method === 'getGlyphs' ? { unitsPerEm: 1000, design: 'g', glyphs: [{ id: 1, path: area.commands, advance: 600 }] } : { mimeType: 'image/png', encodedBytes: new Uint8Array(8), width: 40, height: 40 });
    const good = (await write('good-items.pdf', { pages: [1, 2], source: { call, substituteFont, drawChar, pixelsOf },
      model: async (n) => ({ widthUnits: n === 1 ? 11906 : 20, heightUnits: 16838, items: n === 1 ? items : [] }) })).toString('latin1');
    // Pages of embedded PDFs: with what is allowed they are copied, the last two become images.
    const { advance, unitsPerEm } = readFontMetrics(FONT);
    const documents = [
      onePage({ page: '/Rotate 90/CropBox[5 5 150 90]/Annots[<</Subtype/Link/Rect[0 0 9 9]/Border[0 0 0]>>]', catalog: '/OpenAction<</S/JavaScript/JS(x)>>' }),
      onePage({ content: '/G gs /C cs 1 scn 0 0 90 90 re f /X Do BI/W 2/H 2/BPC 8/CS/RGB ID abcdefghijkl EI', page: '/Group<</S/Transparency>>',
        resources: '/ExtGState<</G<</ca .5/BM/Multiply/OPM 1/TR/Identity/SMask<</S/Luminosity/G 10 0 R>>>>>>/ColorSpace<</C[/Separation/Gold/DeviceRGB 11 0 R]>>/XObject<</X 12 0 R>>',
        objects: { 10: stream('/Type/XObject/Subtype/Form/BBox[0 0 200 100]/Group<</S/Transparency/CS/DeviceGray>>', '1 g 0 0 200 100 re f'), 11: '<</FunctionType 2/Domain[0 1]/C0[1 1 1]/C1[1 .8 0]/N 1>>',
          12: packed('/Type/XObject/Subtype/Image/Width 2/Height 2/BitsPerComponent 8/ColorSpace/DeviceGray/Interpolate true/SMask 13 0 R', 'abcd'), 13: stream('/Type/XObject/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray', 'x') } }),
      onePage({ content: 'BT /F1 20 Tf 5 5 Td <0041> Tj ET', objects: { ...fontObjects(20), 5: '<</Type/Font/Subtype/Type0/BaseFont/ABCDEF+Demo/Encoding/Identity-H/DescendantFonts[10 0 R]>>',
        10: `<</Type/Font/Subtype/CIDFontType2/BaseFont/ABCDEF+Demo/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/DW 1000/W[65[${Math.round((advance(65) * 1000) / unitsPerEm)}]]/FontDescriptor 21 0 R>>` } }),
      onePage({ content: '0 0 0 1 k 0 0 9 9 re f' }),
      onePage({ objects: { 5: '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>' } }),
    ];
    const drawn = [];
    for (const [i, bytes] of documents.entries()) {
      const chunks = [];
      const item = { type: 'pdf', objectRef: 'f:1', pageNumber: 1, rotation: 0, rect: { x: 0, y: 0, width: 4000, height: 2000 } };
      const report = await exportPdf({ archive: true, sink: (b) => chunks.push(Buffer.from(b)), pages: [1], model: async () => ({ widthUnits: 11906, heightUnits: 16838, items: [item, { ...item, transparent: true }] }),
        source: { call: async (method) => (method === 'getEmbeddedObjectBytes' ? { format: 'pdf', bytes } : null), substituteFont, drawChar, pixelsOf } });
      drawn.push(report.drawn.length);
      await writeFile(join(folder, `good-page-${i}.pdf`), Buffer.concat(chunks));
    }
    assert.deepEqual(drawn, [0, 0, 0, 2, 2]);
    // Damage that keeps the length, so that the cross-reference table stays right
    const damaged = { identifier: good.replace('/ID[', '/IX['), part: good.replace('<pdfaid:part>2<', '<pdfaid:part>7<'), profile: good.replace('/OutputIntents', '/OutputXntents'),
      widths: good.replace(/\/W\[1\[\d/, (m) => m.slice(0, -1) + ((Number(m.at(-1)) + 5) % 10)) };
    for (const [name, bytes] of Object.entries(damaged)) {
      assert.notEqual(bytes, good, name);
      await writeFile(join(folder, `bad-${name}.pdf`), Buffer.from(bytes, 'latin1'));
    }
    const names = (await readdir(folder)).filter((n) => n.endsWith('.pdf'));
    const { stdout, error } = spawnSync('verapdf', ['--flavour', '2b', '--format', 'text', ...names.map((n) => join(folder, n))], { encoding: 'utf8', maxBuffer: 1e8 });
    assert.equal(error, undefined);
    for (const name of names) {
      const line = stdout.split('\n').find((l) => l.includes(name)) ?? '';
      assert.match(line, name.startsWith('good') ? /^PASS / : /^FAIL /, `${name}: ${line}`);
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
