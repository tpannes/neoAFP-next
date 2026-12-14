/**
 * Tag Logical Elements (FR-035, MO:DCA Reference AFPC-0004-11, "Tag Logical Element (TLE)"):
 * attribute name (FQN type X'0B'), attribute value (X'36'), optional attribute qualifier
 * (X'80': sequence and level number) and the code page of these strings (X'01' triplets in the
 * TLE, which apply to the strings after them, else the code page of the including object).
 *
 * Owner: a TLE embedded in a page belongs to the page, one embedded in a page group (after Begin
 * Named Page Group) to the page group. A TLE in a document index names its page (FQN X'87') or
 * page group (FQN X'0D'), or inherits that reference from the last preceding Index Element.
 * TLEs elsewhere (directly in a document, outside any page group) are listed as document TLEs.
 */

import { sequentialReader, fieldData } from '../modca/access.js';
import { ebcdicName } from '../modca/bytes.js';
import { parseTriplets } from '../modca/registry/triplets.js';
import { tripletRegistry } from '../modca/registry/index.js';
import { loadCodePage, decode } from '../codepages/index.js';
import { ownerOf, inheritedCodePage, codePageOf, pageNumberOfBegin, beginName, segmentedData, isContinuation, BPG, BNG, BDI } from './owner.js';
import { documentOfIndex, findIndexed, fqnText, byteOffsetOf, isOutside, beginDisplayName } from '../modca/index-target.js';
import { printable, DEFAULT_CODE_PAGE } from './hex.js';

const TLE = 0xd3a090;
const IEL = 0xd3b2a7;

/** Owner types of TLEs, by their code in a TleStore. */
export const TLE_OWNER_TYPES = Object.freeze(['page', 'pageGroup', 'document']);

/**
 * The TLEs of one file, undecoded, kept in columns (typed arrays and one byte pool) rather than
 * one object per TLE: mass output carries millions of TLEs (2 GB with 1.3 million in the T230
 * measurement), and an object with two byte arrays per TLE costs several hundred bytes each.
 * TLE `i` has: field row `row[i]`; owner type code `ownerType[i]` (TLE_OWNER_TYPES); owner Begin
 * row `ownerRef[i]` (−1 = none); page number `pageNumber[i]` (0 = none); attribute qualifier
 * `sequence[i]`/`level[i]` (NaN = none); code pages `nameCp[i]`/`valueCp[i]` as indexes into
 * `codePages` (0 = none given); name and value bytes at `nameAt`/`nameLen` and
 * `valueAt`/`valueLen` in `pool`. Owner names are kept once per owner row (`ownerNames`), or per
 * TLE for document-index references without a row (`refNames`).
 */
export class TleStore {
  /** Creates an empty store. */
  constructor() {
    this.count = 0;
    this.capacity = 0;
    this.poolUsed = 0;
    this.pool = new Uint8Array(1024);
    /** @type {{id: string|null, number: number|null}[]} index 0: none */
    this.codePages = [null];
    this.codePageIndex = new Map();
    /** @type {Map<number, string>} owner row → name */
    this.ownerNames = new Map();
    /** @type {Map<number, string>} TLE number → owner name (no owner row) */
    this.refNames = new Map();
    this.#grow(256);
  }

  /**
   * Makes room for more TLEs.
   * @param {number} capacity New capacity.
   * @returns {void}
   */
  #grow(capacity) {
    const columns = { row: Int32Array, ownerType: Uint8Array, ownerRef: Int32Array, pageNumber: Int32Array, sequence: Float64Array,
      level: Float64Array, inIndex: Uint8Array, nameCp: Uint16Array, valueCp: Uint16Array, nameAt: Float64Array, nameLen: Uint16Array, valueAt: Float64Array, valueLen: Uint16Array };
    for (const [key, Type] of Object.entries(columns)) {
      const next = new Type(capacity);
      if (this[key]) next.set(this[key].subarray(0, this.count));
      this[key] = next;
    }
    this.capacity = capacity;
  }

  /**
   * Copies bytes into the pool.
   * @param {Uint8Array} bytes Bytes.
   * @returns {number} Their position.
   */
  #keep(bytes) {
    if (this.poolUsed + bytes.length > this.pool.length) {
      const next = new Uint8Array(Math.max(this.pool.length * 2, this.poolUsed + bytes.length));
      next.set(this.pool.subarray(0, this.poolUsed));
      this.pool = next;
    }
    const at = this.poolUsed;
    this.pool.set(bytes, at);
    this.poolUsed += bytes.length;
    return at;
  }

  /**
   * Numbers a code page.
   * @param {{id: string|null, number: number|null}|null} cp Code page.
   * @returns {number} Its index in `codePages` (0 for none).
   */
  #codePage(cp) {
    if (!cp) return 0;
    // Each declaration apart: CCSID 500 and GCSGID 640 / CPGID 500 are not the same (test report
    // 8 finding 03, code review F-08).
    const key = cp.ccsid !== undefined ? `${cp.id}:c${cp.ccsid}` : cp.cpgid !== undefined ? `${cp.id}:g${cp.gcsgid}/${cp.cpgid}` : `${cp.id}:n${cp.number}`;
    if (!this.codePageIndex.has(key)) {
      this.codePageIndex.set(key, this.codePages.length);
      this.codePages.push(cp);
    }
    return this.codePageIndex.get(key);
  }

  /**
   * Adds a TLE.
   * @param {object} t TLE: row, ownerType, ownerRef, ownerName, pageNumber, sequence, level,
   *   nameCp, valueCp, nameBytes, valueBytes.
   * @returns {void}
   */
  add(t) {
    if (this.count === this.capacity) this.#grow(this.capacity * 2);
    const i = this.count++;
    this.row[i] = t.row;
    this.ownerType[i] = Math.max(0, TLE_OWNER_TYPES.indexOf(t.ownerType));
    this.ownerRef[i] = t.ownerRef ?? -1;
    this.pageNumber[i] = t.pageNumber ?? 0;
    this.sequence[i] = t.sequence ?? NaN;
    this.level[i] = t.level ?? NaN;
    this.inIndex[i] = t.inIndex ? 1 : 0;
    this.nameCp[i] = this.#codePage(t.nameCp);
    // The code page in force at the value itself (report 4 finding 7: an X'01' after the value,
    // before the name, does not apply to it).
    this.valueCp[i] = this.#codePage(t.valueCp);
    this.nameAt[i] = this.#keep(t.nameBytes);
    this.nameLen[i] = t.nameBytes.length;
    this.valueAt[i] = this.#keep(t.valueBytes);
    this.valueLen[i] = t.valueBytes.length;
    if (t.ownerRef !== null && t.ownerRef !== undefined) {
      if (!this.ownerNames.has(t.ownerRef)) this.ownerNames.set(t.ownerRef, t.ownerName ?? null);
    } else if (t.ownerName) {
      this.refNames.set(i, t.ownerName);
    }
  }

  /**
   * Name bytes of a TLE.
   * @param {number} i TLE number.
   * @returns {Uint8Array} Bytes (a view on the pool).
   */
  nameBytes(i) {
    return this.pool.subarray(this.nameAt[i], this.nameAt[i] + this.nameLen[i]);
  }

  /**
   * Value bytes of a TLE.
   * @param {number} i TLE number.
   * @returns {Uint8Array} Bytes (a view on the pool).
   */
  valueBytes(i) {
    return this.pool.subarray(this.valueAt[i], this.valueAt[i] + this.valueLen[i]);
  }

  /**
   * Owner name of a TLE.
   * @param {number} i TLE number.
   * @returns {string|null} Name.
   */
  ownerName(i) {
    return this.ownerRef[i] >= 0 ? this.ownerNames.get(this.ownerRef[i]) ?? null : this.refNames.get(i) ?? null;
  }

  /**
   * The code page to decode a TLE's name and value with.
   * @param {number} i TLE number.
   * @param {string|null} override Code page chosen by the user, or null.
   * @returns {{name: string, value: string}} Code page ids.
   */
  codePagesOf(i, override) {
    const value = override ?? this.codePages[this.valueCp[i]]?.id ?? DEFAULT_CODE_PAGE;
    // An X'01' applies to the strings after it: a name without one before it does not take the
    // value's (MO:DCA TLE; test report 2 finding 14).
    const name = override ?? this.codePages[this.nameCp[i]]?.id ?? DEFAULT_CODE_PAGE;
    return { name, value };
  }

  /** Releases unused capacity once collecting is done. */
  trim() {
    this.pool = this.pool.slice(0, this.poolUsed);
  }
}

/**
 * Collects the TLEs of a file (without decoding the text), reading it in order through a
 * sequentialReader.
 * @param {object} file File record.
 * @param {(d: object) => void} report Records a diagnostic (unknown triplets).
 * @returns {Promise<TleStore>} TLEs in file order.
 */
export async function collectTles(file, report) {
  const { index } = file;
  const store = new TleStore();
  const read = sequentialReader(file);
  const ownerNames = new Map(); // owner row → name
  let indexRef = null; // page or page group named by the last Index Element in a document index
  let indexDocument = -1; // document of the current document index
  for (let row = 0; row < index.count; row++) {
    const id = index.id[row];
    if (id === BDI) {
      indexDocument = await documentOfIndex(file, row);
      indexRef = null;
    }
    // A later segment belongs to the field before it, which was read with all its segments.
    if ((id === IEL || id === TLE) && isContinuation(index, row)) continue;
    if (id === IEL) {
      const triplets = parseTriplets(await segmentedData(file, row, read));
      indexRef = ielReference(triplets);
      if (indexRef) Object.assign(indexRef, { row, triplets });
    }
    if (id !== TLE) continue;
    const { triplets, ...t } = await readTle(file, row, read, report);
    let owner = await ownerOf(file, row, read);
    const inIndex = index.parent[row] >= 0 && index.id[index.parent[row]] === BDI;
    if (owner.ownerType !== 'page' && owner.ownerType !== 'pageGroup') {
      const own = inIndex ? referenceOf(triplets) : null;
      // The TLE's own reference, else the one of the preceding IEL (which may have no name and
      // only a byte offset, test report 2 finding 3).
      const ref = own ?? (inIndex ? indexRef : null);
      if (ref) {
        // The object in the index's own document (report findings 2): by the IEL's byte offset,
        // else by a name only that object has; otherwise the owner stays unresolved.
        // The TLE's own reference names the IEL's object when both names are the same text, each
        // read in the encoding in force at it (report 3 finding 4).
        // Text only: equal bytes are not equal names in different encodings (report 4 finding 3).
        const ownText = (await fqnText(file, row, triplets, [0x87, 0x0d]))?.text ?? null;
        const ielText = indexRef?.triplets ? (await fqnText(file, indexRef.row, indexRef.triplets, [0x87, 0x0d]))?.text ?? null : null;
        const sameAsIel = !own || (indexRef?.type === own.type && ownText !== null && ownText === ielText);
        const byteOffset = sameAsIel ? indexRef?.byteOffset ?? null : null;
        // An object outside the document (X'FFFFFFFF') is never a local page of the same name
        // (report 3 finding 3): the owner stays unresolved.
        const outside = sameAsIel && Boolean(indexRef?.outside);
        const doc = indexDocument;
        const refText = own ? ownText : ielText;
        const found = doc >= 0 && !outside ? await findIndexed(file, doc, {
          kind: ref.type === 'page' ? BPG : ref.type === 'pageGroup' ? BNG : 0, name: refText, byteOffset,
        }) : null;
        const target = found && !found.ambiguous ? found.row : null;
        // A page group, else a page or an Include Page of one (report 7 finding 3).
        const type = ref.type ?? (target !== null ? (index.id[target] === BNG ? 'pageGroup' : 'page') : 'document');
        const name = (own ? ownText : ielText) ?? (target !== null ? await beginName(file, target) : null);
        owner = { ownerType: type, ownerRef: target, ownerName: name, pageNumber: type === 'page' && target !== null ? pageNumberOfBegin(file, target) : null };
      } else {
        owner = { ...owner, ownerType: 'document' };
      }
    }
    // The owner's name as the index sees it: its replacing name, from all its segments, in its
    // code page (test report 7 finding 8).
    if (owner.ownerRef !== null && owner.ownerRef !== undefined && owner.ownerRef >= 0 && (owner.ownerType === 'page' || owner.ownerType === 'pageGroup')) {
      if (!ownerNames.has(owner.ownerRef)) ownerNames.set(owner.ownerRef, (await beginDisplayName(file, owner.ownerRef)) ?? await beginName(file, owner.ownerRef));
      owner = { ...owner, ownerName: ownerNames.get(owner.ownerRef) };
    }
    store.add({ row, inIndex, ...owner, sequence: t.sequence, level: t.level, nameCp: t.nameCp, valueCp: t.valueCp, nameBytes: t.nameBytes, valueBytes: t.valueBytes });
  }
  store.trim();
  return store;
}

/**
 * Reads one TLE: name and value bytes with their code pages (X'01' triplets before them, else the
 * code page inherited from enclosing Begin fields) and the attribute qualifier.
 * @param {object} file File record.
 * @param {number} row TLE row.
 * @param {(row: number) => Promise<Uint8Array>} read Field reader.
 * @param {(d: object) => void} report Records a diagnostic (unknown triplets).
 * @returns {Promise<{triplets: object[], nameBytes: Uint8Array, valueBytes: Uint8Array, nameCp: object|null,
 *   valueCp: object|null, sequence: number|null, level: number|null}>} TLE (bytes are views on the read data).
 */
async function readTle(file, row, read, report) {
  return tleOfTriplets(file, row, parseTriplets(await segmentedData(file, row, read)), await inheritedCodePage(file, row, read), report);
}

/**
 * Reads name, value, code pages and qualifier from the parsed triplets of a TLE.
 * @param {object} file File record.
 * @param {number} row TLE row.
 * @param {object[]} triplets Parsed triplets.
 * @param {object|null} inherited Code page of the enclosing objects.
 * @param {(d: object) => void} report Records a diagnostic (unknown triplets).
 * @returns {object} TLE as readTle returns it.
 */
function tleOfTriplets(file, row, triplets, inherited, report) {
  let current = inherited;
  let hasValue = false;
  const t = { triplets, nameBytes: new Uint8Array(0), valueBytes: new Uint8Array(0), nameCp: inherited, valueCp: inherited, sequence: null, level: null };
  for (const tr of triplets) {
    if (tr.id === 0x36) hasValue = true;
    const body = tr.raw.subarray(2);
    if (tr.id === 0x01 && tr.decoded) current = codePageOf(tr.decoded);
    else if (tr.id === 0x02 && body[0] === 0x0b) Object.assign(t, { nameBytes: body.subarray(2), nameCp: current });
    else if (tr.id === 0x36) Object.assign(t, { valueBytes: body.subarray(2), valueCp: current });
    else if (tr.id === 0x80 && body.length >= 8) Object.assign(t, { sequence: u32(body, 0), level: u32(body, 4) });
    else if (!tripletRegistry.lookup(tr.id)) {
      report({
        severity: 'warning', code: 'unknownTriplet', fileId: file.id, offset: file.index.offset[row],
        params: { file: file.path, tripletId: hex2(tr.id), fieldId: 'D3A090' },
      });
    }
  }
  // Without a value, a new one is added at the end of the TLE: the code page in force there
  // (code review F-02).
  if (!hasValue) t.valueCp = current;
  return t;
}

/** Longest value text the structure tree gets (the row shows less; the details show all). */
const PREVIEW_LENGTH = 200;

/**
 * Decodes name and value of one TLE for the structure tree, with the same code pages as the TLE
 * browser.
 * @param {object} file File record.
 * @param {number} row TLE row.
 * @param {Uint8Array} data Field data of the TLE.
 * @param {string|null} override Code page chosen for TLEs, or null.
 * @param {number} [limit] Longest value text (the structure search takes the whole value).
 * @returns {Promise<{name: string, value: string}>} Texts, the value cut to `limit`.
 */
export async function tlePreview(file, row, data, override, limit = PREVIEW_LENGTH) {
  // Enclosing fields are read on their own (and cached per file), not through the caller's
  // sequential reader, which would jump back in the file.
  const t = tleOfTriplets(file, row, parseTriplets(data), await inheritedCodePage(file, row), () => {});
  const name = override ?? t.nameCp?.id ?? DEFAULT_CODE_PAGE;
  const value = override ?? t.valueCp?.id ?? DEFAULT_CODE_PAGE;
  await loadCodePage(name);
  await loadCodePage(value);
  const text = printable(decode(value, t.valueBytes));
  return { name: printable(decode(name, t.nameBytes)), value: text.length > limit ? `${text.slice(0, limit)}…` : text };
}

/**
 * Lists the TLEs that apply to a page (Details panel, FR-097): those directly in the page and
 * in every page group around it, outermost group first. Found by walking the field index from
 * the page up (a page group's own fields, skipping nested objects), so it costs a few reads
 * even when the file has millions of TLEs. TLEs in a document index that name the page group
 * from outside are not included.
 * @param {object} file File record.
 * @param {number} pageRow Begin Page row.
 * @param {string|null} override Code page chosen for TLEs, or null.
 * @returns {Promise<string[]>} "name = value" texts.
 */
export async function tlesOfPage(file, pageRow, override) {
  const { index } = file;
  const owners = [];
  for (let r = pageRow; r >= 0; r = index.parent[r]) if (r === pageRow || index.id[r] === BNG) owners.unshift(r);
  const read = (r) => fieldData(file, r);
  const out = [];
  for (const owner of owners) {
    const end = index.end[owner] >= 0 ? index.end[owner] : index.count;
    for (let r = owner + 1; r < end;) {
      if (index.id[r] === TLE && index.parent[r] === owner && !isContinuation(index, r)) {
        const t = await readTle(file, r, read, () => {});
        const name = override ?? t.nameCp?.id ?? DEFAULT_CODE_PAGE;
        const value = override ?? t.valueCp?.id ?? DEFAULT_CODE_PAGE;
        await loadCodePage(name);
        await loadCodePage(value);
        out.push(`${printable(decode(name, t.nameBytes))} = ${printable(decode(value, t.valueBytes))}`);
      }
      // Skip whole nested objects (pages, other groups): only the owner's own fields count.
      r = index.end[r] > r ? index.end[r] + 1 : r + 1;
    }
  }
  return out;
}

/**
 * Decodes collected TLEs into data-model Tle objects (one object each: use for the public
 * `getTles`, not inside the library's own tables).
 * @param {TleStore} store TLEs.
 * @param {object} index Field index of the file (for offsets).
 * @param {string|null} override Code page chosen by the user for TLEs, or null.
 * @returns {Promise<object[]>} Data-model Tle objects with `codePage` (the code page used).
 */
export async function decodeTles(store, index, override) {
  await loadTleCodePages(store, override);
  const out = [];
  for (let i = 0; i < store.count; i++) {
    const cp = store.codePagesOf(i, override);
    const fileCp = store.codePages[store.valueCp[i]];
    out.push({
      index: store.row[i], offset: index.offset[store.row[i]], fileCodePage: fileCp?.id ?? null, fileCodePageNumber: fileCp?.number ?? null,
      ownerType: TLE_OWNER_TYPES[store.ownerType[i]], ownerRef: store.ownerRef[i] >= 0 ? store.ownerRef[i] : null, ownerName: store.ownerName(i),
      pageNumber: store.pageNumber[i] || null, sequence: Number.isNaN(store.sequence[i]) ? null : store.sequence[i],
      level: Number.isNaN(store.level[i]) ? null : store.level[i],
      name: printable(decode(cp.name, store.nameBytes(i))), value: printable(decode(cp.value, store.valueBytes(i))), codePage: cp.value,
    });
  }
  return out;
}

/**
 * Loads every code page the TLEs of a store are decoded with.
 * @param {TleStore} store TLEs.
 * @param {string|null} override Code page chosen by the user, or null.
 * @returns {Promise<void>} Resolves when loaded.
 */
export async function loadTleCodePages(store, override) {
  const ids = new Set([override ?? DEFAULT_CODE_PAGE]);
  if (!override) for (const cp of store.codePages) if (cp?.id) ids.add(cp.id);
  for (const id of ids) await loadCodePage(id);
}

/**
 * Reads the page or page group reference of a TLE or Index Element in a document index
 * (FQN type X'87' Begin Page Name, X'0D' Begin Page Group Name; names in EBCDIC like Begin names).
 * @param {object[]} triplets Parsed triplets.
 * @returns {{type: 'page'|'pageGroup', name: string, bytes: Uint8Array, byteOffset: null}|null} Reference.
 */
function referenceOf(triplets) {
  for (const t of triplets) {
    const body = t.raw.subarray(2);
    if (t.id !== 0x02 || (body[0] !== 0x87 && body[0] !== 0x0d)) continue;
    return { type: body[0] === 0x87 ? 'page' : 'pageGroup', name: ebcdicName(body, 2, body.length - 2), bytes: body.subarray(2), byteOffset: null };
  }
  return null;
}

/**
 * The object an Index Element refers to: its page or page group name (optional) and its Object
 * Byte Offset X'2D' (4 or 8 bytes).
 * @param {object[]} triplets Parsed triplets of the IEL.
 * @returns {{type: 'page'|'pageGroup'|null, name: string|null, bytes: Uint8Array|null, byteOffset: number|null, outside: boolean}|null}
 *   Reference (type and name null when the IEL names no object; `outside` for X'FFFFFFFF'), or
 *   null when it has none of these.
 */
function ielReference(triplets) {
  const named = referenceOf(triplets);
  const raw = triplets.find((x) => x.id === 0x2d)?.raw;
  const byteOffset = byteOffsetOf(raw);
  const outside = isOutside(raw);
  if (!named && byteOffset === null && !outside) return null;
  return { ...(named ?? { type: null, name: null, bytes: null }), byteOffset, outside };
}

/**
 * Reads a big-endian 32-bit unsigned number.
 * @param {Uint8Array} d Bytes.
 * @param {number} at Position.
 * @returns {number} Value.
 */
const u32 = (d, at) => ((d[at] << 24) >>> 0) + (d[at + 1] << 16) + (d[at + 2] << 8) + d[at + 3];
/**
 * Writes a byte as two hex digits.
 * @param {number} n Byte.
 * @returns {string} E.g. "FE".
 */
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
