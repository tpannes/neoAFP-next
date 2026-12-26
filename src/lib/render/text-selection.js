/**
 * How the glyph runs of a page follow each other in reading order: whether two runs hold parts of
 * one word (search, FR-060). Coordinates are page units (1/1440 inch).
 */

import { SAME_LINE, WORD_GAP, glyphWidth } from '../export/page-text.js';

/**
 * Turns a page point into the frame of a direction: u along the line, v down across it.
 * @param {number} x Page x.
 * @param {number} y Page y.
 * @param {number} rotation Direction in degrees.
 * @returns {[number, number]} u and v.
 */
function toFrame(x, y, rotation) {
  if (!rotation) return [x, y];
  const a = (rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return [x * cos + y * sin, y * cos - x * sin];
}

/**
 * Tells whether a run carries on the one before it on the same line without a space, so that both
 * can hold parts of one word. Runs next to each other in the data only: nothing is sorted.
 * @param {object} run Glyph run.
 * @param {object} next The run after it.
 * @returns {boolean} True when they touch.
 */
export function touches(run, next) {
  const rotation = (((run.rotation ?? 0) % 360) + 360) % 360;
  if (rotation !== (((next.rotation ?? 0) % 360) + 360) % 360) return false;
  const [u, v] = toFrame(run.x, run.y, rotation);
  const [nextU, nextV] = toFrame(next.x, next.y, rotation);
  if (Math.abs(nextV - v) > SAME_LINE) return false;
  const dx = run.dx ?? [];
  const last = dx.at(-1) ?? 0;
  const end = run.extent?.inline > last ? run.extent.inline : last + glyphWidth(run);
  return Math.abs(nextU + (next.dx?.[0] ?? 0) - u - end) <= glyphWidth(next) * WORD_GAP;
}
