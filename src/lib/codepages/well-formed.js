/**
 * Whether bytes are valid text in their code page: every byte sequence is one the code page
 * defines. Another valid form of the same characters is fine (IBM-943 X'EEEF' and X'FA40' are
 * both "ⅰ"; split shift-out runs in CCSID 930), damaged bytes are not (TLE test report on 2.0.5
 * findings 06 and 08, code review on 2.0.5 F-04).
 */
import { decode, loadCodePage } from './index.js';
import { encodeText, MIXED_EBCDIC } from './encode.js';

const SO = 0x0e;
const SI = 0x0f;

/**
 * Checks the structure the code page itself has (no table needed).
 * @param {string} id Code page id.
 * @param {Uint8Array} bytes Text bytes.
 * @returns {boolean} False when the bytes cannot be valid text in the code page.
 */
function structureOk(id, bytes) {
  if (id === 'utf-8') {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return true;
    } catch {
      return false;
    }
  }
  if (id === 'utf-16be' || id === 'utf-16le' || id === 'ucs-2be') {
    if (bytes.length % 2) return false;
    const be = id !== 'utf-16le';
    for (let i = 0; i < bytes.length; i += 2) {
      const u = be ? (bytes[i] << 8) | bytes[i + 1] : bytes[i] | (bytes[i + 1] << 8);
      if (u < 0xd800 || u > 0xdfff) continue;
      // UCS-2 has no surrogates at all; UTF-16 only as a high surrogate followed by a low one.
      if (id === 'ucs-2be' || u > 0xdbff || i + 3 >= bytes.length) return false;
      const v = be ? (bytes[i + 2] << 8) | bytes[i + 3] : bytes[i + 2] | (bytes[i + 3] << 8);
      if (v < 0xdc00 || v > 0xdfff) return false;
      i += 2;
    }
    return true;
  }
  if (MIXED_EBCDIC.has(id)) {
    // Shift-out only in one-byte mode, shift-in only between two-byte characters, two-byte
    // characters complete, and the text ends in one-byte mode (CDRA mixed EBCDIC).
    let double = false;
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (!double) {
        if (b === SI) return false;
        if (b === SO) double = true;
      } else if (b === SI) {
        double = false;
      } else if (b === SO || i + 1 >= bytes.length || bytes[i + 1] === SO || bytes[i + 1] === SI) {
        return false;
      } else {
        i++;
      }
    }
    return !double;
  }
  return true;
}

/**
 * Tells whether bytes are valid text in a code page.
 * @param {string} id Code page id.
 * @param {Uint8Array} bytes Text bytes.
 * @returns {Promise<boolean>} True when every byte sequence is defined.
 */
export async function isWellFormed(id, bytes) {
  if (!structureOk(id, bytes)) return false;
  await loadCodePage(id);
  const text = decode(id, bytes);
  if (!text.includes('�')) return true;
  // Bytes the code page has no character for show as U+FFFD; a U+FFFD the bytes really encode
  // (UTF-8 X'EFBFBD') reads back the same.
  try {
    const again = await encodeText(id, text);
    return again.length === bytes.length && again.every((x, k) => x === bytes[k]);
  } catch {
    return false;
  }
}
