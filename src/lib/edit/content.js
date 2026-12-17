/**
 * Deleting and deactivating page content (feature 002-afp-editor, US5, FR-040–FR-044, research
 * E3, E9).
 *
 * The elements of a page are the fields that produce output, as the field index has them:
 * presentation text objects (and each of their Presentation Text Data fields when there are
 * several), Presentation Text Data fields directly in the page, image (IOCA and IM), graphics,
 * bar code and object container objects, and the Include Page Segment, Include Page Overlay and
 * Include Object fields. Content of overlays and page segments is not edited (FR-044): the viewer
 * offers the include field instead.
 *
 * Deleting leaves the element's fields out of the copy (session op `removeRange`). Deactivating
 * keeps every field with its length and data and gives it the No Operation identifier X'D3EEEE'
 * (research E3), so all other bytes stay where they were. Activating undoes a deactivation on its
 * own: each field gets back what it was before (a corrected text included). The render model leaves out what the
 * pending changes delete or deactivate (research E9).
 */

import { fieldData } from '../modca/access.js';
import { ebcdicName } from '../modca/bytes.js';
import { lastSegment } from '../modca/field-index.js';
import { NotAllowedError } from './tle-edit.js';
import { splitKeys } from './text-edit.js';

const BPG = 0xd3a8af;
const PTX = 0xd3ee9b;
const NOP = 0xd3eeee;

/** Begin fields of objects that produce output → element type. */
const OBJECTS = new Map([
  [0xd3a89b, 'text'], [0xd3a8fb, 'image'], [0xd3a87b, 'image'], [0xd3a8bb, 'graphics'],
  [0xd3a8eb, 'barcode'], [0xd3a892, 'container'],
]);

/** Include fields → element type. */
const INCLUDES = new Map([[0xd3af5f, 'pageSegment'], [0xd3afd8, 'overlay'], [0xd3afc3, 'object']]);

/**
 * @typedef {object} ContentElement
 * @property {number} id Row of its first field (Begin, PTX or include field).
 * @property {string} type `text`, `ptx`, `image`, `graphics`, `barcode`, `container`,
 *   `pageSegment`, `overlay` or `object`.
 * @property {string} name Object or resource name (may be empty).
 * @property {number} from First row.
 * @property {number} to Last row.
 * @property {number|null} parent For a PTX field of a text object: the object's id.
 * @property {'deleted'|'deactivated'|null} state What pending changes do with it.
 */

/**
 * The pending content changes: element id → 'deleted' or 'deactivated', with the rows each takes.
 * @param {import('./session.js').EditSession} session Session.
 * @returns {Map<number, {state: 'deleted'|'deactivated', from: number, to: number}>} Changes.
 */
export function contentEdits(session) {
  const out = new Map();
  for (const change of session.active) {
    for (const c of change.data?.content ?? []) {
      // Activated again: no longer changed.
      if (c.state) out.set(c.id, { state: c.state, from: c.from, to: c.to });
      else out.delete(c.id);
    }
  }
  return out;
}

/**
 * The rows whose output pending content changes hide (for the render model).
 * @param {import('./session.js').EditSession|null|undefined} session Session.
 * @returns {Set<number>|null} Rows, or null when nothing is hidden.
 */
export function hiddenRows(session) {
  if (!session) return null;
  const edits = contentEdits(session);
  if (!edits.size) return null;
  const rows = new Set();
  for (const { from, to } of edits.values()) for (let r = from; r <= to; r++) rows.add(r);
  return rows;
}

/**
 * The rows of an element: an object from Begin to End, a field with its later segments.
 * @param {object} index Field index.
 * @param {number} row First row.
 * @returns {number} Last row.
 */
function lastRow(index, row) {
  return index.end[row] >= 0 ? index.end[row] : lastSegment(index, row);
}

/**
 * Lists the elements of a page (FR-040), in file order.
 * @param {object} file File record.
 * @param {number} pageNumber Page number (1-based).
 * @param {import('./session.js').EditSession|null} [session] Session (for the states).
 * @returns {Promise<ContentElement[]>} Elements.
 * @throws {NotAllowedError} Reason `unknownPage`.
 */
export async function pageContent(file, pageNumber, session = null) {
  const { index } = file;
  const page = index.pages[pageNumber - 1];
  if (!Number.isInteger(pageNumber) || page === undefined || index.id[page] !== BPG) throw new NotAllowedError(`no page ${pageNumber}`, 'unknownPage');
  const edits = session ? contentEdits(session) : new Map();
  const removed = session ? session.fold().ranges ?? [] : [];
  // Its own change, else deleted with a removed page or an enclosing element.
  const stateOf = (from) => edits.get(from)?.state ?? (removed.some(([a, b]) => from >= a && from <= b) ? 'deleted' : null);
  const end = lastRow(index, page);
  const out = [];
  const name = async (row) => ebcdicName(await fieldData(file, row), 0, 8).trim();
  for (let row = page + 1; row < end; row++) {
    if (index.parent[row] !== page) continue;
    const id = index.id[row];
    if (OBJECTS.has(id)) {
      const to = lastRow(index, row);
      const element = { id: row, type: OBJECTS.get(id), name: await name(row), from: row, to, parent: null, state: stateOf(row) };
      out.push(element);
      if (id === 0xd3a89b) {
        const ptx = [];
        for (let r = row + 1; r < to; r++) if (index.id[r] === PTX && index.parent[r] === row && !isLaterSegment(index, r)) ptx.push(r);
        if (ptx.length > 1) {
          for (const r of ptx) {
            out.push({ id: r, type: 'ptx', name: '', from: r, to: lastSegment(index, r), parent: row, state: element.state ?? stateOf(r) });
          }
        }
      }
      row = to;
    } else if (INCLUDES.has(id)) {
      out.push({ id: row, type: INCLUDES.get(id), name: await name(row), from: row, to: lastSegment(index, row), parent: null, state: stateOf(row) });
      row = lastSegment(index, row);
    } else if (id === PTX && !isLaterSegment(index, row)) {
      out.push({ id: row, type: 'ptx', name: '', from: row, to: lastSegment(index, row), parent: null, state: stateOf(row) });
      row = lastSegment(index, row);
    }
  }
  return out;
}

/**
 * Tells whether a field continues the segmented field before it.
 * @param {object} index Field index.
 * @param {number} row Row.
 * @returns {boolean} True for a later segment.
 */
function isLaterSegment(index, row) {
  return row > 0 && index.id[row - 1] === index.id[row] && (index.flags[row - 1] & 0x20) !== 0;
}

/**
 * Finds the elements to change.
 * @param {object} file File record.
 * @param {import('./session.js').EditSession} session Session.
 * @param {number} pageNumber Page.
 * @param {number[]} ids Element ids.
 * @returns {Promise<ContentElement[]>} Elements not yet deleted or deactivated.
 * @throws {NotAllowedError} Reason `unknownContent`.
 */
async function elementsOf(file, session, pageNumber, ids) {
  const all = await pageContent(file, pageNumber, session);
  const byId = new Map(all.map((e) => [e.id, e]));
  const out = [];
  for (const id of new Set(ids)) {
    const e = byId.get(id);
    if (!e) throw Object.assign(new NotAllowedError(`no content element ${id} on page ${pageNumber}`, 'unknownContent'), { id });
    // A PTX field of a text object that goes as a whole goes with it.
    if (e.state || (e.parent !== null && byId.get(e.parent)?.state)) continue;
    out.push(e);
  }
  // An object and its own PTX fields: the object covers them.
  const objects = new Set(out.filter((e) => e.type === 'text').map((e) => e.id));
  return out.filter((e) => e.parent === null || !objects.has(e.parent));
}

/**
 * Deletes elements of a page (FR-041) as one change.
 * @param {object} ctx Context ({file, session, isCurrent}).
 * @param {number} pageNumber Page.
 * @param {number[]} ids Element ids (pageContent).
 * @param {string} label Text for the change list.
 * @returns {Promise<number>} Number of elements deleted.
 */
export async function deleteContent(ctx, pageNumber, ids, label) {
  const elements = await elementsOf(ctx.file, ctx.session, pageNumber, ids);
  if (!elements.length) return 0;
  checkCurrent(ctx);
  ctx.session.apply({
    kind: 'content.delete', label,
    ops: [...elements.map((e) => ({ op: 'removeRange', from: e.from, to: e.to })), ...splitParts(ctx, elements)],
    data: { content: elements.map((e) => ({ id: e.id, state: 'deleted', from: e.from, to: e.to })), page: pageNumber },
  });
  return elements.length;
}

/**
 * Deactivates elements of a page (FR-042) as one change: each of their fields becomes a NOP of the
 * same length with the same data.
 * @param {object} ctx Context.
 * @param {number} pageNumber Page.
 * @param {number[]} ids Element ids.
 * @param {string} label Text for the change list.
 * @returns {Promise<number>} Number of elements deactivated.
 */
export async function deactivateContent(ctx, pageNumber, ids, label) {
  const { file } = ctx;
  const { index } = file;
  const elements = await elementsOf(file, ctx.session, pageNumber, ids);
  if (!elements.length) return 0;
  const ops = [];
  for (const e of elements) {
    for (let r = e.from; r <= e.to; r++) {
      if (index.id[r] === NOP) continue;
      const bytes = Uint8Array.from(await file.byteSource.read(index.offset[r], index.length[r]));
      bytes[3] = 0xd3;
      bytes[4] = 0xee;
      bytes[5] = 0xee;
      // Each NOP stands alone: no segmentation flag (test report on 3.0.0-beta.12 F-06). The
      // same length keeps the padding after it, so all other bytes stay where they were.
      bytes[6] &= ~0x20;
      ops.push({ op: 'replace', row: r, bytes, keepGap: true });
    }
  }
  ops.push(...splitParts(ctx, elements));
  checkCurrent(ctx);
  ctx.session.apply({
    kind: 'content.deactivate', label, ops,
    data: { content: elements.map((e) => ({ id: e.id, state: 'deactivated', from: e.from, to: e.to })), page: pageNumber },
  });
  return elements.length;
}

/**
 * The PTX fields a text correction split off (inserted after a PTX of the elements, FR-048): they
 * go with the element (test report on 3.0.0-beta.12 F-03).
 * @param {object} ctx Context.
 * @param {ContentElement[]} elements Elements.
 * @returns {{op: 'removeInsert', key: string}[]} Operations.
 */
function splitParts(ctx, elements) {
  const { index } = ctx.file;
  const ops = [];
  for (const e of elements) {
    for (let r = e.from; r <= e.to; r++) {
      if (index.id[r] === PTX) for (const key of splitKeys(ctx.session, r)) ops.push({ op: 'removeInsert', key });
    }
  }
  return ops;
}

/**
 * Activates deactivated elements of a page again as one change: every field gets back the bytes
 * it had before the deactivation (the file's, or those of a text correction), and the parts a
 * text correction split off come back.
 * @param {object} ctx Context.
 * @param {number} pageNumber Page.
 * @param {number[]} ids Element ids (deactivated ones; others are skipped).
 * @param {string} label Text for the change list.
 * @returns {Promise<number>} Number of elements activated.
 * @throws {NotAllowedError} Reason `unknownContent`.
 */
export async function activateContent(ctx, pageNumber, ids, label) {
  const { file, session } = ctx;
  const { index } = file;
  const all = await pageContent(file, pageNumber, session);
  const byId = new Map(all.map((e) => [e.id, e]));
  const own = contentEdits(session);
  const elements = [];
  for (const id of new Set(ids)) {
    const e = byId.get(id);
    if (!e) throw Object.assign(new NotAllowedError(`no content element ${id} on page ${pageNumber}`, 'unknownContent'), { id });
    // Only what was deactivated itself: a PTX field of a deactivated text object comes back with
    // the object (test report on 3.0.0-beta.18 F-01).
    if (e.state === 'deactivated' && own.get(e.id)?.state === 'deactivated') elements.push(e);
  }
  if (!elements.length) return 0;
  const ops = [];
  for (const e of elements) {
    const deactivations = new Set(session.active.filter((c) => c.kind === 'content.deactivate' && c.data?.content?.some((x) => x.id === e.id)));
    for (let r = e.from; r <= e.to; r++) {
      if (index.id[r] === NOP) continue;
      // What the field was before: the last replacement by any other change, else the file's bytes.
      let bytes = null;
      for (const c of session.active) {
        if (deactivations.has(c)) continue;
        for (const o of c.ops) {
          if (o.op === 'replace' && o.row === r) bytes = o.bytes;
          else if (o.op === 'keep' && o.row === r) bytes = null;
        }
      }
      // Without one: the field of the file, as it is (F-06: its padding stays, nothing is checked anew).
      if (bytes) ops.push({ op: 'replace', row: r, bytes, keepGap: bytes.length === index.length[r] });
      else ops.push({ op: 'keep', row: r });
      // The parts its latest text correction split off, under their keys.
      if (index.id[r] === PTX) {
        const keys = new Set(splitKeys(session, r));
        for (const c of session.active) {
          if (c.kind !== 'text.set' || !c.data?.text?.some((x) => x.field === r)) continue;
          for (const o of c.ops) if (o.op === 'insert' && keys.has(o.key)) ops.push({ ...o });
        }
      }
    }
  }
  checkCurrent(ctx);
  session.apply({
    kind: 'content.activate', label, ops,
    data: { content: elements.map((e) => ({ id: e.id, state: null, from: e.from, to: e.to })), page: pageNumber },
  });
  return elements.length;
}

/**
 * Checks that the session is still the file's before a change is applied.
 * @param {object} ctx Context.
 * @returns {void}
 */
function checkCurrent(ctx) {
  if (ctx.isCurrent && !ctx.isCurrent()) throw Object.assign(new Error('the edit session ended'), { code: 'notEditing' });
}
