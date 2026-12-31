/**
 * Small PDF documents for tests (specs/004-pdf-export, FR-012). All content is invented.
 */

import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { readFontMetrics } from '../../src/lib/foca/opentype.js';
import { ROOT } from '../conformance/fixtures.js';

/** Font that may be embedded. */
export const FONT = new Uint8Array(await readFile(`${ROOT}/vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf`));

/**
 * Makes a stream.
 * @param {string} entries Entries of the dictionary without Length.
 * @param {string|Uint8Array} data Data.
 * @returns {Buffer} Object.
 */
export function stream(entries, data) {
  const bytes = Buffer.from(data, 'latin1');
  return Buffer.concat([Buffer.from(`<<${entries}/Length ${bytes.length}>>\nstream\n`, 'latin1'), bytes, Buffer.from('\nendstream')]);
}

/**
 * Makes a stream with deflated data.
 * @param {string} entries Entries of the dictionary without Filter and Length.
 * @param {string|Uint8Array} data Data.
 * @returns {Buffer} Object.
 */
export const packed = (entries, data) => stream(`${entries}/Filter/FlateDecode`, deflateSync(Buffer.from(data, 'latin1')));

/**
 * Makes a PDF file.
 * @param {Record<number, string|Buffer>} objects Objects by number; 1 is the catalog.
 * @param {string} [trailer] Further entries of the trailer.
 * @returns {Uint8Array} File.
 */
export function pdfFile(objects, trailer = '') {
  const parts = [Buffer.from('%PDF-1.7\n')];
  const places = [];
  let at = parts[0].length;
  for (const [number, body] of Object.entries(objects)) {
    places[number] = at;
    const part = Buffer.concat([Buffer.from(`${number} 0 obj\n`), Buffer.from(body, 'latin1'), Buffer.from('\nendobj\n')]);
    parts.push(part);
    at += part.length;
  }
  const rows = Array.from(places, (p) => (p === undefined ? '0000000000 65535 f \n' : `${String(p).padStart(10, '0')} 00000 n \n`));
  parts.push(Buffer.from(`xref\n0 ${places.length}\n${rows.join('')}trailer\n<</Size ${places.length}/Root 1 0 R${trailer}>>\nstartxref\n${at}\n%%EOF\n`, 'latin1'));
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * Makes a PDF file in the way of version 1.5: objects in an object stream, places in a cross-reference stream.
 * @param {Record<number, string>} objects Objects by number, no streams; 1 is the catalog.
 * @param {Record<number, Buffer>} streams Streams by number.
 * @returns {Uint8Array} File.
 */
export function modernPdfFile(objects, streams) {
  const numbers = Object.keys(objects).map(Number);
  let head = '';
  let body = '';
  for (const n of numbers) { head += `${n} ${body.length} `; body += `${objects[n]} `; }
  const last = Math.max(...numbers, ...Object.keys(streams).map(Number));
  const all = { ...streams, [last + 1]: packed(`/Type/ObjStm/N ${numbers.length}/First ${head.length}`, head + body) };
  const parts = [Buffer.from('%PDF-1.7\n')];
  let at = parts[0].length;
  const row = (kind, second, third) => [kind, second >> 16, (second >> 8) & 255, second & 255, third];
  const rows = Array.from({ length: last + 3 }, () => row(0, 0, 0));
  numbers.forEach((n, i) => { rows[n] = row(2, last + 1, i); });
  for (const [n, part] of Object.entries(all)) {
    rows[n] = row(1, at, 0);
    parts.push(Buffer.from(`${n} 0 obj\n`), part, Buffer.from('\nendobj\n'));
    at = parts.reduce((sum, p) => sum + p.length, 0);
  }
  rows[last + 2] = row(1, at, 0);
  // Rows with the predictor "up", as most programs write them
  const coded = rows.flatMap((r, i) => [2, ...r.map((v, k) => (v - (i ? rows[i - 1][k] : 0)) & 255)]);
  parts.push(Buffer.from(`${last + 2} 0 obj\n`), packed(`/Type/XRef/Size ${last + 3}/W[1 3 1]/Root 1 0 R/DecodeParms<</Predictor 12/Columns 5>>`, Uint8Array.from(coded)),
    Buffer.from(`\nendobj\nstartxref\n${at}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(parts));
}

/**
 * Objects of an embedded TrueType font with WinAnsiEncoding.
 * @param {number} first Object number of the font; the descriptor and the font file get the next ones.
 * @param {string} [entries] Further entries of the font.
 * @returns {Record<number, string|Buffer>} Objects.
 */
export function fontObjects(first, entries = '/Encoding/WinAnsiEncoding') {
  const { cmap, advance, unitsPerEm } = readFontMetrics(FONT);
  const widths = Array.from({ length: 95 }, (_, i) => Math.round((advance(cmap.get(32 + i)) * 1000) / unitsPerEm));
  return {
    [first]: `<</Type/Font/Subtype/TrueType/BaseFont/ABCDEF+Demo/FirstChar 32/LastChar 126/Widths[${widths.join(' ')}]/FontDescriptor ${first + 1} 0 R${entries}>>`,
    [first + 1]: `<</Type/FontDescriptor/FontName/ABCDEF+Demo/Flags 32/FontBBox[-543 -303 1300 980]/ItalicAngle 0/Ascent 905/Descent -212/CapHeight 700/StemV 80/FontFile2 ${first + 2} 0 R>>`,
    [first + 2]: packed(`/Length1 ${FONT.length}`, FONT),
  };
}

/**
 * Makes a document with one page of 200 × 100 points that shows a text and an area.
 * @param {object} [more] Changes.
 * @param {string} [more.content] Operators.
 * @param {string} [more.page] Further entries of the page.
 * @param {string} [more.resources] Further resources; the font is F1 (object 5).
 * @param {string} [more.catalog] Further entries of the catalog.
 * @param {string} [more.trailer] Further entries of the trailer.
 * @param {Record<number, string|Buffer>} [more.objects] Further objects from 10 on, or others in their place.
 * @returns {Uint8Array} File.
 */
export function onePage({ content = 'q 1 0 0 rg 10 10 50 20 re f Q BT /F1 12 Tf 20 50 Td (Hello) Tj ET', page = '', resources = '', catalog = '', trailer = '', objects = {} } = {}) {
  return pdfFile({
    1: `<</Type/Catalog/Pages 2 0 R${catalog}>>`,
    2: '<</Type/Pages/Kids[3 0 R]/Count 1/MediaBox[0 0 200 100]>>',
    3: `<</Type/Page/Parent 2 0 R/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>${resources}>>${page}>>`,
    4: packed('', content),
    ...fontObjects(5),
    ...objects,
  }, trailer);
}
