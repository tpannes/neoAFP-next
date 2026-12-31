/** Pages of embedded PDFs in the PDF export (specs/004-pdf-export, FR-012): reading, copying, and what is refused. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { exportPdf } from '../../src/lib/export/pdf/pdf-export.js';
import { PageCopier } from '../../src/lib/export/pdf/page-copy.js';
import { ArchiveCheck } from '../../src/lib/export/pdf/page-archive.js';
import { PdfDocument } from '../../src/lib/pdf/reader.js';
import { END, PdfReader, PdfRef, PdfString, TWICE, latin1, valueText } from '../../src/lib/pdf/syntax.js';
import { undo, verified } from '../../src/lib/pdf/filters.js';
import { fontObjects, modernPdfFile, onePage, packed, pdfFile, stream } from '../helpers/pdf-documents.js';

const bytes = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const value = (text) => new PdfReader(bytes(text)).value();

/** Exports pages with PDF pages on them, given as [document, more entries of the item]. */
async function exported(pages, { archive = false } = {}) {
  const chunks = [];
  const docs = [];
  const items = pages.map((list) => list.map(([doc, more]) => {
    if (!docs.includes(doc)) docs.push(doc);
    return { type: 'pdf', objectRef: `f:${docs.indexOf(doc)}`, pageNumber: 1, rotation: 0, rect: { x: 0, y: 0, width: 4000, height: 2000 }, ...more };
  }));
  const report = await exportPdf({ pages: pages.map((_, i) => i + 1), archive, sink: (b) => chunks.push(Buffer.from(b)), model: async (n) => ({ widthUnits: 11906, heightUnits: 16838, items: items[n - 1] }),
    source: { call: async (method, ref) => (method === 'getEmbeddedObjectBytes' ? { format: 'pdf', bytes: docs[Number(ref.slice(2))] } : null), substituteFont: async () => null,
      pixelsOf: async () => ({ width: 1, height: 1, rgba: new Uint8ClampedArray([9, 9, 9, 255]) }) } });
  const file = await PdfDocument.open(new Uint8Array(Buffer.concat(chunks)));
  const objects = [...file.places].filter(([, place]) => place).map(([number]) => file.get(new PdfRef(number, 0)));
  const forms = objects.filter((o) => o?.dict?.get('Subtype') === '/Form');
  return { report, file, objects, forms, text: Buffer.concat(chunks).toString('latin1'), content: async (form) => latin1(await file.unpacked(form, 1e7)) };
}

/** Why a document is not copied; null if it is. */
async function refusal(doc, archive = false) {
  try {
    const page = await new PageCopier(await PdfDocument.open(doc), archive).page(1);
    if (archive) new ArchiveCheck().check(page);
    return null;
  } catch (error) {
    assert.ok(error instanceof RangeError, error.stack);
    return error.message;
  }
}

test('syntax: values are read and written again', () => {
  assert.equal(valueText(value('<</A[1 -.5 +3. true null]/B#20C(a\\(b\\)\\101\\n(x))/D<48 65 6>/E/F>>')), '<</A [1 -0.5 3 true null]/B#20C <61286229410A287829>/D (He`)/E /F>>');
  assert.equal(value('(a\\\r\nb\r\nc\\8)').bytes, 'ab\nc8');
  assert.deepEqual(value('% comment\n12 0 R'), new PdfRef(12, 0));
  assert.equal(new PdfReader(bytes('12 0 R'), 0, false).value(), 12);
  assert.equal(value('<</A 1/A 2>>').get('A'), TWICE);
  assert.equal(value(' '), END);
  assert.equal(valueText(1e-7), '0.0000001');
  assert.equal(valueText(new PdfString('\xff')), '<FF>');
  for (const damaged of ['(abc', '<41', '<4x>', '[1', '<</A>>', '1-2', '--1', `${'['.repeat(100)}`, '1'.repeat(30), '{']) assert.throws(() => value(damaged), RangeError, damaged);
});

test('filters: data is unpacked, damaged or too large data is refused', async () => {
  const text = async (name, data, parameters = null, limit = 1e6) => latin1(await undo(name, parameters, data, limit));
  assert.equal(await text('/ASCIIHexDecode', bytes('48 65 6C6c 6F>')), 'Hello');
  assert.equal(await text('/ASCII85Decode', bytes('87cUR z DZ~>')), 'Hell\0\0\0\0o');
  assert.equal(await text('/RunLengthDecode', Uint8Array.of(1, 65, 66, 254, 67, 128, 9)), 'ABCCC');
  // The example of 7.4.4.2
  assert.deepEqual([...await undo('/LZWDecode', null, Uint8Array.of(0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01), 100)], [45, 45, 45, 45, 45, 65, 45, 45, 45, 66]);
  const data = deflateSync(Buffer.from('Hello'.repeat(100)));
  const longer = new Uint8Array([...data, 1, 2]);
  assert.equal(await text('/FlateDecode', longer), 'Hello'.repeat(100));
  assert.equal((await verified('/FlateDecode', longer, 1e6)).length, data.length);
  assert.equal(await text('/FlateDecode', deflateSync(Buffer.from([1, 1, 1, 2, 1, 1])), new Map([['Predictor', 15], ['Columns', 2]])), '\x01\x02\x02\x03');
  await assert.rejects(undo('/FlateDecode', null, data, 100), /too large/);
  await assert.rejects(undo('/FlateDecode', null, longer, 100), /too large/);
  await assert.rejects(undo('/FlateDecode', null, data.subarray(0, 9), 1e6), /cannot be read/);
  await assert.rejects(undo('/LZWDecode', null, Uint8Array.of(0x80, 0x0b, 0x60), 100), /cannot be read/);
  await assert.rejects(undo('/RunLengthDecode', null, Uint8Array.of(5, 65), 100), /cannot be read/);
  await assert.rejects(undo('/Crypt', null, data, 100), /filter Crypt/);
});

test('reader: classic files, files with object streams, and later changes', async () => {
  const objects = { 1: '<</Type/Catalog/Pages 2 0 R>>', 2: '<</Kids[3 0 R 4 0 R]/Rotate 90>>', 3: '<</Contents 5 0 R/MediaBox[0 0 9 9]>>', 4: '<</Kids[3 0 R]>>' };
  const modern = await PdfDocument.open(modernPdfFile({ ...objects, 4: '<</Contents 5 0 R>>' }, { 5: packed('', '0 0 9 9 re f') }));
  assert.equal(modern.pages.length, 2);
  assert.equal(modern.pages[0].inherited.get('Rotate'), 90);
  assert.equal(latin1(await modern.unpacked(modern.get(modern.pages[1].dict.get('Contents')), 100)), '0 0 9 9 re f');
  // A page tree with a page twice, also in a circle, is refused.
  await assert.rejects(PdfDocument.open(pdfFile({ ...objects, 5: packed('', '') })), /page tree/);
  const old = pdfFile({ ...objects, 4: '<<>>', 5: packed('', '') });
  const changed = latin1(old);
  const start = /startxref\n(\d+)/.exec(changed)[1];
  const object = '4 0 obj\n<</Rotate 180>>\nendobj\n';
  const table = `xref\n4 1\n${String(old.length).padStart(10, '0')} 00000 n \ntrailer\n<</Size 6/Root 1 0 R/Prev ${start}>>\nstartxref\n${old.length + object.length}\n%%EOF`;
  assert.equal((await PdfDocument.open(bytes(changed + object + table))).pages[1].inherited.get('Rotate'), 180);
});

test('a page goes into the PDF as it is: text, font and lines, no image', async () => {
  const { report, forms, objects, content, text } = await exported([[[onePage()]]]);
  assert.deepEqual([report.drawn, report.failed], [[], []]);
  assert.equal(forms.length, 1);
  assert.match(await content(forms[0]), /^1 g 0 0 200 100 re f 0 g\nq\n1 0 0 rg\n10 10 50 20 re\nf\nQ\nBT\n\/F1 12 Tf\n20 50 Td\n\(Hello\) Tj\nET$/);
  assert.ok(objects.some((o) => o?.get?.('FontFile2')));
  assert.ok(!text.includes('/Subtype/Image'));
  // 4000 × 2000 page units are 200 × 100 points: the page has its own size.
  const { file } = await exported([[[onePage()]]]);
  const page = latin1(await file.unpacked(file.get(file.pages[0].dict.get('Contents')), 1e6));
  assert.match(page, /0 g 0 G 1 w 0 J 0 j \[\]0 d\n20 0 0 -20 0 2000 cm \/\w+ Do/);
});

test('scripts, links, metadata and what no operator names stay behind', async () => {
  const doc = onePage({ catalog: '/OpenAction<</S/JavaScript/JS(app.alert)>>/Names 11 0 R/AcroForm<</Fields[]>>', trailer: '/Info<</Author(Somebody)>>',
    page: '/Annots[<</Subtype/Link/Rect[0 0 9 9]/A<</S/URI/URI(https://example.com)>>>>]/AA 10 0 R/Metadata 10 0 R/PieceInfo<</Tool 1>>', resources: '/XObject<</Unused 12 0 R>>/Properties<</P<</ActualText(Hi)/Secret(x)>>>>',
    content: '/Span/P BDC 0 0 9 9 re f EMC /Artifact<</Attached[/Top]>>BDC EMC BT /F1 9 Tf (A) Tj ET',
    objects: { 10: packed('/Private true', 'secret'), 11: '<</EmbeddedFiles 10 0 R>>', 12: stream('/Type/XObject/Subtype/Image/Secret true', 'x') } });
  const { text, forms, content } = await exported([[[doc]]]);
  assert.match(await content(forms[0]), /\/Span <<\/ActualText \(Hi\)>> BDC\n[\s\S]*\/Artifact BMC\nEMC/);
  for (const word of ['JavaScript', 'URI', 'Private', 'PieceInfo', 'Secret', 'Somebody', 'EmbeddedFiles', 'Unused', 'Annots']) assert.ok(!text.includes(word), word);
});

test('the shown area, turned pages, and pages beyond the last one', async () => {
  const doc = (page) => onePage({ page });
  const turned = [[0, [1, 0, 0, 1, -20, -10]], [90, [0, -1, 1, 0, -10, 120]], [-180, [-1, 0, 0, -1, 120, 60]], [270, [0, 1, -1, 0, 60, -20]], [45, [1, 0, 0, 1, -20, -10]]];
  for (const [rotate, matrix] of turned) {
    const { forms, file } = await exported([[[doc(`/CropBox[0 0 9 9]/Rotate ${rotate}`), { pageNumber: 7, box: [20, 10, 120, 60] }]]]);
    assert.deepEqual(forms[0].dict.get('BBox'), [20, 10, 120, 60]);
    assert.deepEqual(forms[0].dict.get('Matrix'), matrix);
    const page = latin1(await file.unpacked(file.get(file.pages[0].dict.get('Contents')), 1e6));
    const [w, h] = rotate % 180 === 0 || rotate === 45 ? [100, 50] : [50, 100];
    assert.ok(page.includes(`${4000 / w} 0 0 ${-2000 / h} 0 2000 cm`), `${rotate}`);
  }
  // Without a box the media box counts; two boxes of a page are two forms.
  const { forms } = await exported([[[doc('/CropBox[0 0 9 9]')], [doc('/CropBox[0 0 9 9]'), { box: [0, 0, 9, 9] }]]]);
  assert.deepEqual(forms.map((f) => f.dict.get('BBox')), [[0, 0, 200, 100], [0, 0, 9, 9]]);
  assert.match(await refusal(doc('/MediaBox[0 0 0 9]')), /smaller than a point/);
  assert.match(await refusal(doc('/MediaBox[0 0 9]')), /damaged size/);
});

test('equal pages, documents and fonts are in the file once', async () => {
  const two = pdfFile({ 1: '<</Type/Catalog/Pages 2 0 R>>', 2: '<</Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 200 100]/Resources<</Font<</F1 5 0 R>>>>>>', 3: '<</Contents 8 0 R>>', 4: '<</Contents 9 0 R>>', ...fontObjects(5),
    8: packed('', 'BT /F1 9 Tf (One) Tj ET'), 9: packed('', 'BT /F1 9 Tf (Two) Tj ET') });
  const { forms, objects } = await exported([[[two], [two, { pageNumber: 2 }]], [[two.slice()], [two, { rect: { x: 5, y: 5, width: 50, height: 50 } }]]]);
  assert.equal(forms.length, 2);
  assert.equal(objects.filter((o) => o?.get?.('Type') === '/Font').length, 1);
  assert.equal(objects.filter((o) => o?.dict?.get('Length1')).length, 1);
  // With and without white paper they differ.
  assert.equal((await exported([[[two], [two, { transparent: true }]]])).forms.length, 2);
});

test('transparency: only pages that use it become a group', async () => {
  const state = (entries) => onePage({ content: '/G gs 0 0 9 9 re f', resources: `/ExtGState<</G<<${entries}>>>>`, page: '/Group<</S/Transparency/CS/DeviceRGB/K true>>' });
  assert.equal((await exported([[[state('/ca 1/BM/Normal/SMask/None')]]])).forms[0].dict.has('Group'), false);
  const group = (await exported([[[state('/ca .5')]]])).forms[0].dict.get('Group');
  assert.deepEqual([group.get('I'), group.get('CS'), group.get('K')], [true, '/DeviceRGB', true]);
  assert.ok((await exported([[[state('/BM/Multiply')]]])).forms[0].dict.has('Group'));
});

test('images: packed data stays, inline images are found by their data', async () => {
  const jpeg = '\xff\xd8 EI \xff\xd9';
  const image = (filter, data) => onePage({ content: 'q 9 0 0 9 0 0 cm /I Do Q', resources: '/XObject<</I 10 0 R>>',
    objects: { 10: stream(`/Type/XObject/Subtype/Image/Width 2/Height 2/BitsPerComponent 8/ColorSpace/DeviceGray/Filter${filter}`, data) } });
  const find = async (doc) => (await exported([[[doc]]])).objects.find((o) => o?.dict?.get('Subtype') === '/Image');
  const kept = await find(image('/DCTDecode', jpeg));
  assert.deepEqual([kept.dict.get('Filter'), latin1(kept.data)], ['/DCTDecode', jpeg]);
  assert.equal((await find(image('[/ASCIIHexDecode/DCTDecode]', 'FFD8 2045 4920 FFD9>'))).dict.get('Filter'), '/DCTDecode');
  const inline = async (text) => { const { forms, content } = await exported([[[onePage({ content: text })]]]); return forms.length ? content(forms[0]) : null; };
  assert.match(await inline('q BI/W 2/H 2/BPC 8/CS/G ID a EI EI Q'), /^BI \/Width 2 \/Height 2 \/BitsPerComponent 8 \/ColorSpace \/DeviceGray ID a EI\nEI\nQ$/m);
  const data = latin1(deflateSync(Buffer.from('abcd')));
  assert.ok((await inline(`BI/W 2/H 2/BPC 8/CS/G/F/Fl ID ${data}\nEI 0 0 9 9 re f`)).includes(`/Filter /FlateDecode ID ${data}\nEI\n0 0 9 9 re`));
  assert.ok((await inline(`BI/W 2/H 2/BPC 8/CS/G/F/DCT ID ${jpeg}\nEI`)).includes(jpeg));
  assert.equal(await inline('BI/W 9/H 9/BPC 8/CS/G ID ab EI'), null);
  assert.equal(await inline('BI/W 2/H 2/BPC 8/CS/G/L 4 ID abcd EI'), null);
});

test('what a page leaves open is closed', async () => {
  const { forms, content } = await exported([[[onePage({ content: 'Q EMC q q /A BMC BT 1 0 0 RG' })]]]);
  assert.match(await content(forms[0]), /0 g\nq\nq\n\/A BMC\nBT\n1 0 0 RG\nET\nEMC\nQ\nQ$/);
});

test('pages that cannot be copied completely become images, with the reason', async () => {
  const cases = {
    'the document is encrypted': { trailer: '/Encrypt<</Filter/Standard>>' },
    'it has layers': { content: '/OC/L BDC EMC' },
    'it has a visible annotation or form field': { page: '/Annots[<</Subtype/Widget/AP<<>>>>]' },
    'font Other is not embedded': { objects: { 5: '<</Type/Font/Subtype/TrueType/BaseFont/Other>>' } },
    'it has an unknown operator foo': { content: '1 foo' },
    'it has an operator re with wrong operands': { content: '1 2 3 re' },
    'it has a transfer function': { content: '/G gs', resources: '/ExtGState<</G<</TR 10 0 R>>>>', objects: { 10: '<</FunctionType 2>>' } },
    'it sets a font in a graphics state': { content: '/G gs', resources: '/ExtGState<</G<</Font[5 0 R 9]>>>>' },
    'its XObject X is missing': { content: '/X Do' },
    'it has PostScript or an unknown object': { content: '/X Do', resources: '/XObject<</X 10 0 R>>', objects: { 10: stream('/Subtype/PS', '') } },
    'it has PostScript or a page of another file': { content: '/X Do', resources: '/XObject<</X 10 0 R>>', objects: { 10: stream('/Subtype/Form/BBox[0 0 9 9]/Ref<<>>', '') } },
    'its objects refer to each other in a circle': { content: '/X Do', resources: '/XObject<</X 10 0 R>>', objects: { 10: stream('/Subtype/Form/BBox[0 0 9 9]/Resources<</XObject<</X 10 0 R>>>>', '/X Do') } },
    'it has data in another file': { content: '/X Do', resources: '/XObject<</X 10 0 R>>', objects: { 10: stream('/Subtype/Image/F(other)', '') } },
    'it has data with the filter Crypt': { objects: { 4: stream('/Filter/Crypt', '') } },
    'it has a text without a font': { content: 'BT (A) Tj ET' },
    'it has operands without an operator': { content: '1 2' },
  };
  for (const [reason, more] of Object.entries(cases)) assert.equal(await refusal(onePage(more)), reason);
  const { report, forms, objects } = await exported([[], [[onePage(cases['it has layers'])], [bytes('no PDF')]]]);
  assert.deepEqual(report.drawn, [{ page: 2, reason: 'it has layers' }, { page: 2, reason: 'the document has a damaged header' }]);
  assert.deepEqual([forms.length, objects.some((o) => o?.dict?.get('Subtype') === '/Image')], [0, true]);
});

test('invisible text and the standard fonts need no font data, for PDF/A the visible ones do', async () => {
  const font = (name) => ({ objects: { 5: `<</Type/Font/Subtype/Type1/BaseFont/${name}/Encoding/WinAnsiEncoding/FirstChar 65/LastChar 65/Widths[600]>>` } });
  assert.equal(await refusal(onePage({ ...font('Helvetica-Bold') })), null);
  assert.match(await refusal(onePage({ ...font('Helvetica-Bold') }), true), /Helvetica-Bold is not embedded/);
  for (const archive of [false, true]) assert.equal(await refusal(onePage({ ...font('Other'), content: 'BT 3 Tr /F1 9 Tf (A) Tj ET' }), archive), null);
});

test('large and deeply nested documents end soon', async () => {
  const forms = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [10 + i, stream(`/Subtype/Form/BBox[0 0 9 9]/Resources<</XObject<</X ${11 + i} 0 R>>>>`, '/X Do')]));
  assert.match(await refusal(onePage({ content: '/X Do', resources: '/XObject<</X 10 0 R>>', objects: { ...forms, 90: stream('/Subtype/Form/BBox[0 0 9 9]', '') } })), /nested too deeply/);
  assert.match(await refusal(onePage({ objects: { 4: packed('', Buffer.alloc(140_000_000, 32)) } })), /too large/);
  // Many inline images that never end
  assert.match(await refusal(onePage({ content: `BI/W 9/H 9/BPC 8/CS/G/F/Fl ID ${'x EI '.repeat(200_000)}` })), /cannot be read/);
});

test('PDF/A: what the standard does not allow becomes an image', async () => {
  assert.equal(await refusal(onePage(), true), null);
  const shown = (resources, objects = {}, content = '0 0 9 9 re f') => ({ content, resources, objects });
  const image = (entries) => shown('/XObject<</I 10 0 R>>', { 10: stream(`/Subtype/Image/Width 1/Height 1${entries}`, 'a') }, '/I Do');
  const state = (entries) => shown(`/ExtGState<</G<<${entries}>>>>`, {}, '/G gs');
  const space = (text, objects) => shown(`/ColorSpace<</C ${text}>>`, objects, '/C cs');
  const font = (entries) => ({ objects: fontObjects(5, entries) });
  const cases = [
    ['CMYK', { content: '0 0 0 1 k' }], ['CMYK', { content: '/DeviceCMYK cs' }], ['CMYK', space('[/Indexed/DeviceCMYK 0(abcd)]')], ['CMYK', { content: 'BI/W 1/H 1/BPC 8/CS/CMYK ID abcd EI' }],
    ['rendering intent', { content: '/Other ri' }], ['rendering intent', state('/RI/Other')], ['levels', { content: 'q '.repeat(25) }], ['large numbers', { content: '3000000000 w' }],
    ['names', { content: `/${'A'.repeat(130)} BMC EMC` }], ['names', { content: '/#FF BMC EMC' }], ['long strings', { content: `BT /F1 9 Tf 3 Tr (${'A'.repeat(33000)}) Tj ET` }],
    ['mix colors', state('/BM/Other')], ['damaged masks', shown('/ExtGState<</G<</SMask<</S/Alpha/G 10 0 R>>>>>>', { 10: stream('/Subtype/Form/BBox[0 0 9 9]', '') }, '/G gs')], ['number of bits', image('/BitsPerComponent 3/ColorSpace/DeviceGray')],
    ['color space of an image', image('/BitsPerComponent 8')], ['several bits', image('/ImageMask true/BitsPerComponent 8')], ['smoothed', { content: 'BI/W 1/H 1/BPC 8/CS/G/I true ID a EI' }],
    ['color profile', space('[/ICCBased 10 0 R]', { 10: stream('/N 3', 'x'.repeat(200)) })], ['colorants', space('[/DeviceN[/Gold]/DeviceRGB 10 0 R]', { 10: '<</FunctionType 2/Domain[0 1]/N 1>>' })],
    ['encoding of a TrueType', font('')], ['encoding of a TrueType', font('/Encoding<</BaseEncoding/WinAnsiEncoding/Differences[65/Foo]>>')],
  ];
  for (const [reason, more] of cases) assert.match(await refusal(onePage(more), true) ?? 'allowed', new RegExp(reason), JSON.stringify(more).slice(0, 200));
  // Characters that are not in the font, and other widths than in it
  const widths = (change) => { const objects = fontObjects(5); objects[5] = change(objects[5]); return onePage({ objects }); };
  // The width of a character that is not shown does not matter.
  assert.equal(await refusal(widths((f) => f.replace(/\d+\]/, '9]')), true), null);
  assert.match(await refusal(widths((f) => f.replace(/(Widths\[(?:\d+ ){40})\d+/, '$19')), true), /character 72 of font ABCDEF\+Demo has another width/);
  assert.match(await refusal(widths((f) => f.replace('LastChar 126', 'LastChar 127')), true), /number of widths/);
  assert.match(await refusal(onePage({ content: 'BT /F1 9 Tf (\\001) Tj ET' }), true), /character 1 is missing/);
});

test('PDF/A: a spot color has one definition in the whole file', async () => {
  const spot = (color) => onePage({ content: '/C cs 1 scn 0 0 9 9 re f', resources: '/ColorSpace<</C[/Separation/Gold/DeviceRGB 10 0 R]>>', objects: { 10: `<</FunctionType 2/Domain[0 1]/C0[1 1 1]/C1[${color}]/N 1>>` } });
  const { report } = await exported([[[spot('1 .8 0')]], [[spot('1 .8 0'), { transparent: true }]], [[spot('.9 .8 0')]]], { archive: true });
  assert.deepEqual(report.drawn, [{ page: 3, reason: 'PDF/A does not allow a spot color with several definitions' }]);
});
