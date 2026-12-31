/**
 * Workspace: the set of files the user has opened, and the main entry point of the library.
 *
 * Adding files classifies each one by content and indexes its structured fields. Problems never
 * make `addFiles` fail: they become diagnostics and file kinds (contracts/library-api.md).
 * Later user stories extend the workspace with pages, structure, resources and search.
 */

import { buildFieldIndex } from './modca/field-index.js';
import { sniffFile, classifyIndex } from './modca/classify.js';
import { idToHex } from './modca/reader.js';
import { lookupField } from './modca/registry/index.js';
import './modca/registry/modca-fields.js';
import './modca/registry/field-decoders.js';
import { DiagnosticCollector } from './diagnostics.js';
import { listCodePages as catalog } from './codepages/index.js';
import { ResourceCatalog } from './resources/resolver.js';
import { FontManager, rasterGlyphs, fontBytesOf } from './render/fonts.js';
import { renderPage, readEnvironment, renderContent, readObjectArea } from './render/page-renderer.js';
import { markTestPrint } from './render/test-print.js';
import { readDocument, readPage } from './modca/document-model.js';
import { readFormDefinition } from './formdef/formdef.js';
import { isSystemFile } from './io/system-files.js';
import { createBlobSource } from './io/byte-source.js';
import { buildSheetModel, printInfoOf } from './formdef/sheets.js';
import { pageWords } from './compare/text-compare.js';
import { wordsOutside } from './compare/areas.js';
import { testPrintMarks } from './compare/test-print-structure.js';
import { compareStructureStep } from './compare/structure-compare.js';
import { wordSignature } from './compare/page-match.js';
import { pageOverflow, placementOverflow } from './render/content-bounds.js';
import { placeItem } from './render/transform.js';
import { decodeIncludePage } from './render/include-page.js';
import { fileStatistics } from './meta/file-stats.js';
import { ebcdicName } from './modca/bytes.js';
import { readFontNames } from './foca/opentype.js';
import { outlineReader } from './foca/type1.js';
import { imImagePixels, BEGIN_IM_IMAGE } from './im/im-image.js';
import { pixelOf } from './render/image-pixel.js';
import { readIocaImage, readJbig2Image, BEGIN_IMAGE_OBJECT } from './ioca/ioca.js';
import { imagePdf, jpeg2000Header } from './objcontainer/image-pdf.js';
import './goca/goca.js';
import './bcoca/bcoca.js';
import { containerPixels, readContainer, BEGIN_OBJECT_CONTAINER } from './objcontainer/object-container.js';
import { fieldData, childRows } from './modca/access.js';
import { isContinuation } from './meta/owner.js';
import { decodePGD, decodeInclude } from './modca/structures.js';
import { getTree as treeOf, treePath } from './modca/tree.js';
import { locate as locateField } from './modca/locate.js';
import { getFields as fieldsOf, findFieldAtOffset as fieldAtOffset, getField as fieldOf } from './modca/fields.js';
import { hasShownText, shownText } from './modca/tree.js';
import { sequentialReader } from './modca/access.js';
import { hexRows, printable, DEFAULT_CODE_PAGE } from './meta/hex.js';
import { collectTles, decodeTles, loadTleCodePages, tlesOfPage } from './meta/tle.js';
import { TleTable, pagesWithin } from './meta/tle-table.js';
import { EditSession, applyRanges, insertOwner } from './edit/session.js';
import { buildCopy as assembleCopy, copyName } from './edit/assemble.js';
import { planIndexUpdates, withIndexUpdates } from './edit/doc-index.js';
import { findUnsatisfiedRefs } from './edit/references.js';
import { planTaggingUpdates, withTaggingUpdates } from './edit/afp-tagging.js';
import { checkCopy, verifyIndex } from './edit/check.js';
import { tleEdits, readPendingTles, columnTles, applyTleChange, restoreTles, setTleColumn, previewTleReplace, applyTleReplace, NotAllowedError } from './edit/tle-edit.js';
import { pageTextLines } from './export/page-text.js';
import { readNops, countNops } from './meta/nop.js';
import { setNopText, deleteNops, addNop, editedNops, nopEditText } from './edit/nop-edit.js';
import { removePages, removeDocuments, removedPages, removedDocuments, orphanResources, sheetLayoutChanges, emptiedResourceGroups, removableResources, allDocumentRows as allDocumentRowsOf, documentRows } from './edit/remove.js';
import { beginDisplayName } from './modca/index-target.js';
import { restoreRemoved, restorableAt, removableAt } from './edit/restore.js';
import { pageContent, deleteContent, deactivateContent, activateContent, contentEdits, hiddenRows } from './edit/content.js';
import { findPiece, setText as setPieceText, textOverlay } from './edit/text-edit.js';
import { marked as markedItem } from './render/highlight.js';
import { itemBox } from './render/hit-test.js';
import { touches } from './render/text-selection.js';
import { readXmpPackets, readFieldXmp, readColorManagement } from './meta/metadata.js';
import { loadCodePage, decode as decodeBytes } from './codepages/index.js';
import { describeResource, linkDuplicates, linkFontTypes, groupIdentical, publicRecord } from './resources/catalog.js';
import { filterResources, sortResources, filterOptions } from './resources/filter.js';
import { extractResource as extractBytes } from './resources/extract.js';
import { exportResourcesCsv as csvText } from './export/csv.js';
import { SearchIndex, describeHit } from './search/search-index.js';
import { missingResources } from './render/missing.js';
import { resourceRenderModel, fontCharacterGrid, codePageTable, afpGlyphHandle, codedFontGrid } from './render/resource-renderer.js';
import { formDefinitionSummary, formDefinitionDiagram } from './render/formdef-diagram.js';

/** Word entries (word, page) after which search indexing stops (about 0.5–1 GB of postings). */
const SEARCH_ENTRY_LIMIT = 120_000_000;
/** Results of a search that come with excerpt and match position. */
const SEARCH_DETAILED = 20;

/** Largest font file read for its names (larger files are listed without names). */
const MAX_FONT_FILE = 64 * 1024 * 1024;

/** Code page override categories (FR-037). */
const OVERRIDE_CATEGORIES = ['nop', 'tle', 'text'];

/**
 * The TLE table rows the changes of a session touch.
 * @param {EditSession} session Session.
 * @param {TleTable} table Table.
 * @returns {Set<number>} Rows.
 */
function touchedTleRows(session, table) {
  const rows = new Set();
  // Undone changes too: a redo after the table was rebuilt shows them again (test report 8
  // finding 12, code review F-12).
  for (const change of session.all) {
    for (const t of change.data?.tles ?? []) {
      if (t.add) rows.add(t.add.row);
      else if (t.i !== undefined) rows.add(table.rowOfTle[t.i]);
    }
  }
  return rows;
}
/** Begin Document, Begin Named Page Group and Tag Logical Element (MO:DCA Reference). */
const BDT_ID = 0xd3a8a8;
const BNG_ID = 0xd3a8ad;
const TLE_ID = 0xd3a090;
const BEGIN_PAGE = 0xd3a8af;
const BEGIN_OVERLAY = 0xd3a8df;
const BEGIN_PAGE_SEGMENT = 0xd3a85f;
const INCLUDE_PAGE_SEGMENT = 0xd3af5f;
/** Include Page Segment fields looked at to find the first page that includes a segment. */
const MAX_INCLUDES = 5000;

/**
 * Counts the fields with an identifier.
 * @param {object|null} index Field index.
 * @param {number} id Identifier.
 * @returns {number} Count.
 */
function countIds(index, id) {
  let n = 0;
  // Later segments of a segmented field are part of the first one (code review on 2.0.7 F-09).
  for (let r = 0; r < (index?.count ?? 0); r++) if (index.id[r] === id && !isContinuation(index, r)) n++;
  return n;
}

/**
 * @typedef {object} AfpFileSummary
 * @property {string} id File id, stable within the session.
 * @property {string} name File name.
 * @property {string} path Path relative to the opened folder.
 * @property {number} size Size in bytes.
 * @property {string} kind Data-model FileKind.
 * @property {'notAfp'|'unknownEncoding'|'onlyComments'|null} skipReason Why the file is skipped.
 * @property {'file'|'folder'} source How the file was opened.
 * @property {'plain'|'lineBreaks'|'padded'|null} recordFormat Separators between records.
 * @property {'added'|'classifying'|'indexed'|'ready'|'failed'} state Processing state.
 * @property {number} fieldCount Number of structured fields.
 * @property {number} pageCount Number of Begin Page fields.
 * @property {number|null} truncatedAt Offset where reading stopped early.
 * @property {object[]} fontNames TrueType/OpenType font names (filled in user story 1).
 */

/**
 * Describes a JPEG 2000 image for a PDF.
 * @param {Uint8Array} data JPEG 2000 data.
 * @param {string} objectRef Reference, for the message.
 * @returns {{data: Uint8Array, width: number, height: number, filter: 'JPXDecode'}} Image.
 */
function jpeg2000Image(data, objectRef) {
  const hdr = jpeg2000Header(data);
  if (!hdr) throw new RangeError(`JPEG 2000 image could not be read: ${objectRef}`);
  return { data, width: hdr.width, height: hdr.height, filter: 'JPXDecode' };
}

/**
 * Creates an empty workspace.
 * @param {{onProgress?: (event: object) => void, onDiagnostic?: (d: object) => void}} [options]
 *   Callbacks for progress events and new diagnostics.
 * @returns {Workspace} The workspace.
 */
export function createWorkspace(options = {}) {
  return new Workspace(options);
}

/**
 * The set of open files with their indexes and diagnostics.
 */
export class Workspace {
  /**
   * Creates an empty workspace; use createWorkspace().
   * @param {{onProgress?: (event: object) => void, onDiagnostic?: (d: object) => void, searchEntryLimit?: number}} options
   *   Callbacks; searchEntryLimit overrides SEARCH_ENTRY_LIMIT (tests).
   */
  constructor(options) {
    this.onProgress = options.onProgress ?? (() => {});
    this.onPagesInvalidated = options.onPagesInvalidated ?? (() => {});
    this.diagnostics = new DiagnosticCollector(options.onDiagnostic);
    this.catalog = new ResourceCatalog((id) => this.getFileRecord(id), (d) => this.diagnostics.add(d));
    /** Parsed resources shared by all documents (catalog entry id → Promise). */
    this.resourceCache = new Map();
    /** Resource viewer records by catalog entry id (Promise). */
    this.resourceRecords = new Map();
    /** Full-text search index and the work still to do for it (US4). */
    this.searchIndex = new SearchIndex();
    /** @type {Map<string, number>} document file id → next page to index */
    this.searchCursor = new Map();
    /** @type {Map<string, {state: object|null, edits: Map<number, string|Uint8Array>, stale: Set<number>}>}
     *   document file id → pending changes the index knows and indexed pages they changed */
    this.searchEdits = new Map();
    /** Counts how often the index was emptied. */
    this.searchGeneration = 0;
    /** Set when indexing stopped at the memory limit: { pages, totalPages }. */
    this.searchLimited = null;
    this.searchEntryLimit = options.searchEntryLimit ?? SEARCH_ENTRY_LIMIT;
    /** Font handles by reference, for glyph and font byte requests from the viewer. */
    this.fontHandles = new Map();
    /** Per-document render state: font manager, resolution, reported missing resources. */
    this.documentState = new Map();
    this.activeDocumentId = null;
    /** @type {Map<string, object>} */
    this.files = new Map();
    this.nextId = 1;
    this.codePageOverrides = { nop: null, tle: null, text: null };
    /** Edit sessions by file id (feature 002-afp-editor): a file is editable only while it has one. */
    this.editSessions = new Map();
  }

  /**
   * Adds files: classifies each by content and indexes its structured fields.
   * Never rejects because of file content.
   * @param {import('./io/byte-source.js').ByteSource[]} sources Files to add.
   * @param {'file'|'folder'} origin How the files were opened (affects resource lookup order);
   *   from a folder, operating system metadata files are skipped (io/system-files.js).
   * @returns {Promise<AfpFileSummary[]>} Summaries of the added files (skipped files not included).
   */
  async addFiles(sources, origin) {
    if (!Array.isArray(sources)) throw new TypeError('sources must be an array');
    if (origin !== 'file' && origin !== 'folder') throw new TypeError(`invalid origin: ${origin}`);
    // Folders often hold operating system metadata (.DS_Store and the like); it is not AFP data.
    if (origin === 'folder') sources = sources.filter((s) => !isSystemFile(s.path ?? s.name));
    const added = [];
    let newResources = false;
    for (let i = 0; i < sources.length; i++) {
      const file = this.#createFile(sources[i], origin);
      this.onProgress({ phase: 'classify', fileId: file.id, done: i, total: sources.length });
      await this.#process(file);
      const before = this.catalog.entries.length;
      if (file.state === 'ready') await this.catalog.addFile(file).catch(() => {});
      if (file.state === 'ready' && file.kind === 'document') await this.#reportPageIncludes(file);
      if (this.catalog.entries.length > before && file.kind !== 'document') newResources = true;
      added.push(summarize(file));
      this.onProgress({ phase: 'classify', fileId: file.id, done: i + 1, total: sources.length });
    }
    if (newResources && this.documentState.size) {
      // Resources that were missing may now exist: re-render (FR-021). The "resource missing"
      // messages are dropped and may be reported again: rendering reports those still missing,
      // so the Details panel lists only these.
      const documents = [...this.documentState.keys()];
      for (const documentId of documents) {
        this.diagnostics.remove((d) => d.fileId === documentId && d.code === 'missingResource');
        const reported = this.renderReported?.get(documentId);
        if (reported) for (const key of reported) if (JSON.parse(key)[1] === 'missingResource') reported.delete(key);
      }
      this.documentState.clear();
      this.sheetCache?.clear();
      this.#resetSearch();
      for (const documentId of documents) this.onPagesInvalidated({ documentId, pageNumbers: 'all' });
    }
    return added;
  }

  /**
   * Registers a new file record.
   * @param {import('./io/byte-source.js').ByteSource} source The file.
   * @param {'file'|'folder'} origin How it was opened.
   * @returns {object} Internal file record.
   */
  #createFile(source, origin) {
    const file = {
      id: `f${this.nextId++}`,
      name: source.name,
      path: source.path ?? source.name,
      size: source.size,
      kind: null,
      skipReason: null,
      source: origin,
      recordFormat: null,
      state: 'added',
      fieldCount: 0,
      pageCount: 0,
      truncatedAt: null,
      fontNames: [],
      byteSource: source,
      index: null,
    };
    this.files.set(file.id, file);
    return file;
  }

  /**
   * Classifies and indexes one file; records problems as diagnostics.
   * @param {object} file Internal file record.
   * @returns {Promise<void>} Resolves when done (also on failure).
   */
  async #process(file) {
    try {
      file.state = 'classifying';
      const sniff = await sniffFile(file.byteSource);
      if (sniff.isAfp) {
        const index = await buildFieldIndex(file.byteSource, {
          onProgress: (done, total) => this.onProgress({ phase: 'index', fileId: file.id, done, total }),
        });
        file.index = index;
        file.state = 'indexed';
        Object.assign(file, classifyIndex(index));
        file.recordFormat = index.recordFormat;
        file.fieldCount = index.count;
        file.pageCount = index.pages.length;
        file.truncatedAt = index.truncatedAt;
        this.#reportIndexProblems(file);
      } else {
        file.kind = sniff.kind;
        file.skipReason = sniff.skipReason;
        if (file.kind === 'truetypeFont' && file.size <= MAX_FONT_FILE) {
          file.fontNames = readFontNames(await file.byteSource.read(0, file.size));
        }
      }
      this.#reportKind(file);
      file.state = 'ready';
    } catch (error) {
      file.state = 'failed';
      file.kind ??= 'notRecognized';
      file.skipReason ??= 'notAfp';
      this.diagnostics.add({
        severity: 'error', code: 'decodeFailed', fileId: file.id,
        params: { file: file.path, reason: String(error?.message ?? error) },
      });
    }
  }

  /**
   * Reports truncation and unknown structured fields of an indexed file.
   * @param {object} file Internal file record with index.
   * @returns {void}
   */
  #reportIndexProblems(file) {
    const { index } = file;
    if (index.truncatedAt !== null && index.count > 0) {
      this.diagnostics.add({
        severity: 'error', code: 'truncated', fileId: file.id, offset: index.truncatedAt,
        params: { file: file.path, reason: index.truncatedReason },
      });
    }
    if (index.overlong?.count) {
      this.diagnostics.add({
        severity: 'warning', code: 'fieldTooLong', fileId: file.id, offset: index.overlong.firstAt,
        params: { file: file.path, count: index.overlong.count },
      });
    }
    const unknown = new Map();
    for (let row = 0; row < index.count; row++) {
      const id = index.id[row];
      if (lookupField(id)) continue;
      const entry = unknown.get(id);
      if (entry) entry.count++;
      else unknown.set(id, { count: 1, offset: index.offset[row] });
    }
    for (const [id, { count, offset }] of unknown) {
      this.diagnostics.add({
        severity: 'warning', code: 'unknownField', fileId: file.id, offset, fieldId: idToHex(id),
        params: { file: file.path, fieldId: idToHex(id), count },
      });
    }
  }

  /**
   * Reports files that are skipped or not supported. Files with only comments are not an error
   * (spec edge case), but they are listed as skipped with an info entry so the user can see why
   * they are not offered as documents.
   * @param {object} file Internal file record with kind.
   * @returns {void}
   */
  #reportKind(file) {
    if (file.kind === 'notRecognized' || file.kind.startsWith('unsupported:')) {
      this.diagnostics.add({
        severity: file.skipReason === 'unknownEncoding' || file.kind.startsWith('unsupported:') ? 'warning' : 'info',
        code: 'unsupportedFileKind', fileId: file.id,
        params: { file: file.path, kind: file.kind, reason: file.skipReason },
      });
    }
  }

  /**
   * Lists all files.
   * @returns {AfpFileSummary[]} File summaries in the order they were added.
   */
  listFiles() {
    return [...this.files.values()].map(summarize);
  }

  /**
   * Removes all files and diagnostics.
   * @returns {void}
   */
  removeAll() {
    this.files.clear();
    this.editSessions.clear();
    this.diagnostics.clear();
    this.catalog.clear();
    this.resourceCache.clear();
    this.resourceRecords.clear();
    this.#resetSearch();
    this.fontHandles.clear();
    this.documentState.clear();
    this.renderReported?.clear();
    this.shownTextCache?.clear();
    this.sheetCache?.clear();
    this.formdefChoice?.clear();
    this.activeDocumentId = null;
  }

  /**
   * Lists the AFP documents among the open files.
   * @returns {{id: string, name: string, path: string, pageCount: number, documentCount: number, truncatedAt: number|null}[]}
   *   AFP files with their number of pages and of documents (Begin Document fields), and the byte
   *   at which reading stopped early.
   */
  listDocuments() {
    return [...this.files.values()].filter((f) => f.kind === 'document')
      .map((f) => ({ id: f.id, name: f.name, path: f.path, size: f.byteSource.size, pageCount: f.pageCount, documentCount: countIds(f.index, BDT_ID), truncatedAt: f.truncatedAt }));
  }

  /**
   * Chooses the document shown in the viewer.
   * @param {string} documentId Id of a document file.
   * @returns {{id: string, name: string, path: string, pageCount: number}} The document.
   */
  setActiveDocument(documentId) {
    const doc = this.listDocuments().find((d) => d.id === documentId);
    if (!doc) throw new RangeError(`not a document: ${documentId}`);
    this.activeDocumentId = documentId;
    return doc;
  }

  /**
   * Returns the number of pages of a document.
   * @param {string} documentId Document file id.
   * @returns {number} Page count.
   */
  getPageCount(documentId) {
    return this.#document(documentId).index.pages.length;
  }

  /**
   * Returns a document file record and checks the id.
   * @param {string} documentId Document file id.
   * @returns {object} File record.
   */
  #document(documentId) {
    const file = this.getFileRecord(documentId);
    if (file.kind !== 'document') throw new RangeError(`not a document: ${documentId}`);
    return file;
  }

  /**
   * Returns the Begin Page row of a page.
   * @param {object} file Document file record.
   * @param {number} pageNumber Page number starting at 1.
   * @returns {number} Row.
   */
  #pageRow(file, pageNumber) {
    const row = file.index.pages[pageNumber - 1];
    if (row === undefined) throw new RangeError(`no page ${pageNumber}`);
    return row;
  }

  /**
   * Returns the structure of a document (data-model "Document"): name, nested page groups,
   * pages with their field ranges, inline resource group and medium map invocations.
   * @param {string} documentId Document file id.
   * @returns {Promise<object>} Document.
   */
  async getDocument(documentId) {
    return readDocument(this.#document(documentId));
  }

  /**
   * Returns a page without rendering it (data-model "Page"): size and resolution, content
   * objects with their areas, included page segments and overlays, TLE/NOP fields and missing
   * resources.
   * @param {string} documentId Document file id.
   * @param {number} pageNumber Page number starting at 1.
   * @returns {Promise<object>} Page.
   */
  async getPageInfo(documentId, pageNumber) {
    const file = this.#document(documentId);
    this.#pageRow(file, pageNumber);
    const r = await this.#renderContext(file);
    return readPage(file, pageNumber, {
      objectArea: (f, row, env) => readObjectArea(f, row, env),
      exists: async (type, name) => Boolean(await this.catalog.lookup(type, name, r.lookupContext)),
      containerFormat: async (f, row) => (await readContainer(f, row)).format,
      report: ({ offset, reason }) => r.report({ severity: 'warning', code: 'decodeFailed', fileId: file.id, offset, params: { file: file.path, reason } }),
    });
  }

  /**
   * Reports Include Page fields outside pages (document or page-group state, MO:DCA "Include
   * Page"): they add a page to the page sequence, which neoAFP does not do (T280). Such an IPG
   * used to be skipped without a word; now each one is a warning naming the page and document.
   * @param {object} file Document file record.
   * @returns {Promise<void>} Resolves when reported.
   */
  async #reportPageIncludes(file) {
    const { index } = file;
    for (let row = 0; row < index.count; row++) {
      if (index.id[row] !== 0xd3afaf) continue;
      let inPage = false;
      for (let p = index.parent[row]; p >= 0; p = index.parent[p]) if (index.id[p] === 0xd3a8af) inPage = true;
      if (inPage) continue;
      const ipg = decodeIncludePage(await fieldData(file, row));
      const name = ipg.document ? `${ipg.document}/${ipg.offset !== null ? `#${ipg.offset + 1}` : ipg.name}` : ipg.name;
      this.diagnostics.add({ severity: 'warning', code: 'unsupportedObject', fileId: file.id, offset: index.offset[row],
        params: { file: file.path, reason: `Include Page ${name} between pages adds a page that is not shown` } });
    }
  }

  /**
   * Renders a page with what its medium map applies to it on its sheet-side (real sheets, not the
   * forced duplex view): text suppressions activated by the side's MMC (X'F3', T284) and the PMC
   * overlays (T283) — without N-up all PMCs of the medium map; with N-up the PGP repeating
   * group's PMCid (X'FF' or none: all) and its PgFlgs bit 0 (X'80': no variable page data, a
   * blank page) and bit 1 (X'40': no PMC overlays). Only the first preprinted form overlay is
   * used. PMC overlays are page overlays: drawn at their offset in page units, turned about their
   * origin by their rotation, marked `pmcOverlay` (they come from the form definition). The word
   * "TEST" drawn from strokes is looked for in all of it and marked `testPrint`, so that the viewer
   * can hide it.
   * @param {object} r Render context.
   * @param {object} file Document file record.
   * @param {number} pageNumber Page number.
   * @param {{textOnly?: boolean, withEdits?: boolean}} [options] `textOnly`: only the page text is
   *   needed (see renderPage), a test print is not looked for; the glyph runs are the same.
   *   `withEdits` (default): leave out content pending changes delete or deactivate.
   * @returns {Promise<object>} Render model (text code page override applied).
   */
  async #renderPageAsPrinted(r, file, pageNumber, { textOnly = false, withEdits = true } = {}) {
    const sheets = await this.#sheetModel(file, false);
    const sheet = sheets.sheet(sheets.sheetOfPage[pageNumber]);
    const side = sheet?.back?.placements.some((p) => p.pageNumber === pageNumber) ? 'back' : 'front';
    const placed = sheet?.[side]?.placements.find((p) => p.pageNumber === pageNumber) ?? null;
    const ids = sheet?.suppressions?.[side] ?? [];
    // Content pending changes delete or deactivate is left out (US5, research E9).
    const session = withEdits ? this.editSessions?.get(file.id) : null;
    const rows = hiddenRows(session);
    const hidden = rows && { fileId: file.id, rows };
    const page = await this.#applyTextOverride(await renderPage(r, file, this.#pageRow(file, pageNumber), { suppressed: ids.length ? new Set(ids) : null, textOnly, hidden }));
    // Changed texts are marked until saving or undo (FR-049).
    const changedText = session ? textOverlay(session) : null;
    if (changedText?.size) {
      for (const item of page.items) {
        const ranges = item.type === 'glyphRun' && item.fileId === file.id && !item.via && !item.textSegments ? changedText.get(item.textField)?.ranges : null;
        if (!ranges) continue;
        // Character ranges [from, to) of the run that show changed text.
        const marks = [];
        item.at.forEach((a, k) => {
          if (!ranges.some(([s, e]) => a >= s && a < e)) return;
          if (marks.at(-1)?.[1] === k) marks.at(-1)[1] = k + 1; else marks.push([k, k + 1]);
        });
        if (marks.length) item.edited = marks;
      }
    }
    const map = sheets.maps[sheets.mapOfPage[pageNumber]];
    const nUp = (sheet?.nUp ?? 1) > 1;
    const flags = nUp ? (placed?.flags ?? 0) : 0;
    if (flags & 0x80) page.items = [];
    if (map?.pmcs?.length && !(flags & 0x40)) await this.#addPmcOverlays(r, page, map.pmcs, { sheet, side, placed, nUp, flags });
    if (!textOnly) markTestPrint(page.items);
    return page;
  }

  /**
   * Adds the overlays that Page Modification Controls put on a page, see #renderPageAsPrinted.
   * @param {object} r Render context.
   * @param {object} page Render model of the page; the items of the overlays are added.
   * @param {object[]} pmcs Page Modification Controls of the medium map.
   * @param {{sheet: object, side: 'front'|'back', placed: object|null, nUp: boolean, flags: number}} o
   *   Sheet, its side and the placement of the page on it, whether N-up is used, PgFlgs.
   * @returns {Promise<void>} Resolves when added.
   */
  async #addPmcOverlays(r, page, pmcs, { sheet, side, placed, nUp, flags }) {
    const pmcId = nUp ? placed?.pmcId : null;
    const chosen = pmcId !== null && pmcId !== undefined && pmcId !== 0xff ? pmcs.filter((p) => p.id === pmcId) : pmcs;
    let formUsed = false;
    const sideMediumPfo = (side === 'back' ? sheet?.back?.mediumPfo : sheet?.mediumPfo) ?? null;
    for (const ov of chosen.flatMap((p) => p.overlays)) {
      if (ov.form) {
        // Only one PFO per page; a medium PFO on the sheet side overrides the PMC PFOs (MO:DCA
        // "Simulation of Preprinted Forms").
        if (formUsed || sideMediumPfo) continue;
        formUsed = true;
      }
      const entry = await this.catalog.lookup('overlay', ov.name, r.lookupContext);
      if (!entry) { r.missing('overlay', ov.name); continue; }
      const of = this.getFileRecord(entry.fileId);
      const drawn = await renderContent(r, of, entry.beginRow, await readEnvironment(of, entry.beginRow), { x: 0, y: 0 });
      // A preprinted form overlay mixes with the page by formblend (drawn as multiply, T356).
      // PgFlgs bit 2 (X'20'): the PMC offset is measured from the partition origin, with the page
      // at 0° (MO:DCA PGP); in page coordinates that is the offset less the page's own offset.
      const fromPartition = nUp && (flags & 0x20) && placed?.groupOffset;
      const dx = fromPartition ? ov.x - placed.groupOffset.x : ov.x;
      const dy = fromPartition ? ov.y - placed.groupOffset.y : ov.y;
      for (const item of drawn) page.items.push({ ...placeItem(item, { dx, dy, rotation: ov.rotation }), pmcOverlay: ov.name, ...(ov.form ? { blend: 'multiply' } : {}) });
    }
  }

  /**
   * Returns (and creates) the render state of a document.
   * @param {object} file Document file record.
   * @returns {Promise<object>} Render context for the page renderer.
   */
  async #renderContext(file) {
    if (!this.documentState.has(file.id)) {
      const resolution = await this.#documentResolution(file);
      // Pages are rendered again and again (main view, thumbnails, zoom, after new resources):
      // report each distinct problem of this document only once.
      this.renderReported ??= new Map();
      if (!this.renderReported.has(file.id)) this.renderReported.set(file.id, new Set());
      const reported = this.renderReported.get(file.id);
      const report = (input) => {
        // Messages name their file ("{file}: …"); helpers such as the font manager do not know
        // the path, so it is filled in here.
        const d = input.params && !('file' in input.params) ? { ...input, params: { file: file.path, ...input.params } } : input;
        const key = JSON.stringify([d.severity, d.code, d.fileId, d.offset ?? null, d.messageKey ?? null, d.params ?? null]);
        if (reported.has(key)) return;
        reported.add(key);
        this.diagnostics.add(d);
      };
      const missingReported = new Set();
      const getFile = (id) => this.getFileRecord(id);
      const lookupContext = { documentFileId: file.id, resolution };
      this.documentState.set(file.id, {
        fonts: new FontManager({ catalog: this.catalog, getFile, resourceCache: this.resourceCache, handles: this.fontHandles,
          documentFileId: file.id, resolution, report }),
        catalog: this.catalog,
        getFile,
        report,
        lookupContext,
        resolution,
        missing: (type, name) => {
          if (missingReported.has(`${type}:${name}`)) return;
          missingReported.add(`${type}:${name}`);
          report({ severity: 'warning', code: 'missingResource', fileId: file.id, params: { file: file.path, name, type } });
        },
      });
    }
    return this.documentState.get(file.id);
  }

  /**
   * Determines a document's resolution for choosing between same-named resources: the page
   * descriptor's units if they name a printer resolution (240, 300, 600 dpi), else unknown
   * (which prefers the highest available resolution).
   * @param {object} file Document file record.
   * @returns {Promise<number|null>} Resolution in dpi, or null.
   */
  async #documentResolution(file) {
    const row = file.index.pages[0];
    if (row === undefined) return null;
    const bag = childRows(file.index, row).find((r) => file.index.id[r] === 0xd3a8c9);
    if (bag === undefined) return null;
    const pgdRow = childRows(file.index, bag).find((r) => file.index.id[r] === 0xd3a6af);
    if (pgdRow === undefined) return null;
    const pgd = decodePGD(await fieldData(file, pgdRow));
    return pgd.xBase === 0 && [2400, 3000, 6000].includes(pgd.xUnits) ? pgd.xUnits / 10 : null;
  }

  /**
   * Renders a page into a render model (display list in 1/1440 inch).
   * @param {string} documentId Document file id.
   * @param {number} pageNumber Page number starting at 1.
   * @returns {Promise<{widthUnits: number, heightUnits: number, items: object[]}>} Render model.
   */
  async getRenderModel(documentId, pageNumber) {
    const file = this.#document(documentId);
    const r = await this.#renderContext(file);
    const model = await this.#renderPageAsPrinted(r, file, pageNumber);
    model.pageAreas = [{ pageNumber, x: 0, y: 0, width: model.widthUnits, height: model.heightUnits, unitsPerInch: model.unitsPerInch }];
    return model;
  }

  /**
   * Re-decodes the text of presentation text glyph runs with the `text` code page override
   * (FR-037); the glyphs drawn stay those of the AFP code page.
   * @param {object} model Render model.
   * @returns {Promise<object>} The model, with replaced `text` and `chars` where runs carry codes.
   */
  async #applyTextOverride(model) {
    const cp = this.codePageOverrides.text;
    if (!cp) return model;
    await loadCodePage(cp);
    const items = model.items.map((item) => {
      if (item.type !== 'glyphRun' || !item.codes) return item;
      const chars = item.codes.map((c) => decodeBytes(cp, c > 0xff ? Uint8Array.of(c >> 8, c & 0xff) : Uint8Array.of(c), { startInDoubleByte: c > 0xff }));
      return { ...item, chars, text: chars.join('') };
    });
    return { ...model, items };
  }

  /**
   * Returns glyph shapes of a font for the viewer: bitmaps of raster fonts, outlines of Type 1
   * and CID-keyed fonts.
   * @param {string} fontRef Font reference from a glyph run.
   * @param {(string|number)[]} ids Glyph ids (GCGIDs, glyph names or CIDs).
   * @returns {{resolution?: number|null, unitsPerEm?: number, design?: string, glyphs: object[]}} Bitmaps
   *   in pels, or outlines (path commands, y up) in font units, with their advances; `design` is the same
   *   for fonts with the same shapes, whatever their size (PDF export).
   */
  getGlyphs(fontRef, ids) {
    const handle = this.fontHandles.get(fontRef);
    if (!handle) throw new RangeError(`unknown font: ${fontRef}`);
    const design = this.#designOf(handle, fontRef);
    if (handle.kind === 'outline') {
      handle.reader ??= outlineReader(handle.fcs);
      if (!handle.reader) return { unitsPerEm: 1000, design, glyphs: [] };
      const glyphs = [];
      for (const id of ids) {
        const o = handle.reader.outline(id);
        if (!o) continue;
        // Glyph runs of TrueType fonts: the outline brings no advance, the font handle knows it.
        const advance = o.advance ?? (handle.widthOf ? (handle.widthOf(id) * handle.reader.unitsPerEm) / handle.descriptor.size : 0);
        glyphs.push({ id, path: o.path, advance });
      }
      return { unitsPerEm: handle.reader.unitsPerEm, design, glyphs };
    }
    if (handle.kind !== 'raster') return { resolution: null, glyphs: [] };
    return { resolution: handle.fcs.unitsPerInch, design, glyphs: rasterGlyphs(handle, ids) };
  }

  /**
   * Key of the shapes of an AFP font: the same for all sizes of one character set and rotation. Fonts
   * put together from several character sets, and glyph runs of TrueType fonts, stand for themselves.
   * @param {object} handle Font handle.
   * @param {string} fontRef Its reference.
   * @returns {string} Key.
   */
  #designOf(handle, fontRef) {
    if (!handle.fcs || handle.descriptor.sections) return fontRef;
    this.fontDesigns ??= new WeakMap();
    if (!this.fontDesigns.has(handle.fcs)) this.fontDesigns.set(handle.fcs, fontRef);
    return `${this.fontDesigns.get(handle.fcs)} ${handle.descriptor.charRotation ?? 0}`;
  }

  /**
   * Returns the pixels of an image item for the viewer.
   * @param {string} imageRef Reference from an image item ("<fileId>:<row>", for a later image
   *   of a multi-page TIFF "<fileId>:<row>:<page>").
   * @returns {Promise<{width: number, height: number, bilevel?: object, rgba?: Uint8ClampedArray,
   *   jpegBytes?: Uint8Array}>} Pixels: 1-bit rows (bilevel), RGBA, or JPEG data to decode.
   */
  async getImagePixels(imageRef) {
    const [fileId, rowText, pageText] = String(imageRef).split(':');
    const file = this.getFileRecord(fileId);
    const row = Number(rowText);
    if (file.index?.id[row] === BEGIN_IM_IMAGE) return imImagePixels(file, row);
    if (file.index?.id[row] === BEGIN_OBJECT_CONTAINER) {
      // SVG objects get their TrueType/OpenType fonts from the resources (T425).
      const fontBytes = async (name) => {
        const entry = await this.catalog.lookup('truetypeFont', name, { documentFileId: file.id });
        if (!entry) return null;
        if (!this.resourceCache.has(entry.id)) this.resourceCache.set(entry.id, fontBytesOf(this.getFileRecord(entry.fileId), entry));
        return this.resourceCache.get(entry.id);
      };
      return containerPixels(file, row, Number(pageText) || 1, fontBytes);
    }
    if (file.index?.id[row] === BEGIN_IMAGE_OBJECT) {
      const image = await readIocaImage(file, row);
      return { width: image.width, height: image.height, tiles: image.parts };
    }
    throw new RangeError(`not an image: ${imageRef}`);
  }

  /**
   * Reads one pixel of an image for the color picker, from the pixel data neoAFP decodes itself
   * (IOCA and IM images): exact, and for color images with the value in the image's own color
   * space. The last image asked for stays decoded (with its pixel values) for the next pixels.
   * @param {string} imageRef Reference from an image item ("<fileId>:<row>").
   * @param {number} fx Horizontal position, 0–1 of the image width.
   * @param {number} fy Vertical position, 0–1 of the image height.
   * @returns {Promise<{ink: boolean}|{rgb: string, spec: object|null}|null>} Pixel (see
   *   render/image-pixel.js), or null for images the browser decodes (JPEG, object containers).
   */
  async getImagePixel(imageRef, fx, fy) {
    if (this.pickedImage?.ref !== imageRef) {
      const [fileId, rowText] = String(imageRef).split(':');
      const file = this.getFileRecord(fileId);
      const row = Number(rowText);
      const id = file.index?.id[row];
      const image = id === BEGIN_IMAGE_OBJECT ? await readIocaImage(file, row, { samples: true })
        : id === BEGIN_IM_IMAGE ? await imImagePixels(file, row) : null;
      this.pickedImage = { ref: imageRef, image };
    }
    return this.pickedImage.image ? pixelOf(this.pickedImage.image, fx, fy) : null;
  }

  /** Forgets the image kept for the color picker (picker switched off). */
  releasePickedImage() {
    this.pickedImage = null;
  }

  /**
   * Lists the form definitions that can apply to a document and the one in use (FR-014).
   * @param {string} documentId Document file id.
   * @returns {{candidates: {id: string, name: string, path: string, origin: string}[],
   *   chosenId: string|null, choiceNeeded: boolean}} Candidates (inline first) and the chosen one.
   */
  listFormDefinitions(documentId) {
    const file = this.#document(documentId);
    const all = this.catalog.list().filter((e) => e.type === 'formDefinition');
    const inline = all.filter((e) => e.origin === 'inline' && e.documentFileId === file.id);
    const external = all.filter((e) => e.origin !== 'inline');
    const candidates = [...inline, ...external].map((e) => ({ id: e.id, name: e.name, path: this.getFileRecord(e.fileId).path, origin: e.origin }));
    const choice = this.formdefChoice?.get(file.id) ?? null;
    const chosenId = inline[0]?.id ?? choice ?? (external.length === 1 ? external[0].id : null);
    return { candidates, chosenId, choiceNeeded: !inline.length && external.length > 1 && !choice };
  }

  /**
   * Chooses the form definition for a document when several external ones are available.
   * @param {string} documentId Document file id.
   * @param {string} formDefResourceId Catalog id of the form definition.
   * @returns {Promise<void>} Resolves when the sheets are recomputed.
   */
  async chooseFormDefinition(documentId, formDefResourceId) {
    this.#document(documentId);
    if (!this.catalog.list().some((e) => e.id === formDefResourceId && e.type === 'formDefinition')) {
      throw new RangeError(`not a form definition: ${formDefResourceId}`);
    }
    this.formdefChoice ??= new Map();
    this.formdefChoice.set(documentId, formDefResourceId);
    // Its page modifications can put overlays with text on the pages.
    this.#resetSearch();
    this.sheetCache?.delete(documentId);
    this.sheetCache?.delete(`${documentId}:forced`);
  }

  /**
   * Builds (once) the sheet model of a document.
   * @param {object} file Document file record.
   * @param {boolean} [forceDuplex] Pair the pages of simplex medium maps front/back (forced duplex
   *   view, see formdef/sheets.js); print information always uses the real model.
   * @returns {Promise<import('./formdef/sheets.js').SheetModel & {formdef: object|null}>} Sheets.
   */
  async #sheetModel(file, forceDuplex = false) {
    this.sheetCache ??= new Map();
    const key = forceDuplex ? `${file.id}:forced` : file.id;
    if (!this.sheetCache.has(key)) {
      this.sheetCache.set(key, (async () => {
        const { chosenId } = this.listFormDefinitions(file.id);
        const entry = chosenId ? this.catalog.list().find((e) => e.id === chosenId) : null;
        const formdef = entry ? await readFormDefinition(this.getFileRecord(entry.fileId), entry.beginRow) : null;
        const { index } = file;
        const mapNameByPage = [];
        let nextPage = 0; // index.pages is in file order: walk it alongside the rows
        const newSheetBefore = new Set();
        let current = null;
        let pendingImm = false;
        for (let row = 0; row < index.count; row++) {
          const id = index.id[row];
          // Not an IMM of a document kept in a resource group (TLE test report on 2.0.5 f. 13).
          let inResources = false;
          if (id === 0xd3abcc) for (let p = index.parent[row]; p >= 0 && !inResources; p = index.parent[p]) inResources = index.id[p] === 0xd3a8c6;
          // A later segment of a segmented IMM is part of the first one (code review on 2.0.7 F-09).
          if (id === 0xd3abcc && !inResources && !isContinuation(index, row)) {
            current = ebcdicName(await fieldData(file, row));
            pendingImm = true;
          } else if (row === index.pages[nextPage]) {
            nextPage++;
            mapNameByPage.push(current);
            if (pendingImm) newSheetBefore.add(mapNameByPage.length);
            pendingImm = false;
          }
        }
        const model = buildSheetModel(index.pages.length, mapNameByPage, newSheetBefore, formdef, { forceDuplex });
        model.formdef = formdef;
        return model;
      })());
    }
    return this.sheetCache.get(key);
  }

  /**
   * Lists the sheets of a document (front/back sides with placed pages).
   * @param {string} documentId Document file id.
   * @param {{forceDuplex?: boolean}} [options] forceDuplex: sheets of the forced duplex view.
   * @returns {Promise<object[]>} Sheets.
   */
  async getSheets(documentId, { forceDuplex = false } = {}) {
    const model = await this.#sheetModel(this.#document(documentId), forceDuplex);
    const sheets = [];
    for (let n = 1; n <= model.count; n++) sheets.push(model.sheet(n));
    return sheets;
  }

  /**
   * The sheet layout the page viewer needs (T230): how many sheets, the first page of each and
   * whether it has pages on its back, as typed arrays instead of one object per sheet.
   * @param {string} documentId Document file id.
   * @param {{forceDuplex?: boolean}} [options] forceDuplex: the forced duplex view.
   * @returns {Promise<{count: number, firstPage: Int32Array, hasBack: Uint8Array}>} Layout; sheet n
   *   holds pages firstPage[n − 1] to firstPage[n] − 1.
   */
  async getSheetLayout(documentId, { forceDuplex = false } = {}) {
    return (await this.#sheetModel(this.#document(documentId), forceDuplex)).layout();
  }

  /**
   * Returns one sheet.
   * @param {string} documentId Document file id.
   * @param {number} sheetNumber Sheet number (1-based).
   * @param {{forceDuplex?: boolean}} [options] forceDuplex: the forced duplex view.
   * @returns {Promise<object>} Sheet (formdef/sheets.js Sheet).
   */
  async getSheet(documentId, sheetNumber, { forceDuplex = false } = {}) {
    const sheet = (await this.#sheetModel(this.#document(documentId), forceDuplex)).sheet(sheetNumber);
    if (!sheet) throw new RangeError(`no sheet ${sheetNumber}`);
    return sheet;
  }

  /**
   * Returns the sheet a page is printed on.
   * @param {string} documentId Document file id.
   * @param {number} pageNumber Page number.
   * @param {{forceDuplex?: boolean}} [options] forceDuplex: the sheet of the forced duplex view.
   * @returns {Promise<object>} Sheet.
   */
  async getSheetForPage(documentId, pageNumber, { forceDuplex = false } = {}) {
    const model = await this.#sheetModel(this.#document(documentId), forceDuplex);
    const sheet = model.sheet(model.sheetOfPage[pageNumber]);
    if (!sheet) throw new RangeError(`no page ${pageNumber}`);
    return sheet;
  }

  /**
   * Collects what the Details panel shows about an AFP file (FR-096): name, path and size, the
   * documents in it, number of page groups, pages, fields, TLEs, NOPs (and ISIS tagging NOPs)
   * and inline resources, the form definition choice and the names of missing resources.
   * @param {string} documentId Document file id.
   * @returns {Promise<object>} File details.
   */
  async getFileDetails(documentId) {
    const file = this.#document(documentId);
    const { index } = file;
    const documents = [];
    // Documents kept in a resource group (for Include Page) are no part of the page sequence and
    // cannot be removed (US4); their numbers (1-based).
    const resourceDocuments = [];
    for (let r = 0; r < index.count; r++) {
      if (index.id[r] !== BDT_ID || isContinuation(index, r)) continue;
      documents.push(ebcdicName(await fieldData(file, r), 0, 8));
      for (let p = index.parent[r]; p >= 0; p = index.parent[p]) if (index.id[p] === 0xd3a8c6) { resourceDocuments.push(documents.length); break; }
    }
    const nops = await countNops(file);
    const missing = this.diagnostics.list({ fileId: file.id }).filter((d) => d.code === 'missingResource').map((d) => d.params.name);
    return {
      name: file.name, path: file.path, size: file.size, recordFormat: index.recordFormat, fieldCount: index.count,
      documents, resourceDocuments, pageGroupCount: countIds(index, BNG_ID), pageCount: index.pages.length, tleCount: countIds(index, TLE_ID),
      nopCount: nops.nopCount, isisTagCount: nops.isisTagCount,
      inlineResourceCount: this.catalog.list().filter((e) => e.origin === 'inline' && e.documentFileId === file.id).length,
      formDefinitions: this.listFormDefinitions(documentId), missingResources: [...new Set(missing)].sort(),
    };
  }

  /**
   * Computes the statistics of a file for the Details panel (FR-096, meta/file-stats.js): sheets
   * (and sheets printed with copies), medium map changes, resources used (inline, external,
   * missing), color, page sizes and orientations, code pages and double-byte fonts. It reads the
   * whole file once, so it is cached per file and asked for with low priority. The cache is
   * dropped when files are added (resources may then be found).
   * @param {string} documentId Document file id.
   * @returns {Promise<object>} Statistics.
   */
  async getFileStatistics(documentId) {
    const file = this.#document(documentId);
    const version = this.catalog.version;
    if (!file.statistics || file.statistics.version !== version) {
      const r = await this.#renderContext(file);
      const promise = (async () => fileStatistics(file, {
        sheets: await this.#sheetModel(file, false),
        lookup: (type, name) => this.catalog.lookup(type, name, r.lookupContext),
        getFile: (id) => this.getFileRecord(id),
      }))();
      file.statistics = { version, promise };
    }
    return file.statistics.promise;
  }

  /**
   * Collects what the Details panel shows about a page (FR-097): the page (getPageInfo), its
   * sheet and side, print information, the fonts its environment maps and the page group it is in.
   * @param {string} documentId Document file id.
   * @param {number} pageNumber Page number starting at 1.
   * @returns {Promise<object>} Page details: getPageInfo's fields plus `sheetNumber`, `side`,
   *   `print`, `fonts` (names), `pageGroup` (name or null) and `tles` ("name = value" of the TLEs in
 *   the page and its page groups, see meta/tle.js tlesOfPage); also `byteRange` (Begin … End Page,
 *   for the messages of this page), `copies` and `finishing` of its medium map, `placement`
 *   (`{partition, nUp, side, x, y, rotation}` when several pages share a side, else null) and
 *   `overflow` (content beyond the page edges, render/content-bounds.js pageOverflow, plus
 *   `sheet` when the placed page reaches beyond the paper), null when everything fits.
   */
  async getPageDetails(documentId, pageNumber) {
    const file = this.#document(documentId);
    const info = await this.getPageInfo(documentId, pageNumber);
    const sheet = await this.getSheetForPage(documentId, pageNumber);
    const row = this.#pageRow(file, pageNumber);
    const env = await readEnvironment(file, row);
    const fonts = [...new Set([...env.fonts.values()].map((f) => f.codedFont
      || [f.characterSet, f.codePage].filter(Boolean).join(' / ') || f.dataObject?.name).filter(Boolean))];
    let pageGroup = null;
    for (let r = file.index.parent[row]; r >= 0 && pageGroup === null; r = file.index.parent[r]) {
      if (file.index.id[r] === BNG_ID) pageGroup = ebcdicName(await fieldData(file, r), 0, 8);
    }
    const side = sheet.back?.placements.some((p) => p.pageNumber === pageNumber) ? 'back' : 'front';
    const placed = (side === 'back' ? sheet.back : sheet.front).placements.find((p) => p.pageNumber === pageNumber);
    const end = file.index.end[row] >= 0 ? file.index.end[row] : row;
    const content = pageOverflow(await this.getRenderModel(documentId, pageNumber));
    const onSheet = placed ? placementOverflow(placed, { width: info.widthUnits, height: info.heightUnits }, sheet.mediumSize) : null;
    return {
      ...info, sheetNumber: sheet.number, side,
      print: printInfoOf(sheet), fonts, pageGroup, tles: await tlesOfPage(file, row, this.codePageOverrides.tle),
      byteRange: [file.index.offset[row], file.index.offset[end] + file.index.length[end]],
      copies: sheet.copies, finishing: sheet.finishing,
      mediumOverlays: (side === 'back' && sheet.back?.mediumOverlays) || sheet.mediumOverlays,
      controls: { ...(sheet.controls ?? {}), constantForms: Boolean(sheet.constantForms?.[side]), suppressions: sheet.suppressions?.[side] ?? [] },
      placement: sheet.nUp > 1 && placed ? { partition: placed.partition, nUp: sheet.nUp, side, x: placed.x, y: placed.y, rotation: placed.rotation } : null,
      overflow: content || onSheet ? { ...(content ?? { left: 0, right: 0, top: 0, bottom: 0, kinds: [], count: 0 }), sheet: onSheet } : null,
    };
  }

  /**
   * Returns the print information for the sheet of a page (FR-019).
   * @param {string} documentId Document file id.
   * @param {number} pageNumber Page number.
   * @returns {Promise<{duplex: string, inputBin: number|null, outputBin: number|null,
   *   mediaType: string|null, mediumMap: string|null}>} Print information; null = not specified.
   */
  async getPrintInfo(documentId, pageNumber) {
    return printInfoOf(await this.getSheetForPage(documentId, pageNumber));
  }

  /**
   * Renders one side of a sheet: its pages at their positions plus medium overlays (task T083).
   * @param {string} documentId Document file id.
   * @param {number} sheetNumber Sheet number.
   * @param {'front'|'back'} side Side.
   * @param {{forceDuplex?: boolean}} [options] forceDuplex: a sheet of the forced duplex view.
   * @returns {Promise<{widthUnits: number, heightUnits: number, items: object[], pages: number[],
   *   firstItem: Record<number, number>}>} Render model of the side (empty back side for an odd
   *   final page); `firstItem` gives the index of each page's first item in `items`, so item
   *   indexes of a page model (search highlights) can be found on the sheet.
   */
  async getSheetRenderModel(documentId, sheetNumber, side, { forceDuplex = false } = {}) {
    const file = this.#document(documentId);
    const model = await this.#sheetModel(file, forceDuplex);
    const sheet = model.sheet(sheetNumber);
    if (!sheet) throw new RangeError(`no sheet ${sheetNumber}`);
    const placements = (side === 'back' ? sheet.back?.placements : sheet.front.placements) ?? [];
    const r = await this.#renderContext(file);
    const items = [];
    let width = sheet.mediumSize?.width ?? 0;
    let height = sheet.mediumSize?.height ?? 0;
    const firstItem = {};
    const pageAreas = [];
    // Medium overlays are merged into the medium presentation space before any page (IPDS
    // "Merging Presentation Spaces", Figure 14): they lie below the pages. Their axes are those of
    // the medium presentation space, which is turned with 2-up and 3-up.
    const { x: dx, y: dy, rotation } = sheet.mediumFrame;
    const overlays = (side === 'back' && sheet.back?.mediumOverlays) || sheet.mediumOverlays;
    for (const name of overlays) {
      const entry = await this.catalog.lookup('overlay', name, r.lookupContext);
      if (!entry) { r.missing('overlay', name); continue; }
      const ov = this.getFileRecord(entry.fileId);
      // Medium overlays come from the form definition, not from a field of the page.
      const drawn = await renderContent(r, ov, entry.beginRow, await readEnvironment(ov, entry.beginRow), { x: 0, y: 0 });
      markTestPrint(drawn);
      for (const item of drawn) items.push({ ...placeItem(item, { dx, dy, rotation }), mediumOverlay: name });
    }
    for (const p of placements) {
      const page = await this.#renderPageAsPrinted(r, file, p.pageNumber);
      // Constant forms control (MMC X'F9'): this sheet-side shows only its medium overlays.
      if (sheet.constantForms?.[side]) page.items = [];
      firstItem[p.pageNumber] = items.length;
      // The page turns clockwise about its origin, which the PGP offsets place (PGorient, T279).
      const place = { dx: p.x, dy: p.y, rotation: p.rotation ?? 0 };
      const area = placeItem({ type: 'placeholder', rect: { x: 0, y: 0, width: page.widthUnits, height: page.heightUnits } }, place).rect;
      pageAreas.push({ pageNumber: p.pageNumber, x: area.x, y: area.y, width: area.width, height: area.height, rotation: place.rotation, unitsPerInch: page.unitsPerInch });
      width = Math.max(width, area.x + area.width);
      height = Math.max(height, area.y + area.height);
      for (const item of page.items) items.push(placeItem(item, place));
    }
    // Medium preprinted form overlay (MMC X'D2'): applied last to the sheet side, mixed by
    // formblend (drawn as multiply).
    const mediumPfo = side === 'back' ? sheet.back?.mediumPfo : sheet.mediumPfo;
    if (mediumPfo) {
      const entry = await this.catalog.lookup('overlay', mediumPfo, r.lookupContext);
      if (!entry) r.missing('overlay', mediumPfo);
      else {
        const ov = this.getFileRecord(entry.fileId);
        const drawn = await renderContent(r, ov, entry.beginRow, await readEnvironment(ov, entry.beginRow), { x: 0, y: 0 });
        markTestPrint(drawn);
        for (const item of drawn) items.push({ ...placeItem(item, { dx, dy, rotation }), mediumOverlay: mediumPfo, blend: 'multiply' });
      }
    }
    if (!width || !height) {
      const info = await this.getPageInfo(documentId, sheet.front.placements[0]?.pageNumber ?? 1);
      width ||= info.widthUnits;
      height ||= info.heightUnits;
    }
    return { widthUnits: width, heightUnits: height, items, pages: placements.map((p) => p.pageNumber), firstItem, pageAreas };
  }

  /**
   * Returns the text of a page as plain lines in reading order (FR-099 text export): the page's
   * text runs grouped by baseline, top to bottom, each line left to right.
   * @param {string} documentId Document file id.
   * @param {number} pageNumber Page number starting at 1.
   * @returns {Promise<string>} Text with LF line ends.
   */
  async getPageText(documentId, pageNumber) {
    return pageTextLines(await this.getRenderModel(documentId, pageNumber)).join('\n');
  }

  /**
   * Returns what the comparison of two files needs of a page (specs/003-afp-compare): how it
   * looks and its words.
   * @param {string} documentId Document file id.
   * @param {number} pageNumber Page number starting at 1.
   * @returns {Promise<{model: object, words: import('./compare/text-compare.js').Word[]}>} Render
   *   model and words in reading order.
   */
  async getComparePage(documentId, pageNumber) {
    const model = await this.getRenderModel(documentId, pageNumber);
    return { model, words: pageWords(model) };
  }

  /**
   * Returns the signature by which the comparison pairs pages with text (FR-010).
   * @param {string} documentId Document file id.
   * @param {number} pageNumber Page number starting at 1.
   * @param {{areas?: import('./compare/areas.js').Area[]}} [options] Areas of this page whose words
   *   do not count.
   * @returns {Promise<import('./compare/page-match.js').PageSignature|null>} Signature, or null for
   *   a page without text that counts (its signature is made from the drawn page).
   */
  async getCompareSignature(documentId, pageNumber, options = {}) {
    const model = await this.getRenderModel(documentId, pageNumber);
    const words = wordsOutside(pageWords(model), options.areas ?? []);
    return words.length ? { ...wordSignature(words.map((w) => w.text)), size: [model.widthUnits, model.heightUnits] } : null;
  }

  /**
   * Compares one step of the structure of two files (specs/003-afp-compare, FR-040–FR-044), see
   * compare/structure-compare.js. Files with pending changes are refused: their fields are those of
   * the original.
   * @param {string} leftId Left file.
   * @param {string} rightId Right file.
   * @param {{resources: true}|{from: {left: number, right: number}, to: {left: number, right: number}, open?: object[]}} what
   *   The inline resources, or what follows one page pair up to and including the next one, with
   *   `open` of the step before.
   * @returns {Promise<{differences: import('./compare/structure-compare.js').Difference[], more: number,
   *   page: {differences: object[], more: number}|null, open?: object[]}>} Differences.
   */
  async compareStructure(leftId, rightId, what) {
    const { tle = null, nop = null } = this.codePageOverrides;
    const sides = [leftId, rightId].map((id) => {
      if (this.editSessions?.get(id)?.active.length) throw Object.assign(new Error('pending changes'), { code: 'pendingChanges' });
      const file = this.#document(id);
      // A page that cannot be drawn is compared with all its fields.
      const testPrint = (page) => this.getRenderModel(id, page).then((m) => testPrintMarks(file, m.items), () => null);
      const resourceTestPrint = async (row) => {
        try {
          const { items, within } = await this.#drawResource(file, row);
          const marks = testPrintMarks(file, items);
          return marks && within !== null ? { ...marks, within } : marks;
        } catch {
          return null;
        }
      };
      return { file, tle, nop, testPrint, resourceTestPrint };
    });
    return compareStructureStep(...sides, what);
  }

  /**
   * Draws an overlay or page segment of a file on its own, with its test print marked. A page
   * segment has no environment of its own: it is drawn in the one of the first page or overlay
   * that includes it, else of the first page (MO:DCA "Page Segment").
   * @param {object} file File record.
   * @param {number} row Row of its Begin field (BMO, BPS).
   * @returns {Promise<{items: object[], within: number|null}>} Render items, and the Begin field of
   *   the page or overlay a page segment is drawn in.
   */
  async #drawResource(file, row) {
    const within = file.index.id[row] === BEGIN_PAGE_SEGMENT ? await this.#includerOf(file, row) : null;
    const around = within === null ? null : await readEnvironment(file, within);
    const items = await renderContent(await this.#renderContext(file), file, row, await readEnvironment(file, row, around), { x: 0, y: 0 });
    markTestPrint(items);
    return { items, within };
  }

  /**
   * The page or overlay of a file that includes one of its page segments first.
   * @param {object} file File record.
   * @param {number} row Row of the Begin Page Segment.
   * @returns {Promise<number|null>} Row of its Begin field; the first page if none of the first
   *   includes has the name; null without pages.
   */
  async #includerOf(file, row) {
    const { index } = file;
    const name = this.catalog.entries.find((e) => e.fileId === file.id && e.beginRow === row)?.name;
    for (let r = 0, looked = 0; name && r < index.count && looked < MAX_INCLUDES; r++) {
      if (index.id[r] !== INCLUDE_PAGE_SEGMENT) continue;
      looked++;
      const include = decodeInclude(await fieldData(file, r), 14);
      if ((include.fullName ?? include.name) !== name) continue;
      let around = index.parent[r];
      while (around >= 0 && ![BEGIN_PAGE, BEGIN_OVERLAY].includes(index.id[around])) around = index.parent[around];
      if (around >= 0) return around;
    }
    return index.pages[0] ?? null;
  }

  /**
   * Returns the content of an object container (e.g. an embedded PDF for pdf.js); for a JPEG 2000
   * container or a JBIG2 IOCA image, a one-page PDF that shows the image (T311).
   * @param {string} objectRef Reference from a render item ("<fileId>:<row>").
   * @returns {Promise<{format: string, bytes: Uint8Array}>} Format and bytes.
   */
  async getEmbeddedObjectBytes(objectRef) {
    const [fileId, rowText] = String(objectRef).split(':');
    const file = this.getFileRecord(fileId);
    const row = Number(rowText);
    // JBIG2 in an IOCA image and JPEG 2000 in a container are passed to pdf.js as a one-page PDF (T311).
    if (file.index?.id[row] === BEGIN_IMAGE_OBJECT) {
      const jbig2 = await readJbig2Image(file, row);
      if (jbig2.error) throw new RangeError(jbig2.error);
      return { format: 'pdf', bytes: imagePdf({ ...jbig2, filter: 'JBIG2Decode', imageMask: true }) };
    }
    if (file.index?.id[row] !== BEGIN_OBJECT_CONTAINER) throw new RangeError(`not an object container: ${objectRef}`);
    const { format, bytes } = await readContainer(file, row);
    if (format === 'jpeg2000') return { format: 'pdf', bytes: imagePdf(jpeg2000Image(bytes, objectRef)) };
    return { format, bytes };
  }

  /**
   * Returns the original data of an image that a PDF can hold as it is (PDF export): JBIG2 of an IOCA
   * image, JPEG 2000 of an object container.
   * @param {string} objectRef Reference from a render item ("<fileId>:<row>").
   * @returns {Promise<{data: Uint8Array, width: number, height: number, filter: 'JPXDecode'|'JBIG2Decode',
   *   imageMask?: boolean}|null>} Data, or null for other objects.
   */
  async getEncodedImage(objectRef) {
    const [fileId, rowText] = String(objectRef).split(':');
    const file = this.getFileRecord(fileId);
    const row = Number(rowText);
    if (file.index?.id[row] === BEGIN_IMAGE_OBJECT) {
      const jbig2 = await readJbig2Image(file, row);
      return jbig2.error ? null : { ...jbig2, filter: 'JBIG2Decode', imageMask: true };
    }
    if (file.index?.id[row] !== BEGIN_OBJECT_CONTAINER) return null;
    const { format, bytes } = await readContainer(file, row);
    return format === 'jpeg2000' ? jpeg2000Image(bytes, objectRef) : null;
  }

  /**
   * Returns the bytes of a TrueType/OpenType font for the viewer's FontFace.
   * @param {string} ref Font reference from a glyph run, or a resource catalog id.
   * @returns {Promise<{fullName: string, bytes: Uint8Array, design: string, fontIndex: number}>} Font
   *   name, bytes, key of the font (the same for all sizes) and its number in a font collection.
   */
  async getFontBytes(ref) {
    const handle = this.fontHandles.get(ref);
    // A font reference from a glyph run, or a resource id from getResources ("<entry id>[:<font index>]").
    const entry = handle?.entry ?? this.catalog.entries.find((e) => e.id === ref || `${e.id}:${e.fontIndex}` === ref);
    if (!entry || entry.type !== 'truetypeFont') throw new RangeError(`not a TrueType/OpenType font: ${ref}`);
    if (!this.resourceCache.has(entry.id)) this.resourceCache.set(entry.id, fontBytesOf(this.getFileRecord(entry.fileId), entry));
    return { fullName: entry.displayName ?? entry.name, bytes: await this.resourceCache.get(entry.id),
      design: `${entry.id}:${entry.fontIndex ?? 0}`, fontIndex: entry.fontIndex ?? 0 };
  }

  /**
   * Lists diagnostics, optionally only for one file and/or severity.
   * @param {{fileId?: string, severity?: 'info'|'warning'|'error'}} [filter] Filter.
   * @returns {object[]} Diagnostics.
   */
  getDiagnostics(filter) {
    return this.diagnostics.list(filter);
  }

  /**
   * Sets the code page used for one category of text, overriding what the file specifies.
   * @param {'nop'|'tle'|'text'} category NOP records, TLEs, or all other text.
   * @param {string|null} id Code page id from listCodePages(), or null to use the file's code page.
   * @returns {void}
   */
  setCodePageOverride(category, id) {
    if (!OVERRIDE_CATEGORIES.includes(category)) throw new TypeError(`invalid category: ${category}`);
    if (id !== null && !catalog().some((cp) => cp.id === id)) throw new RangeError(`unknown code page: ${id}`);
    if (this.codePageOverrides[category] === id) return;
    this.codePageOverrides[category] = id;
    // Page text is decoded differently now: index it again (FR-037, FR-060). Only page text is
    // indexed; TLE and NOP choices do not touch the index.
    if (category === 'text') this.#resetSearch();
  }

  /**
   * Returns the current code page overrides.
   * @returns {{nop: string|null, tle: string|null, text: string|null}} Overrides.
   */
  getCodePageOverrides() {
    return { ...this.codePageOverrides };
  }

  /**
   * Lists every code page the user can choose.
   * @returns {{id: string, label: string, kind: string}[]} Code pages.
   */
  listCodePages() {
    return catalog();
  }

  /**
   * Finds the structured field that contains a byte offset.
   * @param {string} fileId File id.
   * @param {number} offset Byte offset in the file.
   * @returns {number|null} Field index (row), or null if no field covers the offset.
   */
  findFieldAtOffset(fileId, offset) {
    return fieldAtOffset(this.getFileRecord(fileId), offset);
  }

  /**
   * Decodes one structured field (data-model "StructuredField", see modca/fields.js).
   * @param {string} fileId File id.
   * @param {number|null} fieldIndex Field index (row).
   * @param {string|null} [key] Key of a field pending changes add (then fieldIndex is null).
   * @returns {Promise<object>} The field with parameters, triplets, `decoded` and raw bytes.
   */
  async getField(fileId, fieldIndex, key = null) {
    const file = this.getFileRecord(fileId);
    const pending = this.#pendingField(fileId, { row: fieldIndex, key });
    const field = await fieldOf(file, key ? null : fieldIndex, this.codePageOverrides.tle ?? null, pending);
    return pending ? { ...field, pending: true } : field;
  }

  /**
   * The bytes pending changes give a field (feature 002): a changed field (not one deactivated,
   * which keeps its data) or an added one.
   * @param {string} fileId File id.
   * @param {{row?: number|null, key?: string|null}} target Row, or key of an added field.
   * @returns {{bytes: Uint8Array, near: number}|null} Bytes and the row they belong to or follow.
   */
  #pendingField(fileId, { row = null, key = null }) {
    const session = this.editSessions?.get(fileId);
    if (!session) return null;
    const { rows, inserts } = session.fold();
    if (key) {
      for (const [after, list] of inserts) {
        const ins = list.find((x) => x.key === key);
        if (ins) return { bytes: ins.bytes, near: after };
      }
      throw Object.assign(new Error(`no added field ${key}`), { code: 'notFound' });
    }
    const c = rows.get(row);
    if (c?.op !== 'replace') return null;
    const id = this.getFileRecord(fileId).index.id[row];
    if (id !== 0xd3eeee && c.bytes[3] === 0xd3 && c.bytes[4] === 0xee && c.bytes[5] === 0xee) return null;
    return { bytes: c.bytes, near: row };
  }

  /**
   * Lists structured fields of a row range (FR-031, FR-033).
   * @param {string} fileId File id.
   * @param {[number, number]} [range] First and last row; the whole file when omitted.
   * @param {{text?: string, ids?: string[]}} [filter] Name or identifier filter.
   * @returns {object[]} Field summaries.
   */
  getFields(fileId, range, filter) {
    return fieldsOf(this.getFileRecord(fileId), range, filter);
  }

  /**
   * Finds fields for the structure view's search: by type (short name, full name, identifier, as
   * getFields) and by the text the tree shows for them (names of pages, groups, documents and
   * resources, TLE names and values, NOP texts; case-insensitive, substring). The shown texts are
   * read once per file and code page choice, then kept.
   * @param {string} fileId File id.
   * @param {string} text Text to find.
   * @returns {Promise<number[]>} Matching rows in file order.
   */
  async findFields(fileId, text) {
    const file = this.getFileRecord(fileId);
    const q = text.trim();
    if (!q) return [];
    const rows = new Set(fieldsOf(file, undefined, { text: q }).map((f) => f.index));
    const shown = await this.#shownTexts(file);
    const needle = q.toLowerCase();
    for (let i = 0; i < shown.rows.length; i++) if (shown.texts[i].includes(needle)) rows.add(shown.rows[i]);
    return [...rows].sort((a, b) => a - b);
  }

  /**
   * The texts the structure tree shows for the fields of a file (lower case), built once per file
   * and code page choice.
   * @param {object} file File record.
   * @returns {Promise<{rows: number[], texts: string[]}>} Rows and their texts.
   */
  #shownTexts(file) {
    const { tle = null, nop = null } = this.codePageOverrides;
    const key = `${tle}|${nop}`;
    this.shownTextCache ??= new Map();
    const cached = this.shownTextCache.get(file.id);
    if (cached?.key === key) return cached.promise;
    const promise = (async () => {
      const { index } = file;
      const read = sequentialReader(file);
      const rows = [];
      const texts = [];
      for (let row = 0; row < index.count; row++) {
        if (!hasShownText(index, row)) continue;
        const s = await shownText(file, row, read, { tle, nop }).catch(() => '');
        if (s) {
          rows.push(row);
          texts.push(s.toLowerCase());
        }
      }
      return { rows, texts };
    })();
    this.shownTextCache.set(file.id, { key, promise });
    promise.catch(() => this.shownTextCache.delete(file.id));
    return promise;
  }

  /**
   * Returns the children of a structure tree node, or the top-level nodes (FR-030).
   * @param {string} fileId File id.
   * @param {string} [parentNodeId] Node id.
   * @returns {Promise<object[]>} Tree nodes.
   */
  async getTree(fileId, parentNodeId) {
    const { tle = null, nop = null } = this.codePageOverrides;
    const file = this.getFileRecord(fileId);
    const session = this.editSessions?.get(fileId);
    if (!session) return treeOf(file, parentNodeId, { tle, nop });
    // Pending changes (US5, FR-043; feature 002): the tree shows what the copy will have. Changed
    // fields show their new data (TLE values, NOP texts), added ones appear where they go, and
    // deleted, deactivated (become NOPs) and changed fields are marked.
    const { rows, inserts } = session.fold();
    const { index } = file;
    const isNopBytes = (b) => b[3] === 0xd3 && b[4] === 0xee && b[5] === 0xee;
    const deactivated = (row, b) => index.id[row] !== 0xd3eeee && isNopBytes(b);
    const pending = {
      data: (row) => {
        const c = rows.get(row);
        if (c?.op !== 'replace' || deactivated(row, c.bytes)) return undefined;
        return c.bytes.subarray(index.header[row] ?? 9);
      },
      inserts,
    };
    const nodes = await treeOf(file, parentNodeId, { tle, nop, pending });
    for (const node of nodes) {
      if (node.type !== 'field' || node.row === null) continue;
      const change = rows.get(node.row);
      if (change?.op === 'remove') node.edit = 'deleted';
      else if (change?.op === 'replace') {
        if (deactivated(node.row, change.bytes)) node.edit = 'deactivated';
        // Bytes put back as they were (a deactivation undone by activating) are no change.
        else if (!(await this.#sameAsFile(file, node.row, change.bytes))) node.edit = 'changed';
      }
    }
    return nodes;
  }

  /**
   * Whether bytes are those a field has in the file.
   * @param {object} file File record.
   * @param {number} row Row.
   * @param {Uint8Array} bytes Bytes (X'5A' and the whole field).
   * @returns {Promise<boolean>} True if the same.
   */
  async #sameAsFile(file, row, bytes) {
    if (bytes.length !== file.index.length[row]) return false;
    const old = await file.byteSource.read(file.index.offset[row], file.index.length[row]);
    return old.every((v, i) => v === bytes[i]);
  }

  /**
   * Lists the tree node ids from the top level to the node of a field or page (FR-034).
   * @param {string} fileId File id.
   * @param {{row?: number, pageNumber?: number}} target Field row or page number.
   * @returns {string[]} Node ids, top level first.
   */
  getTreePath(fileId, target) {
    const file = this.getFileRecord(fileId);
    const row = target.pageNumber !== undefined ? file.index.pages[target.pageNumber - 1] : target.row;
    if (row === undefined) throw new RangeError(`no page ${target.pageNumber}`);
    return treePath(file, row);
  }

  /**
   * Maps a structured field to its page and to the object render items point to (FR-034).
   * @param {string} fileId File id.
   * @param {number} fieldIndex Field index (row).
   * @returns {{pageNumber: number|null, sourceField: number|null}} Page and object row.
   */
  locate(fileId, fieldIndex) {
    return locateField(this.getFileRecord(fileId), fieldIndex);
  }

  /**
   * Returns a hex display of file bytes (FR-032): rows of 16 bytes with a text column.
   * @param {string} fileId File id.
   * @param {number} offset First byte.
   * @param {number} length Number of bytes (at most 1 MiB per call).
   * @param {string} [codePage] Code page of the text column; default: the `text` override, else
   *   EBCDIC 273.
   * @param {{row?: number|null, key?: string|null}|null} [target] A field: its bytes as pending
   *   changes make them, when they change it or add it.
   * @returns {Promise<{rows: {offset: number, hex: string, text: string}[]}>} Rows.
   */
  async getHex(fileId, offset, length, codePage, target = null) {
    const file = this.getFileRecord(fileId);
    // A field as pending changes make it (feature 002).
    const pending = target ? this.#pendingField(fileId, target) : null;
    if (pending) return { rows: await hexRows(pending.bytes, offset ?? 0, codePage ?? this.codePageOverrides.text ?? DEFAULT_CODE_PAGE) };
    const start = Math.max(0, Math.min(offset, file.size));
    const n = Math.max(0, Math.min(length, file.size - start, 1 << 20));
    const bytes = n ? await file.byteSource.read(start, n) : new Uint8Array(0);
    return { rows: await hexRows(bytes, start, codePage ?? this.codePageOverrides.text ?? DEFAULT_CODE_PAGE) };
  }

  /**
   * Lists the Tag Logical Elements of a file (FR-035), decoded with the file's code pages or the
   * `tle` override.
   * @param {string} fileId File id (usually a document).
   * @returns {Promise<object[]>} Data-model Tle objects.
   */
  async getTles(fileId) {
    const file = this.getFileRecord(fileId);
    return decodeTles(await this.#tleStore(file), file.index, this.codePageOverrides.tle);
  }

  /**
   * The undecoded TLEs of a file, collected once (meta/tle.js TleStore).
   * @param {object} file File record.
   * @returns {Promise<import('./meta/tle.js').TleStore>} TLEs.
   */
  #tleStore(file) {
    file.tles ??= collectTles(file, (d) => this.diagnostics.add(d));
    return file.tles;
  }

  /**
   * The TLE table of a file for the current TLE code page, built once per code page choice.
   * @param {string} fileId File id.
   * @returns {Promise<TleTable>} Table.
   */
  async #tleTable(fileId) {
    const file = this.getFileRecord(fileId);
    const override = this.codePageOverrides.tle;
    if (file.tleTable?.override !== override) {
      file.tleTable = {
        override,
        table: (async () => {
          const store = await this.#tleStore(file);
          await loadTleCodePages(store, override);
          const decodeAt = (st, i) => {
            const cp = st.codePagesOf(i, override);
            // Names are keys (columns, cells): kept as decoded, so names that differ only in
            // characters the display replaces stay apart (test report 2 finding 4).
            return { name: decodeBytes(cp.name, st.nameBytes(i)), value: printable(decodeBytes(cp.value, st.valueBytes(i))) };
          };
          const table = new TleTable(store, decodeAt, (row) => pagesWithin(file.index, row));
          // Edits work on the decoded text itself; "·" for control characters is only for showing
          // (test report finding 11).
          table.rawAt = (st, i) => {
            const cp = st.codePagesOf(i, override);
            return { name: decodeBytes(cp.name, st.nameBytes(i)), value: decodeBytes(cp.value, st.valueBytes(i)) };
          };
          // Pending edits stay visible after the table is rebuilt for another code page.
          const session = this.editSessions.get(fileId);
          if (session) {
            await readPendingTles(file, session, () => this.codePageOverrides.tle);
            table.applyEdits(tleEdits(session), touchedTleRows(session, table));
          }
          return table;
        })(),
      };
    }
    return file.tleTable.table;
  }

  // ------------------------------------------------------------------ editing (feature 002)

  /**
   * Turns edit mode on for one AFP file (FR-001). Only one file is edited at a time (FR-002a):
   * the session of another file ends if it has no pending changes, else this one is refused.
   * @param {string} fileId File id.
   * @returns {{active: boolean, count: number, redoCount: number, changes: {kind: string, label: string}[], copyName: string}} Edit state.
   * @throws {Error} Code `otherFileEditing` (with that file's `fileId`, `fileName` and `count`)
   *   while another file has pending changes.
   */
  startEdit(fileId) {
    const file = this.getFileRecord(fileId);
    if (!file.index) throw Object.assign(new Error('only indexed AFP files can be edited'), { code: 'notAllowed' });
    for (const [id, session] of this.editSessions) {
      if (id === fileId) continue;
      if (session.count) {
        throw Object.assign(new Error('another file has pending changes'),
          { code: 'otherFileEditing', fileId: id, fileName: this.getFileRecord(id).name, count: session.count });
      }
      this.editSessions.delete(id);
    }
    if (!this.editSessions.has(fileId)) {
      const session = new EditSession(fileId);
      session.ownerOf = (after) => insertOwner(file.index, after);
      this.editSessions.set(fileId, session);
    }
    // Pending text changes are drawn: the renderer reads changed text fields through this (US6).
    file.dataOverlay ??= (row) => {
      const session = this.editSessions.get(fileId);
      return session ? textOverlay(session).get(row)?.data : undefined;
    };
    return this.getEditState(fileId);
  }

  /**
   * Turns edit mode off (FR-007): only without pending changes, or when they are discarded.
   * @param {string} fileId File id.
   * @param {{discard?: boolean}} [options] Discard pending changes.
   * @returns {Promise<{active: boolean}>} Edit state.
   * @throws {Error} Code `pendingChanges` if there are changes and `discard` is not set.
   */
  async stopEdit(fileId, options = {}) {
    const session = this.editSessions.get(fileId);
    if (session?.count && !options.discard) throw Object.assign(new Error('there are pending changes'), { code: 'pendingChanges' });
    // The session ends now: edits still waiting for it are not applied (#serial; test report 6
    // finding 5), and a new session starts from the original.
    this.editSessions.delete(fileId);
    if (session?.count) {
      session.discard();
      await this.#refreshEdits(fileId);
    }
    return { active: false };
  }

  /**
   * The edit state of a file (FR-003).
   * @param {string} fileId File id.
   * @returns {{active: boolean, count: number, redoCount: number, changes: {kind: string, label: string}[], copyName: string}} State.
   */
  getEditState(fileId) {
    const file = this.getFileRecord(fileId);
    const session = this.editSessions.get(fileId);
    return {
      active: !!session, count: session?.count ?? 0, redoCount: session?.redoCount ?? 0, changes: (session?.changes ?? []).map(({ kind, label }) => ({ kind, label })),
      copyName: this.#copyName(file),
    };
  }

  /**
   * The session of a file in edit mode.
   * @param {string} fileId File id.
   * @returns {EditSession} Session.
   * @throws {Error} Code `notEditing` if edit mode is off for the file.
   */
  #session(fileId) {
    const session = this.editSessions.get(fileId);
    if (!session) throw Object.assign(new Error('edit mode is off for this file'), { code: 'notEditing' });
    return session;
  }

  /**
   * Shows the folded edits in the TLE table again (after undo, redo or discard).
   * @param {string} fileId File id.
   * @returns {Promise<void>} Resolves when done.
   */
  async #refreshEdits(fileId) {
    const file = this.getFileRecord(fileId);
    if (!file.tleTable) return;
    const table = await file.tleTable.table;
    const session = this.editSessions.get(fileId);
    // A change undone while another code page was chosen comes back in the one chosen now.
    if (session) await readPendingTles(file, session, () => this.codePageOverrides.tle);
    table.applyEdits(session ? tleEdits(session) : { values: new Map(), added: new Map() }, session ? touchedTleRows(session, table) : []);
  }

  /**
   * Undoes the last pending change (FR-003).
   * @param {string} fileId File id.
   * @returns {Promise<object>} Edit state.
   */
  async undo(fileId) {
    return this.#serial(fileId, async () => {
      this.#session(fileId).undo();
      await this.#refreshEdits(fileId);
      return this.getEditState(fileId);
    });
  }

  /**
   * Applies the last undone change again (FR-003).
   * @param {string} fileId File id.
   * @returns {Promise<object>} Edit state.
   */
  async redo(fileId) {
    return this.#serial(fileId, async () => {
      this.#session(fileId).redo();
      await this.#refreshEdits(fileId);
      return this.getEditState(fileId);
    });
  }

  /**
   * Discards all pending changes (FR-003).
   * @param {string} fileId File id.
   * @returns {Promise<object>} Edit state.
   */
  async discardChanges(fileId) {
    return this.#serial(fileId, async () => {
      this.#session(fileId).discard();
      await this.#refreshEdits(fileId);
      return this.getEditState(fileId);
    });
  }

  /**
   * What saving will do besides the pending changes (FR-006, FR-006a): the document index
   * entries the copy gets adjusted and the references it keeps that the copy may no longer
   * satisfy.
   * @param {string} fileId File id.
   * @returns {Promise<{name: string, indexUpdates: {row: number, values: object[]}[],
   *   unsatisfiedRefs: {kind: 'indexEntry'|'afpTag'|'link'|'separateIndex'}[],
   *   problems: {row: number, offset: number, reason: string}[], orphanResources: object[]}>}
   *   Summary for the save dialog (references: doc-index.js KeptEntry and references.js
   *   Reference; problems: check.js, they block saving, FR-009b).
   */
  async prepareCopy(fileId) {
    return this.#serial(fileId, async () => {
      const file = this.getFileRecord(fileId);
      const folded = this.#session(fileId).fold();
      // AFP Tagging pointers rewritten (T094), then the document index over the result.
      const tagging = await planTaggingUpdates(file, folded, () => this.getXmp(fileId));
      const state = withTaggingUpdates(folded, tagging.updates);
      const { updates, kept } = await planIndexUpdates(file, state);
      const others = await findUnsatisfiedRefs(file, folded, () => this.getXmp(fileId), (row) => this.#tleOwnerOf(file, row));
      const final = withIndexUpdates(state, updates);
      const problems = await checkCopy(file, final);
      // The end check reads the built copy (a Blob of slices of the original and the new fields).
      if (!problems.length) problems.push(...(await verifyIndex(file, final, await assembleCopy(file, final))));
      return {
        name: this.#copyName(file),
        indexUpdates: updates.map(({ row, values }) => ({ row, values })),
        taggingUpdates: tagging.updates.reduce((n, u) => n + u.tags, 0),
        unsatisfiedRefs: [...kept.map((k) => ({ kind: 'indexEntry', ...k })), ...others],
        problems: problems.map((p) => ({ ...p, offset: file.index.offset[p.row] })),
        orphanResources: (await this.#orphans(file, state)).map(({ id, type, name }) => ({ id, type, name })),
      };
    });
  }

  /**
   * Builds the edited copy (FR-004, FR-005, FR-008), with its document index adjusted
   * (FR-006a); the original is only read.
   * @param {string} fileId File id.
   * @param {{removeResources?: string[]}} [options] Ids of resources from prepareCopy's
   *   `orphanResources` to leave out of the copy.
   * @returns {Promise<{blob: Blob, name: string}>} The copy and its suggested name.
   */
  async buildCopy(fileId, { removeResources = [] } = {}) {
    return this.#serial(fileId, async () => {
      const file = this.getFileRecord(fileId);
      let state = this.#session(fileId).fold();
      // Resources only removed parts used, which the user chose to leave out (FR-033).
      if (removeResources.length) {
        const entries = this.catalog.list().filter((e) => e.origin === 'inline' && e.fileId === file.id);
        const chosen = await removableResources(file, state, entries,
          (await this.#orphans(file, state)).filter((o) => removeResources.includes(o.id)));
        if (chosen.length) {
          const inserts = new Map([...state.inserts].map(([k, v]) => [k, [...v]]));
          const left = chosen.map((o) => [o.from, o.to]);
          // A resource group with nothing left in it goes as well.
          left.push(...emptiedResourceGroups(file, [...state.ranges, ...left]));
          const next = { rows: new Map(state.rows), inserts, ranges: [...state.ranges, ...left] };
          applyRanges(next, left, this.#session(fileId).ownerOf);
          state = next;
        }
      }
      const tagging = await planTaggingUpdates(file, state, () => this.getXmp(fileId));
      state = withTaggingUpdates(state, tagging.updates);
      const { updates } = await planIndexUpdates(file, state);
      const final = withIndexUpdates(state, updates);
      // A copy with a field that breaks MO:DCA or its encoding is not written (FR-009b).
      const problems = await checkCopy(file, final);
      let blob = null;
      if (!problems.length) {
        blob = await assembleCopy(file, final, {
          onProgress: (done, total) => this.onProgress({ phase: 'copy', fileId, done, total }),
        });
        problems.push(...(await verifyIndex(file, final, blob)));
      }
      if (problems.length) {
        const e = new NotAllowedError(`the copy would contain invalid fields (${problems.map((p) => p.reason).join(', ')})`, 'copyInvalid');
        e.problems = problems;
        throw e;
      }
      return { blob, name: this.#copyName(file) };
    });
  }

  /**
   * The name suggested for a file's copy (FR-004b): not the name of a file that is open.
   * @param {object} file File record.
   * @returns {string} File name.
   */
  #copyName(file) {
    return copyName(file.name, [...this.files.values()].map((f) => f.name.split('/').pop()));
  }

  /**
   * Adds a saved copy to the open files as if it had been opened (FR-004a). It takes the place of
   * the original in its folder and uses the same form definition, so it finds the same resources
   * (code page choices hold for all files anyway). The original then has no pending changes any
   * more; if the copy cannot be read, they stay and the copy is not added.
   * @param {string} fileId File id of the original.
   * @param {Blob} blob The copy as saved.
   * @param {string} name Name it was saved under.
   * @returns {Promise<AfpFileSummary>} Summary of the copy.
   * @throws {Error} Code `copyUnreadable` if it is not a readable AFP document.
   */
  async openCopy(fileId, blob, name) {
    const original = this.getFileRecord(fileId);
    const folder = original.path.slice(0, original.path.lastIndexOf('/') + 1);
    const [copy] = await this.addFiles([createBlobSource(blob, name, folder + name)], original.source);
    if (copy?.kind !== original.kind || this.getFileRecord(copy.id).state !== 'ready') {
      if (copy) this.files.delete(copy.id);
      throw Object.assign(new Error('the copy cannot be read'), { code: 'copyUnreadable' });
    }
    const formdef = this.formdefChoice?.get(fileId);
    if (formdef) this.formdefChoice.set(copy.id, formdef);
    await this.stopEdit(fileId, { discard: true });
    return copy;
  }

  /**
   * Context for TLE edits.
   * @param {string} fileId File id.
   * @returns {Promise<object>} {file, store, table, session, override}.
   */
  async #tleContext(fileId) {
    const session = this.#session(fileId);
    const file = this.getFileRecord(fileId);
    const store = await this.#tleStore(file);
    let override;
    let table;
    // The table shows the texts in the code page they are then written in.
    do {
      override = this.codePageOverrides.tle;
      table = await this.#tleTable(fileId);
    } while (override !== this.codePageOverrides.tle);
    // isCurrent: the session is still the file's (a change that ran while edit mode ended is not
    // applied; test report 7 finding 4).
    return { file, store, table, session, override, isCurrent: () => this.editSessions.get(fileId) === session };
  }

  /**
   * Gives an edit to the TLE table shown now when it is not the one the edit was made on (the
   * table is rebuilt when the TLE code page changes; test report 8 finding 05).
   * @param {string} fileId File id.
   * @param {{table: object}} ctx The edit's context.
   * @returns {Promise<void>} Resolves when done.
   */
  async #syncTable(fileId, ctx) {
    const file = this.getFileRecord(fileId);
    if (file.tleTable && (await file.tleTable.table) !== ctx.table) await this.#refreshEdits(fileId);
  }

  /**
   * Runs the edits of one file one after another (each sees the state the one before left), and
   * the copy after the edits asked for before it (report 6 finding 6).
   * @param {string} fileId File id.
   * @param {() => Promise<*>} task The edit.
   * @returns {Promise<*>} Its result.
   */
  #serial(fileId, task) {
    this.editQueues ??= new Map();
    // Bound to the session it was asked for: if edit mode ends (or ends and starts again) before
    // its turn, it does nothing (test report 6 finding 5).
    const session = this.editSessions.get(fileId);
    const guarded = () => {
      if (this.editSessions.get(fileId) !== session) throw Object.assign(new Error('the edit session ended'), { code: 'notEditing' });
      return task();
    };
    const run = (this.editQueues.get(fileId) ?? Promise.resolve()).then(guarded, guarded);
    this.editQueues.set(fileId, run.catch(() => {}));
    return run;
  }

  /**
   * The page or page group row a TLE belongs to in the TLE table (for TLEs in a document index,
   * the one the index assigns them), or −1.
   * @param {object} file File record.
   * @param {number} row Row of the TLE.
   * @returns {Promise<number>} Owner row.
   */
  async #tleOwnerOf(file, row) {
    if (!file.tleOwnerByRow) {
      const store = await this.#tleStore(file);
      const map = new Map();
      for (let i = 0; i < store.count; i++) map.set(store.row[i], store.ownerRef[i]);
      file.tleOwnerByRow = map;
    }
    return file.tleOwnerByRow.get(row) ?? -1;
  }

  /**
   * Table rows given as a list or as a view (filter and sort of the TLE browser: all shown rows).
   * @param {TleTable} table Table.
   * @param {{rows?: number[], view?: {filter?: string, sort?: object|null}}} which Rows.
   * @returns {number[]} Row numbers.
   */
  #tleRows(table, which) {
    // Each row once, and only rows the table has (test report 2 finding 13).
    const rows = which?.view ? [...table.rowsOf(which.view)] : [...(which?.rows ?? [])];
    return [...new Set(rows)].filter((r) => Number.isInteger(r) && r >= 0 && r < table.count);
  }

  /**
   * The TLEs of one cell of the TLE table, for editing each on its own (FR-010).
   * @param {string} fileId File id.
   * @param {number} row Table row.
   * @param {string} name Attribute name.
   * @returns {Promise<{id: string, value: string}[]>} TLEs with their current values.
   */
  async getTleCell(fileId, row, name) {
    return columnTles(await this.#tleContext(fileId), [row], name)[0];
  }

  /**
   * The TLE of a structured field, for editing it in the structure view: its id for
   * setTleValues, its name and its value with pending changes.
   * @param {string} fileId File id.
   * @param {{row?: number|null, key?: string|null}} target TLE field row, or key of an added TLE.
   * @returns {Promise<{id: string, name: string, value: string|null, inRemoved?: boolean}|null>} TLE
   *   (value null: deleted; `inRemoved`: inside a removed page, page group or document), or null
   *   when the field is no TLE (or a continuation segment).
   */
  async getTleOfField(fileId, { row = null, key = null }) {
    const ctx = await this.#tleContext(fileId);
    const edits = tleEdits(ctx.session);
    if (key) {
      const a = edits.added.get(key);
      return a ? { id: key, name: a.name, value: a.value } : null;
    }
    const { store } = ctx;
    // TLEs are kept in file order: binary search for the row.
    let lo = 0;
    let hi = store.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (store.row[mid] < row) lo = mid + 1;
      else if (store.row[mid] > row) hi = mid - 1;
      else {
        const t = (ctx.table.rawAt ?? ctx.table.decodeAt)(store, mid);
        const value = edits.values.has(mid) ? edits.values.get(mid) : t.value;
        // Inside a removed page, page group or document: it comes back only with that (F-06).
        const inRemoved = (ctx.session.fold().ranges ?? []).some(([a, b]) => row >= a && row <= b);
        return { id: `t${mid}`, name: ctx.table.decodeAt(store, mid).name, value, ...(inRemoved ? { inRemoved } : {}) };
      }
    }
    return null;
  }

  /**
   * Brings deleted TLEs back as one change, with their values in the file.
   * @param {string} fileId File id.
   * @param {string[]} ids TLE ids ("t<number>", getTleOfField or getTleCell).
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state and `touched`.
   */
  async restoreTles(fileId, ids, label = 'TLE') {
    return this.#serial(fileId, async () => {
      const ctx = await this.#tleContext(fileId);
      const touched = await restoreTles(ctx, ids, label);
      await this.#syncTable(fileId, ctx);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * Changes or deletes single TLEs (FR-010, FR-012) as one change.
   * @param {string} fileId File id.
   * @param {{id: string, value: string|null}[]} sets TLE ids (from getTleCell) and new values (null = delete).
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state.
   */
  async setTleValues(fileId, sets, label = 'TLE') {
    return this.#serial(fileId, async () => {
      const ctx = await this.#tleContext(fileId);
      await applyTleChange(ctx, sets.some((t) => t.value !== null) ? 'tle.set' : 'tle.delete', label, sets);
      await this.#syncTable(fileId, ctx);
      return this.getEditState(fileId);
    });
  }

  /**
   * Sets one value for an attribute in many rows (FR-011); rows without it get a new TLE.
   * @param {string} fileId File id.
   * @param {{rows?: number[], view?: object}} which Rows.
   * @param {string} name Attribute name.
   * @param {string} value Value.
   * @returns {Promise<object>} Edit state and the number of TLEs touched (`touched`).
   */
  async setTleColumn(fileId, which, name, value) {
    return this.#serial(fileId, async () => {
      const ctx = await this.#tleContext(fileId);
      const touched = await setTleColumn(ctx, this.#tleRows(ctx.table, which), name, value);
      await this.#syncTable(fileId, ctx);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * Deletes the TLEs of an attribute in many rows (FR-012).
   * @param {string} fileId File id.
   * @param {{rows?: number[], view?: object}} which Rows.
   * @param {string} name Attribute name.
   * @returns {Promise<object>} Edit state and `touched`.
   */
  async deleteTleColumn(fileId, which, name) {
    return this.#serial(fileId, async () => {
      const ctx = await this.#tleContext(fileId);
      const sets = columnTles(ctx, this.#tleRows(ctx.table, which), name).flat().map((t) => ({ id: t.id, value: null }));
      const touched = await applyTleChange(ctx, 'tle.delete', `${name} ✕`, sets);
      await this.#syncTable(fileId, ctx);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * Adds a TLE with a new name to many rows (FR-013), after each owner's existing TLEs. Only names
   * the file does not have yet (ignoring case) can be added, so no owner gets a name twice
   * (maintainer decision 2026-12-03); values of an existing name are set with setTleColumn.
   * @param {string} fileId File id.
   * @param {{rows?: number[], view?: object}} which Rows.
   * @param {string} name Attribute name.
   * @param {string} value Value.
   * @returns {Promise<object>} Edit state and `touched`.
   * @throws {NotAllowedError} Reason `nameExists` (field `existing`: the name in the file) if the
   *   name exists.
   */
  async addTle(fileId, which, name, value) {
    // One edit after the other: two calls at once would both pass the name check (test report
    // 5 finding 9).
    return this.#serial(fileId, async () => {
      const ctx = await this.#tleContext(fileId);
      const key = name.trim().toLowerCase();
      // The table's columns and the names added in this session (the table may have been rebuilt
      // meanwhile; test report 8 finding 05).
      const added = [...tleEdits(ctx.session).added.values()].filter((a) => a.value !== null).map((a) => a.name);
      const existing = [...ctx.table.columns, ...added].find((c) => c.trim().toLowerCase() === key);
      if (existing !== undefined) {
        throw Object.assign(new NotAllowedError(`a TLE named "${existing}" exists`, 'nameExists'), { existing });
      }
      const adds = this.#tleRows(ctx.table, which).map((row) => ({ row, name, value }));
      const touched = await applyTleChange(ctx, 'tle.add', `+ ${name} = ${value}`, [], adds);
      await this.#syncTable(fileId, ctx);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * Previews a search and replace over TLE values (FR-014): plain text, no placeholders.
   * @param {string} fileId File id.
   * @param {{search: string, replacement: string, ignoreCase?: boolean, columns?: string[]|null, which: object}} spec
   *   Text to find, replacement, case, columns (null = all) and rows.
   * @returns {Promise<{count: number, empty: number, samples: object[]}>} Preview.
   */
  async previewTleReplace(fileId, spec) {
    const ctx = await this.#tleContext(fileId);
    return previewTleReplace(ctx, { ...spec, rows: this.#tleRows(ctx.table, spec.which) });
  }

  /**
   * Applies a search and replace over TLE values as one change (FR-014).
   * @param {string} fileId File id.
   * @param {object} spec As previewTleReplace.
   * @returns {Promise<object>} Edit state and `touched`.
   */
  async applyTleReplace(fileId, spec) {
    return this.#serial(fileId, async () => {
      const ctx = await this.#tleContext(fileId);
      const touched = await applyTleReplace(ctx, { ...spec, rows: this.#tleRows(ctx.table, spec.which) });
      await this.#syncTable(fileId, ctx);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * A window of rows of the TLE table (TLE browser, FR-035): the library keeps the table and the
   * viewer asks for the rows it shows (T230).
   * @param {string} fileId File id.
   * @param {{filter?: string, sort?: {key: string, direction: 'asc'|'desc'}|null, start?: number, count?: number}} [options]
   *   Filter text (see search/text-filter.js), sort column ('owner', 'level', 'pages', 'tle:<name>') and window.
   * @returns {Promise<{columns: string[], total: number, shown: number, start: number, rows: object[]}>}
   *   Attribute names, all rows, rows in the view, and the window's rows (TleRow plus `row`).
   */
  async queryTleTable(fileId, options = {}) {
    return (await this.#tleTable(fileId)).query(options);
  }

  /**
   * Finds the row of a page in a view of the TLE table: its innermost page group, else its own row.
   * @param {string} fileId File id.
   * @param {{filter?: string, sort?: object|null}} options View.
   * @param {number} pageNumber Page number.
   * @returns {Promise<number>} Position in the view, or −1.
   */
  async findTleRowOfPage(fileId, options, pageNumber) {
    return (await this.#tleTable(fileId)).positionOfPage(options ?? {}, pageNumber);
  }

  /**
   * Exports a view of the TLE table as CSV or JSON (FR-035).
   * @param {string} fileId File id.
   * @param {{filter?: string, sort?: object|null}} options View.
   * @param {'csv'|'json'} format Format.
   * @param {{key: string, label: string}[]} columns Columns shown, in order.
   * @param {Record<string, string>} [levelLabels] Owner type → label for the CSV level column.
   * @returns {Promise<string>} File content.
   */
  async exportTleTable(fileId, options, format, columns, levelLabels = {}) {
    return (await this.#tleTable(fileId)).export(options ?? {}, format, columns, levelLabels);
  }

  /**
   * Arranges the TLEs of a file as the TLE browser's table (FR-035): one row per page group (or
   * page, or document) that carries TLEs, one column per attribute name.
   * @param {string} fileId File id.
   * @returns {Promise<{columns: string[], rows: object[]}>} Table (see meta/tle-table.js).
   */
  async getTleTable(fileId) {
    const table = await this.#tleTable(fileId);
    const { columns, rows } = table.query({ count: table.count });
    return { columns, rows: rows.map(({ row, ...r }) => r) };
  }

  /**
   * Lists the NOP records of a file (FR-036), decoded with the `nop` override, else per record in EBCDIC 273 or Windows-1252.
   * @param {string} fileId File id.
   * @returns {Promise<object[]>} Data-model Nop objects with `text` and `hex`.
   */
  async getNops(fileId) {
    const nops = await readNops(this.getFileRecord(fileId), this.codePageOverrides.nop);
    // In edit mode with the pending edits and their marks (FR-023).
    const session = this.editSessions.get(fileId);
    return session ? editedNops(nops, session, this.codePageOverrides.nop) : nops;
  }

  /**
   * Context for NOP edits.
   * @param {string} fileId File id.
   * @returns {object} {file, session, override, isCurrent}.
   */
  #nopContext(fileId) {
    const session = this.#session(fileId);
    return { file: this.getFileRecord(fileId), session, override: this.codePageOverrides.nop, isCurrent: () => this.editSessions.get(fileId) === session };
  }

  /**
   * The text of a NOP as it is, control characters included, for editing it (FR-020).
   * @param {string} fileId File id.
   * @param {number|string} id NOP (`id` of a getNops row).
   * @returns {Promise<{text: string, exact: boolean, codePage: string}>} Text; `exact`: writing it
   *   back gives the same bytes.
   */
  async getNopText(fileId, id) {
    return this.#serial(fileId, () => nopEditText(this.#nopContext(fileId), id));
  }

  /**
   * Sets one text for NOPs (FR-020, FR-021), each written in the encoding it is shown in.
   * @param {string} fileId File id.
   * @param {(number|string)[]} ids NOPs: `id` of the rows getNops returns.
   * @param {string} text Text.
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state and the number of NOPs changed (`touched`).
   */
  async setNopText(fileId, ids, text, label) {
    return this.#serial(fileId, async () => {
      const touched = await setNopText(this.#nopContext(fileId), ids, text, label);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * Deletes NOPs (FR-021).
   * @param {string} fileId File id.
   * @param {(number|string)[]} ids NOPs.
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state and `touched`.
   */
  async deleteNops(fileId, ids, label) {
    return this.#serial(fileId, async () => {
      const touched = await deleteNops(this.#nopContext(fileId), ids, label);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * Adds a NOP after a NOP or at the start of a page or document (FR-022).
   * @param {string} fileId File id.
   * @param {{after: number|string}|{pageStart: number}|{documentStart: number|null}} place Place
   *   (edit/nop-edit.js NopPlace).
   * @param {string} text Text.
   * @param {string} [codePage] Code page (default: the one chosen for NOPs, else EBCDIC 273).
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state, `touched` and the new NOP's `id`.
   */
  async addNop(fileId, place, text, codePage, label) {
    return this.#serial(fileId, async () => {
      const id = await addNop(this.#nopContext(fileId), place, text, codePage, label);
      return { ...this.getEditState(fileId), touched: 1, id };
    });
  }

  /**
   * Context for removing pages and documents.
   * @param {string} fileId File id.
   * @returns {Promise<object>} The TLE context: {file, session, isCurrent, store, table}.
   */
  async #removeContext(fileId) {
    return { ...(await this.#tleContext(fileId)), nopOverride: this.codePageOverrides.nop };
  }

  /**
   * Whether the removed pages change which pages share a sheet (FR-034).
   * @param {string} fileId File id.
   * @returns {Promise<boolean>} True when the copy's sheets differ.
   */
  async #sheetChange(fileId) {
    const file = this.getFileRecord(fileId);
    const pages = new Set(removedPages(file, this.#session(fileId).fold()));
    if (!pages.size) return false;
    return sheetLayoutChanges(await this.getSheetLayout(fileId), file.index.pages.length, pages);
  }

  /**
   * Removes pages (FR-030, FR-032, FR-035) as one change.
   * @param {string} fileId File id.
   * @param {number[]} pageNumbers Pages (1-based).
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state, `touched` and `sheetLayoutChanges` (FR-034).
   */
  async removePages(fileId, pageNumbers, label) {
    return this.#serial(fileId, async () => {
      const ctx = await this.#removeContext(fileId);
      const touched = await removePages(ctx, pageNumbers, label);
      await this.#syncTable(fileId, ctx);
      return { ...this.getEditState(fileId), touched, sheetLayoutChanges: await this.#sheetChange(fileId) };
    });
  }

  /**
   * What can be brought back of a field (structure view): the document, page, page element or NOP
   * it is the Begin field (or the NOP) of, when a pending change removed it on its own.
   * @param {string} fileId File id.
   * @param {number} row Field row.
   * @returns {object|null} Target for restoreRemoved (edit/restore.js), or null.
   */
  getRestorable(fileId, row) {
    const session = this.editSessions.get(fileId);
    if (!session) return null;
    const file = this.getFileRecord(fileId);
    return restorableAt({ file, session }, row, { page: locateField(file, row)?.pageNumber ?? null });
  }

  /**
   * The documents and pages of a file for the editor of documents and pages (edit mode): each
   * document with its name, its pages and whether it can be removed, is removed, or can be
   * brought back on its own; the pages pending changes remove and those that can come back.
   * @param {string} fileId Document file id.
   * @returns {Promise<{documents: {number: number, name: string, firstPage: number|null,
   *   pageCount: number, inResources: boolean, removed: boolean, restorable: boolean}[],
   *   pageCount: number, removedPages: number[], restorablePages: number[]}>} Outline.
   */
  async getDocumentOutline(fileId) {
    const file = this.#document(fileId);
    const { index } = file;
    const session = this.editSessions.get(fileId);
    const state = session?.fold() ?? { ranges: [] };
    const removedDocs = new Set(removedDocuments(file, state));
    const active = session?.active ?? [];
    const restorableDocs = new Set(active.flatMap((c) => c.data?.documents ?? []));
    const restorablePages = [...new Set(active.flatMap((c) => c.data?.pages ?? []))].sort((a, b) => a - b);
    const kept = new Set(documentRows(index));
    const read = sequentialReader(file);
    const pages = index.pages;
    // First page at or after a row (binary search: pages are in file order).
    const pageAt = (row) => {
      let lo = 0;
      let hi = pages.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (pages[mid] < row) lo = mid + 1; else hi = mid;
      }
      return lo;
    };
    const documents = [];
    for (const row of allDocumentRowsOf(index)) {
      const number = documents.length + 1;
      const end = index.end[row] >= 0 ? index.end[row] : index.count;
      const first = pageAt(row);
      const count = pageAt(end) - first;
      // The name it is shown with: a replacing name (FQN X'01'), else its token (re-check 07).
      const name = (await beginDisplayName(file, row).catch(() => null)) ?? ebcdicName(await read(row), 0, 8);
      documents.push({
        number, name, firstPage: count ? first + 1 : null, pageCount: count,
        inResources: !kept.has(row), removed: removedDocs.has(number), restorable: removedDocs.has(number) && restorableDocs.has(number),
      });
    }
    // Once for all pages (re-check 08); a page of a removed document comes back only with it (F-09).
    const gonePages = removedPages(file, state);
    const gone = new Set(gonePages);
    const docRows = allDocumentRowsOf(index);
    const docOfPage = (p) => {
      let lo = 0;
      let hi = docRows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (docRows[mid] < pages[p - 1]) lo = mid + 1; else hi = mid;
      }
      return lo;
    };
    return {
      documents, pageCount: pages.length, removedPages: gonePages,
      restorablePages: restorablePages.filter((p) => gone.has(p) && !removedDocs.has(docOfPage(p))),
    };
  }

  /**
   * The names of pages (Begin Page), for the editor of documents and pages.
   * @param {string} fileId Document file id.
   * @param {number} first First page number (1-based).
   * @param {number} count Number of pages (at most 1000).
   * @returns {Promise<string[]>} Names.
   */
  async getPageNames(fileId, first, count) {
    const file = this.#document(fileId);
    const { pages } = file.index;
    const out = [];
    const read = sequentialReader(file);
    for (let p = Math.max(1, first); p < first + Math.min(count, 1000) && p <= pages.length; p++) {
      out.push((await beginDisplayName(file, pages[p - 1]).catch(() => null)) ?? ebcdicName(await read(pages[p - 1]), 0, 8));
    }
    return out;
  }

  /**
   * What the structure view can remove at a field: the page or document it begins.
   * @param {string} fileId File id.
   * @param {number} row Field row.
   * @returns {{document: number}|{page: number}|null} Page or document number, or null.
   */
  getRemovable(fileId, row) {
    const session = this.editSessions.get(fileId);
    return session ? removableAt({ file: this.getFileRecord(fileId), session }, row) : null;
  }

  /**
   * Brings back removed documents, pages, page elements or NOPs as one change (edit/restore.js).
   * @param {string} fileId File id.
   * @param {object|object[]} target `{document}`, `{page}`, `{content: {page, id}}` or `{nop}`, or
   *   a list of them.
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state and `touched`.
   */
  async restoreRemoved(fileId, target, label = 'Restore') {
    return this.#serial(fileId, async () => {
      const ctx = await this.#removeContext(fileId);
      try {
        const touched = await restoreRemoved(ctx, target, label);
        return { ...this.getEditState(fileId), touched };
      } finally {
        // The rewritten history's TLE data counts (or the old one, when refused): shown from all changes.
        await this.#refreshEdits(fileId);
      }
    });
  }

  /**
   * Removes documents (FR-031) as one change.
   * @param {string} fileId File id.
   * @param {number[]} documentNumbers Documents (1-based, in the order of getFileDetails `documents`).
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state, `touched` and `sheetLayoutChanges`.
   */
  async removeDocuments(fileId, documentNumbers, label) {
    return this.#serial(fileId, async () => {
      const ctx = await this.#removeContext(fileId);
      const touched = await removeDocuments(ctx, documentNumbers, label);
      await this.#syncTable(fileId, ctx);
      return { ...this.getEditState(fileId), touched, sheetLayoutChanges: await this.#sheetChange(fileId) };
    });
  }

  /**
   * The pages and documents pending changes remove (marks in thumbnails and the page view; the
   * page content editor).
   * @param {string} fileId File id.
   * @returns {{pages: number[], documents: number[]}} Numbers (1-based); empty without edit mode.
   */
  getRemoved(fileId) {
    const session = this.editSessions.get(fileId);
    if (!session) return { pages: [], documents: [] };
    const file = this.getFileRecord(fileId);
    const state = session.fold();
    return { pages: removedPages(file, state), documents: removedDocuments(file, state) };
  }

  /**
   * Lists the elements of a page that produce output (FR-040), with where they are drawn and a
   * text preview, and what pending changes do with them.
   * @param {string} fileId Document file id.
   * @param {number} pageNumber Page number.
   * @returns {Promise<{unitsPerInch: {x: number, y: number}, elements: object[]}>} edit/content.js ContentElement
   *   with `box` (page units, null when nothing is drawn) and `text` (first characters of text).
   */
  async getPageContent(fileId, pageNumber) {
    const file = this.#document(fileId);
    const elements = await pageContent(file, pageNumber, this.editSessions?.get(fileId) ?? null);
    const r = await this.#renderContext(file);
    const model = await this.#renderPageAsPrinted(r, file, pageNumber);
    // Deleted and deactivated elements are shown where they were.
    const before = elements.some((e) => e.state) ? await this.#renderPageAsPrinted(r, file, pageNumber, { withEdits: false }) : model;
    for (const e of elements) {
      const rows = new Set();
      for (let r = e.from; r <= e.to; r++) rows.add(r);
      let box = null;
      let text = '';
      const gone = e.state || elements.find((x) => x.id === e.parent)?.state;
      for (const item of (gone ? before : model).items) {
        if (!markedItem(item, rows, file.id)) continue;
        const b = itemBox(item);
        if (b) {
          box = box ? {
            x: Math.min(box.x, b.x), y: Math.min(box.y, b.y),
            width: Math.max(box.x + box.width, b.x + b.width) - Math.min(box.x, b.x),
            height: Math.max(box.y + box.height, b.y + b.height) - Math.min(box.y, b.y),
          } : b;
        }
        if (item.type === 'glyphRun' && text.length < 60) text += `${text ? ' ' : ''}${item.text ?? ''}`;
      }
      e.box = box;
      e.text = text.length > 60 ? `${text.slice(0, 60)}…` : text;
    }
    // Page units per inch (x and y may differ).
    const units = model.unitsPerInch;
    return { unitsPerInch: typeof units === 'number' ? { x: units, y: units } : units ?? { x: 1440, y: 1440 }, elements };
  }

  /**
   * The page element a structured field starts (Begin of an object, PTX field, include field),
   * for deleting, deactivating or activating it in the structure view.
   * @param {string} fileId Document file id.
   * @param {number} row Field row.
   * @returns {Promise<{page: number, element: object}|null>} Its page and the element
   *   (edit/content.js ContentElement), or null when the field starts none.
   */
  async getContentElement(fileId, row) {
    const file = this.#document(fileId);
    const page = locateField(file, row)?.pageNumber;
    if (!page) return null;
    const elements = await pageContent(file, page, this.editSessions?.get(fileId) ?? null);
    const element = elements.find((e) => e.id === row);
    return element ? { page, element } : null;
  }

  /**
   * Deletes elements of a page (FR-041) as one change.
   * @param {string} fileId File id.
   * @param {number} pageNumber Page number.
   * @param {number[]} ids Element ids (getPageContent).
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state and `touched`.
   */
  async deleteContent(fileId, pageNumber, ids, label = 'Delete') {
    return this.#serial(fileId, async () => {
      const touched = await deleteContent(await this.#removeContext(fileId), pageNumber, ids, label);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * Deactivates elements of a page (FR-042) as one change: their fields become NOPs of the same
   * length.
   * @param {string} fileId File id.
   * @param {number} pageNumber Page number.
   * @param {number[]} ids Element ids.
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state and `touched`.
   */
  async deactivateContent(fileId, pageNumber, ids, label = 'Deactivate') {
    return this.#serial(fileId, async () => {
      const touched = await deactivateContent(await this.#removeContext(fileId), pageNumber, ids, label);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * Activates deactivated elements of a page again as one change.
   * @param {string} fileId File id.
   * @param {number} pageNumber Page number.
   * @param {number[]} ids Element ids.
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state and `touched`.
   */
  async activateContent(fileId, pageNumber, ids, label = 'Activate') {
    return this.#serial(fileId, async () => {
      const touched = await activateContent(await this.#removeContext(fileId), pageNumber, ids, label);
      return { ...this.getEditState(fileId), touched };
    });
  }

  /**
   * The piece of text under a character of the page (US6, FR-045, FR-049), or why it cannot be
   * changed.
   * @param {string} fileId Document file id.
   * @param {object} item The glyph run as the render model has it (getRenderModel, getSheet).
   * @param {number} charIndex Character in the run.
   * @returns {Promise<{field: number, start: number, end: number, text: string, chars: [number, number],
   *   fontRef: string}>} Piece: its PTX field, byte range, text, the characters of the run that show
   *   it, and its font.
   * @throws {NotAllowedError} The reason (edit/text-edit.js findPiece).
   */
  async getTextPiece(fileId, item, charIndex) {
    const file = this.#document(fileId);
    const piece = await findPiece(file, item, charIndex, (ref) => this.fontHandles.get(ref));
    return { ...piece, fontRef: item.font.ref };
  }

  /**
   * Changes a piece of text (US6, FR-046–FR-048) as one change, and says whether the new text
   * reaches into other text or beyond the page (FR-047: a warning, not a refusal).
   * @param {string} fileId Document file id.
   * @param {number} pageNumber Page number.
   * @param {{field: number, start: number, end: number, fontRef: string}} piece From getTextPiece.
   * @param {string} text New text.
   * @param {string} [label] Text for the change list.
   * @returns {Promise<object>} Edit state, `touched` (0: unchanged), `overlap` and `outside`.
   */
  async setText(fileId, pageNumber, piece, text, label = 'Text') {
    return this.#serial(fileId, async () => {
      const ctx = await this.#removeContext(fileId);
      const font = this.fontHandles.get(piece.fontRef);
      if (!font || font.kind === 'substitute' || !font.encode) throw new NotAllowedError('font missing', 'missingFont');
      if (font.unknownEncoding) throw new NotAllowedError('unknown code page', 'unknownEncoding');
      const changed = await setPieceText(ctx, piece, text, font, label);
      const warnings = changed ? await this.#textWarnings(fileId, pageNumber, piece.field, changed) : { overlap: false, outside: false };
      return { ...this.getEditState(fileId), touched: changed ? 1 : 0, ...warnings };
    });
  }

  /**
   * Whether the text of a changed field overlaps other text or leaves the page (FR-047).
   * @param {string} fileId File id.
   * @param {number} pageNumber Page.
   * @param {number} field Changed PTX field.
   * @param {{start: number, end: number}} range Bytes of the new text in the field's data.
   * @returns {Promise<{overlap: boolean, outside: boolean}>} Warnings.
   */
  async #textWarnings(fileId, pageNumber, field, range) {
    const model = await this.getRenderModel(fileId, pageNumber);
    const runs = model.items.filter((i) => i.type === 'glyphRun' && i.text?.trim());
    const own = (i) => i.textField === field && i.fileId === fileId && !i.via;
    const inRange = (a) => a >= range.start && a < range.end;
    const others = runs.filter((i) => !own(i) || !i.at?.some(inRange));
    const boxes = (list) => list.map((i) => itemBox(i)).filter(Boolean);
    // The new text: the characters of its runs that come from its bytes.
    const mine = [];
    for (const i of runs) {
      if (!own(i) || !i.at?.some(inRange)) continue;
      const k = i.at.map((a, n) => (inRange(a) ? n : -1)).filter((n) => n >= 0);
      const lastDx = i.dx[k.at(-1)];
      const end = k.at(-1) === i.dx.length - 1 ? i.extent.inline : i.dx[k.at(-1) + 1];
      const part = { ...i, x: i.x + i.dx[k[0]], dx: i.dx.slice(k[0], k.at(-1) + 1).map((v) => v - i.dx[k[0]]),
        extent: { ...i.extent, inline: Math.max(end, lastDx) - i.dx[k[0]] }, ids: i.ids.slice(k[0], k.at(-1) + 1) };
      const b = itemBox(part);
      if (b) mine.push(b);
    }
    // Boxes touch at their edges on one line: only a real overlap counts (a quarter of the height).
    const hits = (a, b) => {
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      return w > 1 && h > Math.min(a.height, b.height) / 4;
    };
    const overlap = mine.some((a) => boxes(others).some((b) => hits(a, b)));
    const outside = mine.some((b) => b.x < 0 || b.y < 0 || b.x + b.width > model.widthUnits || b.y + b.height > model.heightUnits);
    return { overlap, outside };
  }

  /**
   * Inline resources of a file only removed parts used (FR-033).
   * @param {object} file File record.
   * @param {object} state Folded state.
   * @returns {Promise<object[]>} edit/remove.js orphanResources.
   */
  async #orphans(file, state) {
    const entries = this.catalog.list().filter((e) => e.origin === 'inline' && e.fileId === file.id);
    return orphanResources(file, state, entries);
  }

  /**
   * Where AFP Tagging targets lie on their page (T400): the fields of BeginIndex/EndIndex ranges,
   * and the characters of IndexElement/Offset byte ranges in PTX fields (by glyph run and
   * character), for the page view to mark. Targets on other pages than the first one's are left out.
   * @param {string} fileId Document file id.
   * @param {object[]} targets Resolved AFPTag targets (`target` of the tagging model's tags).
   * @returns {Promise<{pageNumber: number, rows: number[], runs: [number, number, number][]}|null>}
   *   Page, field rows to mark, and [item index, first character, end] ranges; null without a page.
   */
  async getTaggingHighlight(fileId, targets) {
    const usable = targets.filter((t) => t && t.pageNumber);
    if (!usable.length) return null;
    const pageNumber = usable[0].pageNumber;
    const onPage = usable.filter((t) => t.pageNumber === pageNumber);
    const rows = [];
    const runs = [];
    const bytes = onPage.filter((t) => t.row !== undefined);
    for (const t of onPage) if (t.fromRow !== undefined) for (let r = t.fromRow; r <= t.toRow; r++) rows.push(r);
    if (bytes.length) {
      const { items } = await this.getRenderModel(fileId, pageNumber);
      for (const t of bytes) {
        let found = false;
        items.forEach((item, i) => {
          if (item.type !== 'glyphRun' || !item.at) return;
          // Byte positions count in the PTX field's data; in a segmented PTX in the joined data.
          const seg = item.textSegments?.find(([r]) => r === t.row);
          if (!seg && item.textField !== t.row) return;
          const off = seg ? seg[1] : 0;
          let first = -1;
          let last = -1;
          item.at.forEach((at, c) => { if (at >= t.start + off && at < t.end + off) { if (first < 0) first = c; last = c; } });
          if (first >= 0) { runs.push([i, first, last + 1]); found = true; }
        });
        // No characters found (e.g. the range holds only controls): mark the whole field.
        if (!found) rows.push(t.row);
      }
    }
    return { pageNumber, rows, runs };
  }

  /**
   * Lists the XMP metadata of a file (FR-038: the Details panel's File tab).
   * @param {string} fileId File id.
   * @returns {Promise<object[]>} Data-model XmpPacket objects.
   */
  async getXmp(fileId) {
    const file = this.getFileRecord(fileId);
    file.xmp ??= readXmpPackets(file, (d) => this.diagnostics.add(d));
    return file.xmp;
  }

  /**
   * The first XMP packets of a file and their number, for the Details panel's File tab (FR-038).
   * @param {string} fileId File id.
   * @param {number} [limit] Most packets returned.
   * @returns {Promise<{count: number, packets: object[]}>} Number of packets and the first ones.
   */
  async getXmpSummary(fileId, limit = 20) {
    const packets = await this.getXmp(fileId);
    return { count: packets.length, packets: packets.slice(0, limit) };
  }

  /**
   * Reads the XMP packets of a structured field (FR-038: the structure view's Details): of the
   * object container it begins, lies in or is wrapped in (Begin Resource), and the Metadata
   * Objects of the object it begins (see meta/metadata.js readFieldXmp).
   * @param {string} fileId File id.
   * @param {number} row Field index.
   * @returns {Promise<object[]>} Data-model XmpPacket objects (empty when the field has none).
   */
  async getFieldXmp(fileId, row) {
    // Problems are reported once, by getXmp (the File tab reads every packet).
    return readFieldXmp(this.getFileRecord(fileId), row, () => {});
  }

  /**
   * Lists the color management resources and ICC profiles of a file (FR-039).
   * @param {string} fileId File id.
   * @returns {Promise<{cmrs: object[], profiles: object[]}>} CMRs and profiles.
   */
  async getColorManagement(fileId) {
    const file = this.getFileRecord(fileId);
    file.colorManagement ??= readColorManagement(file, (d) => this.diagnostics.add(d));
    return file.colorManagement;
  }

  /**
   * Builds the records of all resources (cached per catalog entry) with their duplicates.
   * @returns {Promise<object[]>} Internal records.
   */
  async #resourceRecords() {
    const getFile = (id) => this.getFileRecord(id);
    const onDamaged = (file, offset, error) => this.diagnostics.add({
      severity: 'warning', code: 'decodeFailed', fileId: file.id, offset, params: { file: file.path, reason: String(error?.message ?? error) },
    });
    const records = await Promise.all(this.catalog.list().map((entry) => {
      if (!this.resourceRecords.has(entry.id)) this.resourceRecords.set(entry.id, describeResource(entry, getFile, onDamaged));
      return this.resourceRecords.get(entry.id);
    }));
    linkDuplicates(records);
    linkFontTypes(records);
    return records;
  }

  /**
   * The resources as listed: identical copies combined (catalog.js groupIdentical).
   * @returns {Promise<object[]>} Records, one per group.
   */
  async #listedRecords() {
    return groupIdentical(await this.#resourceRecords(), (id) => this.getFileRecord(id));
  }

  /**
   * Lists the resources of all open files (FR-050–FR-053, data-model "Resource").
   * @param {object} [filter] Filter (see resources/filter.js).
   * @param {{by: string, direction?: 'asc'|'desc'}} [sort] Sort column and direction.
   * @returns {Promise<object[]>} Resources.
   */
  async getResources(filter, sort) {
    let list = filterResources(await this.#listedRecords(), filter ?? {});
    if (sort?.by) list = sortResources(list, sort);
    return list.map(publicRecord);
  }

  /**
   * Lists the values the resource filters can offer, from all loaded resources.
   * @returns {Promise<object>} Options per filter.
   */
  async getFilterOptions() {
    return filterOptions(await this.#listedRecords());
  }

  /**
   * Finds the internal record of a resource.
   * @param {string} resourceId Resource id.
   * @returns {Promise<object>} Record.
   */
  async #resource(resourceId) {
    const r = (await this.#resourceRecords()).find((x) => x.id === resourceId);
    if (!r) throw new RangeError(`unknown resource: ${resourceId}`);
    return r;
  }

  /**
   * Renders a resource for its preview (FR-051, FR-054).
   * @param {string} resourceId Resource id.
   * @returns {Promise<object|null>} Render model with `missingResources` ({type, name}[], see
   *   render/missing.js), or null if the resource has no visual preview.
   */
  async getResourceRenderModel(resourceId) {
    const r = await this.#resource(resourceId);
    const file = this.getFileRecord(r.source.fileId);
    const ctx = await this.#renderContext(file);
    const model = await resourceRenderModel(ctx, file, r, translateItem);
    if (!model) return null;
    const out = await this.#applyTextOverride(model);
    // The preview lists what is missing (FR-054); see render/missing.js.
    return { ...out, missingResources: missingResources(out) };
  }

  /**
   * Lists the characters of a font resource (FR-058).
   * @param {string} resourceId Resource id of a font character set, coded font or
   *   TrueType/OpenType font.
   * @returns {Promise<object|null>} Character grid (see render/resource-renderer.js); for coded
   *   fonts the character map by code point.
   */
  async getFontCharacterGrid(resourceId) {
    const r = await this.#resource(resourceId);
    if (r.type === 'codedFont') {
      const file = this.getFileRecord(r.source.fileId);
      return codedFontGrid(await this.#renderContext(file), file, r);
    }
    return fontCharacterGrid(this.getFileRecord(r.source.fileId), r, (fcs, kind) => {
      const handle = afpGlyphHandle(fcs, kind);
      handle.ref = `font${this.fontHandles.size + 1}`;
      handle.descriptor.ref = handle.ref;
      this.fontHandles.set(handle.ref, handle);
      return handle.ref;
    });
  }

  /**
   * Lists the medium maps of a form definition resource with their settings.
   * @param {string} resourceId Resource id of a form definition.
   * @returns {Promise<{name: string, mediumMaps: object[]}|null>} Form definition (see
   *   formdef/formdef.js, MediumMap), or null for other resources.
   */
  async getFormDefinition(resourceId) {
    const r = await this.#resource(resourceId);
    if (r.type !== 'formDefinition' || r._entry.beginRow < 0) return null;
    return formDefinitionSummary(this.getFileRecord(r.source.fileId), r._entry.beginRow);
  }

  /**
   * Draws one medium map of a form definition resource (sheet sides, numbered page areas,
   * medium overlays).
   * @param {string} resourceId Resource id of a form definition.
   * @param {string|null} mapName Medium map name; null for the first one.
   * @returns {Promise<{widthUnits: number, heightUnits: number, items: object[]}|null>} Render
   *   model, or null for other resources.
   */
  async getFormDefinitionDiagram(resourceId, mapName) {
    const r = await this.#resource(resourceId);
    if (r.type !== 'formDefinition' || r._entry.beginRow < 0) return null;
    const file = this.getFileRecord(r.source.fileId);
    return formDefinitionDiagram(await this.#renderContext(file), file, r._entry.beginRow, mapName ?? null);
  }

  /**
   * Lists the code points of a code page resource (FR-058).
   * @param {string} resourceId Resource id.
   * @returns {Promise<object[]|null>} Code page entries.
   */
  async getCodePageTable(resourceId) {
    const r = await this.#resource(resourceId);
    return codePageTable(this.getFileRecord(r.source.fileId), r);
  }

  /**
   * Extracts a resource with its exact original bytes (FR-057).
   * @param {string} resourceId Resource id from getResources.
   * @returns {Promise<{fileName: string, bytes: Uint8Array, mimeType: string}>} The resource.
   */
  async extractResource(resourceId) {
    return extractBytes(await this.#resource(resourceId), (id) => this.getFileRecord(id));
  }

  /**
   * Writes the resource list as CSV (FR-055, contracts/csv-export.md).
   * @param {object[]} resources Resources in display order.
   * @param {Record<string, string>} columnLabels Translated header and value labels.
   * @returns {string} CSV text.
   */
  exportResourcesCsv(resources, columnLabels) {
    return csvText(resources, columnLabels);
  }

  /**
   * The documents whose page text is searched, in file order.
   * @returns {object[]} Document file records.
   */
  #searchDocuments() {
    return [...this.files.values()].filter((f) => f.index && f.kind === 'document');
  }

  /** Empties the search index; the pages are indexed again by buildSearchIndex. */
  #resetSearch() {
    this.searchGeneration++;
    this.searchIndex.clear();
    this.searchCursor.clear();
    this.searchEdits.clear();
    this.searchLimited = null;
  }

  /**
   * The combined pending changes of a file: another object after every change, undo or discard.
   * @param {object} file Document file record.
   * @returns {object|null} Folded state, or null without changes.
   */
  #pendingState(file) {
    const session = this.editSessions.get(file.id);
    return session?.changes.length ? session.fold() : null;
  }

  /**
   * Takes the pages out of the search index whose text pending changes altered since they were
   * indexed (deleted, deactivated or corrected text, also after undo and discard); they are indexed
   * again by buildSearchIndex. Costs nothing while no change was made.
   * @param {object} file Document file record.
   * @returns {Set<number>} Pages to index again.
   */
  #staleSearchPages(file) {
    const state = this.#pendingState(file);
    let known = this.searchEdits.get(file.id);
    if (!known) this.searchEdits.set(file.id, known = { state: null, edits: new Map(), stale: new Set() });
    if (known.state === state) return known.stale;
    const edits = new Map();
    if (state) {
      const session = this.editSessions.get(file.id);
      for (const [row, { data }] of textOverlay(session)) edits.set(row, data);
      for (const { from } of contentEdits(session).values()) edits.set(from, 'hidden');
    }
    const next = this.searchCursor.get(file.id) ?? 1;
    const changed = new Set();
    const same = (a, b) => a === b || (a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((v, i) => v === b[i]));
    for (const row of new Set([...known.edits.keys(), ...edits.keys()])) {
      if (same(known.edits.get(row), edits.get(row))) continue;
      const page = locateField(file, row)?.pageNumber;
      if (page && page < next) changed.add(page);
    }
    this.searchIndex.removePages(file.id, changed);
    for (const page of changed) known.stale.add(page);
    known.state = state;
    known.edits = edits;
    return known.stale;
  }

  /**
   * Whether every page of a document is in the search index with its current text.
   * @param {object} file Document file record.
   * @returns {boolean} True when indexed.
   */
  #indexed(file) {
    return (this.searchCursor.get(file.id) ?? 1) > file.index.pages.length && !this.#staleSearchPages(file).size;
  }

  /**
   * How far indexing is: pages indexed and pages in all documents. Costs one step per file, so
   * it can run on every call (T230: walking every page here made indexing of 880,000 pages stall).
   * @returns {{done: number, total: number}} Progress.
   */
  #searchProgress() {
    let done = 0;
    let total = 0;
    for (const file of this.#searchDocuments()) {
      const pages = file.index.pages.length;
      total += pages;
      done += Math.min(pages, (this.searchCursor.get(file.id) ?? 1) - 1) - this.#staleSearchPages(file).size;
    }
    return { done, total };
  }

  /**
   * Reads the text of a page as the index sees it: the texts of its glyph runs, with a blank between
   * runs that do not touch (a word can be split by a color change or a new text control).
   * @param {object} file Document file record.
   * @param {number} pageNumber Page number.
   * @param {{textOnly?: boolean}} [options] `textOnly` (indexing): the same text as getRenderModel
   *   without what only drawing needs (test print detection, 2D bar codes; together most of the
   *   indexing time). The item indexes then differ from the viewer's, so the positions of hits
   *   are read without it.
   * @returns {Promise<{text: string, runs: {start: number, end: number, itemIndex: number, sourceField: number}[]}|null>}
   *   Text and where each run lies in it, or null if the page cannot be read.
   */
  async #searchText(file, pageNumber, { textOnly = false } = {}) {
    let model;
    try {
      model = textOnly
        ? await this.#renderPageAsPrinted(await this.#renderContext(file), file, pageNumber, { textOnly: true })
        : await this.getRenderModel(file.id, pageNumber);
    } catch {
      return null;
    }
    let text = '';
    let last = null;
    const runs = [];
    model.items.forEach((item, itemIndex) => {
      if (item.type !== 'glyphRun' || !item.text) return;
      if (last && !touches(last, item)) text += ' ';
      last = item;
      runs.push({ start: text.length, end: text.length + item.text.length, itemIndex, sourceField: item.sourceField });
      text += item.text;
    });
    return { text, runs };
  }

  /**
   * Builds the search index for a while (FR-060). Call it repeatedly (at low priority) until
   * `done`; new files and code page changes add work again. Indexing stops for good (`limited`)
   * once the index holds SEARCH_ENTRY_LIMIT word entries, so a huge file cannot exhaust the
   * memory of the worker; searches then cover the pages indexed so far.
   * @param {{budgetMs?: number, firstFileId?: string}} [options] Time to spend before returning
   *   (default 50 ms); the document to index before the others (the one shown).
   * @returns {Promise<{done: boolean, progress: {done: number, total: number}, limited: object|null}>}
   *   State; `limited` = { pages, totalPages } when indexing stopped at the limit.
   */
  async buildSearchIndex(options = {}) {
    const budget = options.budgetMs ?? 50;
    const start = Date.now();
    const documents = this.#searchDocuments();
    const first = documents.findIndex((f) => f.id === options.firstFileId);
    if (first > 0) documents.unshift(...documents.splice(first, 1));
    for (const file of documents) {
      if (this.searchLimited) break;
      while (!this.#indexed(file) && !this.searchLimited && Date.now() - start < budget) {
        // Pages that changes altered first: they could be found before.
        const stale = this.#staleSearchPages(file);
        const [again] = stale;
        const number = again ?? this.searchCursor.get(file.id) ?? 1;
        const { searchGeneration: generation } = this;
        const state = this.#pendingState(file);
        const page = await this.#searchText(file, number, { textOnly: true });
        // Resources added or the file edited meanwhile: this may be the old text.
        if (generation !== this.searchGeneration || state !== this.#pendingState(file)) continue;
        if (page) this.searchIndex.putPage(file.id, number, page.text);
        if (again) stale.delete(again);
        else this.searchCursor.set(file.id, number + 1);
        if (this.searchIndex.entries >= this.searchEntryLimit) this.searchLimited = { pages: this.#searchProgress().done, totalPages: this.#searchProgress().total };
      }
      if (!this.#indexed(file)) break;
    }
    const progress = this.#searchProgress();
    this.onProgress({ phase: 'search', ...progress, completeFiles: this.#searchDocuments().filter((f) => this.#indexed(f)).map((f) => f.id) });
    return { done: progress.done >= progress.total || Boolean(this.searchLimited), progress, limited: this.searchLimited };
  }

  /**
   * Searches the page text of the open documents (FR-060–FR-062), optionally of one document.
   * Excerpts and the position of the matched word come from reading the page again, so only the
   * first SEARCH_DETAILED results carry them; the others have `resolved: false` and get them from
   * resolveSearchHit when the viewer goes to them.
   * @param {{text: string, fileId?: string}} query Query; `fileId` limits it to one document.
   * @param {number} [limit] Largest number of results (default 200).
   * @returns {Promise<{results: object[], terms: string[], pages: Int32Array, occurrences: Uint32Array,
   *   indexing: boolean, limited: object|null}>} Results (data-model "SearchResult"): best matches
   *   first, or in page order when limited to one document; the query words; page number and
   *   occurrences of every hit in the same order, beyond `limit` too (the details of any of them:
   *   resolveSearchHit with its `terms` and location); whether indexing is still in progress; and
   *   the memory limit state (see buildSearchIndex).
   */
  async search(query, limit = 200) {
    for (const file of this.#searchDocuments()) this.#staleSearchPages(file);
    const hits = this.searchIndex.find(query);
    const results = [];
    for (const [i, hit] of hits.results(limit).entries()) {
      const result = {
        category: 'text', distance: hit.distance, word: hit.word, term: hit.term, terms: hit.terms, occurrences: hit.occurrences, resolved: false, excerpt: null, highlight: null, match: null,
        location: { fileId: hit.fileId, pageNumber: hit.pageNumber, tleIndex: null, nopIndex: null, resourceId: null },
      };
      results.push(i < SEARCH_DETAILED ? await this.resolveSearchHit(result) : result);
    }
    // Searching one document: only its own indexing state matters.
    const file = query.fileId === undefined ? null : this.files.get(query.fileId);
    const progress = this.#searchProgress();
    const pending = file?.index ? !this.#indexed(file) : progress.done < progress.total;
    return { results, terms: hits.terms, pages: hits.pages(), occurrences: hits.occurrences(), indexing: !this.searchLimited && pending, limited: this.searchLimited };
  }

  /**
   * Adds the excerpt and the position of the matched word to a search result (see search).
   * @param {object} result Search result, or `{terms, location: {fileId, pageNumber}}` for a hit
   *   known only from `pages`.
   * @returns {Promise<object>} The result with `excerpt`, `highlight`, `match` and the glyph run
   *   location (`itemIndex`, `sourceField`, `charStart`, `charEnd`, and `marks`: every occurrence
   *   of the query words on the page), `resolved: true`.
   */
  async resolveSearchHit(result) {
    if (result.resolved) return result;
    const file = this.files.get(result.location.fileId);
    const page = file ? await this.#searchText(file, result.location.pageNumber) : null;
    const hit = page && describeHit(page.text, page.runs, result.word ?? null, result.terms[0], result.terms);
    if (!hit) return { ...result, resolved: true };
    const location = { ...result.location };
    if (hit.run) Object.assign(location, hit.run);
    location.marks = hit.marks;
    return { ...result, resolved: true, excerpt: hit.excerpt, highlight: hit.highlight, match: hit.match, location };
  }

  /**
   * Returns the internal record of a file (for library modules, not for the viewer).
   * @param {string} fileId File id.
   * @returns {object} Internal file record with byte source and index.
   */
  getFileRecord(fileId) {
    const file = this.files.get(fileId);
    if (!file) throw new RangeError(`unknown file: ${fileId}`);
    return file;
  }
}

/**
 * Moves a render item by an offset (for pages placed on a sheet).
 * @param {object} item Render item.
 * @param {number} dx X offset in page units.
 * @param {number} dy Y offset in page units.
 * @returns {object} Moved copy.
 */
function translateItem(item, dx, dy) {
  return placeItem(item, { dx, dy });
}

/**
 * Copies the public properties of a file record (plain data, safe to send to the viewer).
 * @param {object} file Internal file record.
 * @returns {AfpFileSummary} Summary.
 */
function summarize(file) {
  const { id, name, path, size, kind, skipReason, source, recordFormat, state, fieldCount, pageCount,
    truncatedAt, fontNames } = file;
  return { id, name, path, size, kind, skipReason, source, recordFormat, state, fieldCount, pageCount,
    truncatedAt, fontNames: [...fontNames] };
}
