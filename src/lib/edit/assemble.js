/**
 * Assembling the edited copy of an AFP file (feature 002-afp-editor, FR-004/FR-005/FR-008,
 * research E2).
 *
 * Each structured field of the original owns the bytes from its X'5A' up to the next field's
 * X'5A': the field itself and the separator after it (line breaks, or padding blanks/zeros,
 * core FR-006). Unchanged fields are copied as they are, joined into as few slices of the
 * original as possible (lazy Blob slices, so a file of hundreds of megabytes is never read into
 * memory). A replaced or inserted field is followed by the line break of the field it replaces
 * or follows (CR LF, LF …), without padding: its length differs from the original record. Bytes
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
  const gapOf = async (r) => {
    const from = index.offset[r] + index.length[r];
    const to = endOf(r);
    return to > from ? lineBreaksOf(await source.read(from, to - from)) : new Uint8Array(0);
  };
  const flush = (to) => {
    if (to > runStart) parts.push(source.slice(runStart, to));
  };
  const step = Math.max(1, Math.floor(index.count / 100));
  for (let r = 0; r < index.count; r++) {
    if (options.signal?.aborted) throw new DOMException('cancelled', 'AbortError');
    const change = state.rows.get(r);
    const added = state.inserts.get(r);
    if (!change && !added) continue;
    if (change) {
      flush(index.offset[r]);
      if (change.op === 'replace') {
        parts.push(change.bytes);
        const gap = await gapOf(r);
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
    if (r % step === 0) options.onProgress?.(r, index.count);
  }
  flush(size);
  options.onProgress?.(index.count, index.count);
  return parts;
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
 * Suggests the name of the copy (FR-004): "_edited" before a ".afp" extension (any case), else
 * appended. Other dots stay (mainframe names such as "JOB.Q01.0001" are no extensions).
 * @param {string} name Name of the original (a folder path is reduced to the file name).
 * @returns {string} E.g. "letter_edited.afp".
 */
export function copyName(name) {
  const base = (name || 'file').split('/').pop();
  const m = /\.afp$/i.exec(base);
  return m ? `${base.slice(0, m.index)}_edited${m[0]}` : `${base}_edited`;
}
