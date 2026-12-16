/**
 * Bringing back what pending changes removed (feature 002, 3.0, structure view): a removed
 * document, page, page element or NOP of the file.
 *
 * The change that removed it is voided (session.js `voids`), and what else that change removed
 * is removed again in the same new change, computed from the state without the voided change (so
 * page groups, index entries, Include Page targets, NOPs moved to the next document and the TLE
 * table follow, as when removing). One undo takes the restoring back. TLEs deleted on their own
 * come back with tle-edit.js restoreTles; content deactivated with content.js activateContent.
 */

import { removePages, removeDocuments, removedPages, removedDocuments, allDocumentRows, documentRows } from './remove.js';
import { deleteContent, contentEdits } from './content.js';
import { deleteNops, nopEdits } from './nop-edit.js';
import { NotAllowedError } from './tle-edit.js';

/** Data lists a removal change carries for the views, merged into the restoring change. */
const LISTS = ['documents', 'pages', 'tles', 'nops', 'content'];

/**
 * @typedef {{document: number}|{page: number}|{content: {page: number, id: number}}|{nop: number}} RestoreTarget
 *   Document or page number (1-based), page element (page and element id) or NOP field row.
 */

/**
 * Brings back a removed document, page, page element or NOP as one change.
 * @param {object} ctx Context of removals (workspace #removeContext; `nopOverride`: NOP code page).
 * @param {RestoreTarget} target What to bring back.
 * @param {string} label Text for the change list.
 * @returns {Promise<number>} 1 when brought back, 0 when it was not removed on its own (e.g. a
 *   page of a removed document: the document is brought back instead).
 * @throws {NotAllowedError} Reason `documentRemoved` for a page or element whose document or page
 *   is removed as a whole.
 */
export async function restoreRemoved(ctx, target, label) {
  const { session, file } = ctx;
  const state = session.fold();
  // By what a change removed (its data), not by its kind: a restoring change removes again what
  // the change it voids removed besides the target, and that can be brought back as well.
  const matches = (c) => {
    if ('document' in target) return Boolean(c.data?.documents?.includes(target.document));
    if ('page' in target) return Boolean(c.data?.pages?.includes(target.page));
    if ('content' in target) return Boolean(c.data?.content?.some((x) => x.id === target.content.id && x.state === 'deleted'));
    return Boolean(c.data?.nops?.some((x) => x.row === target.nop && x.text === null));
  };
  const voids = session.active.filter(matches);
  if (!voids.length) return 0;
  // Inside something removed as a whole: that is what comes back first.
  const page = 'page' in target ? target.page : 'content' in target ? target.content.page : null;
  if (page !== null && !('page' in target) && removedPages(file, state).includes(page)) throw new NotAllowedError(`page ${page} is removed`, 'pageRemoved');
  if (page !== null) {
    const docs = removedDocuments(file, state);
    const all = allDocumentRows(file.index);
    const bpg = file.index.pages[page - 1];
    const doc = all.findLastIndex((r) => r < bpg) + 1;
    if (docs.includes(doc)) throw new NotAllowedError(`document ${doc} is removed`, 'documentRemoved');
  }
  const start = session.count;
  session.apply({ kind: 'restore', label, voids, ops: [], data: {} });
  const restoring = session.changes.at(-1);
  try {
    for (const c of voids) {
      const before = session.count;
      const docs = (c.data.documents ?? []).filter((d) => d !== target.document);
      if (docs.length) await removeDocuments(ctx, docs, c.label);
      const pages = (c.data.pages ?? []).filter((p) => p !== target.page);
      if (pages.length) await removePages(ctx, pages, c.label);
      // Elements of one page per change: the page is the change's.
      const elements = (c.data.content ?? []).filter((x) => x.state === 'deleted' && x.id !== target.content?.id).map((x) => x.id);
      if (elements.length) await deleteContent(ctx, c.data.page, elements, c.label);
      const nops = (c.data.nops ?? []).filter((x) => x.text === null && x.row !== undefined && x.row !== target.nop).map((x) => x.row);
      if (nops.length) await deleteNops({ ...ctx, override: ctx.nopOverride ?? null }, nops, c.label);
      // The removal of the rest becomes part of the restoring change (one undo).
      while (session.count > before) {
        const extra = session.changes.pop();
        restoring.ops.push(...extra.ops);
        for (const key of LISTS) if (extra.data?.[key]) restoring.data[key] = [...(restoring.data[key] ?? []), ...extra.data[key]];
        if (extra.data?.page !== undefined) restoring.data.page = extra.data.page;
      }
    }
  } catch (e) {
    // Nothing half done stays.
    session.changes.length = start;
    session.folded = null;
    throw e;
  }
  session.folded = null;
  return 1;
}

/**
 * What the structure view can bring back of a field: the document, page, page element or NOP it
 * is the Begin field (or the NOP) of, when a pending change removed it on its own.
 * @param {object} ctx Context ({file, session}).
 * @param {number} row Field row.
 * @param {{page: number|null}} where Its page (locate).
 * @returns {RestoreTarget|null} Target for restoreRemoved, or null.
 */
export function restorableAt(ctx, row, where) {
  const { file, session } = ctx;
  const { index } = file;
  const active = session.active;
  const docNumber = allDocumentRows(index).indexOf(row) + 1;
  if (docNumber > 0 && active.some((c) => c.data?.documents?.includes(docNumber))) return { document: docNumber };
  const pageNumber = index.pages.indexOf(row) + 1;
  if (pageNumber > 0 && active.some((c) => c.data?.pages?.includes(pageNumber))) return { page: pageNumber };
  // Inside a removed page: the page comes back first.
  if (where.page && removedPages(file, session.fold()).includes(where.page)) return null;
  if (where.page && contentEdits(session).get(row)?.state === 'deleted') return { content: { page: where.page, id: row } };
  if (nopEdits(session).rows.get(row) === null && active.some((c) => c.data?.nops?.some((x) => x.row === row && x.text === null))) return { nop: row };
  return null;
}

/**
 * What the structure view can remove at a field: the page or document it is the Begin field of,
 * when it is not removed yet.
 * @param {object} ctx Context ({file, session}).
 * @param {number} row Field row.
 * @returns {{document: number}|{page: number}|null} Page or document number (1-based).
 */
export function removableAt(ctx, row) {
  const { file, session } = ctx;
  const { index } = file;
  const state = session.fold();
  const docNumber = allDocumentRows(index).indexOf(row) + 1;
  if (docNumber > 0 && documentRows(index).includes(row) && !removedDocuments(file, state).includes(docNumber)) return { document: docNumber };
  const pageNumber = index.pages.indexOf(row) + 1;
  if (pageNumber > 0 && !removedPages(file, state).includes(pageNumber)) return { page: pageNumber };
  return null;
}
