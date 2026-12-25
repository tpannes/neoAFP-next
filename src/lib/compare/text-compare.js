/**
 * Word comparison of two pages (AFP compare, FR-024).
 *
 * The words of both pages, in reading order, are compared; every stretch of words only on the
 * left, only on the right or both is a change ("100.00" replaced by "180.00"). Text that only
 * moved is no change here: the image comparison finds it. Positions in 1/1440 inch.
 */

import { textLayout } from '../render/text-selection.js';
import { diffSequences } from './sequence-diff.js';

/** @typedef {{text: string, box: [number, number, number, number]}} Word Text and [x0, y0, x1, y1]. */

/**
 * The words of a page with the boxes they cover.
 * @param {object} model Render model of the page.
 * @param {{hideTestPrint?: boolean}} [options] Whether test print marks are left out.
 * @returns {Word[]} Words in reading order.
 */
export function pageWords(model, options = {}) {
  const { cells, lines } = textLayout(model, options);
  const words = [];
  for (const line of lines) {
    let word = null;
    for (let i = line.from; i < line.to; i++) {
      const cell = cells[i];
      if (cell.gap) word = null;
      // A cell can hold several characters (a ligature, a run without single positions).
      const chars = [...cell.text];
      const step = (cell.u1 - cell.u0) / Math.max(1, chars.length);
      chars.forEach((ch, k) => {
        if (/\s/u.test(ch)) {
          word = null;
          return;
        }
        if (!word) words.push(word = { text: '', u0: Infinity, u1: -Infinity, line });
        word.text += ch;
        word.u0 = Math.min(word.u0, cell.u0 + k * step);
        word.u1 = Math.max(word.u1, cell.u0 + (k + 1) * step);
      });
    }
  }
  return words.map((w) => ({ text: w.text, box: pageBox(w) }));
}

/**
 * The page rectangle around a word of turned or upright text.
 * @param {{u0: number, u1: number, line: {rotation: number, v0: number, v1: number}}} w Word in
 *   the frame of its line (u along the line, v down across it).
 * @returns {[number, number, number, number]} x0, y0, x1, y1.
 */
function pageBox({ u0, u1, line }) {
  const a = (line.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const xs = [];
  const ys = [];
  for (const u of [u0, u1]) {
    for (const v of [line.v0, line.v1]) {
      xs.push(u * cos - v * sin);
      ys.push(u * sin + v * cos);
    }
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * Compares the words of two pages.
 * @param {Word[]} a Words on the left.
 * @param {Word[]} b Words on the right.
 * @param {{frame: {width: number, height: number}, tolerance?: number}} o Frame of the page pair
 *   and the shift (both 1/1440 inch) within which a word that only changed its place in the
 *   reading order is no change.
 * @returns {{removed: string, added: string, left: object[], right: object[]}[]} Changes: the
 *   words as text and their boxes per line ({x, y, w, h}, fractions of the frame).
 */
export function compareWords(a, b, { frame, tolerance = 0 }) {
  const changes = diffSequences(a.length, b.length, (i, j) => a[i].text === b[j].text)
    .map((c) => ({ removed: a.slice(c.a0, c.a1), added: b.slice(c.b0, c.b1) }));
  dropMoved(changes, tolerance);
  return changes.filter((c) => c.removed.length || c.added.length).map((c) => ({
    removed: c.removed.map((w) => w.text).join(' '),
    added: c.added.map((w) => w.text).join(' '),
    left: lineBoxes(c.removed, frame),
    right: lineBoxes(c.added, frame),
  }));
}

/**
 * Takes out words that both pages have at the same place (within the tolerance) but at another
 * position in the reading order: a small shift can put words of neighboring lines in another order.
 * @param {{removed: Word[], added: Word[]}[]} changes Changes (their lists are replaced).
 * @param {number} tolerance Largest shift.
 * @returns {void}
 */
function dropMoved(changes, tolerance) {
  const added = new Map();
  for (const c of changes) {
    for (const w of c.added) {
      if (!added.has(w.text)) added.set(w.text, []);
      added.get(w.text).push(w);
    }
  }
  const gone = new Set();
  const near = (p, q) => Math.abs(p.box[0] - q.box[0]) <= tolerance + 1 && Math.abs(p.box[1] - q.box[1]) <= tolerance + 1;
  for (const c of changes) {
    for (const w of c.removed) {
      const twin = added.get(w.text)?.find((x) => !gone.has(x) && near(w, x));
      if (twin) gone.add(w).add(twin);
    }
  }
  if (!gone.size) return;
  for (const c of changes) {
    c.removed = c.removed.filter((w) => !gone.has(w));
    c.added = c.added.filter((w) => !gone.has(w));
  }
}

/**
 * Boxes around words, one per line, so that a change over several lines does not cover what lies
 * between them.
 * @param {Word[]} words Words in reading order.
 * @param {{width: number, height: number}} frame Frame.
 * @returns {{x: number, y: number, w: number, h: number}[]} Boxes (fractions of the frame).
 */
function lineBoxes(words, frame) {
  const out = [];
  let last = null;
  for (const { box } of words) {
    if (last && Math.abs(last[1] - box[1]) < (box[3] - box[1]) / 2) {
      last[0] = Math.min(last[0], box[0]);
      last[1] = Math.min(last[1], box[1]);
      last[2] = Math.max(last[2], box[2]);
      last[3] = Math.max(last[3], box[3]);
    } else out.push(last = [...box]);
  }
  return out.map(([x0, y0, x1, y1]) => ({ x: x0 / frame.width, y: y0 / frame.height, w: (x1 - x0) / frame.width, h: (y1 - y0) / frame.height }));
}
