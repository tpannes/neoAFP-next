/**
 * Splits presentation text data into its control sequences (AFP compare, FR-043).
 *
 * PTOCA Reference (AFPC-0009-04), "Control Sequences": a control sequence starts with the escape
 * X'2BD3' unless the one before it chains to it, then length, function type and parameters. An odd
 * function type says that the next control sequence follows without the escape. Bytes outside
 * control sequences are characters. After Unicode Complex Text (UCT) come as many bytes of text as
 * its CTLNGTH says. The data of all PTX fields of a text object are one stream, which the fields
 * may cut anywhere.
 */

import { CONTROL_SEQUENCE_TABLE } from '../ptoca/ptoca.js';

/** Function type of Transparent Data (unchained). */
export const TRN = 0xda;
/** Function type of Unicode Complex Text (unchained). */
export const UCT = 0x6a;
/** Glyph Layout Control and what belongs to it (PTOCA "GLC", "GIR", "GAR", "GOR", "UCT"). */
const GLYPH_CONTROLS = [
  [0x6c, 'GLC', 'Glyph Layout Control'], [0x8a, 'GIR', 'Glyph ID Run'], [0x8c, 'GAR', 'Glyph Advance Run'],
  [0x8e, 'GOR', 'Glyph Offset Run'], [UCT, 'UCT', 'Unicode Complex Text'],
];
/** Function type (unchained) → short and full name. */
const NAMES = new Map([...CONTROL_SEQUENCE_TABLE.map((e) => [e.code, [e.shortName, e.fullName]]), ...GLYPH_CONTROLS.map(([code, ...names]) => [code, names])]);

/**
 * @typedef {object} Control
 * @property {number|null} type Function type in unchained form, null for characters outside
 *   control sequences and for damaged data.
 * @property {string|null} name Short name, null if unknown.
 * @property {string|null} fullName Full name.
 * @property {Uint8Array} data Parameters (UCT: with the text after them), or the characters.
 * @property {number} textAt Where the text after the parameters begins in the data (UCT), else its length.
 * @property {boolean} chained Whether the next control sequence follows without the escape.
 * @property {number} at Position in the data.
 * @property {number} dataAt Position of the parameters or characters in the data.
 */

/**
 * Splits text data into control sequences.
 * @param {Uint8Array} d Joined data of the PTX fields of a text object.
 * @returns {Control[]} Control sequences and characters in order.
 */
export function splitControls(d) {
  const out = [];
  const plain = (from, to) => {
    if (to > from) out.push({ type: null, name: null, fullName: null, data: d.subarray(from, to), textAt: to - from, chained: false, at: from, dataAt: from });
  };
  let chained = false;
  let textFrom = 0;
  for (let pos = 0; pos < d.length;) {
    let start = pos;
    if (!chained) {
      if (d[pos] !== 0x2b || d[pos + 1] !== 0xd3) {
        pos++;
        continue;
      }
      plain(textFrom, pos);
      start = pos + 2;
    }
    const length = d[start];
    // Too short or running over the end: the rest cannot be read as control sequences.
    if (!(length >= 2) || start + length > d.length) {
      plain(pos, d.length);
      return out;
    }
    const type = d[start + 1] & 0xfe;
    let end = start + length;
    chained = (d[start + 1] & 1) === 1;
    if (type === UCT) {
      if (length >= 6) end = Math.min(d.length, end + ((d[start + 4] << 8) | d[start + 5]));
      chained = false;
    }
    const [name, fullName] = NAMES.get(type) ?? [null, null];
    out.push({ type, name, fullName, data: d.subarray(start + 2, end), textAt: length - 2, chained, at: pos, dataAt: start + 2 });
    pos = end;
    textFrom = end;
  }
  if (!chained) plain(textFrom, d.length);
  return out;
}
