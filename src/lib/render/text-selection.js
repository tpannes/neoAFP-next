/**
 * Text selection on a page (FR-102): puts the characters of a render model into reading order and
 * answers what a selection needs: the caret position at a point, the word or line around it, the
 * text between two positions and the areas to mark. Coordinates are page units (1/1440 inch).
 *
 * A layout covers one page. Its text runs are grouped by their direction (rotation), upright text
 * first; within a direction, runs whose baselines lie close together form a line, lines go down
 * and runs along the line, as in the text export (page-text.js). The same text drawn again at
 * almost the same place (bold or shadow effects made by printing twice) counts once.
 *
 * The characters of a layout are numbered in that order ("cells"). A position is a number from 0
 * to the number of cells: n lies before cell n. A selection is a pair of positions.
 */

import { SAME_LINE, WORD_GAP, glyphWidth } from '../export/page-text.js';
import { itemBox, pageAt } from './hit-test.js';

/** Marked height above and below the baseline, in font sizes (like search hits). */
const ASCENT = 1;
const DESCENT = 0.3;
/** Font size assumed when a run has none. */
const DEFAULT_SIZE = 240;
/** Equal runs closer than this (in font sizes) are one text printed twice. */
const SAME_PLACE = 0.15;
/** Directions in reading order; others follow by angle. */
const DIRECTIONS = [0, 90, 270, 180];

/**
 * @typedef {object} Cell One character (or a run whose text cannot be split into characters).
 * @property {string} text Its text ('' for a glyph without a known character).
 * @property {number} u0 Start along the line.
 * @property {number} u1 End along the line.
 * @property {number} line Line index.
 * @property {boolean} gap True when a space belongs before it (it does not touch the run before).
 */

/**
 * @typedef {object} Line
 * @property {number} rotation Direction in degrees, clockwise.
 * @property {number} v0 Top, across the line.
 * @property {number} v1 Bottom.
 * @property {number} u0 Start along the line.
 * @property {number} u1 End along the line.
 * @property {number} from First cell.
 * @property {number} to Cell after the last.
 */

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
 * Splits a run into its characters with their places along the baseline.
 * @param {object} run Glyph run.
 * @returns {{text: string, from: number, to: number}[]} Characters, relative to the run's origin.
 */
function runCells(run) {
  const dx = run.dx ?? [];
  const n = dx.length;
  const text = run.text ?? (run.chars ?? []).join('');
  const average = glyphWidth(run);
  if (!n) return text ? [{ text, from: 0, to: average * [...text].length }] : [];
  const last = dx[n - 1];
  const end = run.extent?.inline > last ? run.extent.inline : last + average;
  // Glyph runs (PTOCA GLC) can have fewer or more glyphs than characters (ligatures): the text of
  // such a run is taken as a whole unless it can be assigned glyph by glyph.
  let chars = run.chars?.length === n && run.chars.join('') === text ? run.chars : [...text];
  if (chars.length !== n) return [{ text, from: Math.min(...dx), to: end }];
  chars = chars.map((c) => c ?? '');
  return chars.map((c, i) => {
    const next = i + 1 < n ? dx[i + 1] : end;
    // Text running backwards (GOCA character direction): the next position lies before this one.
    return next > dx[i] ? { text: c, from: dx[i], to: next } : { text: c, from: dx[i], to: dx[i] + (next < dx[i] ? Math.min(average, dx[i] - next) : 0) };
  });
}

/**
 * Tells whether a run is the same text as an earlier one of its line at almost the same place.
 * @param {object} run Placed run.
 * @param {object[]} others Runs of the line.
 * @returns {boolean} True when printed twice.
 */
function printedTwice(run, others) {
  const near = run.size * SAME_PLACE;
  return others.some((o) => o.text === run.text && Math.abs(o.u - run.u) <= near && Math.abs(o.v - run.v) <= near);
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

/**
 * Tells which items belong to a page when a sheet side holds several (N-up). The items of each
 * page follow each other (`firstItem`), so this also holds where pages overlap on the sheet. Text
 * of medium overlays belongs to the page it starts on, beside all pages to the first one.
 * @param {{pageAreas?: object[], firstItem?: Record<number, number>}} model Render model.
 * @param {object|null} area The page.
 * @returns {(index: number, item: object) => boolean} Test for an item.
 */
function itemFilter(model, area) {
  const areas = model.pageAreas ?? [];
  if (!area || areas.length < 2) return () => true;
  const start = model.firstItem?.[area.pageNumber] ?? 0;
  const end = Math.min(...areas.map((a) => model.firstItem?.[a.pageNumber] ?? 0).filter((i) => i > start), Infinity);
  return (index, item) => (item.mediumOverlay ? (pageAt(model, item.x, item.y) ?? areas[0]) === area : index >= start && index < end);
}

/**
 * Builds the text layout of one page of a render model.
 * @param {{items: object[], pageAreas?: object[]}} model Render model of a page or sheet side.
 * @param {{area?: object|null, hideTestPrint?: boolean}} [options] The page (an entry of the
 *   model's `pageAreas`; without it, the whole model) and whether test print marks are hidden.
 * @returns {{cells: Cell[], lines: Line[]}} Layout.
 */
export function textLayout(model, { area = null, hideTestPrint = false } = {}) {
  const ownsItem = itemFilter(model, area);
  const byDirection = new Map();
  for (const [index, item] of model.items.entries()) {
    if (item.type !== 'glyphRun' || (item.testPrint && hideTestPrint)) continue;
    const parts = runCells(item);
    const text = parts.map((p) => p.text).join('');
    if (!text) continue;
    if (!ownsItem(index, item)) continue;
    if (item.clip && !itemBox(item)) continue; // cut off completely by the mapping option
    const rotation = (((item.rotation ?? 0) % 360) + 360) % 360;
    const [u, v] = toFrame(item.x, item.y, rotation);
    if (!byDirection.has(rotation)) byDirection.set(rotation, []);
    byDirection.get(rotation).push({ u, v, text, parts, size: item.font?.size ?? DEFAULT_SIZE, glyph: glyphWidth(item) });
  }
  const rank = (r) => (DIRECTIONS.includes(r) ? DIRECTIONS.indexOf(r) : DIRECTIONS.length + r);
  const cells = [];
  const lines = [];
  for (const rotation of [...byDirection.keys()].sort((a, b) => rank(a) - rank(b))) {
    const groups = [];
    for (const run of byDirection.get(rotation).sort((a, b) => a.v - b.v || a.u - b.u)) {
      const group = groups.at(-1);
      if (!group || run.v - group.v > SAME_LINE) groups.push({ v: run.v, runs: [run] });
      else if (!printedTwice(run, group.runs)) group.runs.push(run);
    }
    for (const { runs } of groups) {
      runs.sort((a, b) => a.u - b.u);
      const line = { rotation, v0: Infinity, v1: -Infinity, u0: Infinity, u1: -Infinity, from: cells.length, to: 0 };
      let end = -Infinity;
      for (const run of runs) {
        const start = run.u + Math.min(...run.parts.map((p) => p.from));
        run.parts.forEach((p, i) => {
          cells.push({ text: p.text, u0: run.u + p.from, u1: run.u + p.to, line: lines.length, gap: i === 0 && end > -Infinity && start - end > run.glyph * WORD_GAP });
        });
        end = Math.max(end, run.u + Math.max(...run.parts.map((p) => p.to)));
        line.u0 = Math.min(line.u0, start);
        line.v0 = Math.min(line.v0, run.v - run.size * ASCENT);
        line.v1 = Math.max(line.v1, run.v + run.size * DESCENT);
      }
      line.u1 = end;
      line.to = cells.length;
      lines.push(line);
    }
  }
  return { cells, lines };
}

/**
 * Finds the line a point lies on or next to. Lines under the point come first, then (so that a
 * drag beside short lines follows the pointer's height) the line nearest across the direction.
 * @param {{lines: Line[]}} layout Layout.
 * @param {number} x Page x.
 * @param {number} y Page y.
 * @param {number|null} rotation Only lines of this direction, or null for all.
 * @returns {{line: Line, u: number, inside: boolean}|null} Line, the point's place along it and
 *   whether the point lies on it; null without lines.
 */
function lineAt(layout, x, y, rotation) {
  let best = null;
  for (const line of layout.lines) {
    if (rotation !== null && line.rotation !== rotation) continue;
    const [u, v] = toFrame(x, y, line.rotation);
    const across = Math.max(line.v0 - v, v - line.v1, 0);
    const along = Math.max(line.u0 - u, u - line.u1, 0);
    const middle = Math.abs(v - (line.v0 + line.v1) / 2);
    const inside = !across && !along;
    // Without a fixed direction the frames differ, so the plain distance decides between them.
    const distance = rotation === null ? Math.hypot(across, along) : middle;
    if (!best || (inside && !best.inside) || (inside === best.inside && (distance < best.distance || (distance === best.distance && middle < best.middle)))) {
      best = { line, u, inside, distance, middle };
    }
  }
  return best;
}

/**
 * Finds the text position nearest to a point.
 * @param {{cells: Cell[], lines: Line[]}} layout Layout.
 * @param {number} x Page x.
 * @param {number} y Page y.
 * @param {{rotation?: number|null}} [options] Direction of the text the selection began in; the
 *   position then stays in text of that direction.
 * @returns {{position: number, cell: number, rotation: number, inside: boolean}|null} Position,
 *   the cell under (or nearest to) the point, the line's direction and whether the point lies on
 *   the line; null when the page has no text.
 */
export function positionAt(layout, x, y, { rotation = null } = {}) {
  const hit = lineAt(layout, x, y, rotation);
  if (!hit) return null;
  const { line, u, inside } = hit;
  let cell = line.from;
  let distance = Infinity;
  for (let i = line.from; i < line.to; i++) {
    const c = layout.cells[i];
    const d = Math.max(c.u0 - u, u - c.u1, 0);
    if (d < distance || (d === 0 && distance === 0 && u >= c.u0)) {
      cell = i;
      distance = d;
    }
  }
  const c = layout.cells[cell];
  return { position: u > (c.u0 + c.u1) / 2 ? cell + 1 : cell, cell, rotation: line.rotation, inside };
}

/**
 * Class of a character for word selection.
 * @param {string} text Character.
 * @returns {'space'|'word'|'other'} Class.
 */
function kindOf(text) {
  if (!text.trim()) return 'space';
  return /[\p{L}\p{N}\p{M}_]/u.test(text) ? 'word' : 'other';
}

/**
 * The word around a cell: letters and digits, also across runs that touch. Blanks and
 * punctuation marks in a row are taken together.
 * @param {{cells: Cell[], lines: Line[]}} layout Layout.
 * @param {number} cell Cell index.
 * @returns {[number, number]} Positions of its start and end.
 */
export function wordAt(layout, cell) {
  const { cells } = layout;
  const line = layout.lines[cells[cell].line];
  const kind = kindOf(cells[cell].text);
  // A point or comma between digits belongs to the number (amounts, dates).
  const digit = (i) => i >= line.from && i < line.to && /\p{N}$/u.test(cells[i].text);
  const joins = (i) => /^[.,:]$/.test(cells[i].text) && digit(i - 1) && digit(i + 1) && !cells[i].gap && !cells[i + 1].gap;
  const kindAt = (i) => (joins(i) ? 'word' : kindOf(cells[i].text));
  const own = joins(cell) ? 'word' : kind;
  let from = cell;
  let to = cell + 1;
  while (from > line.from && !cells[from].gap && kindAt(from - 1) === own) from--;
  while (to < line.to && !cells[to].gap && kindAt(to) === own) to++;
  return [from, to];
}

/**
 * The line around a cell.
 * @param {{cells: Cell[], lines: Line[]}} layout Layout.
 * @param {number} cell Cell index.
 * @returns {[number, number]} Positions of its start and end.
 */
export function lineRange(layout, cell) {
  const line = layout.lines[layout.cells[cell].line];
  return [line.from, line.to];
}

/**
 * The text between two positions: lines end with LF, blanks at line ends are left out.
 * @param {{cells: Cell[], lines: Line[]}} layout Layout.
 * @param {number} from Start position.
 * @param {number} to End position.
 * @returns {string} Text.
 */
export function textBetween(layout, from, to) {
  const out = [];
  for (const line of layout.lines) {
    const a = Math.max(from, line.from);
    const b = Math.min(to, line.to);
    if (a >= b) continue;
    let text = '';
    for (let i = a; i < b; i++) {
      if (layout.cells[i].gap && i > a && !text.endsWith(' ')) text += ' ';
      text += layout.cells[i].text;
    }
    // Only where the selection goes on in the next line: a blank selected on its own stays.
    out.push(to > line.to ? text.trimEnd() : text);
  }
  return out.join('\n');
}

/**
 * The areas to mark for a selection, one per line.
 * @param {{cells: Cell[], lines: Line[]}} layout Layout.
 * @param {number} from Start position.
 * @param {number} to End position.
 * @returns {{x: number, y: number, width: number, height: number, rotation: number}[]} Rectangles
 *   in the frame of their direction: to be turned clockwise by `rotation` around the page's
 *   top-left corner.
 */
export function selectionAreas(layout, from, to) {
  const out = [];
  for (const line of layout.lines) {
    const a = Math.max(from, line.from);
    const b = Math.min(to, line.to);
    if (a >= b) continue;
    let u0 = Infinity;
    let u1 = -Infinity;
    for (let i = a; i < b; i++) {
      u0 = Math.min(u0, layout.cells[i].u0);
      u1 = Math.max(u1, layout.cells[i].u1);
    }
    out.push({ x: u0, y: line.v0, width: u1 - u0, height: line.v1 - line.v0, rotation: line.rotation });
  }
  return out;
}
