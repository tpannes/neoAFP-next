/**
 * Correcting text on the page (feature 002-afp-editor, US6 stage A, FR-045–FR-049).
 *
 * A piece of text is what one control of a Presentation Text Data field draws without a change of
 * position, font or color: the characters of one Transparent Data control sequence (TRN, X'DA'/
 * X'DB'), or a run of free-standing code points between control sequence chains (PTOCA
 * "Presentation Text Data", "Control Sequence Chaining"). Repeat String (RPS) is not editable: its
 * text is repeated to a length, which a correction would change.
 *
 * Writing a piece keeps everything else of the field: the TRN gets its new length, a text longer
 * than one TRN holds (253 bytes) is split into chained TRNs in the same chain, free-standing code
 * points are replaced in place. The text is encoded with the font of the piece (its code page);
 * characters it lacks are refused by name. Text stays where the file puts it (stage A): what the
 * file positions after it absolutely stays, what follows relatively moves with it.
 *
 * While the change is pending, the field's new data is served to the renderer through the file's
 * data overlay (access.js fieldData), so the page shows the new text.
 */

import { fieldData } from '../modca/access.js';
import { TooLongError, MAX_FIELD_LENGTH } from './fields.js';
import { NotAllowedError } from './tle-edit.js';

const PTX = 0xd3ee9b;
/** Largest number of text bytes in one TRN (its length byte counts itself and the type: 255 − 2). */
const MAX_TRN = 253;

/**
 * @typedef {object} TextPiece
 * @property {'trn'|'codePoints'|'repeat'|'other'} kind What holds the characters.
 * @property {number} start First text byte in the field data.
 * @property {number} end Byte after the last text byte.
 * @property {number} [head] For a TRN: position of its length byte.
 * @property {number} [type] For a TRN: its function type (X'DA' or X'DB').
 */

/**
 * Splits the data of a Presentation Text Data field into pieces (control sequences and runs of
 * code points).
 * @param {Uint8Array} d Field data.
 * @returns {TextPiece[]} Pieces in order; bytes that are no text are `other`.
 */
export function textPieces(d) {
  const out = [];
  let i = 0;
  let chained = false;
  while (i < d.length) {
    if (!chained) {
      if (d[i] === 0x2b && d[i + 1] === 0xd3) {
        out.push({ kind: 'other', start: i, end: i + 2 });
        i += 2;
        chained = true;
        continue;
      }
      // Free-standing code points up to the next escape sequence.
      const from = i;
      while (i < d.length && !(d[i] === 0x2b && d[i + 1] === 0xd3)) i++;
      out.push({ kind: 'codePoints', start: from, end: i });
      continue;
    }
    const length = d[i];
    const type = d[i + 1];
    if (length < 2 || i + length > d.length) {
      // Damaged: the rest is not read.
      out.push({ kind: 'other', start: i, end: d.length });
      break;
    }
    const base = type & 0xfe;
    chained = (type & 0x01) === 1;
    if (base === 0x6a) {
      // UCT: CTLNGTH bytes of code points follow (parameter bytes 2–3) and end the chain; they
      // are no text neoAFP edits and never hold a control sequence (PTOCA "Unicode Complex Text").
      const payload = length >= 6 ? (d[i + 4] << 8) | d[i + 5] : 0;
      const end = Math.min(d.length, i + length + payload);
      out.push({ kind: 'other', start: i, end });
      chained = false;
      i = end;
      continue;
    }
    if (base === 0xda) out.push({ kind: 'trn', start: i + 2, end: i + length, head: i, type });
    else if (base === 0xee) out.push({ kind: 'repeat', start: i + 2, end: i + length, head: i, type });
    else out.push({ kind: 'other', start: i, end: i + length });
    i += length;
  }
  return out;
}

/**
 * The piece that holds a byte.
 * @param {Uint8Array} d Field data.
 * @param {number} at Byte position.
 * @returns {TextPiece|null} Piece, or null.
 */
export function pieceAt(d, at) {
  return textPieces(d).find((p) => at >= p.start && at < p.end) ?? null;
}

/**
 * The field data with a piece replaced by new text bytes.
 * @param {Uint8Array} d Field data.
 * @param {TextPiece} piece Piece (from textPieces of the same data).
 * @param {Uint8Array} bytes New text bytes.
 * @param {number[]} [lengths] Byte length of each character in `bytes` (font split): a TRN ends
 *   only between characters, as each TRN is decoded on its own (test report on 3.0.0-beta.18
 *   F-02). Without it every byte is a character.
 * @returns {Uint8Array} New data.
 */
export function replacePiece(d, piece, bytes, lengths = null) {
  if (piece.kind === 'codePoints') {
    return concat(d.subarray(0, piece.start), bytes, d.subarray(piece.end));
  }
  if (piece.kind !== 'trn') throw new NotAllowedError('this text cannot be changed', 'repeatString');
  // At most 253 bytes per TRN, whole characters: all but the last chained (X'DB'), the last
  // with the old type, so the chain goes on (or ends) as before.
  const ends = [];
  let size = 0;
  let at = 0;
  for (const n of lengths ?? Array.from(bytes, () => 1)) {
    if (size + n > MAX_TRN && size) {
      ends.push(at);
      size = 0;
    }
    at += n;
    size += n;
  }
  ends.push(bytes.length);
  const parts = [];
  let from = 0;
  for (const [k, end] of ends.entries()) {
    const last = k === ends.length - 1;
    parts.push(Uint8Array.of(end - from + 2, last ? piece.type : (piece.type | 0x01)), bytes.subarray(from, end));
    from = end;
  }
  return concat(d.subarray(0, piece.head), ...parts, d.subarray(piece.end));
}

/**
 * Joins byte arrays.
 * @param {...Uint8Array} parts Parts.
 * @returns {Uint8Array} Joined.
 */
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The new data of fields pending text changes (for the file's data overlay), and the byte ranges
 * of their new texts (to mark them on the page, FR-049).
 * @param {import('./session.js').EditSession} session Session.
 * @returns {Map<number, {data: Uint8Array, ranges: [number, number][]}>} Field row → data and ranges.
 */
export function textOverlay(session) {
  const folded = session.fold();
  if (session.textOverlayOf !== folded) {
    const map = new Map();
    for (const change of session.active) {
      for (const t of change.data?.text ?? []) {
        // A later change of the same field moves the ranges after it and replaces those it covers.
        const delta = (t.end - t.start) - (t.oldEnd - t.start);
        const kept = (map.get(t.field)?.ranges ?? [])
          .filter(([a, b]) => b <= t.start || a >= t.oldEnd)
          .map(([a, b]) => (a >= t.oldEnd ? [a + delta, b + delta] : [a, b]));
        map.set(t.field, { data: t.data, ranges: [...kept, [t.start, t.end]] });
      }
    }
    // A field deleted or deactivated later is not shown at all.
    for (const row of [...map.keys()]) {
      const c = folded.rows.get(row);
      if (c?.op === 'remove' || (c?.op === 'replace' && c.bytes[3] === 0xd3 && c.bytes[4] === 0xee && c.bytes[5] === 0xee)) map.delete(row);
    }
    session.textOverlay = map;
    session.textOverlayOf = folded;
  }
  return session.textOverlay;
}

/**
 * Tells whether a font writes two bytes per character.
 * @param {{split: (b: Uint8Array) => {code: number}[]}} font Font handle.
 * @returns {boolean} True for a double-byte font.
 */
function doubleByte(font) {
  return font.split(Uint8Array.of(0x42, 0x42)).length === 1;
}

/**
 * Encodes text with a font (FR-046): through the font's own byte encoding (TrueType/OpenType
 * fonts in UTF-8 or UTF-16BE, a character the font and its linked fonts have no glyph for is
 * missing), else through its code page, one or two bytes per character.
 * @param {object} font Font handle (render/fonts.js) with `encode`, `split` and `glyph`.
 * @param {string} text Text.
 * @returns {Uint8Array} Bytes.
 * @throws {Error} Code `notEncodable` with the characters the font lacks (`chars`).
 */
export function encodeWithFont(font, text) {
  const two = font.encodeBytes ? false : doubleByte(font);
  const out = [];
  const missing = [];
  for (const ch of text) {
    let bytes = null;
    if (font.encodeBytes) {
      bytes = font.encodeBytes(ch);
    } else {
      const code = font.encode(ch);
      if (code !== null && code !== undefined && code <= (two ? 0xffff : 0xff)) bytes = two ? [code >> 8, code & 0xff] : [code];
    }
    if (!bytes) {
      if (!missing.includes(ch)) missing.push(ch);
      continue;
    }
    out.push(...bytes);
  }
  if (missing.length) {
    throw Object.assign(new Error(`the font lacks ${missing.join(' ')}`), { code: 'notEncodable', char: missing.join(' '), chars: missing, codePage: font.descriptor?.name ?? '' });
  }
  return Uint8Array.from(out);
}

/**
 * Decodes the bytes of a piece with its font.
 * @param {object} font Font handle.
 * @param {Uint8Array} bytes Text bytes.
 * @returns {string} Text.
 */
export function decodeWithFont(font, bytes) {
  return font.split(bytes).map(({ code }) => font.glyph(code).unicode ?? '').join('');
}

/**
 * Finds the piece of text a drawn character belongs to and whether it can be changed (FR-045,
 * FR-049).
 * @param {object} file File record (the document).
 * @param {object} item Glyph run of the render model.
 * @param {number} charIndex Character in the run.
 * @param {(ref: string) => object|undefined} fontOf Font handle by reference.
 * @returns {Promise<{field: number, start: number, end: number, text: string, chars: [number, number]}>}
 *   The PTX field, the piece's byte range in its data, its text and the characters of the run
 *   that show it (first and last index).
 * @throws {NotAllowedError} Reasons `notText`, `resourceText`, `glyphRun`, `segmentedText`,
 *   `initialText`, `missingFont`, `unknownEncoding`,
 *   `repeatString`, `notEditable`.
 */
export async function findPiece(file, item, charIndex, fontOf) {
  const { index } = file;
  if (item?.type !== 'glyphRun') throw new NotAllowedError('no text', 'notText');
  if (item.via?.length || item.fileId !== file.id || item.pmcOverlay || item.mediumOverlay) throw new NotAllowedError('text of a resource', 'resourceText');
  if (item.glc) throw new NotAllowedError('glyph run', 'glyphRun');
  if (item.textSegments) throw new NotAllowedError('segmented PTX', 'segmentedText');
  const field = item.textField;
  if (field === undefined || index.id[field] !== PTX) throw new NotAllowedError('initial text', 'initialText');
  const font = fontOf(item.font?.ref);
  if (!font || font.kind === 'substitute' || !font.encode || !font.split) throw new NotAllowedError('font missing', 'missingFont');
  // The font names a code page neoAFP does not have: what the bytes mean, and how to write new
  // ones, is not known (test report on 3.0.0-beta.19, 06).
  if (font.unknownEncoding) throw new NotAllowedError('unknown code page', 'unknownEncoding');
  const at = item.at?.[charIndex];
  if (at === undefined || at < 0) throw new NotAllowedError('repeated text', 'repeatString');
  const d = await fieldData(file, field);
  const piece = pieceAt(d, at);
  if (!piece || piece.kind === 'other') throw new NotAllowedError('not editable', 'notEditable');
  if (piece.kind === 'repeat') throw new NotAllowedError('repeated text', 'repeatString');
  let first = charIndex;
  let last = charIndex;
  while (first > 0 && item.at[first - 1] >= piece.start && item.at[first - 1] < piece.end) first--;
  while (last + 1 < item.at.length && item.at[last + 1] >= piece.start && item.at[last + 1] < piece.end) last++;
  return { field, start: piece.start, end: piece.end, text: decodeWithFont(font, d.subarray(piece.start, piece.end)), chars: [first, last] };
}

/**
 * Changes a piece of text (FR-046, FR-048) as one change.
 * @param {object} ctx Context ({file, session, isCurrent}).
 * @param {{field: number, start: number, end: number}} target Piece (findPiece).
 * @param {string} text New text.
 * @param {object} font Font handle of the piece.
 * @param {string} label Text for the change list.
 * @returns {Promise<{start: number, end: number}|null>} Byte range the new text takes in the field
 *   data (with the heads of split TRNs), or null when the text is unchanged.
 * @throws {NotAllowedError|TooLongError|Error} `unknownPiece`, `contentGone`, `tooLong`, `notEncodable`.
 */
export async function setText(ctx, target, text, font, label) {
  const { file } = ctx;
  const { index } = file;
  const d = await fieldData(file, target.field);
  const piece = textPieces(d).find((p) => p.start === target.start && p.end === target.end && p.kind !== 'other');
  if (!piece || index.id[target.field] !== PTX) throw new NotAllowedError('the text has changed meanwhile', 'unknownPiece');
  // Deleted or deactivated text (its PTX left out or made a NOP) is not written again (test
  // report on 3.0.0-beta.12 F-03).
  const now = ctx.session.fold().rows.get(target.field);
  if (now?.op === 'remove' || (now?.bytes && now.bytes[4] === 0xee && now.bytes[5] === 0xee)) {
    throw new NotAllowedError('the text is deleted or deactivated', 'contentGone');
  }
  const bytes = encodeWithFont(font, text);
  const old = d.subarray(piece.start, piece.end);
  if (bytes.length === old.length && bytes.every((b, k) => b === old[k])) return null;
  // Code points standing free in the data must not start an escape sequence.
  if (piece.kind === 'codePoints') {
    for (let k = 0; k + 1 < bytes.length; k++) if (bytes[k] === 0x2b && bytes[k + 1] === 0xd3) throw new NotAllowedError('the text would start a control sequence', 'notEditable');
  }
  const lengths = font.split(bytes).map((c) => c.length);
  const data = replacePiece(d, piece, bytes, lengths);
  const room = MAX_FIELD_LENGTH - (index.header[target.field] - 1);
  // Longer than one field: split into Presentation Text Data fields that follow each other
  // (FR-048), at places where no control sequence chain runs; in the new text between its
  // characters as its font has them (F-15).
  const known = piece.kind === 'codePoints' ? { start: piece.start, lengths } : null;
  const chunks = data.length > room ? splitText(data, room, known) : [data];
  const head = await file.byteSource.read(index.offset[target.field], index.header[target.field]);
  const fields = chunks.map((chunk) => {
    const out = new Uint8Array(head.length + chunk.length);
    out.set(head);
    out.set(chunk, head.length);
    out[1] = (out.length - 1) >> 8;
    out[2] = (out.length - 1) & 0xff;
    out[6] &= ~0x28;
    return out;
  });
  if (ctx.isCurrent && !ctx.isCurrent()) throw Object.assign(new Error('the edit session ended'), { code: 'notEditing' });
  const range = { start: piece.start, end: piece.end + data.length - d.length };
  // Fields an earlier change of this text inserted give way to the new ones.
  const ops = [{ op: 'replace', row: target.field, bytes: fields[0] }];
  for (const key of splitKeys(ctx.session, target.field)) ops.push({ op: 'removeInsert', key });
  const keys = [];
  for (const bytes of fields.slice(1)) {
    const key = ctx.session.newKey();
    ops.push({ op: 'insert', after: target.field, key, bytes, part: true, ...(keys.length ? { afterKey: keys.at(-1) } : { first: true }) });
    keys.push(key);
  }
  ctx.session.apply({ kind: 'text.set', label, ops,
    data: { text: [{ field: target.field, data, start: range.start, end: range.end, oldEnd: piece.end, keys }] } });
  return range;
}

/**
 * The keys of the fields the latest pending text change of a field inserted (its split parts).
 * @param {import('./session.js').EditSession} session Session.
 * @param {number} field PTX row.
 * @returns {string[]} Keys.
 */
export function splitKeys(session, field) {
  for (let k = session.active.length - 1; k >= 0; k--) {
    const t = session.active[k].data?.text?.find((x) => x.field === field);
    if (t) return t.keys ?? [];
  }
  return [];
}

/**
 * Splits Presentation Text Data into parts of at most `room` bytes at places where no control
 * sequence chain runs: before an escape sequence (X'2BD3') that starts a chain, or between
 * free-standing code points. Which font such code points are in is not known here, so a place
 * in them must be a character boundary in every encoding: an even distance from the run's start
 * (two-byte fonts), not before a UTF-8 continuation byte, and not before a UTF-16 low surrogate.
 * Where the characters of a run are known (the text just written, in its font), only their
 * boundaries are used there (test report on 3.0.0-beta.18 F-15: EBCDIC small letters are
 * X'81'–X'A9'). In another run without such a place over the whole room, the bytes cannot be UTF-8
 * (its characters begin with other bytes), so there every even distance is a character boundary.
 * @param {Uint8Array} d Data.
 * @param {number} room Largest part.
 * @param {{start: number, lengths: number[]}|null} [known] A run whose characters are known:
 *   its start and the byte length of each character.
 * @returns {Uint8Array[]} Parts.
 * @throws {TooLongError} If a chain is longer than one field holds.
 */
export function splitText(d, room, known = null) {
  const cuts = new Set([d.length]);
  const notUtf8 = [];
  /** Adds the places between the characters of an unknown font from `from` to before `to`. */
  const between = (from, to) => {
    for (let k = from; k < to; k += 2) {
      if (d[k] >= 0xdc && d[k] <= 0xdf) continue;
      if ((d[k] & 0xc0) === 0x80) notUtf8.push(k);
      else cuts.add(k);
    }
  };
  for (const p of textPieces(d)) {
    if (p.kind === 'other' && d[p.start] === 0x2b && d[p.start + 1] === 0xd3) cuts.add(p.start);
    if (p.kind === 'codePoints' && known && p.start <= known.start && known.start < p.end) {
      // Its own bytes between characters; before and after it as for any run.
      cuts.add(p.start);
      let at = known.start;
      for (const n of known.lengths) cuts.add((at += n));
      between(p.start + 2, known.start);
      between(at + 2 - ((at - p.start) % 2), p.end);
      cuts.add(known.start);
    } else if (p.kind === 'codePoints') {
      cuts.add(p.start);
      between(p.start + 2, p.end);
    }
  }
  const places = [...cuts].sort((a, b) => a - b);
  const parts = [];
  for (let start = 0; start < d.length;) {
    const fits = (c) => c > start && c - start <= room;
    const end = places.findLast(fits) ?? notUtf8.findLast(fits);
    if (end === undefined) throw new TooLongError('Presentation Text Data', d.length, room);
    parts.push(d.subarray(start, end));
    start = end;
  }
  return parts;
}
