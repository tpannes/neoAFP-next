/**
 * AFP Tagging (T400; Metadata Guide for AFP, AFPC-0018): the logical document structure carried
 * in a Metadata Object of format AFPT. A DocumentObjectModel holds DOMNodes (nested: the logical
 * hierarchy; depth first: the reading order) with semantic properties (NodeType such as P, H1,
 * Table, Img; ActualText, Alt, Hyperlink, languages) and AFPTags that point into the AFP data:
 *
 * - BeginIndex/EndIndex: from the count-th structured field (or PTOCA control) of one kind to the
 *   count-th of another, e.g. BIM 1 to EIM 1 (an image object);
 * - IndexElement/Offset: the count-th field of a kind, then `length` bytes from `bytes` into it,
 *   e.g. part of the text of a PTX.
 *
 * Counting starts after the Metadata Object (its "pointer position zero"), inside the page that
 * holds it; for an MO outside a page (e.g. in a named page group) the AFPTag's `page` attribute
 * names the page of the group (default 1), counted from that page's start. Offsets count from the
 * start of the structured field (its introducer, without the X'5A' carriage control), so the
 * field data starts at 8 (Guide examples: PTX text from byte 8). PTOCA controls (AMB, SCFL) are
 * counted in the PTX fields of the scope; their offsets count from the control's prefix.
 */

import { parseXml } from './xmp.js';
import { fieldRegistry } from '../modca/registry/index.js';
import { fieldData, mergeSegments } from '../modca/access.js';
import { firstSegment } from '../modca/field-index.js';
import { isContinuation } from './owner.js';

const BPG = 0xd3a8af;
const EPG = 0xd3a9af;
const PTX = 0xd3ee9b;

/** Deepest nesting of DOMNodes read; real document structures have a few dozen levels at most. */
const MAX_DEPTH = 500;

/** PTOCA controls allowed as AFPId (AFPC-0018 Table 11): function types (unchained and chained). */
export const PTOCA_CONTROLS = { AMB: [0xd2, 0xd3], SCFL: [0xf0, 0xf1] };

/** Acronyms used in the Guide's examples for image objects (MO:DCA calls them BIM and EIM). */
const ALIASES = { BIO: 'BIM', EIO: 'EIM' };

/** Structured field id by acronym (from the field registry), built on first use. */
let byAcronym = null;

/**
 * Looks up a structured field id by acronym.
 * @param {string} acronym E.g. "BPT".
 * @returns {number|null} Field id, or null if unknown.
 */
export function fieldId(acronym) {
  if (!byAcronym) {
    byAcronym = new Map();
    for (const e of fieldRegistry.list()) if (e.shortName && !byAcronym.has(e.shortName)) byAcronym.set(e.shortName, e.id);
  }
  return byAcronym.get(ALIASES[acronym] ?? acronym) ?? null;
}

/**
 * @typedef {object} TaggingNode
 * @property {string|null} did Node id.
 * @property {string} type NodeType (structural element, e.g. "P", "H1", "Img").
 * @property {{text: string, lang: string|null}[]} actualText ActualText elements.
 * @property {{text: string, lang: string|null}[]} alt Alt elements.
 * @property {string|null} hyperlink URL.
 * @property {string|null} afpLang Language of the AFP text.
 * @property {string|null} xmlLang Language of the XML text.
 * @property {number|null} fromPage First page (document page number), as given.
 * @property {number|null} toPage Last page, as given.
 * @property {object[]} tags AFPTags (see parseTagging).
 * @property {boolean} hasPrivate Whether the node carries private (unarchitected) data.
 * @property {number|null} order Position in the reading order (nodes with tags, depth first).
 * @property {TaggingNode[]} children Child nodes.
 */

/**
 * Name of an element without its prefix.
 * @param {import('./xmp.js').XmlElement} el Element.
 * @returns {string} Local name.
 */
const local = (el) => el.name.replace(/^.*:/, '');

/**
 * Child elements of an element.
 * @param {import('./xmp.js').XmlElement} el Element.
 * @param {string} name Local name of the children wanted.
 * @returns {import('./xmp.js').XmlElement[]} Children.
 */
const kids = (el, name) => el.children.filter((c) => typeof c !== 'string' && local(c) === name);

/**
 * Finds the start tags that hold the numbers of AFP tagging XML, for rewriting them
 * (edit/afp-tagging.js): the same elements parseTagging reads, in the same order (a node, its own
 * tags, then its child nodes).
 * @param {string} text XML text of the Metadata Object.
 * @returns {{tags: {start: number, end: number, parts: {begin?: object, end?: object, index?: object}}[],
 *   nodes: {start: number, end: number}[]}} Start tags of the AFPTags, with those of their
 *   BeginIndex, EndIndex and IndexElement, and of the DOMNodes.
 * @throws {Error} If the XML is not well formed.
 */
export function tagPlaces(text) {
  const tags = [];
  const nodes = [];
  const place = (el) => el && { start: el.start, end: el.end };
  const visit = (el) => {
    nodes.push(place(el));
    for (const t of kids(el, 'AFPTag')) {
      tags.push({ ...place(t), parts: { begin: place(kids(t, 'BeginIndex')[0]), end: place(kids(t, 'EndIndex')[0]), index: place(kids(t, 'IndexElement')[0]) } });
    }
    kids(el, 'DOMNode').forEach(visit);
  };
  kids(parseXml(text), 'DOMNode').forEach(visit);
  return { tags, nodes };
}

/**
 * Reads AFP tagging XML.
 * @param {string} text XML text of the Metadata Object.
 * @returns {{version: string|null, method: string|null, afpLang: string|null, xmlLang: string|null,
 *   nodes: TaggingNode[], tagCount: number}} Document object model.
 * @throws {Error} If the XML is not well formed or has no DocumentObjectModel.
 */
export function parseTagging(text) {
  const root = parseXml(text);
  if (local(root) !== 'DocumentObjectModel') throw new Error(`root element ${root.name} is not DocumentObjectModel`);
  const attr = (el, name) => el.attrs.find(([n]) => n.replace(/^.*:/, '') === name)?.[1] ?? null;
  // ActualText and Alt as they are: their spaces are content (e.g. a word space); only values of
  // the structure (NodeType, Hyperlink) are trimmed.
  const textOf = (el, level = 0) => {
    if (level > MAX_DEPTH) throw new Error(`nested more than ${MAX_DEPTH} levels deep`);
    return el.children.map((c) => (typeof c === 'string' ? c : textOf(c, level + 1))).join('');
  };
  const int = (v) => (v !== null && /^\s*\d+\s*$/.test(v) ? Number(v) : null);
  const index = (el) => (el ? { id: (attr(el, 'AFPId') ?? '').trim(), count: int(attr(el, 'count')) ?? 1 } : null);
  let order = 0;
  let tagCount = 0;
  const node = (el, level) => {
    if (level > MAX_DEPTH) throw new Error(`nested more than ${MAX_DEPTH} levels deep`);
    const sp = kids(el, 'SemanticProperties')[0];
    const tags = kids(el, 'AFPTag').map((t) => {
      tagCount++;
      const offset = kids(t, 'Offset')[0];
      return {
        tid: int(attr(t, 'tid')),
        page: int(attr(t, 'page')),
        begin: index(kids(t, 'BeginIndex')[0]),
        end: index(kids(t, 'EndIndex')[0]),
        index: index(kids(t, 'IndexElement')[0]),
        offset: offset ? { bytes: int(attr(offset, 'bytes')) ?? 0, length: int(attr(offset, 'length')) ?? 1 } : null,
      };
    });
    const texts = (name) => (sp ? kids(sp, name).map((e) => ({ text: textOf(e), lang: attr(e, 'XMLLang') })) : []);
    const out = {
      did: attr(el, 'did'),
      type: sp && kids(sp, 'NodeType')[0] ? textOf(kids(sp, 'NodeType')[0]).trim() : '',
      actualText: texts('ActualText'),
      alt: texts('Alt'),
      hyperlink: sp && kids(sp, 'Hyperlink')[0] ? textOf(kids(sp, 'Hyperlink')[0]).trim() : null,
      afpLang: attr(el, 'AFPLang'),
      xmlLang: attr(el, 'XMLLang'),
      fromPage: int(attr(el, 'fromPage')),
      toPage: int(attr(el, 'toPage')),
      tags,
      hasPrivate: kids(el, 'Private').length > 0,
      order: tags.length ? ++order : null,
      children: [],
    };
    // Depth first: a node's own tags come before those of its children (reading order).
    out.children = kids(el, 'DOMNode').map((c) => node(c, level + 1));
    return out;
  };
  const nodes = kids(root, 'DOMNode').map((c) => node(c, 1));
  return { version: attr(root, 'version'), method: attr(root, 'method'), afpLang: attr(root, 'AFPLang'), xmlLang: attr(root, 'XMLLang'), nodes, tagCount };
}

/**
 * Finds the rows a tag is counted in: after the Metadata Object up to the end of its page, or the
 * page `page` of the MO's group.
 * @param {object} file File record.
 * @param {number} moRow Row of the Metadata Object (Begin Object Container).
 * @param {number} page The AFPTag's page attribute (1 = first page of the group).
 * @param {(row: number) => number|null} pageNumberOf Document page number of a Begin Page row.
 * @returns {{from: number, to: number, pageNumber: number|null}|null} Rows (inclusive) and page.
 */
function scope(file, moRow, page, pageNumberOf) {
  const { index } = file;
  for (let r = index.parent[moRow]; r >= 0; r = index.parent[r]) {
    if (index.id[r] === BPG) return { from: endOf(index, moRow) + 1, to: endOf(index, r), pageNumber: pageNumberOf(r) };
  }
  // Outside a page: the n-th page that follows in the MO's group (named page group, document).
  const group = index.parent[moRow];
  const last = group >= 0 ? endOf(index, group) : index.count - 1;
  let n = 0;
  for (let r = moRow + 1; r <= last; r++) {
    // Pages only: a later segment of a segmented Begin Page is part of its page (code review
    // F-20, test report 8 finding 20).
    if (index.id[r] === BPG && firstSegment(index, r) === r && ++n === page) return { from: r, to: endOf(index, r), pageNumber: pageNumberOf(r) };
  }
  return null;
}

/**
 * The rows an AFPTag counts in (editor reference check, T086): see `scope`.
 * @param {object} file File record.
 * @param {number} moRow Row of the Metadata Object.
 * @param {number} page The AFPTag's page attribute (default 1).
 * @returns {{from: number, to: number}|null} Rows (inclusive), or null if the page is missing.
 */
export function tagScope(file, moRow, page) {
  return scope(file, moRow, page ?? 1, () => null);
}

/**
 * Last row of a Begin field's subtree (its End field, or the row itself). The End field is not a
 * child of its Begin in the field index (it has the Begin's parent), so it comes from index.end;
 * the walk is for a Begin without End (code review on 2.0.6 finding 02).
 * @param {object} index Field index.
 * @param {number} row Row.
 * @returns {number} Last row.
 */
function endOf(index, row) {
  if (index.end[row] >= 0) return index.end[row];
  let r = row;
  while (r + 1 < index.count && isInside(index, r + 1, row)) r++;
  return r;
}

/**
 * Length of a field's introducer without the X'5A' (8 bytes, more with an extension): where its
 * data starts, counted from the introducer.
 * @param {object} index Field index.
 * @param {number} row Row.
 * @returns {number} Bytes.
 */
function introducer(index, row) {
  return index.header[row] - 1;
}

/**
 * Tells whether a row lies inside a subtree.
 * @param {object} index Field index.
 * @param {number} row Row.
 * @param {number} top Subtree root.
 * @returns {boolean} True if inside.
 */
function isInside(index, row, top) {
  for (let r = row; r >= 0; r = index.parent[r]) if (r === top) return true;
  return false;
}

/**
 * Finds the count-th structured field or PTOCA control of a kind in a range of rows.
 * @param {object} file File record.
 * @param {{from: number, to: number}} range Rows.
 * @param {{id: string, count: number}} what Acronym and count.
 * @returns {Promise<{row: number, at: number}|string>} Row and byte position (from the field's
 *   introducer; 0 for a field, the control's prefix for a PTOCA control), or an error text.
 */
async function find(file, range, what) {
  const { index } = file;
  const controls = PTOCA_CONTROLS[what.id];
  const id = controls ? null : fieldId(what.id);
  if (!controls && id === null) return `unknown AFPId ${what.id}`;
  let n = 0;
  if (!controls) {
    for (let r = range.from; r <= range.to; r++) if (index.id[r] === id && !isContinuation(index, r) && firstSegment(index, r) === r && ++n === what.count) return { row: r, at: 0 };
    return `${what.id} ${what.count} not found`;
  }
  // PTOCA controls are counted in the text as PTOCA reads it: a segmented PTX joined (T433).
  const ptx = [];
  for (let r = range.from; r <= range.to; r++) if (index.id[r] === PTX) ptx.push({ row: r, id: PTX, data: await fieldData(file, r) });
  for (const m of mergeSegments(ptx, index)) {
    for (const at of controlPositions(m.data, controls)) {
      if (++n !== what.count) continue;
      // The physical field that holds the control; positions count from its introducer (a range
      // may run on into the next segment: the joined data are continuous).
      const seg = m.segments.findLast((x) => x.start <= at) ?? m.segments[0];
      return { row: seg.row, at: introducer(index, seg.row) + at - seg.start };
    }
  }
  return `${what.id} ${what.count} not found`;
}

/**
 * Positions of PTOCA control sequences of given function types in PTX data: where the control
 * starts, which is its X'2BD3' prefix when it is not chained and its length byte when it is
 * (AFPC-0018: the offset counts from the start of the indexed object, T433).
 * @param {Uint8Array} d PTX data.
 * @param {number[]} types Function types.
 * @returns {number[]} Byte positions.
 */
export function controlPositions(d, types) {
  const out = [];
  let chained = false;
  let prefixAt = null;
  for (let pos = 0; pos < d.length;) {
    if (!chained) {
      if (d[pos] === 0x2b && d[pos + 1] === 0xd3) { prefixAt = pos; pos += 2; chained = true; continue; }
      pos++;
      continue;
    }
    const len = d[pos];
    const type = d[pos + 1];
    if (len < 2) break;
    if (types.includes(type)) out.push(prefixAt ?? pos);
    prefixAt = null;
    const body = pos + 2;
    pos += len;
    chained = (type & 1) === 1;
    if ((type & 0xfe) === 0x6a) {
      // UCT: CTLNGTH bytes of code points follow (parameter bytes 2–3), text that never starts a
      // control sequence, as the text renderer reads it (ptoca.js; re-review R2).
      if (len >= 6) pos += (d[body + 2] << 8) | d[body + 3];
      chained = false;
    }
  }
  return out;
}

/**
 * Resolves the AFPTags of a tagging model to targets in the file.
 * @param {object} file File record.
 * @param {number} moRow Row of the Metadata Object.
 * @param {ReturnType<typeof parseTagging>} model Tagging model (changed: every tag gets `target`).
 * @param {(row: number) => number|null} pageNumberOf Document page number of a Begin Page row.
 * @returns {Promise<void>} Resolves when done.
 */
export async function resolveTagging(file, moRow, model, pageNumberOf) {
  const visit = async (nodes) => {
    for (const n of nodes) {
      for (const tag of n.tags) tag.target = await resolveTag(file, moRow, tag, pageNumberOf);
      await visit(n.children);
    }
  };
  await visit(model.nodes);
}

/**
 * Resolves one AFPTag.
 * @param {object} file File record.
 * @param {number} moRow Row of the Metadata Object.
 * @param {object} tag AFPTag (parseTagging).
 * @param {(row: number) => number|null} pageNumberOf Document page number of a Begin Page row.
 * @returns {Promise<object>} `{pageNumber, fromRow, toRow}` (a range of fields), `{pageNumber,
 *   row, start, end}` (bytes of a field's data), or `{error}`.
 */
async function resolveTag(file, moRow, tag, pageNumberOf) {
  const range = scope(file, moRow, tag.page ?? 1, pageNumberOf);
  if (!range) return { error: `page ${tag.page ?? 1} not found` };
  if (tag.begin && tag.end) {
    const b = await find(file, range, tag.begin);
    if (typeof b === 'string') return { error: b };
    const e = await find(file, { ...range, from: b.row }, tag.end);
    if (typeof e === 'string') return { error: e };
    return { pageNumber: range.pageNumber, fromRow: b.row, toRow: e.row };
  }
  if (tag.index && tag.offset) {
    const f = await find(file, range, tag.index);
    if (typeof f === 'string') return { error: f };
    const start = f.at + tag.offset.bytes - introducer(file.index, f.row);
    return { pageNumber: range.pageNumber, row: f.row, start: Math.max(0, start), end: Math.max(0, start + tag.offset.length) };
  }
  return { error: 'AFPTag without BeginIndex/EndIndex or IndexElement/Offset' };
}
