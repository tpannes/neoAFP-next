/**
 * PDF export (specs/004-pdf-export): writes pages of an AFP file as PDF 1.7 (ISO 32000-1), with text as
 * text, lines as lines and images in their own resolution. The pages are given as render models, the
 * same ones that the canvas draws. The design is that of afpkit (crates/afpkit-pdf).
 *
 * Fonts are always embedded; encryption, scripts, references to other files and LZW are never used. So
 * little is missing for PDF/A-2b (ISO 19005-2), which is written on request (archive.js).
 */

import { PdfFile } from './file.js';
import { PdfFonts } from './fonts.js';
import { Typefaces } from './typefaces.js';
import { PdfImages } from './images.js';
import { ContentWriter } from './content.js';

/**
 * Where the export gets what the render models only refer to.
 * @typedef {object} PdfSource
 * @property {(method: string, ...args: any[]) => Promise<any>|any} call Calls a workspace method (getGlyphs,
 *   getFontBytes, getImagePixels, getEncodedImage, getEmbeddedObjectBytes).
 * @property {(family: string) => Promise<{name: string, bytes: Uint8Array}|null>} [substituteFont] Font file for
 *   missing fonts: 'serif', 'sans-serif' or 'monospace'.
 * @property {(char: string, family: string) => Promise<object|null>|object|null} [drawChar] Draws a character that no font has:
 *   1-bit bitmap {width, height, rowBytes, bits, a, baseOffset, advance, emPels} in pels.
 * @property {(item: object) => Promise<{width: number, height: number, rgba: Uint8ClampedArray}|null>} [pixelsOf]
 *   Pixels of an image or PDF item that the library cannot decode.
 */

/**
 * What an export says about its result.
 * @typedef {object} PdfReport
 * @property {number} pages Number of pages.
 * @property {string[]} substituted Names of the missing or unreadable fonts that were replaced.
 * @property {number} placeholders Number of placeholders for objects that are missing or not supported.
 * @property {{page: number, reason: string}[]} failed What could not be written.
 * @property {{page: number, reason: string}[]} drawn Pages of embedded PDFs that became images.
 * @property {string[]} restricted PDF/A only: names of embedded fonts whose maker does not allow that.
 */

/**
 * Writes pages into a PDF file.
 * @param {object} o What to write.
 * @param {number[]} o.pages Page numbers in the order of the PDF.
 * @param {(page: number) => Promise<object>} o.model Gives the render model of a page.
 * @param {PdfSource} o.source Fonts and images.
 * @param {(bytes: Uint8Array) => void} o.sink Takes the bytes of the file in order.
 * @param {boolean} [o.archive] Write PDF/A-2b for long-term archiving.
 * @param {boolean} [o.hideTestPrint] Leave the test print out, as the viewer can.
 * @param {(done: number) => void} [o.progress] Told how many pages are written.
 * @param {() => boolean} [o.cancelled] Asked before each page; true ends the export.
 * @returns {Promise<PdfReport|null>} Report, or null when cancelled (the file is not complete then).
 */
export async function exportPdf({ pages, model, source, sink, archive = false, hideTestPrint = false, progress = null, cancelled = null }) {
  const file = new PdfFile(sink, archive);
  const fonts = new PdfFonts(file);
  const report = { pages: 0, substituted: new Set(), placeholders: 0, failed: [], drawn: [] };
  let current = 0;
  const typefaces = new Typefaces(source, archive);
  const writer = new ContentWriter({ file, fonts, typefaces, images: new PdfImages(file, source),
    failed: (item, reason) => report.failed.push({ page: current, reason }),
    drawn: (item, reason) => report.drawn.push({ page: current, reason }) });
  for (const page of pages) {
    if (cancelled?.()) return null;
    current = page;
    const shown = await model(page);
    const items = hideTestPrint ? shown.items.filter((i) => !i.testPrint) : shown.items;
    for (const item of items) {
      if (item.type === 'glyphRun' && item.font.kind === 'substitute') report.substituted.add(item.font.name);
      if (item.type === 'placeholder') report.placeholders++;
    }
    await writer.page({ ...shown, items });
    await file.flush();
    report.pages++;
    progress?.(report.pages);
  }
  if (cancelled?.()) return null;
  fonts.finish();
  await file.finish();
  return { ...report, substituted: [...new Set([...report.substituted, ...typefaces.unreadable])], restricted: [...typefaces.restricted] };
}
