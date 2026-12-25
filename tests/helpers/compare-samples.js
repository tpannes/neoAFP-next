/**
 * Synthetic AFP files for the tests of AFP compare: pages with lines of text in the test font.
 */
import { bytes, field, ID, group, documentOf, environmentGroup } from './afp-builder.js';
import { AMI, AMB, SCFL, TRN, mapCodedFont } from './fixture-text.js';

/**
 * Builds a file with one document.
 * @param {string[][]} pages Lines of text per page.
 * @param {{dx?: number, dy?: number, width?: number, height?: number}} [o] Shift of the text and
 *   page size, in 1/1440 inch.
 * @returns {Uint8Array} AFP file.
 */
export function compareFile(pages, { dx = 0, dy = 0, width = 11906, height = 16838 } = {}) {
  return documentOf('COMPARE', ...pages.map((lines, i) => group(ID.BPG, `P${i + 1}`,
    environmentGroup(width, height, mapCodedFont()),
    field(ID.BPT),
    field(ID.PTX, bytes(...lines.map((text, n) => bytes(SCFL(1), AMI(1000 + dx), AMB(1000 + n * 400 + dy), TRN(text))))),
    field(ID.EPT))));
}
