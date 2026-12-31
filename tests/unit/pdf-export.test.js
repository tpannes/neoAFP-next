/** PDF export (specs/004-pdf-export): file structure, fonts, images, page content, and a sample file. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { exportPdf } from '../../src/lib/export/pdf/pdf-export.js';
import { PdfFile } from '../../src/lib/export/pdf/file.js';
import { typefaceOf } from '../../src/lib/export/pdf/typefaces.js';
import { plainJpeg, predicted } from '../../src/lib/export/pdf/images.js';
import { num, colorOperator } from '../../src/lib/export/pdf/syntax.js';
import { sfntOutlineReader } from '../../src/lib/foca/sfnt-outlines.js';
import { readFontMetrics } from '../../src/lib/foca/opentype.js';
import { createWorkspace } from '../../src/lib/workspace.js';
import { createBlobSource } from '../../src/lib/io/byte-source.js';
import { colorants, jpxFitsArchive, srgbProfile } from '../../src/lib/export/pdf/archive.js';
import { embeddingAllowed } from '../../src/lib/foca/opentype.js';
import { pdfFileName } from '../../src/viewer/components/pdf-dialog.js';

const ROOT = new URL('../../', import.meta.url);
const FONTS = { serif: 'FoxitSerif.pfb', 'sans-serif': 'LiberationSans-Regular.ttf', monospace: 'FoxitFixed.pfb' };
const substituteFont = async (family) => ({ name: family, bytes: new Uint8Array(await readFile(new URL(`vendor/pdfjs/standard_fonts/${FONTS[family]}`, ROOT))) });
const source = { call: () => { throw new Error('not expected'); }, substituteFont };

/** Reads a PDF by its cross-reference table; checks that each entry leads to its object. */
function readPdf(chunks) {
  const bytes = Buffer.concat(chunks);
  const text = bytes.toString('latin1');
  assert.match(text, /^%PDF-1\.7/);
  const start = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)[1]);
  assert.equal(text.slice(start, start + 4), 'xref');
  const size = Number(/^xref\s+0 (\d+)/.exec(text.slice(start))[1]);
  const entries = [...text.slice(start).matchAll(/^(\d{10}) (\d{5}) ([nf])/gm)];
  assert.equal(entries.length, size);
  const objects = new Map();
  entries.forEach(([, at, , kind], n) => {
    if (kind === 'f') return;
    const head = `${n} 0 obj`;
    assert.equal(text.slice(Number(at), Number(at) + head.length), head);
    const body = text.slice(Number(at) + head.length, text.indexOf('endobj', Number(at)));
    const length = /\/Length (\d+)/.exec(body);
    let data = null;
    if (length && body.includes('stream')) {
      const from = Number(at) + head.length + body.indexOf('stream') + 7;
      data = bytes.subarray(from, from + Number(length[1]));
      if (body.includes('/FlateDecode')) data = inflateSync(data);
    }
    objects.set(n, { dict: data ? body.slice(0, body.indexOf('stream')) : body, data });
  });
  const pages = [...objects.values()].filter((o) => /\/Type\s*\/Page\b/.test(o.dict));
  return { objects, pages, contents: pages.map((p) => objects.get(Number(/\/Contents (\d+)/.exec(p.dict)[1])).data.toString('latin1')), all: [...objects.values()] };
}

/** Exports pages given as lists of items (A4). */
async function exported(pages, more = {}) {
  const chunks = [];
  const report = await exportPdf({ pages: pages.map((_, i) => i + 1), source, sink: (b) => chunks.push(Buffer.from(b)),
    model: async (n) => ({ widthUnits: 11906, heightUnits: 16838, items: pages[n - 1] }), ...more });
  return { report, chunks, pdf: report && readPdf(chunks) };
}

const run = (text, more = {}) => ({ type: 'glyphRun', x: 1440, y: 1440, rotation: 0, color: '#000000', chars: [...text], text,
  dx: [...text].map((_, i) => i * 120), ids: [...text], font: { kind: 'substitute', family: 'sans-serif', size: 200, name: 'C0MISSING' }, ...more });
const box = (x, y, w, h) => [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];

test('numbers and colors are written short and without exponents', () => {
  assert.equal(num(1e-9), '0');
  assert.equal(num(-0.5), '-0.5');
  assert.equal(num(12), '12');
  assert.equal(colorOperator('#000000'), '0 g');
  assert.match(colorOperator('#ff0000', true), /RG$/);
});

test('file: many pages make a tree, equal streams are written once', async () => {
  const chunks = [];
  const file = new PdfFile((b) => chunks.push(Buffer.from(b)));
  const a = file.shared('', 'x'.repeat(500));
  assert.equal(file.shared('', 'x'.repeat(500)), a);
  assert.notEqual(file.shared('/Other true', 'x'.repeat(500)), a);
  for (let i = 0; i < 1000; i++) file.page(`/MediaBox[0 0 10 10]/Contents ${a} 0 R/Resources<<>>`);
  await file.finish();
  const { pages, objects, all } = readPdf(chunks);
  assert.equal(pages.length, 1000);
  assert.equal(objects.get(a).data.length, 500);
  assert.ok(all.some((o) => /\/Type\s*\/Pages/.test(o.dict) && /\/Count 1000\b/.test(o.dict)));
});

test('a page has the size of the AFP page in points, a huge one larger units', async () => {
  const { pdf } = await exported([[]]);
  assert.match(pdf.pages[0].dict, /\/MediaBox\[0 0 595\.3 841\.9\]/);
  const chunks = [];
  await exportPdf({ pages: [1], source, sink: (b) => chunks.push(Buffer.from(b)), model: async () => ({ widthUnits: 576000, heightUnits: 1440, items: [] }) });
  assert.match(readPdf(chunks).pages[0].dict, /\/UserUnit 2/);
});

test('text in a missing font: substitute font embedded, characters found by ToUnicode', async () => {
  const { report, pdf } = await exported([[run('Größe €')]]);
  assert.deepEqual(report.substituted, ['C0MISSING']);
  assert.deepEqual(report.failed, []);
  const cmap = pdf.all.find((o) => o.data?.includes('beginbf')).data.toString('latin1').toUpperCase();
  for (const c of 'Größe€') assert.ok(cmap.includes(c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')), c);
  assert.ok(pdf.all.some((o) => o.dict.includes('/FontFile2')));
  assert.match(pdf.contents[0], /TJ/);
});

test('the embedded font has the outlines and widths of its glyphs', async () => {
  for (const family of Object.keys(FONTS)) {
    const { pdf } = await exported([[run('AVi', { font: { kind: 'substitute', family, size: 200, name: 'X' } })]]);
    const face = typefaceOf('x', 'x', (await substituteFont(family)).bytes);
    const file = new Uint8Array(pdf.all.find((o) => o.data?.readUInt32BE(0) === 0x00010000).data);
    const reader = sfntOutlineReader(file);
    const metrics = readFontMetrics(file);
    ['A', 'V', 'i'].forEach((char, i) => {
      const shape = face.shape(face.glyphOf(char));
      const { path } = reader.outline(i + 1);
      const right = (p) => Math.max(...p.filter((c) => c[0] === 'M' || c[0] === 'L').map((c) => c[1]));
      assert.ok(Math.abs(right(path) / reader.unitsPerEm - right(shape.path) / face.unitsPerEm) < 0.002, `${family} ${char}`);
      assert.ok(Math.abs(metrics.advance(i + 1) / reader.unitsPerEm - shape.advance / face.unitsPerEm) < 0.001, `${family} ${char}`);
    });
  }
});

test('the substitute fonts have the characters of Western European text', async () => {
  for (const family of Object.keys(FONTS)) {
    const face = typefaceOf('x', 'x', (await substituteFont(family)).bytes);
    for (const c of 'AZaz09ÄÖÜäöüß€–—„“”‚‘’•…§°²³½éèêçñåøæŠž') assert.ok(face.shape(face.glyphOf(c))?.path.length, `${family} ${c}`);
  }
});

test('symbol fonts, accents and hidden characters are drawn as on the screen', async () => {
  const { bytes } = await substituteFont('sans-serif');
  const plain = typefaceOf('x', 'x', bytes);
  assert.equal(plain.glyphOf('a\u0301'), plain.glyphOf('á'));
  assert.equal(plain.glyphOf('ab'), null);
  // The same font with a character map from U+F020 on (platform 3, encoding 0) and glyphs from 3 on
  const symbol = bytes.slice();
  const view = new DataView(symbol.buffer);
  const entry = Array.from({ length: view.getUint16(4) }, (_, i) => 12 + 16 * i).find((at) => String.fromCharCode(...symbol.subarray(at, at + 4)) === 'cmap');
  const map = [0, 1, 3, 0, 0, 12, 4, 32, 0, 4, 4, 1, 0, 0xf07e, 0xffff, 0, 0xf020, 0xffff, (3 - 0xf020) & 0xffff, 1, 0, 0];
  map.forEach((v, i) => view.setUint16(view.getUint32(entry + 8) + 2 * i, v));
  assert.equal(typefaceOf('x', 'x', symbol).glyphOf('A'), 3 + 0x41 - 0x20);
  const { pdf } = await exported([[run('a\u00adb')]]);
  const cmap = pdf.all.find((o) => o.data?.includes('beginbf')).data.toString('latin1');
  assert.ok(!cmap.includes('<00AD>') && cmap.includes('<0062>'));
});

test('a TrueType font that cannot be read is reported as replaced', async () => {
  const font = { kind: 'truetype', ref: 't1', name: 'Broken', family: 'sans-serif', size: 200 };
  assert.deepEqual((await exported([[run('A', { font })], [run('B', { font })]])).report.substituted, ['Broken']);
});

test('the text of a glyph run can be searched also where its glyphs have no characters', async () => {
  const glyphs = (chars) => [run('fi', { glc: true, chars, ids: [7], dx: [0], font: { kind: 'outline', ref: 'g1', name: 'G', size: 200, glyphIds: true } })];
  const call = async () => ({ unitsPerEm: 1000, design: 'g', glyphs: [{ id: 7, path: box(0, 0, 500, 500), advance: 600 }] });
  assert.match((await exported([glyphs([''])], { source: { ...source, call } })).pdf.contents[0], /\/Span<<\/ActualText<FEFF00660069>>>BDC[\s\S]*ET\nEMC/);
  assert.doesNotMatch((await exported([glyphs(['fi'])], { source: { ...source, call } })).pdf.contents[0], /ActualText/);
});

test('an image that cannot be read is tried once and reported on every page', async () => {
  let tries = 0;
  const item = { type: 'pdf', objectRef: 'p1', rect: { x: 0, y: 0, width: 90, height: 90 } };
  const { report } = await exported([[item], [item], [item]], { source: { ...source, call: async () => { tries++; throw new Error('damaged'); } } });
  assert.equal(tries, 1);
  assert.deepEqual(report.failed.map((f) => f.page), [1, 2, 3]);
});

test('an overlay with a gradient is in the file once', async () => {
  const gradient = { kind: 'linear', p0: [0, 0], p1: [100, 0], outside: ['pad', 'pad'], stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] };
  const item = { type: 'path', commands: box(0, 0, 100, 100), fill: '#ff0000', stroke: null, lineWidth: 0, gradient, via: [{ type: 'overlay', fileId: 'f1', row: 5 }] };
  const { pdf } = await exported([[item], [item], [item]]);
  assert.equal(pdf.all.filter((o) => o.dict.includes('/Subtype/Form')).length, 1);
  assert.equal(pdf.all.filter((o) => o.dict.includes('/ShadingType')).length, 1);
});

test('raster fonts become Type 3 fonts with the dots of their glyphs', async () => {
  const glyph = { id: 'A', width: 10, height: 3, rowBytes: 2, bits: new Uint8Array([0xff, 0xc0, 0x80, 0x40, 0xff, 0xc0]), a: 1, baseOffset: 3, advance: 12 };
  const call = async (method, ref, ids) => { assert.equal(method, 'getGlyphs'); return { glyphs: ids.map(() => glyph), resolution: 240, design: 'd' }; };
  const items = [run('AA', { ids: ['A', 'A'], font: { kind: 'raster', ref: 'f1', name: 'C0R', size: 200 } })];
  const { report, pdf } = await exported([items], { source: { ...source, call } });
  assert.deepEqual(report.failed, []);
  const font = pdf.all.find((o) => o.dict.includes('/Type3'));
  assert.match(font.dict, /\/ToUnicode/);
  assert.equal(pdf.all.filter((o) => o.data?.includes(' d1')).length, 1);
});

test('a character that no font has is drawn by the source, or reported', async () => {
  const drawChar = () => ({ width: 8, height: 8, rowBytes: 1, bits: new Uint8Array(8).fill(0xff), a: 0, baseOffset: 8, advance: 10, emPels: 10 });
  assert.deepEqual((await exported([[run('漢')]], { source: { ...source, drawChar } })).report.failed, []);
  assert.deepEqual((await exported([[], [run('漢')]])).report.failed.map((f) => f.page), [2]);
});

test('a font or image that cannot be read does not stop the export', async () => {
  const items = [run('A', { font: { kind: 'outline', ref: 'f1', name: 'C0BAD', size: 200 } }),
    { type: 'image', imageRef: 'i1', rect: { x: 0, y: 0, width: 10, height: 10 }, clip: { x: 0, y: 0, width: 5, height: 5 } },
    { type: 'rule', x1: 0, y1: 0, x2: 100, y2: 0, thickness: 20, color: '#000000' }];
  const { report, pdf } = await exported([items]);
  assert.equal(report.failed.length, 2);
  assert.match(pdf.contents[0], / l S/);
  assert.equal(pdf.contents[0].match(/\bq\b/g), null, 'nothing is left of the clip of the lost image');
});

test('bilevel images are masks in their color, equal ones are in the file once', async () => {
  const px = { width: 9, height: 2, bilevel: { rowBytes: 2, bits: new Uint8Array([0xff, 0x80, 0x01, 0]) } };
  const image = (imageRef, imageColor) => ({ type: 'image', imageRef, imageColor, rect: { x: 0, y: 0, width: 90, height: 20 } });
  const { pdf } = await exported([[image('a', '#ff0000'), image('b', '#0000ff')]], { source: { ...source, call: async () => px } });
  const masks = pdf.all.filter((o) => o.dict.includes('/ImageMask true'));
  assert.equal(masks.length, 1);
  assert.deepEqual([...masks[0].data], [0xff, 0x80, 0x01, 0]);
  assert.match(pdf.contents[0], /1 0 0 rg[\s\S]*0 0 1 rg/);
});

test('pixels: gray images get one channel, transparent ones a soft mask', async () => {
  const rgba = new Uint8ClampedArray(64 * 64 * 4).map((_, i) => (i % 4 === 3 ? (i < 400 ? 0 : 255) : 90));
  const item = { type: 'image', imageRef: 'a', rect: { x: 0, y: 0, width: 90, height: 20 } };
  const { pdf } = await exported([[item]], { source: { ...source, call: async () => ({ width: 64, height: 64, rgba }) } });
  const images = pdf.all.filter((o) => o.dict.includes('/Subtype/Image'));
  assert.equal(images.length, 2);
  assert.ok(images.every((o) => o.dict.includes('/DeviceGray')));
  assert.equal(images.filter((o) => o.dict.includes('/SMask')).length, 1);
  assert.deepEqual([...predicted(new Uint8Array([1, 2, 3, 5]), 2)], [2, 1, 2, 2, 2, 3]);
});

test('JPEG data goes unchanged into the PDF only when every program shows it alike', () => {
  const segment = (marker, data) => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...data];
  const jfif = segment(0xe0, [...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const frame = (marker, colors) => segment(marker, [8, 0, 4, 0, 6, colors, ...Array(colors * 3).fill(1)]);
  const file = (...parts) => new Uint8Array([0xff, 0xd8, ...parts.flat(), ...segment(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 3, 0xff, 0xd9]);
  assert.deepEqual(plainJpeg(file(jfif, frame(0xc0, 3))), { width: 6, height: 4, components: 3, profile: null });
  assert.equal(plainJpeg(file(frame(0xc2, 1))).components, 1);
  assert.equal(plainJpeg(file(frame(0xc0, 3))), null, 'colors not named');
  assert.equal(plainJpeg(file(jfif, frame(0xc0, 4))), null, 'CMYK');
  assert.equal(plainJpeg(file(jfif, frame(0xc9, 3))), null, 'arithmetic coding');
  assert.equal(plainJpeg(file(jfif, frame(0xc0, 3)).subarray(0, -2)), null, 'cut off');
  const exif = segment(0xe1, [...Buffer.from('Exif\0\0MM\0*'), 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]);
  assert.equal(plainJpeg(file(jfif, exif, frame(0xc0, 3))), null, 'turned by EXIF');
  const profile = (number, icc) => file(jfif, segment(0xe2, [...Buffer.from('ICC_PROFILE\0'), ...(number === null ? [] : [number, 1]), ...icc]), frame(0xc0, 3));
  const icc = (major, minor) => { const p = srgbProfile(); p.set([major, minor], 8); return p; };
  assert.deepEqual(plainJpeg(profile(1, icc(2, 0x40))).profile, srgbProfile());
  assert.ok(plainJpeg(profile(1, icc(4, 0x40))).profile, 'version 4.4: PDF/A-2 allows all up to version 4');
  assert.equal(plainJpeg(profile(1, icc(5, 0))), null, 'version 5');
  assert.equal(plainJpeg(profile(0, icc(2, 0x40))), null, 'part 0');
  assert.equal(plainJpeg(profile(null, [])), null, 'part without number');
});

test('paths: patterns, gradients and opacity', async () => {
  const gradient = { kind: 'linear', p0: [0, 0], p1: [100, 0], outside: ['none', 'pad'], stops: [{ offset: 0, color: '#ff0000' }, { offset: 0.5, color: '#00ff00' }, { offset: 1, color: '#0000ff' }] };
  const path = (more) => ({ type: 'path', commands: box(0, 0, 200, 100), fill: '#ff0000', stroke: null, lineWidth: 0, ...more });
  const tile = { width: 40, height: 40, matrix: [1, 0, 0, 1, 7, 0], items: [path({ commands: box(0, 0, 20, 20) })] };
  const { report, pdf } = await exported([[path({ gradient }), path({ pattern: 9 }), path({ tile }), path({ opacity: 0.5 })]]);
  assert.deepEqual(report.failed, []);
  assert.ok(pdf.all.some((o) => o.dict.includes('/ShadingType 2') && o.dict.includes('/Extend[false true]') && o.dict.includes('/FunctionType 3')));
  assert.equal(pdf.all.filter((o) => o.dict.includes('/PatternType 1')).length, 2);
  assert.match(pdf.pages[0].dict, /\/ca 0\.5/);
});

test('an overlay does not take over the opacity of what was drawn before it', async () => {
  const path = (more) => ({ type: 'path', commands: box(0, 0, 200, 100), fill: '#ff0000', stroke: null, lineWidth: 0, ...more });
  const { pdf } = await exported([[path({ opacity: 0.25 }), path({ via: [{ type: 'overlay', fileId: 'f1', row: 5, name: 'O1' }] })]]);
  assert.match(pdf.contents[0], /\/A250 gs[\s\S]*\/A1000 gs[\s\S]*\/X\d+ Do/);
});

test('an overlay is one form on all pages; a preprinted form is multiplied with the page', async () => {
  const via = [{ type: 'overlay', fileId: 'f1', row: 5, name: 'O1' }];
  const rule = { type: 'rule', x1: 0, y1: 0, x2: 100, y2: 0, thickness: 20, color: '#000000' };
  const { pdf } = await exported([[{ ...rule, via }], [{ ...rule, via }], [{ ...rule, blend: 'multiply' }]]);
  const forms = pdf.all.filter((o) => o.dict.includes('/Subtype/Form'));
  assert.equal(forms.length, 2);
  assert.equal(forms.filter((o) => o.dict.includes('/Transparency')).length, 1);
  assert.match(pdf.pages[2].dict, /\/BM\/Multiply/);
});

test('placeholders are drawn and counted; the test print can be left out', async () => {
  const items = [{ type: 'placeholder', rect: { x: 100, y: 100, width: 2000, height: 900 }, resourceName: 'S1 LOGO', reason: 'missing' }, run('TEST', { testPrint: true })];
  const shown = await exported([items]);
  assert.equal(shown.report.placeholders, 1);
  assert.deepEqual(shown.report.substituted, ['C0MISSING']);
  assert.deepEqual((await exported([items], { hideTestPrint: true })).report.substituted, []);
});

test('a cancelled export ends without a report', async () => {
  let done = 0;
  const { report } = await exported([[], [], []], { progress: (n) => { done = n; }, cancelled: () => done === 1 });
  assert.equal(report, null);
  assert.equal(done, 1);
});

test('page ranges of a sample file: chosen pages in order, the same bytes each time', async () => {
  const workspace = createWorkspace();
  const name = 'neoAFP-Geschaeftsbrief.afp';
  await workspace.addFiles([createBlobSource(new Blob([await readFile(new URL(`samples/${name}`, ROOT))]), name)], 'file');
  const { id } = workspace.listDocuments()[0];
  const convert = async () => {
    const chunks = [];
    const report = await exportPdf({ pages: [2, 5], source: { ...source, call: (method, ...args) => workspace[method](...args) },
      sink: (b) => chunks.push(Buffer.from(b)), model: (n) => workspace.getRenderModel(id, n) });
    return { report, chunks };
  };
  const first = await convert();
  assert.deepEqual(first.report, { pages: 2, substituted: [], placeholders: 0, failed: [], drawn: [], restricted: [] });
  assert.equal(readPdf(first.chunks).pages.length, 2);
  assert.ok(Buffer.concat(first.chunks).equals(Buffer.concat((await convert()).chunks)));
});

test('the PDF is named after the AFP file and the pages', () => {
  assert.equal(pdfFileName('a/statement.afp', [1, 2, 3], 3), 'statement.pdf');
  assert.equal(pdfFileName('JOB1.Q01', [1, 2, 3, 7], 9), 'JOB1.Q01-p1-3_7.pdf');
  assert.equal(pdfFileName('a.AFP', Array.from({ length: 50 }, (_, i) => 2 * i + 1), 100), 'a-p1-99_50.pdf');
});

test('PDF/A-2b: metadata, color profile and identifier; plain PDF has none of them', async () => {
  const { chunks, pdf } = await exported([[run('A')]], { archive: true });
  const catalog = pdf.all.find((o) => o.dict.includes('/Type/Catalog')).dict;
  const metadata = pdf.objects.get(Number(/\/Metadata (\d+)/.exec(catalog)[1]));
  assert.ok(!metadata.dict.includes('/Filter'));
  assert.match(metadata.data.toString('utf8'), /<pdfaid:part>2<[\s\S]*<pdfaid:conformance>B<[\s\S]*<pdf:Producer>neoAFP</);
  assert.match(catalog, /\/S\/GTS_PDFA1/);
  assert.deepEqual(new Uint8Array(pdf.objects.get(Number(/\/DestOutputProfile (\d+)/.exec(catalog)[1])).data), srgbProfile());
  const id = (parts) => /\/ID\[<([0-9a-f]{32})><\1>\]/.exec(Buffer.concat(parts).toString('latin1'))?.[1];
  assert.ok(id(chunks));
  assert.notEqual(id((await exported([[run('B')]], { archive: true })).chunks), id(chunks));
  const plain = Buffer.concat((await exported([[run('A')]])).chunks).toString('latin1');
  assert.doesNotMatch(plain, /\/ID\[|\/Metadata|\/OutputIntents/);
});

test('PDF/A-2b: a tiny page gets the least size of 3 points', async () => {
  const { pdf } = await exported([[]], { archive: true, model: async () => ({ widthUnits: 20, heightUnits: 1440, items: [] }) });
  assert.match(pdf.pages[0].dict, /\/MediaBox\[0 0 3 72\]/);
});

test('the sRGB profile has the known colorants for D50 and a complete header', () => {
  const known = [[0.4361, 0.2225, 0.0139], [0.3851, 0.7169, 0.0971], [0.1431, 0.0606, 0.7141]];
  colorants().forEach((color, i) => color.forEach((v, k) => assert.ok(Math.abs(v - known[i][k]) < 2e-4, `${v}`)));
  const profile = Buffer.from(srgbProfile());
  assert.equal(profile.readUInt32BE(0), profile.length);
  assert.equal(profile.toString('latin1', 12, 24), 'mntrRGB XYZ ');
  assert.equal(profile.toString('latin1', 36, 40), 'acsp');
});

test('JPEG 2000 goes unchanged into PDF/A only with one plain color description', () => {
  const long = (v) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];
  const part = (type, data) => [...long(data.length + 8), ...Buffer.from(type), ...data];
  const file = (channels, ...boxes) => new Uint8Array([...part('jP  ', [13, 10, 135, 10]), ...part('ftyp', Buffer.from('jp2 \0\0\0\0jp2 ')),
    ...part('jp2h', [...part('ihdr', [...long(4), ...long(6), 0, channels, 7, 7, 0, 0]), ...boxes.flat()]), ...part('jp2c', [0xff, 0x4f])]);
  const color = (space) => part('colr', [1, 0, 0, ...long(space)]);
  assert.equal(jpxFitsArchive(file(3, color(16))), true);
  assert.equal(jpxFitsArchive(file(1, color(17))), true);
  assert.equal(jpxFitsArchive(file(4, color(12))), false, 'CMYK');
  assert.equal(jpxFitsArchive(file(2, color(17))), false, 'alpha');
  assert.equal(jpxFitsArchive(file(3, color(16), color(16))), false, 'two descriptions');
  assert.equal(jpxFitsArchive(file(3)), false, 'no description');
  assert.equal(jpxFitsArchive(new Uint8Array([0xff, 0x4f, 0xff, 0x51, ...Array(30).fill(0)])), false, 'bare codestream');
});

test('JPEG 2000 for PDF/A: color description and channels agree, the profile is complete, no sign', () => {
  const long = (v) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];
  const part = (type, data) => [...long(data.length + 8), ...Buffer.from(type), ...data];
  const file = (channels, bits, ...colr) => new Uint8Array([...part('jP  ', [13, 10, 135, 10]),
    ...part('jp2h', [...part('ihdr', [...long(4), ...long(6), 0, channels, bits, 7, 0, 0]), ...part('colr', colr)]), ...part('jp2c', [0xff, 0x4f])]);
  const icc = (space) => { const p = srgbProfile(); p.set(Buffer.from(space), 16); return p; };
  assert.equal(jpxFitsArchive(file(3, 7, 2, 0, 0, ...icc('RGB '))), true);
  assert.equal(jpxFitsArchive(file(3, 7, 2, 0, 0, ...icc('CMYK'))), false, 'CMYK profile');
  assert.equal(jpxFitsArchive(file(1, 7, 2, 0, 0, ...icc('RGB '))), false, 'RGB profile for gray');
  assert.equal(jpxFitsArchive(file(3, 7, 2, 0, 0, 1, 2, 3)), false, 'damaged profile');
  assert.equal(jpxFitsArchive(file(3, 7, 1, 0, 0, ...long(17))), false, 'gray for three channels');
  assert.equal(jpxFitsArchive(file(1, 7, 1, 0, 0, ...long(16))), false, 'sRGB for one channel');
  assert.equal(jpxFitsArchive(file(3, 0x87, 1, 0, 0, ...long(16))), false, 'values with sign');
});

test('a JP2 file goes unchanged into a plain PDF, a bare codestream is decoded', async () => {
  const jp2 = new Uint8Array([0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 13, 10, 135, 10, 1, 2, 3]);
  const item = { type: 'pdf', objectRef: 'f:1', rect: { x: 0, y: 0, width: 90, height: 20 } };
  const pixelsOf = async () => ({ width: 1, height: 1, rgba: new Uint8ClampedArray([9, 9, 9, 255]) });
  for (const [data, kept] of [[jp2, true], [new Uint8Array([0xff, 0x4f, 0xff, 0x51, 0, 41]), false]]) {
    const { pdf } = await exported([[item]], { source: { ...source, pixelsOf, call: async () => ({ data, width: 4, height: 4, filter: 'JPXDecode' }) } });
    assert.equal(pdf.all.some((o) => o.dict.includes('/JPXDecode')), kept);
    assert.equal(pdf.all.filter((o) => o.dict.includes('/Subtype/Image')).length, 1);
  }
});

test('the same page of an embedded PDF with and without white paper gives two images', async () => {
  const item = { type: 'pdf', objectRef: 'f:1', rect: { x: 0, y: 0, width: 90, height: 20 } };
  const pixelsOf = async ({ transparent }) => ({ width: 1, height: 1, rgba: new Uint8ClampedArray([9, 9, 9, transparent ? 0 : 255]) });
  const { pdf } = await exported([[item, { ...item, transparent: true }, item]], { source: { ...source, pixelsOf, call: async () => null } });
  const names = [...pdf.contents[0].matchAll(/\/(\w+) Do/g)].map(([, name]) => name);
  assert.equal(names.length, 3);
  assert.equal(names[0], names[2]);
  assert.notEqual(names[0], names[1]);
  assert.equal(pdf.all.filter((o) => o.dict.includes('/SMask')).length, 1);
});

test('the embedding rights of a font are read from its OS/2 table', async () => {
  const { bytes } = await substituteFont('sans-serif');
  assert.equal(embeddingAllowed(bytes), true);
  const table = Buffer.from(bytes).indexOf('OS/2', 0, 'latin1');
  const at = Buffer.from(bytes).readUInt32BE(table + 8) + 8;
  for (const [type, allowed] of [[2, false], [4, true], [8, true], [0x100, false], [0x200, false]]) {
    const changed = new Uint8Array(bytes);
    changed[at] = type >> 8;
    changed[at + 1] = type & 255;
    assert.equal(embeddingAllowed(changed), allowed, `${type}`);
    const call = async () => ({ fullName: 'Closed', design: 'c', bytes: changed });
    const items = [run('A', { font: { kind: 'truetype', ref: 'f', family: 'sans-serif', size: 200, name: 'Closed' } })];
    assert.deepEqual((await exported([items], { archive: true, source: { ...source, call } })).report.restricted, allowed ? [] : ['Closed']);
  }
});
