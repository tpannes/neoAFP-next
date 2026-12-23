/**
 * Rewriting AFP Tagging pointers for the edited copy (feature 002-afp-editor, FR-006, task T094,
 * research E11).
 *
 * An AFPTag (Metadata Guide for AFP, AFPC-0018; read by meta/afp-tagging.js) counts structured
 * fields or PTOCA controls of one kind from the start of its page (BeginIndex, IndexElement) or
 * from its begin target (EndIndex), names the page of an MO outside a page with `page`, and a
 * DOMNode names document pages with `fromPage`/`toPage`. Removed pages, deleted or deactivated
 * content and added or deleted TLEs change these numbers. For a Metadata Object whose XML is
 * stored uncompressed in UTF-8, the copy gets the XML with the new numbers: only attribute values
 * change (a missing `count` or `page` attribute, default 1, is added), the MO's total length is
 * set anew and its data re-split over Object Container Data fields of at most 32,767 bytes.
 *
 * Not rewritten and listed instead (FR-006): a tag whose target is removed or deactivated
 * ('target'), a tag whose target field's bytes changed ('bytes': an Offset may point into
 * changed bytes), and every affected tag of a compressed, encrypted or not UTF-8 Metadata Object
 * ('count', 'page' as found by the reference check).
 */

import { fieldData, collectFields, mergeSegments } from '../modca/access.js';
import { firstSegment } from '../modca/field-index.js';
import { fieldId, PTOCA_CONTROLS, controlPositions, tagScope } from '../meta/afp-tagging.js';
import { readMetadataObject } from '../meta/xmp.js';
import { MAX_FIELD_LENGTH } from './fields.js';

const BPG = 0xd3a8af;
const BDT = 0xd3a8a8;
const BRG = 0xd3a8c6;
const PTX = 0xd3ee9b;
const OCD = 0xd3ee92;
const BOC = 0xd3a892;

/**
 * The identifier of a structured field.
 * @param {Uint8Array} bytes The field (X'5A' included).
 * @returns {number} Identifier.
 */
function idOf(bytes) {
  return (bytes[3] << 16) | (bytes[4] << 8) | bytes[5];
}

/**
 * @typedef {object} Changes
 * @property {Set<number>} removed Rows left out of the copy.
 * @property {Map<number, number>} changed Replaced rows → the id they get.
 * @property {Map<number, number>} flags Replaced rows → the flag byte they get.
 * @property {Map<number, {id: number, flags: number}[]>} inserted Rows new fields follow → them.
 */

/**
 * The changes of a folded state, by kind.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @returns {Changes} Changes.
 */
export function changesOf(file, state) {
  const removed = new Set();
  const changed = new Map();
  const flags = new Map();
  for (const [row, c] of state.rows) {
    if (c.op === 'remove') {
      removed.add(row);
      continue;
    }
    changed.set(row, c.bytes ? idOf(c.bytes) : file.index.id[row]);
    if (c.bytes) flags.set(row, c.bytes[6]);
  }
  const inserted = new Map();
  for (const [after, list] of state.inserts) inserted.set(after, list.map((x) => ({ id: idOf(x.bytes), flags: x.bytes[6] })));
  return { removed, changed, flags, inserted };
}

/**
 * The count a field target has in the copy: fields of its kind from `from` through `target`.
 * @param {object} index Field index.
 * @param {Changes} ch Changes.
 * @param {number} id Field id.
 * @param {number} from First row counted.
 * @param {number} target Target row (stays in the copy).
 * @param {boolean} [through] Count the PTX fields inserted right after a PTX target too (the
 *   parts a text correction split it into, for an EndIndex; test report on 3.0.0-beta.12 F-08).
 * @returns {number} Count.
 */
function fieldCount(index, ch, id, from, target, through = false) {
  // Only text is split into parts; a NOP or TLE added after the target is no part of it (test
  // report on 3.0.0-beta.18 F-11).
  const parts = through && id === PTX;
  let n = 0;
  // The fields as the copy has them: a field over several segments counts once, segments that
  // became fields of their own (deactivated text) each (test report on 3.0.0-beta.19, 05).
  let last = null;
  const count = (f) => {
    if (f.id === id && !(last?.id === id && last.flags & 0x20)) n++;
    last = f;
  };
  for (let r = from; r <= target; r++) {
    if (!ch.removed.has(r)) count({ id: ch.changed.get(r) ?? index.id[r], flags: ch.flags.get(r) ?? index.flags[r] });
    if (r < target || parts) for (const f of ch.inserted.get(r) ?? []) count(f);
  }
  return n;
}

/**
 * The count a PTOCA control target has in the copy: the old count less the controls of the kind
 * in text fields before the target that leave the copy (deleted, deactivated). Text changes
 * rewrite transparent data only and keep every control.
 * @param {object} file File record.
 * @param {Changes} ch Changes.
 * @param {string} kind AMB or SCFL.
 * @param {number} count Old count.
 * @param {number} from First row counted.
 * @param {number} target Row of the target's text field.
 * @returns {Promise<number>} Count.
 */
async function controlCount(file, ch, kind, count, from, target) {
  const { index } = file;
  let n = count;
  // Counted in the text as the reader joins it: a control may run over a segment boundary (test
  // report on 3.0.0-beta.19, 04). The segments of a field leave the copy together.
  const gone = [];
  for (let r = from; r < target; r++) {
    if (index.id[r] !== PTX) continue;
    if (ch.removed.has(r) || (ch.changed.has(r) && ch.changed.get(r) !== PTX)) gone.push({ row: r, id: PTX, data: await fieldData(file, r) });
  }
  for (const m of mergeSegments(gone, index)) n -= controlPositions(m.data, PTOCA_CONTROLS[kind]).length;
  return n;
}

/**
 * The pages of the document a row is in (first segments of Begin Page, outside resource groups),
 * in order.
 * @param {object} file File record.
 * @param {number} row Row.
 * @returns {number[]} Begin Page rows.
 */
function documentPages(file, row) {
  const { index } = file;
  let bdt = row;
  while (bdt >= 0 && index.id[bdt] !== BDT) bdt = index.parent[bdt];
  const from = bdt >= 0 ? bdt : 0;
  const to = bdt >= 0 && index.end[bdt] >= 0 ? index.end[bdt] : index.count - 1;
  const out = [];
  for (let r = from; r <= to; r++) {
    if (index.id[r] !== BPG || firstSegment(index, r) !== r) continue;
    let inResources = false;
    for (let p = index.parent[r]; p >= 0 && !inResources; p = index.parent[p]) inResources = index.id[p] === BRG;
    if (!inResources) out.push(r);
  }
  return out;
}

/**
 * What the changes do to one AFPTag: new attribute values, or why it cannot be rewritten.
 * @param {object} file File record.
 * @param {number} moRow Row of the Metadata Object.
 * @param {object} tag AFPTag with `target` (resolved on the original file).
 * @param {Changes} ch Changes.
 * @returns {Promise<{page?: number, begin?: number, end?: number, index?: number}|{reason: string}|null>}
 *   New values (only those that change), a reason it is listed, or null when it is unaffected.
 */
async function tagUpdate(file, moRow, tag, ch) {
  const { index } = file;
  const t = tag.target ?? {};
  if (t.error) return null;
  const rows = [t.row, t.fromRow, t.toRow].filter((r) => r !== undefined);
  if (rows.some((r) => ch.removed.has(r))) return { reason: 'target' };
  for (const r of rows) if (ch.changed.has(r) && ch.changed.get(r) !== index.id[r]) return { reason: 'target' };
  const range = tagScope(file, moRow, tag.page);
  if (!range) return null;
  const out = {};
  // The page attribute counts the pages after the Metadata Object.
  if (index.id[range.from] === BPG) {
    let gone = 0;
    for (let r = moRow + 1; r < range.from; r++) if (index.id[r] === BPG && firstSegment(index, r) === r && ch.removed.has(r)) gone++;
    if (gone) out.page = (tag.page ?? 1) - gone;
  }
  const recount = async (what, from, target, through = false) => {
    if (PTOCA_CONTROLS[what.id]) return controlCount(file, ch, what.id, what.count, from, target);
    const id = fieldId(what.id);
    return id === null ? what.count : fieldCount(index, ch, id, from, target, through);
  };
  if (tag.begin && tag.end) {
    const begin = await recount(tag.begin, range.from, t.fromRow);
    const end = await recount(tag.end, t.fromRow, t.toRow, true);
    if (begin !== tag.begin.count) out.begin = begin;
    if (end !== tag.end.count) out.end = end;
  } else if (tag.index) {
    // An Offset into a field whose bytes changed may no longer point at the same data.
    if (ch.changed.has(t.row)) return { reason: 'bytes' };
    const n = await recount(tag.index, range.from, t.row);
    if (n !== tag.index.count) out.index = n;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The new `fromPage`/`toPage` of a DOMNode: document page numbers less the removed pages before.
 * @param {object} node DOMNode (parseTagging).
 * @param {number[]} pages Begin Page rows of the document.
 * @param {Changes} ch Changes.
 * @returns {{fromPage?: number, toPage?: number}|{reason: string}|null} New values, why not, or null.
 */
function nodePages(node, pages, ch) {
  const out = {};
  for (const key of ['fromPage', 'toPage']) {
    const n = node[key];
    if (!n || n > pages.length) continue;
    if (ch.removed.has(pages[n - 1])) return { reason: 'page' };
    const gone = pages.slice(0, n - 1).filter((r) => ch.removed.has(r)).length;
    if (gone) out[key] = n - gone;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Finds the AFPTag and DOMNode start tags of a tagging XML in the order parseTagging visits
 * them (a node's own tags, then its child nodes, depth first) with the places of the attributes
 * that may change.
 * @param {string} xml XML text.
 * @returns {{tags: object[], nodes: object[]}} Start tags: `{start, end, children}` where
 *   start..end is the start tag; tags also carry their BeginIndex/EndIndex/IndexElement start tags.
 */
function scanXml(xml) {
  const root = { tags: [], children: [] };
  const stack = [root];
  const re = /<(\/?)((?:[\w.-]+:)?(DOMNode|AFPTag|BeginIndex|EndIndex|IndexElement))\b([^>]*?)(\/?)>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g;
  let tag = null;
  for (let m; (m = re.exec(xml));) {
    if (!m[3]) continue; // comment or CDATA
    const [, closing, , local, , selfClosing] = m;
    const place = { start: m.index, end: m.index + m[0].length };
    if (local === 'DOMNode') {
      if (closing) { stack.pop(); continue; }
      const node = { ...place, tags: [], children: [] };
      stack.at(-1).children.push(node);
      if (!selfClosing) stack.push(node);
    } else if (local === 'AFPTag') {
      if (closing) { tag = null; continue; }
      tag = { ...place, parts: {} };
      stack.at(-1).tags.push(tag);
      if (selfClosing) tag = null;
    } else if (tag && !closing) {
      tag.parts[{ BeginIndex: 'begin', EndIndex: 'end', IndexElement: 'index' }[local]] = place;
    }
  }
  const tags = [];
  const nodes = [];
  const visit = (list) => {
    for (const n of list) {
      nodes.push(n);
      tags.push(...n.tags);
      visit(n.children);
    }
  };
  visit(root.children);
  return { tags, nodes };
}

/**
 * Sets an attribute of a start tag: its value replaced, or the attribute added.
 * @param {string} startTag Start tag text.
 * @param {string} name Attribute name (without prefix).
 * @param {number} value New value.
 * @returns {string} Start tag.
 */
export function setAttribute(startTag, name, value) {
  // The attribute by its name, whatever its value looks like (a character reference such as
  // "&#51;" is a valid value; re-review on 3.0.0-beta.12, 03): never a second one.
  const re = new RegExp(`(\\s(?:[\\w.-]+:)?${name}\\s*=\\s*)(?:"[^"]*"|'[^']*')`);
  if (re.test(startTag)) {
    return startTag.replace(re, (all, head) => {
      const quote = all[head.length];
      return `${head}${quote}${value}${quote}`;
    });
  }
  return startTag.replace(/(\s*\/?>)$/, ` ${name}="${value}"$1`);
}

/**
 * Plans the rewriting of the AFP Tagging pointers for the copy.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @param {() => Promise<object[]>} packets Reads the file's XMP packets (with `tagging`).
 * @returns {Promise<{updates: {moRow: number, rows: Map<number, object>, inserts: Map<number, object[]>, tags: number}[],
 *   kept: {kind: 'afpTag', row: number, pageNumber: number|null, reason: string}[]}>} Changes to the
 *   Metadata Objects' fields, and the tags listed instead.
 */
export async function planTaggingUpdates(file, state, packets) {
  if (!state.rows.size && !state.inserts.size) return { updates: [], kept: [] };
  const { index } = file;
  let hasContainer = false;
  for (let r = 0; r < index.count && !hasContainer; r++) hasContainer = index.id[r] === BOC;
  if (!hasContainer) return { updates: [], kept: [] };
  const ch = changesOf(file, state);
  const updates = [];
  const kept = [];
  for (const packet of await packets()) {
    if (!packet.tagging) continue;
    const moRow = packet.index;
    if (ch.removed.has(moRow)) continue;
    // What changes, tag by tag and node by node, in parseTagging's order.
    const tagPlans = [];
    const nodePlans = [];
    const pages = documentPages(file, moRow);
    const visit = async (nodes) => {
      for (const n of nodes) {
        nodePlans.push({ node: n, plan: nodePages(n, pages, ch) });
        for (const tag of n.tags) tagPlans.push({ tag, plan: await tagUpdate(file, moRow, tag, ch) });
        await visit(n.children);
      }
    };
    await visit(packet.tagging.nodes);
    const listed = (tag, reason) => kept.push({ kind: 'afpTag', row: moRow, pageNumber: tag.target?.pageNumber ?? null, reason });
    for (const { tag, plan } of tagPlans) if (plan?.reason) listed(tag, plan.reason);
    for (const { plan } of nodePlans) if (plan?.reason) kept.push({ kind: 'afpTag', row: moRow, pageNumber: null, reason: 'page' });
    const rewrite = tagPlans.filter((p) => p.plan && !p.plan.reason);
    const renumber = nodePlans.filter((p) => p.plan && !p.plan.reason);
    if (!rewrite.length && !renumber.length) continue;
    const result = await rewriteObject(file, moRow, ch, tagPlans, nodePlans);
    if (result.reason) {
      for (const { tag, plan } of rewrite) listed(tag, Object.keys(plan).includes('page') && Object.keys(plan).length === 1 ? 'page' : 'count');
      if (renumber.length) kept.push({ kind: 'afpTag', row: moRow, pageNumber: null, reason: 'page' });
      continue;
    }
    updates.push({ moRow, ...result, tags: rewrite.length + renumber.length });
  }
  return { updates, kept };
}

/**
 * Builds the Object Container Data fields of a Metadata Object with its XML rewritten.
 * @param {object} file File record.
 * @param {number} moRow Row of the Metadata Object (Begin Object Container).
 * @param {Changes} ch Changes.
 * @param {{plan: object|null}[]} tagPlans Plans per AFPTag, in parseTagging's order.
 * @param {{plan: object|null}[]} nodePlans Plans per DOMNode, in the same order.
 * @returns {Promise<{rows: Map<number, object>, inserts: Map<number, object[]>}|{reason: string}>}
 *   Field changes, or why the object cannot be rewritten.
 */
async function rewriteObject(file, moRow, ch, tagPlans, nodePlans) {
  const { index } = file;
  const own = (await collectFields(file, moRow, new Set([OCD]))).filter((f) => index.parent[f.row] === moRow);
  if (!own.length || own.some((f) => ch.removed.has(f.row) || ch.changed.has(f.row))) return { reason: 'changed' };
  const total = own.reduce((n, f) => n + f.data.length, 0);
  const d = new Uint8Array(total);
  let at = 0;
  for (const f of own) { d.set(f.data, at); at += f.data.length; }
  let mo;
  try {
    mo = await readMetadataObject(d);
  } catch {
    return { reason: 'unreadable' };
  }
  const headerLength = (d[4] << 8) | d[5];
  let body = d.subarray(4 + headerLength);
  if (mo.compression !== 'NONE' || mo.format !== 'AFPT') return { reason: 'compressed' };
  if ((body[0] === 0xfe && body[1] === 0xff) || (body[0] === 0xff && body[1] === 0xfe)) return { reason: 'encoding' };
  const bom = body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf;
  if (bom) body = body.subarray(3);
  let xml;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return { reason: 'encoding' };
  }
  const scan = scanXml(xml);
  if (scan.tags.length !== tagPlans.length || scan.nodes.length !== nodePlans.length) return { reason: 'unreadable' };
  // Edits of start tags, from the end so earlier places stay valid.
  const edits = [];
  const ATTR = { begin: 'count', end: 'count', index: 'count' };
  tagPlans.forEach(({ plan }, k) => {
    if (!plan || plan.reason) return;
    const s = scan.tags[k];
    if (plan.page !== undefined) edits.push({ ...s, name: 'page', value: plan.page });
    for (const part of ['begin', 'end', 'index']) if (plan[part] !== undefined && s.parts[part]) edits.push({ ...s.parts[part], name: ATTR[part], value: plan[part] });
  });
  nodePlans.forEach(({ plan }, k) => {
    if (!plan || plan.reason) return;
    for (const key of ['fromPage', 'toPage']) if (plan[key] !== undefined) edits.push({ ...scan.nodes[k], name: key, value: plan[key] });
  });
  // Several attributes of one start tag: applied one after the other on its text.
  const byStart = new Map();
  for (const e of edits) {
    if (!byStart.has(e.start)) byStart.set(e.start, { start: e.start, end: e.end, sets: [] });
    byStart.get(e.start).sets.push(e);
  }
  let text = xml;
  for (const e of [...byStart.values()].sort((a, b) => b.start - a.start)) {
    let tag = text.slice(e.start, e.end);
    for (const s of e.sets) tag = setAttribute(tag, s.name, s.value);
    text = text.slice(0, e.start) + tag + text.slice(e.end);
  }
  const xmlBytes = new TextEncoder().encode(text);
  const data = new Uint8Array(4 + headerLength + (bom ? 3 : 0) + xmlBytes.length);
  data.set(d.subarray(0, 4 + headerLength));
  if (bom) data.set([0xef, 0xbb, 0xbf], 4 + headerLength);
  data.set(xmlBytes, 4 + headerLength + (bom ? 3 : 0));
  // The Metadata Object's total length (its first 4 bytes).
  const length = data.length;
  data[0] = (length >>> 24) & 0xff;
  data[1] = (length >>> 16) & 0xff;
  data[2] = (length >>> 8) & 0xff;
  data[3] = length & 0xff;
  // Re-split over OCD fields like the first one (its introducer, extension included).
  const first = own[0].row;
  const head = await file.byteSource.read(index.offset[first], index.header[first]);
  const room = MAX_FIELD_LENGTH - (head.length - 1);
  const fields = [];
  for (let k = 0; k === 0 || k < data.length; k += room) {
    const part = data.subarray(k, Math.min(k + room, data.length));
    const out = new Uint8Array(head.length + part.length);
    out.set(head);
    out.set(part, head.length);
    out[1] = (out.length - 1) >> 8;
    out[2] = (out.length - 1) & 0xff;
    out[6] &= ~0x28; // no segmentation, no padding
    fields.push(out);
  }
  const rows = new Map();
  rows.set(first, { op: 'replace', bytes: fields[0] });
  for (const f of own.slice(1)) rows.set(f.row, { op: 'remove' });
  const inserts = new Map();
  if (fields.length > 1) inserts.set(first, fields.slice(1).map((bytes) => ({ bytes })));
  return { rows, inserts };
}

/**
 * The folded changes with the rewritten Metadata Objects.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>, ranges?: number[][]}} state Folded changes.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}[]} updates From planTaggingUpdates.
 * @returns {object} New state (the given one when there are no updates).
 */
export function withTaggingUpdates(state, updates) {
  if (!updates.length) return state;
  const rows = new Map(state.rows);
  const inserts = new Map([...state.inserts].map(([k, v]) => [k, [...v]]));
  for (const u of updates) {
    for (const [row, c] of u.rows) rows.set(row, c);
    for (const [after, list] of u.inserts) inserts.set(after, [...list, ...(inserts.get(after) ?? [])]);
  }
  return { ...state, rows, inserts };
}
