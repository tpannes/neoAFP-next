/**
 * Writing structured fields for the editor (feature 002-afp-editor, research E3/E4).
 *
 * A structured field is X'5A' (carriage control) followed by the introducer: length (2 bytes,
 * counting from the length itself to the end of the data, so without X'5A'), identifier (3
 * bytes), flag byte and 2 reserved bytes (sequence number), then the data (MO:DCA Reference
 * AFPC-0004-11, "Structured Field Introducer"). The length is at most 32,767, so the data of a
 * field without extension is at most 32,759 bytes.
 *
 * Triplets are a length byte (counting itself), an identifier byte and the content (MO:DCA,
 * "Triplets").
 */

import { MAX_SF_LENGTH } from '../modca/reader.js';

/** Largest structured field length (introducer length field). */
export const MAX_FIELD_LENGTH = MAX_SF_LENGTH;
/** Introducer size without X'5A' (length, identifier, flags, reserved). */
const INTRODUCER = 8;
/** Largest and smallest triplet (MO:DCA "Triplets": 3 to 254 bytes; report 8 finding 11). */
const MAX_TRIPLET = 254;
const MIN_TRIPLET = 3;

/** Error for a field, triplet or value that is too long (code `tooLong`). */
export class TooLongError extends Error {
  /**
   * @param {string} what What is too long (e.g. "TLE value").
   * @param {number} length Its length in bytes.
   * @param {number} max The limit in bytes.
   */
  constructor(what, length, max) {
    super(`${what} is ${length} bytes long, at most ${max} are allowed`);
    this.code = 'tooLong';
    this.what = what;
    this.length = length;
    this.max = max;
  }
}

/**
 * Builds a structured field with X'5A'.
 * @param {number} id 3-byte identifier, e.g. 0xD3A090.
 * @param {Uint8Array} data Field data.
 * @returns {Uint8Array} The field, starting with X'5A'.
 * @throws {TooLongError} If the field would be longer than 32,767 bytes.
 */
export function structuredField(id, data) {
  const length = INTRODUCER + data.length;
  if (length > MAX_FIELD_LENGTH) throw new TooLongError('structured field', length, MAX_FIELD_LENGTH);
  const out = new Uint8Array(1 + length);
  out[0] = 0x5a;
  out[1] = length >> 8;
  out[2] = length & 0xff;
  out[3] = (id >> 16) & 0xff;
  out[4] = (id >> 8) & 0xff;
  out[5] = id & 0xff;
  out.set(data, 9);
  return out;
}

/**
 * Builds a triplet.
 * @param {number} id Triplet identifier.
 * @param {Uint8Array} content Content after the identifier.
 * @returns {Uint8Array} The triplet.
 * @throws {TooLongError} If it would be longer than 254 bytes.
 * @throws {RangeError} If it would be shorter than 3 bytes.
 */
export function triplet(id, content) {
  const length = 2 + content.length;
  if (length > MAX_TRIPLET) throw new TooLongError('triplet', length, MAX_TRIPLET);
  if (length < MIN_TRIPLET) throw new RangeError(`a triplet has at least ${MIN_TRIPLET} bytes`);
  const out = new Uint8Array(length);
  out[0] = length;
  out[1] = id;
  out.set(content, 2);
  return out;
}

/**
 * Joins byte arrays.
 * @param {Uint8Array[]} parts Parts.
 * @returns {Uint8Array} All parts in order.
 */
export function join(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
