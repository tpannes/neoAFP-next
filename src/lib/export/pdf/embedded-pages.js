/**
 * Pages of embedded PDFs in the exported file: as form XObjects (ISO 32000-1, 8.10) with their own text,
 * lines and images (FR-012 of specs/004-pdf-export). Pages that cannot be copied are left to the caller.
 */

import { PdfDocument } from '../../pdf/reader.js';
import { entriesText, valueText } from '../../pdf/syntax.js';
import { contentKey } from './file.js';
import { ArchiveCheck } from './page-archive.js';
import { Part, PageCopier } from './page-copy.js';
import { bytesOf } from './page-content.js';
import { nums } from './syntax.js';

/** Most documents that are kept open. */
const MOST_OPEN = 4;

/** Matrix that puts the shown area, turned clockwise, with its lower left corner at the origin. */
const UPRIGHT = {
  0: ([left, bottom]) => [1, 0, 0, 1, -left, -bottom],
  90: ([, bottom, right]) => [0, -1, 1, 0, -bottom, right],
  180: ([, , right, top]) => [-1, 0, 0, -1, right, top],
  270: ([left, , , top]) => [0, 1, -1, 0, top, -left],
};

/**
 * The embedded pages of an exported file.
 */
export class EmbeddedPages {
  /**
   * Begins without pages.
   * @param {import('./file.js').PdfFile} file File.
   * @param {import('./pdf-export.js').PdfSource} source Where the PDFs come from.
   */
  constructor(file, source) {
    this.file = file;
    this.source = source;
    this.check = new ArchiveCheck();
    /** @type {Map<string, {key: string, copier: PageCopier|null, reason?: string}>} Open documents by reference. */
    this.open = new Map();
    /** @type {Map<string, {ref?: number, size?: number[], reason?: string}>} Pages by document, number, box and paper. */
    this.known = new Map();
  }

  /**
   * Gives the page of an item as a form, writing it when it is new.
   * @param {object} item Item of type 'pdf'.
   * @returns {Promise<{ref?: number, size?: number[], reason?: string}>} Object number and size in points, or
   *   the reason why the page cannot be copied.
   */
  async form(item) {
    const { key, copier, reason } = await this.#document(item.objectRef);
    const page = `${key}|${item.pageNumber ?? 1}|${item.box}|${Boolean(item.transparent)}`;
    if (!this.known.has(page)) {
      let form;
      try {
        if (!copier) throw new RangeError(reason);
        const copy = await copier.page(item.pageNumber ?? 1, item.box);
        if (this.file.archive) this.check.check(copy);
        form = this.#write(copy, !item.transparent);
      } catch (error) {
        form = { reason: String(error?.message ?? error) };
      }
      this.known.set(page, form);
    }
    return this.known.get(page);
  }

  /**
   * Opens a document, or gives the open one. Equal documents have the same key.
   * @param {string} ref Reference of the object.
   * @returns {Promise<{key: string, copier: PageCopier|null, reason?: string}>} Document.
   */
  async #document(ref) {
    let entry = this.open.get(ref);
    if (!entry) {
      let key = ref;
      try {
        const { bytes } = await this.source.call('getEmbeddedObjectBytes', ref);
        key = contentKey('', bytes);
        entry = [...this.open.values()].find((e) => e.key === key) ?? { key, copier: new PageCopier(await PdfDocument.open(bytes), this.file.archive) };
      } catch (error) {
        entry = { key, copier: null, reason: String(error?.message ?? error) };
      }
    }
    this.open.delete(ref);
    this.open.set(ref, entry);
    if (this.open.size > MOST_OPEN) this.open.delete(this.open.keys().next().value);
    return entry;
  }

  /**
   * Writes a part with those in it, unless the file has the same already.
   * @param {Part} part Part.
   * @returns {string} Reference to it.
   */
  #part(part) {
    if (part.number === null) {
      const entries = entriesText(part.dict, (value) => this.#part(value));
      part.number = part.data ? this.file.shared(entries, part.data) : this.file.sharedObject(`<<${entries}>>`);
    }
    return `${part.number} 0 R`;
  }

  /**
   * Writes a copied page as a form.
   * @param {import('./page-copy.js').PageCopy} copy Page.
   * @param {boolean} opaque Give it white paper.
   * @returns {{ref: number, size: number[]}} Object number and size in points.
   */
  #write({ content, resources, group, mixes, area, rotation }, opaque) {
    const text = (value) => valueText(value, (part) => this.#part(part));
    const [width, height] = [area[2] - area[0], area[3] - area[1]];
    // Pages are isolated groups (11.4.7); that only matters where something is transparent.
    const space = group?.get('CS') ?? '/DeviceRGB';
    const mixed = mixes ? `/Group<</S/Transparency/I true/CS ${text(space)}${group?.has('K') ? `/K ${text(group.get('K'))}` : ''}>>` : '';
    const paper = opaque ? `1 g ${nums([area[0], area[1], width, height], 4)} re f 0 g\n` : '';
    const data = new Uint8Array(paper.length + content.length);
    data.set(bytesOf(paper));
    data.set(content, paper.length);
    const ref = this.file.shared(`/Type/XObject/Subtype/Form/BBox[${nums(area, 4)}]/Matrix[${nums(UPRIGHT[rotation](area), 4)}]${mixed}/Resources${text(resources)}`, data);
    return { ref, size: rotation % 180 ? [height, width] : [width, height] };
  }
}
