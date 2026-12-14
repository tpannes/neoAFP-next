/**
 * Assembling the edited copy of an AFP file (feature 002-afp-editor, FR-004/FR-005/FR-008,
 * research E2).
 *
 * Each structured field of the original owns the bytes from its X'5A' up to the next field's
 * X'5A': the field itself and the separator after it (line breaks, or padding blanks/zeros,
 * core FR-006). Unchanged fields are copied as they are, joined into as few slices of the
 * original as possible (lazy Blob slices, so a file of hundreds of megabytes is never read into
 * memory). A replaced or inserted field is followed by the line break of the field it replaces
 * or follows (CR LF, LF …), without padding: its length differs from the original record. A
 * replacement marked `keepGap` (a rewritten index element of the same length) keeps the whole
 * separator, padding included, so nothing after it moves. Bytes
 * before the first field and after the last one are kept.
 */

/**
 * The line-break bytes of a separator (padding left out).
 * @param {Uint8Array} gap Bytes between a field and the next one.
 * @returns {Uint8Array} Only the CR and LF bytes, in order.
 */
function lineBreaksOf(gap) {
  return gap.filter((b) => b === 0x0d || b === 0x0a);
}

/**
 * Builds the parts of the copy.
 * @param {object} file File record (`index`, `byteSource` with `read` and `slice`, `size`).
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes
 *   (EditSession.fold).
 * @param {{onProgress?: (done: number, total: number) => void, signal?: AbortSignal}} [options]
 *   Progress (in fields) and cancellation.
 * @returns {Promise<(Blob|Uint8Array)[]>} Parts for a Blob, in file order.
 */
export async function copyParts(file, state, options = {}) {
  const { index, byteSource: source } = file;
  const size = source.size;
  const parts = [];
  let runStart = 0; // start of the current run of unchanged bytes (from the file start)
  const endOf = (r) => (r + 1 < index.count ? index.offset[r + 1] : size);
  const gapOf = async (r, whole = false) => {
    const from = index.offset[r] + index.length[r];
    const to = endOf(r);
    if (to <= from) return new Uint8Array(0);
    const gap = await source.read(from, to - from);
    return whole ? gap : lineBreaksOf(gap);
  };
  const flush = (to) => {
    if (to > runStart) parts.push(source.slice(runStart, to));
  };
  const step = Math.max(1, Math.floor(index.count / 100));
  for (let r = 0; r < index.count; r++) {
    if (options.signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    if (r % step === 0) options.onProgress?.(r, index.count);
    const change = state.rows.get(r);
    const added = state.inserts.get(r);
    if (!change && !added) continue;
    if (change) {
      flush(index.offset[r]);
      if (change.op === 'replace') {
        parts.push(change.bytes);
        // After the last field the rest of the file stays as it is (a truncated field there would
        // otherwise be lost; test report finding 17).
        const gap = await gapOf(r, change.keepGap || r === index.count - 1);
        if (gap.length) parts.push(gap);
      }
      runStart = endOf(r);
    }
    if (added) {
      flush(endOf(r));
      runStart = endOf(r);
      const gap = await gapOf(r);
      for (const a of added) {
        parts.push(a.bytes);
        if (gap.length) parts.push(gap);
      }
    }
  }
  flush(size);
  options.onProgress?.(index.count, index.count);
  return parts;
}

/**
 * Where the fields of the original end up in the copy, without building it (document index
 * rewrite, FR-006a). The copy is laid out as copyParts writes it: a changed row q changes the
 * bytes after it by (its new bytes − its old field and separator) plus the fields inserted
 * after it, and the field count by (−1 if removed) plus its inserts.
 * @param {object} file File record (`index`, `byteSource`).
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @returns {Promise<{start: (row: number) => number, ordinal: (row: number) => number,
 *   length: (row: number) => number, removed: (row: number) => boolean, moves: boolean}>} For
 *   an original row: byte offset of its X'5A' in the copy, its position among the copy's fields
 *   (0-based), its length in the copy (X'5A' included), and whether the copy leaves it out;
 *   `moves`: whether any field after a change starts at another byte or field position.
 */
export async function copyLayout(file, state) {
  const { index, byteSource: source } = file;
  const size = source.size;
  const endOf = (r) => (r + 1 < index.count ? index.offset[r + 1] : size);
  const gapOf = async (r) => {
    const from = index.offset[r] + index.length[r];
    const to = endOf(r);
    return to > from ? lineBreaksOf(await source.read(from, to - from)).length : 0;
  };
  const rows = [...new Set([...state.rows.keys(), ...state.inserts.keys()])].sort((a, b) => a - b);
  // Running sums after each changed row: bytes and fields the copy gains up to and including it.
  const bytesAfter = new Float64Array(rows.length);
  const fieldsAfter = new Float64Array(rows.length);
  let bytes = 0;
  let fields = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const change = state.rows.get(r);
    const added = state.inserts.get(r) ?? [];
    const gap = change?.op === 'replace' || added.length ? await gapOf(r) : 0;
    if (change) {
      bytes -= endOf(r) - index.offset[r];
      // As copyParts: a replacement keeps its whole separator when marked, or after the last field.
      if (change.op === 'replace') bytes += change.bytes.length + (change.keepGap || r === index.count - 1 ? endOf(r) - index.offset[r] - index.length[r] : gap);
      else fields -= 1;
    }
    for (const a of added) bytes += a.bytes.length + gap;
    fields += added.length;
    bytesAfter[i] = bytes;
    fieldsAfter[i] = fields;
  }
  /** Index of the last changed row before `row`, or −1. */
  const before = (row) => {
    let lo = 0;
    let hi = rows.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid] < row) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  };
  return {
    start: (row) => {
      const i = before(row);
      return index.offset[row] + (i < 0 ? 0 : bytesAfter[i]);
    },
    ordinal: (row) => {
      const i = before(row);
      return row + (i < 0 ? 0 : fieldsAfter[i]);
    },
    length: (row) => {
      const change = state.rows.get(row);
      return change?.op === 'replace' ? change.bytes.length : index.length[row];
    },
    removed: (row) => state.rows.get(row)?.op === 'remove',
    moves: Array.from(bytesAfter).some((x) => x !== 0) || Array.from(fieldsAfter).some((x) => x !== 0),
  };
}

/**
 * Builds the edited copy as a Blob.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @param {{onProgress?: (done: number, total: number) => void, signal?: AbortSignal}} [options]
 *   Progress and cancellation.
 * @returns {Promise<Blob>} The copy (type application/octet-stream).
 */
export async function buildCopy(file, state, options = {}) {
  return new Blob(await copyParts(file, state, options), { type: 'application/octet-stream' });
}

/**
 * Suggests the name of the copy (FR-004, FR-004b): "_edited" before a ".afp" extension (any
 * case), else appended. Other dots stay (mainframe names such as "JOB.Q01.0001" are no
 * extensions). An edited copy gets a running number instead of a second "_edited"; names in use
 * are skipped.
 * @param {string} name Name of the original (a folder path is reduced to the file name).
 * @param {Iterable<string>} [taken] File names in use (the open files); case is ignored.
 * @returns {string} E.g. "letter_edited.afp", for that one "letter_edited(1).afp".
 */
export function copyName(name, taken = []) {
  const base = (name || 'file').split('/').pop();
  const extension = /\.afp$/i.exec(base)?.[0] ?? '';
  const stem = base.slice(0, base.length - extension.length);
  const edited = /^(.*_edited)(?:\((\d{1,9})\))?$/is.exec(stem);
  const start = edited ? edited[1] : `${stem}_edited`;
  let n = edited ? Number(edited[2] ?? 0) + 1 : 0;
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  const make = () => `${start}${n ? `(${n})` : ''}${extension}`;
  while (used.has(make().toLowerCase())) n++;
  return make();
}
