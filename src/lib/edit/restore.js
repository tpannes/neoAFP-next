/**
 * Bringing back what pending changes removed (feature 002, 3.0, structure view and the editors): a
 * removed document, page, page element or NOP of the file.
 *
 * The history is computed again from the first change that removed one of the targets: each
 * removal from there on (pages, documents, page elements, NOPs) is made again at its own place,
 * without the targets and in the state the changes before it leave, so page groups, index
 * entries, Include Page targets, NOPs moved to the next document and the TLE table follow as when
 * removing (test report on 3.0.0-beta.18, re-check 01, F-05, F-12, F-13). The other changes keep
 * their place. The restoring change holds this rewrite (session.js `rewrite`); one undo takes it
 * back. Afterwards every target must be in the copy again, else nothing changes: a page or
 * element inside something still removed comes back only with it, and an Include Page field that
 * comes back must find its page (F-04). TLEs deleted on their own come back with tle-edit.js
 * restoreTles; content deactivated with content.js activateContent.
 */

import { removePages, removeDocuments, removedPages, removedDocuments, allDocumentRows, documentRows } from './remove.js';
import { deleteContent, contentEdits } from './content.js';
import { deleteNops, nopEdits } from './nop-edit.js';
import { NotAllowedError } from './tle-edit.js';

/** Changes whose removals depend on the state before them: made again when they follow a target's removal. */
const STATEFUL = new Set(['pages.remove', 'documents.remove']);

/**
 * @typedef {{document: number}|{page: number}|{content: {page: number, id: number}}|{nop: number}} RestoreTarget
 *   Document or page number (1-based), page element (page and element id) or NOP field row.
 */

/**
 * Whether a change removed a target on its own (by what it removed, not by its kind).
 * @param {object} c Change.
 * @param {RestoreTarget} x Target.
 * @returns {boolean} True if it did.
 */
function removes(c, x) {
  if ('document' in x) return Boolean(c.data?.documents?.includes(x.document));
  if ('page' in x) return Boolean(c.data?.pages?.includes(x.page));
  if ('content' in x) return Boolean(c.data?.content?.some((e) => e.id === x.content.id && e.state === 'deleted'));
  return Boolean(c.data?.nops?.some((n) => n.row === x.nop && n.text === null));
}

/**
 * Brings back removed documents, pages, page elements or NOPs as one change.
 * @param {object} ctx Context of removals (workspace #removeContext; `nopOverride`: NOP code page).
 * @param {RestoreTarget|RestoreTarget[]} targets What to bring back.
 * @param {string} label Text for the change list.
 * @returns {Promise<number>} Number of targets brought back; 0 when none was removed on its own
 *   (e.g. a page of a removed document: the document is brought back instead).
 * @throws {NotAllowedError} Reason `documentRemoved`, `pageRemoved` or `insideRemoved` for a
 *   target inside a document, page or element removed as a whole (and not brought back with it);
 *   `includedPage` when an Include Page field would come back without its page.
 */
export async function restoreRemoved(ctx, targets, label) {
  const { session, file } = ctx;
  const list = Array.isArray(targets) ? targets : [targets];
  const active = session.active;
  const found = list.filter((x) => active.some((c) => removes(c, x)));
  if (!found.length) return 0;
  const docsBack = new Set(found.filter((x) => 'document' in x).map((x) => x.document));
  const pagesBack = new Set(found.filter((x) => 'page' in x).map((x) => x.page));
  const contentBack = new Set(found.filter((x) => 'content' in x).map((x) => x.content.id));
  const nopsBack = new Set(found.filter((x) => 'nop' in x).map((x) => x.nop));
  // Inside a document or page removed as a whole (and not coming back now): that comes back first.
  const state = session.fold();
  const docOf = docOfPage(file);
  const goneDocs = removedDocuments(file, state);
  const gonePages = removedPages(file, state);
  for (const x of found) {
    const page = 'page' in x ? x.page : 'content' in x ? x.content.page : null;
    if (page === null) continue;
    if (!('page' in x) && gonePages.includes(page) && !pagesBack.has(page)) throw new NotAllowedError(`page ${page} is removed`, 'pageRemoved');
    const doc = docOf(page);
    if (goneDocs.includes(doc) && !docsBack.has(doc)) throw new NotAllowedError(`document ${doc} is removed`, 'documentRemoved');
  }

  const first = active.findIndex((c) => found.some((x) => removes(c, x)));
  const saved = { changes: session.changes, undone: session.undone, nextKey: session.nextKey };
  const rewrite = new Map();
  try {
    // The history up to the first removal of a target, then each later change again or as it was.
    session.changes = active.slice(0, first);
    session.folded = null;
    for (const c of active.slice(first)) {
      if (!STATEFUL.has(c.kind) && !found.some((x) => removes(c, x))) {
        session.changes.push(c);
        session.folded = null;
        continue;
      }
      const made = await again(ctx, c, { docsBack, pagesBack, contentBack, nopsBack });
      rewrite.set(c, made);
      if (made) session.changes.push(made);
      session.folded = null;
    }
    // Every target must be back (e.g. not a PTX field of a text object still deleted).
    for (const x of found) {
      const why = stillRemoved(ctx, x, docOf);
      if (why) throw new NotAllowedError('it is inside something removed', why);
    }
  } catch (e) {
    // Nothing half done stays; the redo list stays too (F-12).
    Object.assign(session, saved);
    session.folded = null;
    throw e;
  }
  const nextKey = session.nextKey;
  Object.assign(session, saved, { nextKey });
  session.apply({ kind: 'restore', label, rewrite, ops: [], data: {} });
  return found.length;
}

/**
 * The document of each page.
 * @param {object} file File record.
 * @returns {(page: number) => number} Document number (1-based) of a page number.
 */
function docOfPage(file) {
  const all = allDocumentRows(file.index);
  return (page) => all.findLastIndex((r) => r < file.index.pages[page - 1]) + 1;
}

/**
 * Makes a removal again without what comes back, as the last change of the session.
 * @param {object} ctx Context.
 * @param {object} c The change.
 * @param {{docsBack: Set<number>, pagesBack: Set<number>, contentBack: Set<number>, nopsBack: Set<number>}} back
 *   What comes back.
 * @returns {Promise<object|null>} The change made, or null when nothing is left to remove.
 */
async function again(ctx, c, back) {
  const { session } = ctx;
  const before = session.changes.length;
  // The table is brought up to date once at the end (workspace).
  const quiet = { ...ctx, table: null };
  const docs = (c.data?.documents ?? []).filter((d) => !back.docsBack.has(d));
  if (docs.length) {
    // NOPs moved to the next document keep their keys, so later changes to them still apply.
    const carriedKeys = new Map();
    for (const n of c.data?.nops ?? []) if (n.add?.carried) carriedKeys.set(n.add.from, n.add.segmentKeys ?? [n.key]);
    await removeDocuments({ ...quiet, carriedKeys }, docs, c.label);
  }
  const pages = (c.data?.pages ?? []).filter((p) => !back.pagesBack.has(p));
  if (pages.length) await removePages(quiet, pages, c.label);
  // Page elements, by page.
  const byPage = new Map();
  for (const e of c.data?.content ?? []) {
    if (e.state !== 'deleted' || back.contentBack.has(e.id)) continue;
    const page = e.page ?? c.data.page;
    byPage.set(page, [...(byPage.get(page) ?? []), e.id]);
  }
  for (const [page, ids] of byPage) await deleteContent(quiet, page, ids, c.label);
  // NOPs of the file and added ones (re-check 06), but not those moved by a document's removal.
  if (c.kind !== 'documents.remove') {
    const nops = (c.data?.nops ?? []).filter((n) => n.text === null && !(n.row !== undefined && back.nopsBack.has(n.row))).map((n) => n.row ?? n.key);
    if (nops.length) await deleteNops({ ...quiet, override: ctx.nopOverride ?? null }, nops, c.label);
  }
  const made = session.changes.splice(before);
  if (!made.length) return null;
  const merged = { kind: c.kind, label: c.label, ops: [], data: {} };
  for (const m of made) {
    merged.ops.push(...m.ops);
    for (const [key, value] of Object.entries(m.data ?? {})) {
      if (key === 'page') continue;
      const items = key === 'content' ? value.map((e) => ({ ...e, page: e.page ?? m.data.page })) : value;
      merged.data[key] = Array.isArray(items) ? [...(merged.data[key] ?? []), ...items] : items;
    }
  }
  return merged;
}

/**
 * Why a target is still removed after the history was computed again.
 * @param {object} ctx Context.
 * @param {RestoreTarget} x Target.
 * @param {(page: number) => number} docOf Document of a page.
 * @returns {string|null} Reason, or null when it is back.
 */
function stillRemoved(ctx, x, docOf) {
  const { file, session } = ctx;
  const state = session.fold();
  const inRange = (row) => (state.ranges ?? []).some(([a, b]) => row >= a && row <= b);
  const pageGone = (page) => removedPages(file, state).includes(page);
  const docGone = (page) => removedDocuments(file, state).includes(docOf(page));
  if ('document' in x) return removedDocuments(file, state).includes(x.document) ? 'documentRemoved' : null;
  if ('page' in x) return pageGone(x.page) ? (docGone(x.page) ? 'documentRemoved' : 'pageRemoved') : null;
  if ('content' in x) {
    const { page, id } = x.content;
    if (contentEdits(session).get(id)?.state !== 'deleted' && !inRange(id)) return null;
    return docGone(page) ? 'documentRemoved' : pageGone(page) ? 'pageRemoved' : 'insideRemoved';
  }
  return nopEdits(session).rows.get(x.nop) !== null && !inRange(x.nop) ? null : 'insideRemoved';
}

/**
 * What can be brought back of a field (structure view): the document, page, page element or NOP
 * it is the Begin field (or the NOP) of, when a pending change removed it on its own and nothing
 * around it is removed as a whole (test report on 3.0.0-beta.18 F-05, F-09).
 * @param {object} ctx Context ({file, session}).
 * @param {number} row Field row.
 * @param {{page: number|null}} where Its page (locate).
 * @returns {RestoreTarget|null} Target for restoreRemoved, or null.
 */
export function restorableAt(ctx, row, where) {
  const { file, session } = ctx;
  const { index } = file;
  const active = session.active;
  const state = session.fold();
  const docNumber = allDocumentRows(index).indexOf(row) + 1;
  if (docNumber > 0 && active.some((c) => c.data?.documents?.includes(docNumber))) return { document: docNumber };
  // Inside a removed document: the document comes back first.
  if (where.page && removedDocuments(file, state).includes(docOfPage(file)(where.page))) return null;
  const pageNumber = index.pages.indexOf(row) + 1;
  if (pageNumber > 0 && active.some((c) => c.data?.pages?.includes(pageNumber))) return { page: pageNumber };
  // Inside a removed page: the page comes back first.
  if (where.page && removedPages(file, state).includes(where.page)) return null;
  const edits = contentEdits(session);
  if (where.page && edits.get(row)?.state === 'deleted') {
    // Inside an element deleted as a whole (a PTX field of a deleted text object): that first.
    const outer = [...edits].some(([id, e]) => id !== row && e.state === 'deleted' && row >= e.from && row <= e.to);
    return outer ? null : { content: { page: where.page, id: row } };
  }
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
