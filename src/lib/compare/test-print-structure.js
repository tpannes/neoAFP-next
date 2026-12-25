/**
 * Leaves the test print (the word "TEST" drawn from strokes, render/test-print.js) out of the
 * structure comparison (AFP compare, FR-047).
 *
 * Print programs write its rules between the control sequences of the ordinary text, each with
 * moves to its place and often with moves back. So on a page pair with a test print the rules are
 * taken out and what is left is compared by its effect: of the moves, orientations, colors and
 * fonts before something is drawn only the last ones count, and only if they change anything.
 */

import { hexPairs } from './field-compare.js';

const STO = 0xf6;
const AMI = 0xc6;
const AMB = 0xd2;
const NOP = 0xf8;
/** Control sequences that set one value (PTOCA Reference, "Control Sequences") → what they set. */
const SETTERS = new Map([[STO, 'orientation'], [AMI, 'inline'], [AMB, 'baseline'], [0x74, 'color'], [0x80, 'color'], [0xf0, 'font']]);
/** Draw I-axis Rule, Draw B-axis Rule: the position stays. */
const RULES = new Set([0xe4, 0xe6]);
/** Relative Move Baseline, Begin Line. */
const BASELINE_MOVES = new Set([0xd4, 0xd8]);
/** Text orientation at the start of a text object (PTOCA "STO": 0 and 90 degrees). */
const UPRIGHT = `${STO} 00 00 2D 00`;

/**
 * What draws the test print of a page.
 * @typedef {object} TestPrintMarks
 * @property {Map<number, Set<number>>} rules Row of a text object → positions of the parameters of
 *   its rules in the joined data of its PTX fields.
 * @property {Set<number>} rows Rows of objects and Include fields that draw nothing else.
 */

/**
 * Finds what draws the test print of a page.
 * @param {object} file File record.
 * @param {object[]} items Render model items of the page.
 * @returns {TestPrintMarks|null} Marks, or null for a page without a test print.
 */
export function testPrintMarks(file, items) {
  if (!items.some((i) => i.testPrint)) return null;
  const { index } = file;
  const rules = new Map();
  const rows = new Set();
  const others = new Set();
  for (const item of items) {
    const own = item.via?.find((v) => v.fileId === file.id);
    const row = own?.row ?? item.sourceField;
    if (!item.testPrint) {
      others.add(row);
      continue;
    }
    if (own || item.controlAt === undefined) {
      rows.add(row);
      continue;
    }
    // Positions count from the start of the field; the fields of an object are one stream.
    let at = item.controlAt;
    for (let r = item.textField - 1; r > row; r--) if (index.id[r] === index.id[item.textField]) at += index.dataLength[r];
    if (!rules.has(row)) rules.set(row, new Set());
    rules.get(row).add(at);
  }
  for (const row of others) rows.delete(row);
  return { rules, rows };
}

/**
 * The control sequences of a text object without its test print, by effect.
 * @param {import('./text-controls.js').Control[]} controls Control sequences.
 * @param {Set<number>} [marked] Positions of the parameters of the test print's rules.
 * @returns {import('./text-controls.js').Control[]} Control sequences left; none if they draw
 *   nothing.
 */
export function withoutTestPrint(controls, marked = new Set()) {
  const out = [];
  const known = { orientation: UPRIGHT };
  let pending = [];
  let notes = [];
  const flush = () => {
    out.push(...notes);
    notes = [];
    const last = new Map();
    const turned = pending.findLastIndex((p) => p.slot === 'orientation');
    const moves = pending.slice(turned + 1).map((p) => p.slot);
    // A new orientation takes the position along: without both absolute moves after it, the way
    // there counts.
    if (pending.some((p) => p.slot === 'orientation' && p.value !== known.orientation) && !(moves.includes('inline') && moves.includes('baseline'))) {
      out.push(...pending.map((p) => p.control));
      for (const p of pending) known[p.slot] = p.value;
      known.inline = known.baseline = null;
    } else {
      for (const p of pending) last.set(p.slot, p);
      for (const slot of new Set(SETTERS.values())) {
        const p = last.get(slot);
        if (!p || p.value === known[slot]) continue;
        out.push(p.control);
        known[slot] = p.value;
      }
    }
    pending = [];
  };
  let draws = false;
  for (const control of controls) {
    const { type, data } = control;
    if (RULES.has(type) && marked.has(control.dataAt)) {
      // The NOP before a rule belongs to it: some programs write one before every element.
      notes = [];
      continue;
    }
    if (type === NOP) {
      if (data.length) notes.push(control);
      continue;
    }
    if (SETTERS.has(type)) {
      pending.push({ slot: SETTERS.get(type), value: `${type} ${hexPairs(data)}`, control });
      continue;
    }
    flush();
    out.push(control);
    draws = true;
    if (!RULES.has(type)) known.inline = null;
    if (BASELINE_MOVES.has(type)) known.baseline = null;
  }
  // Moves after the last element have no effect.
  out.push(...notes);
  return draws ? out : [];
}
