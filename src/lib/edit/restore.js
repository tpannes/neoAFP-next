/**
 * Bringing back what pending changes removed (feature 002, 3.0, structure view and the editors): a removed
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
 * Brings back removed documents, pages, page elements or NOPs as one change.
 * @param {object} ctx Context of removals (workspace #removeContext; `nopOverride`: NOP code page).
 * @param {RestoreTarget|RestoreTarget[]} targets What to bring back.
 * @param {string} label Text for the change list.
 * @returns {Promise<number>} Number of targets brought back; 0 when none was removed on its own
 *   (e.g. a page of a removed document: the document is brought back instead).
 * @throws {NotAllowedError} Reason `documentRemoved` or `pageRemoved` for a page or element whose
 *   document or page is removed as a whole (and not brought back with it).
 */
export async function restoreRemoved(ctx, targets, label) {
  const { session, file } = ctx;
  const list = Array.isArray(targets) ? targets : [targets];
  const state = session.fold();
  const docsBack = new Set(list.filter((x) => 'document' in x).map((x) => x.document));
  const pagesBack = new Set(list.filter((x) => 'page' in x).map((x) => x.page));
  const contentBack = new Set(list.filter((x) => 'content' in x).map((x) => x.content.id));
  const nopsBack = new Set(list.filter((x) => 'nop' in x).map((x) => x.nop));
  // By what a change removed (its data), not by its kind: a restoring change removes again what
  // the change it voids removed besides the targets, and that can be brought back as well.
  const removes = (c, x) => {
    if ('document' in x) return Boolean(c.data?.documents?.includes(x.document));
    if ('page' in x) return Boolean(c.data?.pages?.includes(x.page));
    if ('content' in x) return Boolean(c.data?.content?.some((e) => e.id === x.content.id && e.state === 'deleted'));
    return Boolean(c.data?.nops?.some((n) => n.row === x.nop && n.text === null));
  };
  const found = list.filter((x) => session.active.some((c) => removes(c, x)));
  if (!found.length) return 0;
  const voids = session.active.filter((c) => found.some((x) => removes(c, x)));
  // Inside something removed as a whole (and not coming back now): that comes back first.
  const all = allDocumentRows(file.index);
  const docOfPage = (page) => all.findLastIndex((r) => r < file.index.pages[page - 1]) + 1;
  const goneDocs = removedDocuments(file, state);
  const gonePages = removedPages(file, state);
  for (const x of found) {
    const page = 'page' in x ? x.page : 'content' in x ? x.content.page : null;
    if (page === null) continue;
    if (!('page' in x) && gonePages.includes(page) && !pagesBack.has(page)) throw new NotAllowedError(`page ${page} is removed`, 'pageRemoved');
    const doc = docOfPage(page);
    if (goneDocs.includes(doc) && !docsBack.has(doc)) throw new NotAllowedError(`document ${doc} is removed`, 'documentRemoved');
  }
  const start = session.count;
  session.apply({ kind: 'restore', label, voids, ops: [], data: {} });
  const restoring = session.changes.at(-1);
  try {
    for (const c of voids) {
      const before = session.count;
      const docs = (c.data.documents ?? []).filter((d) => !docsBack.has(d));
      if (docs.length) await removeDocuments(ctx, docs, c.label);
      const pages = (c.data.pages ?? []).filter((p) => !pagesBack.has(p));
      if (pages.length) await removePages(ctx, pages, c.label);
      // Page elements, by page (a restoring change may hold those of several pages).
      const byPage = new Map();
      for (const e of c.data.content ?? []) {
        if (e.state !== 'deleted' || contentBack.has(e.id)) continue;
        const page = e.page ?? c.data.page;
        byPage.set(page, [...(byPage.get(page) ?? []), e.id]);
      }
      for (const [page, ids] of byPage) await deleteContent(ctx, page, ids, c.label);
      const nops = (c.data.nops ?? []).filter((n) => n.text === null && n.row !== undefined && !nopsBack.has(n.row)).map((n) => n.row);
      if (nops.length) await deleteNops({ ...ctx, override: ctx.nopOverride ?? null }, nops, c.label);
      // The removal of the rest becomes part of the restoring change (one undo).
      const extras = session.changes.splice(before);
      for (const extra of extras) {
        restoring.ops.push(...extra.ops);
        const data = extra.data ?? {};
        for (const key of LISTS) {
          if (!data[key]) continue;
          const items = key === 'content' ? data.content.map((e) => ({ ...e, page: e.page ?? data.page })) : data[key];
          restoring.data[key] = [...(restoring.data[key] ?? []), ...items];
        }
      }
    }
  } catch (e) {
    // Nothing half done stays.
    session.changes.length = start;
    session.folded = null;
    throw e;
  }
  session.folded = null;
  return found.length;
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
