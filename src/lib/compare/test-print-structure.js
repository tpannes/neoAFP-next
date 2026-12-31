/**
 * Leaves the test print (the word "TEST" drawn from strokes, render/test-print.js) out of the
 * structure comparison (AFP compare, FR-047).
 *
 * Print programs write its rules between the control sequences of the ordinary text, each with
 * moves to its place and often with moves back. So on a page pair with a test print the rules are
 * taken out and what is left is compared by its effect: of the moves, orientations, colors, fonts
 * and distances before something is drawn only what still counts is kept, and only if it changes
 * anything. The same goes for the orders of a graphics object that draws the test print and more.
 */

import { hexPairs } from './field-compare.js';
import { extendedColor, NAMED_COLORS } from '../ptoca/ptoca.js';
import { splitOrders } from '../goca/goca.js';
import { ebcdicName, s } from '../modca/bytes.js';

const STO = 0xf6;
const NOP = 0xf8;
/** Control sequences that set one value (PTOCA Reference, "Control Sequences") → what they set. */
const SETTERS = new Map([[0xc0, 'margin'], [0xc2, 'adjustment'], [0xc4, 'space'], [0xd0, 'increment'],
  [0x74, 'color'], [0x80, 'color'], [0xf0, 'font']]);
/** Moves → axis and whether they are absolute: AMI, RMI, AMB, RMB. */
const MOVES = new Map([[0xc6, ['inline', true]], [0xc8, ['inline', false]], [0xd2, ['baseline', true]], [0xd4, ['baseline', false]]]);
/** Draw I-axis Rule, Draw B-axis Rule: the position stays. */
const RULES = new Set([0xe4, 0xe6]);
/** Begin Suppression, End Suppression. */
const BSU = 0xf2;
const ESU = 0xf4;
/** Overstrike and Underscore: between their begin and end moves can draw. */
const LINED = new Set([0x72, 0x76]);
/** Temporary Baseline Move: draws nothing, the position stays. */
const TBM = 0x78;
/** Begin Line: goes to the margin, one line down. */
const BLN = 0xd8;
/** Text orientation at the start of a text object (PTOCA "STO": 0 and 90 degrees). */
const UPRIGHT = `${STO} 00 00 2D 00`;
/** Stands for the value at the start of an object. */
const START = 'start';

/**
 * What draws the test print of a page or resource.
 * @typedef {object} TestPrintMarks
 * @property {Map<number, Set<number>>} rules Row of a text object → positions of the parameters of
 *   its rules in the joined data of its PTX fields.
 * @property {Map<number, [number, number][]>} graphics Row of a graphics object that draws other
 *   things too → positions of the first and last order of its lines and areas in the joined data.
 * @property {Set<number>} rows Rows of objects and Include fields that draw nothing else.
 * @property {Set<string>} names Names of the overlays and page segments such Include fields include.
 * @property {boolean} only Whether nothing else is drawn at all.
 * @property {number} [within] Of a page segment: row of the page or overlay whose environment it is
 *   drawn in.
 */

/**
 * Finds what draws the test print.
 * @param {object} file File record.
 * @param {object[]} items Render model items of the page or resource.
 * @returns {TestPrintMarks|null} Marks, or null without a test print from this file's fields.
 */
export function testPrintMarks(file, items) {
  if (!items.some((i) => i.testPrint)) return null;
  const { index } = file;
  const rules = new Map();
  const graphics = new Map();
  const names = new Map();
  const rows = new Set();
  const others = new Set();
  for (const item of items) {
    // Overlays of the form definition belong to no field of the page.
    if (item.pmcOverlay) continue;
    const own = item.via?.find((v) => v.fileId === file.id);
    const row = own?.row ?? item.sourceField;
    if (own?.name) names.set(row, own.name);
    if (!item.testPrint) {
      others.add(row);
      continue;
    }
    if (own || item.controlAt === undefined) {
      rows.add(row);
      if (!own && item.orders) graphics.set(row, [...(graphics.get(row) ?? []), item.orders]);
      continue;
    }
    // Positions count from the start of the field; the fields of an object are one stream.
    let at = item.controlAt;
    for (let r = item.textField - 1; r > row; r--) if (index.id[r] === index.id[item.textField]) at += index.dataLength[r];
    if (!rules.has(row)) rules.set(row, new Set());
    rules.get(row).add(at);
  }
  for (const row of others) rows.delete(row);
  for (const row of graphics.keys()) if (!others.has(row)) graphics.delete(row);
  if (!rules.size && !rows.size && !graphics.size) return null;
  const kept = new Set([...names].filter(([row]) => !rows.has(row)).map(([, name]) => name));
  return { rules, graphics, rows, names: new Set([...names.values()].filter((n) => !kept.has(n))), only: items.every((i) => i.testPrint) };
}

/**
 * A move, turn or setting that takes effect only when something is drawn after it.
 * @typedef {{slot: string, absolute?: boolean, value: string, control: import('./text-controls.js').Control}} Pending
 */

/**
 * What still counts of the moves, turns and settings before something is drawn.
 * @param {Pending[]} pending Moves, turns and settings in order.
 * @param {Record<string, string|null|undefined>} known Values before them; null or missing: not known.
 * @returns {{controls: import('./text-controls.js').Control[], known: Record<string, string|null|undefined>}}
 *   Control sequences that count, and the values after them.
 */
function effective(pending, known) {
  const settings = new Map();
  /** @type {Pending[]} Turns, and the moves that still count. */
  let steps = [];
  for (const p of pending) {
    const turn = steps.findLastIndex((s) => s.slot === 'orientation');
    if (p.slot === 'orientation') {
      // Turned again without a move: only the last orientation counts.
      if (turn >= 0 && turn === steps.length - 1) steps.pop();
      if (p.value !== (steps.findLast((s) => s.slot === 'orientation')?.value ?? known.orientation)) steps.push(p);
    } else if (p.absolute !== undefined) {
      // An absolute move replaces the moves along its axis since the last turn. With both axes set
      // the way there counts no more; else a new orientation takes the position along (PTOCA "STO").
      if (p.absolute) steps = steps.filter((s, i) => i <= turn || s.slot !== p.slot);
      steps.push(p);
      const last = steps.findLastIndex((s) => s.slot === 'orientation');
      const since = steps.slice(last + 1);
      if (last >= 0 && ['inline', 'baseline'].every((slot) => since.find((s) => s.slot === slot)?.absolute)) {
        steps = [...(steps[last].value === known.orientation ? [] : [steps[last]]), ...since];
      }
    } else settings.set(p.slot, p);
  }
  const now = { ...known };
  const last = steps.findLastIndex((s) => s.slot === 'orientation');
  if (last >= 0) Object.assign(now, { orientation: steps[last].value, inline: null, baseline: null });
  let since = steps.slice(last + 1);
  for (const slot of ['inline', 'baseline']) {
    const own = since.filter((s) => s.slot === slot);
    if (own.length === 1 && own[0].absolute) {
      if (last < 0 && own[0].value === known[slot]) since = since.filter((s) => s !== own[0]);
      now[slot] = own[0].value;
    } else if (own.length) now[slot] = null;
  }
  // The order of absolute moves along both axes does not matter.
  if (since.every((s) => s.absolute)) since.sort((a, b) => (a.slot === b.slot ? 0 : a.slot === 'inline' ? -1 : 1));
  const set = [];
  for (const slot of new Set(SETTERS.values())) {
    const p = settings.get(slot);
    if (!p || p.value === known[slot] || (known[slot] === START && startsWith(p.control))) continue;
    set.push(p);
    now[slot] = p.value;
  }
  return { controls: [...steps.slice(0, last + 1), ...since, ...set].map((p) => p.control), known: now };
}

/**
 * Whether a setting sets what holds at the start of a text object: black, no margin, no
 * intercharacter adjustment.
 * @param {import('./text-controls.js').Control} control Control sequence.
 * @returns {boolean} True for the value at the start.
 */
function startsWith({ type, data }) {
  if (type === 0x74) return NAMED_COLORS[(data[0] << 8) | data[1]] === '#000000';
  if (type === 0x80) return extendedColor(data) === '#000000';
  return (type === 0xc0 || type === 0xc2) && !data[0] && !data[1];
}

/**
 * The values at the start of a text object: upright, black, no margin, no intercharacter
 * adjustment (PTOCA "Control Sequence", default page-level conditions), and what the initial text
 * conditions of its descriptor set.
 * @param {import('./text-controls.js').Control[]} [initial] Initial text conditions.
 * @returns {Record<string, string|null>} Values; missing: not known.
 */
export function startValues(initial = []) {
  const known = { orientation: UPRIGHT, color: START, margin: START, adjustment: START };
  for (const control of initial) {
    const { type, data } = control;
    const value = `${type} ${hexPairs(data)}`;
    if (type === STO) Object.assign(known, { orientation: value, inline: null, baseline: null });
    else if (SETTERS.has(type)) known[SETTERS.get(type)] = startsWith(control) ? START : value;
    else if (MOVES.has(type)) known[MOVES.get(type)[0]] = MOVES.get(type)[1] ? value : null;
  }
  return known;
}

/**
 * Whether a control sequence only prepares what is drawn after it.
 * @param {import('./text-controls.js').Control} control Control sequence.
 * @returns {boolean} True for moves, turns, settings and notes.
 */
export const prepares = ({ type }) => type === STO || type === NOP || SETTERS.has(type) || MOVES.has(type);

/**
 * The control sequences of a text object without its test print, by effect.
 * @param {import('./text-controls.js').Control[]} controls Control sequences.
 * @param {Set<number>} [marked] Positions of the parameters of the test print's rules.
 * @param {Record<string, string|null>} [start] Values at the start of the object (startValues).
 * @returns {import('./text-controls.js').Control[]} Control sequences left; none if they draw
 *   nothing.
 */
export function withoutTestPrint(controls, marked, start) {
  const { left, draws } = takeOut(controls, marked, start);
  return draws ? left : [];
}

/**
 * The NOPs of a text object that are no part of its test print.
 * @param {import('./text-controls.js').Control[]} controls Control sequences.
 * @param {Set<number>} [marked] Positions of the parameters of the test print's rules.
 * @returns {import('./text-controls.js').Control[]} NOPs with content.
 */
export const notesWithoutTestPrint = (controls, marked) => takeOut(controls, marked).left.filter((c) => c.type === NOP);

/**
 * Takes the test print out of control sequences.
 * @param {import('./text-controls.js').Control[]} controls Control sequences.
 * @param {Set<number>} [marked] Positions of the parameters of the test print's rules.
 * @param {Record<string, string|null>} [start] Values at the start of the object.
 * @returns {{left: import('./text-controls.js').Control[], draws: boolean}} What is left, and
 *   whether it draws anything.
 */
function takeOut(controls, marked = new Set(), start = startValues()) {
  const out = [];
  let known = start;
  let pending = [];
  let notes = [];
  let suppressions = [];
  /** Open underscore and overstrike fields. */
  const lined = new Set();
  // Some programs write the same NOP before every element. One that stands there only once is not
  // part of the test print.
  const seen = new Map();
  for (const { type, data } of controls) if (type === NOP) seen.set(hexPairs(data), (seen.get(hexPairs(data)) ?? 0) + 1);
  const flush = () => {
    const result = effective(pending, known);
    // Moves inside an underscore or overstrike field can draw, each of them.
    out.push(...notes, ...suppressions, ...(lined.size ? pending.map((p) => p.control) : result.controls));
    known = result.known;
    [pending, notes, suppressions] = [[], [], []];
  };
  let draws = false;
  for (const control of controls) {
    const { type, data } = control;
    if (RULES.has(type) && marked.has(control.dataAt)) {
      notes = notes.filter((n) => seen.get(hexPairs(n.data)) === 1);
      continue;
    }
    if (type === NOP) {
      if (data.length) notes.push(control);
      continue;
    }
    if (type === STO || SETTERS.has(type) || MOVES.has(type)) {
      const [slot, absolute] = type === STO ? ['orientation'] : MOVES.get(type) ?? [SETTERS.get(type)];
      pending.push({ slot, absolute, value: `${type} ${hexPairs(data)}`, control });
      if (lined.size) {
        flush();
        if (MOVES.has(type)) draws = true;
      }
      continue;
    }
    if (type === BSU || type === ESU) {
      // Nothing left between them: neither counts.
      const open = suppressions.at(-1);
      if (type === ESU && open?.type === BSU && open.data[0] === data[0]) suppressions.pop();
      else suppressions.push(control);
      continue;
    }
    if (type === BLN && !lined.size) {
      // Begin Line goes to the inline margin (PTOCA "BLN"): moves along the line right before it
      // draw nothing, unless a turn after them takes the position along.
      const turn = pending.findLastIndex((p) => p.slot === 'orientation');
      pending = pending.filter((p, i) => i <= turn || p.slot !== 'inline');
    }
    flush();
    out.push(control);
    if (LINED.has(type)) {
      // USC, OVS: bits 4 to 7 of the first byte begin a field, zero ends it.
      if (data.length && (data[0] & 0x0f) === 0) lined.delete(type);
      else lined.add(type);
    } else if (type === BLN) known.inline = known.baseline = null;
    else if (type !== TBM) {
      draws = true;
      if (!RULES.has(type)) known.inline = null;
    }
  }
  // Moves and settings after the last element have no effect.
  out.push(...notes, ...suppressions);
  return { left: out, draws };
}

/** Graphics orders that set one value (GOCA, "Drawing Orders") → what they set. */
const ORDER_SETTERS = new Map([[0x0a, 'color'], [0x26, 'color'], [0xb2, 'color'], [0x11, 'width'], [0x19, 'width'], [0x18, 'type'], [0x20, 'type'],
  [0x1a, 'end'], [0x1b, 'join'], [0x08, 'set'], [0x28, 'pattern'], [0xa0, 'reference'], [0x0c, 'mix'], [0x0d, 'backgroundMix'], [0x22, 'arc'],
  [0x29, 'marker'], [0x37, 'markerCell'], [0x3c, 'markerSet'], [0x3b, 'markerPrecision'], [0x33, 'cell'], [0x34, 'angle'], [0x35, 'shear'],
  [0x38, 'characterSet'], [0x39, 'precision'], [0x3a, 'direction']]);
/** Setters for which zero is a value of its own, not the drawing default: GSCLT, GSAP, GSPRP. */
const ZERO_COUNTS = new Set([0x20, 0x22, 0xa0]);
const BEGIN_SEGMENT = 0x70;
/** Begin Segment, FLAG2: both APP bits set append the data to the segment before. */
const APPEND = 0x06;
/** Set Current Position. */
const GSCP = 0x21;
const GBAR = 0x68;
const GEAR = 0x60;
/** Begin Custom Pattern, End Custom Pattern: what is between them has its own settings. */
const GBCP = 0xde;
const GECP = 0x5e;
/** Orders from X'80' on that use no settings: Image Data, End Image, Delete Pattern. */
const USE_NOTHING = new Set([0x92, 0x93, 0xdf]);

/**
 * Whether an order draws from the current position ("… at Current Position").
 * @param {number} code Order code, no setter.
 * @returns {boolean} True for such orders.
 */
const fromCurrent = (code) => code >= 0x80 && code < 0xc0 && !USE_NOTHING.has(code);

/**
 * The current position after an order (GOCA "Current Position" and the semantics of the orders).
 * @param {number} code Order code.
 * @param {Uint8Array} data Its data.
 * @param {number[]} at Position before it; empty if it cannot be told.
 * @returns {number[]} Position after it.
 */
function positionAfter(code, data, at) {
  const point = (i) => (i >= 0 && i + 4 <= data.length ? [s(data, i, 2), s(data, i + 2, 2)] : at);
  const given = code >= 0xc0;
  switch (code | 0x40) {
    // Line, marker, fillet, Bezier curve: the last point.
    case 0xc1: case 0xc2: case 0xc5: case 0xe5: return point(data.length - (data.length % 4) - 4);
    // Box: its first corner.
    case 0xc0: return given ? point(2) : at;
    // Character string, full arc, image: where they are placed.
    case 0xc3: case 0xc7: case 0xd1: return given ? point(0) : at;
    // Relative line: the sum of its offsets.
    case 0xe1: {
      let [x, y] = given ? point(0) : at;
      if (x === undefined) return [];
      for (let i = given ? 4 : 0; i + 2 <= data.length; i += 2) [x, y] = [x + s(data, i, 1), y + s(data, i + 1, 1)];
      return [x, y];
    }
    // Partial arc: its end, which is not worked out. The test print has none.
    case 0xe3: return [];
    default: return at;
  }
}

/**
 * The orders of a graphics object without its test print, by effect.
 * @param {Uint8Array} bytes Joined data of its GAD fields.
 * @param {[number, number][]} [marked] Positions of the first and last order of each line and area
 *   of the test print.
 * @returns {{at: number, data: Uint8Array, sets?: boolean}[]} Orders left, with their code; the
 *   length of a segment is blanked; `sets`: only prepares what is drawn after it.
 */
export function graphicsWithoutTestPrint(bytes, marked = []) {
  const out = [];
  const keep = (at, code, data, sets) => out.push({ at, data: Uint8Array.of(code >> 8, code & 0xff, ...data), ...(sets ? { sets } : {}) });
  /** Settings in effect in what is left; missing: the drawing default. */
  let known = new Map();
  let pending = new Map();
  /** Current position in the object, and in what is left of it. */
  let at = [0, 0];
  let there = at;
  const moveThere = (pos) => {
    // A position that cannot be told (after a partial arc) cannot be set either.
    if (!at.length || at.join() === there.join()) return;
    keep(pos, GSCP, at.flatMap((v) => [(v >> 8) & 0xff, v & 0xff]), true);
    there = at;
  };
  /** In a fixed order: which of two settings comes first does not matter. */
  const flush = () => {
    for (const slot of new Set(ORDER_SETTERS.values())) {
      const p = pending.get(slot);
      // Zero is the drawing default, which holds at the start.
      if (!p || p.value === known.get(slot) || (!known.has(slot) && !ZERO_COUNTS.has(p.code) && p.data.every((v) => v === 0))) continue;
      keep(p.pos, p.code, p.data, true);
      known.set(slot, p.value);
    }
    pending = new Map();
  };
  let inPattern = false;
  let inArea = false;
  let unchained = false;
  for (const { code, data, pos } of splitOrders(bytes)) {
    // An unchained segment draws nothing and changes nothing (GOCA "Begin Segment Command").
    if (code === BEGIN_SEGMENT) unchained = (data[5] & 0x80) !== 0;
    if (unchained) {
      keep(pos, code, data);
      continue;
    }
    // An appended segment goes on with the one before.
    const newSegment = code === BEGIN_SEGMENT && (data[5] & APPEND) !== APPEND;
    if (inPattern && code !== GBCP && !newSegment) {
      keep(pos, code, data);
      inPattern = code !== GECP;
      continue;
    }
    if (marked.some(([from, to]) => pos >= from && pos <= to)) {
      at = positionAfter(code, data, at);
      continue;
    }
    if (code === 0x00) continue;
    if (code === GSCP) {
      at = positionAfter(0xc1, data, at);
      // In an area it begins another figure.
      if (inArea) {
        keep(pos, code, data);
        there = at;
      }
      continue;
    }
    if (ORDER_SETTERS.has(code)) {
      pending.set(ORDER_SETTERS.get(code), { pos, code, data, value: `${code} ${hexPairs(data)}` });
      continue;
    }
    if (code === BEGIN_SEGMENT) {
      // A new segment starts with the drawing defaults at the origin, outside areas and patterns.
      if (newSegment) {
        [known, pending] = [new Map(), new Map()];
        at = there = [0, 0];
        inPattern = inArea = false;
      }
      // Bytes 6 and 7 of the parameters: the length of the segment (GOCA "Begin Segment").
      keep(pos, code, data.map((v, i) => (i === 6 || i === 7 ? 0 : v)));
      continue;
    }
    if (code === GBAR || (code >= 0x80 && !USE_NOTHING.has(code))) flush();
    if (fromCurrent(code)) moveThere(pos);
    keep(pos, code, data);
    if (code === GBAR || code === GEAR) inArea = code === GBAR;
    inPattern = code === GBCP;
    // An order with its own start point leaves the same position in both.
    const after = positionAfter(code, data, at);
    if (after !== at) at = there = after;
  }
  // Settings after the last order have no effect.
  return out;
}

const MPO = 0xd3abd8;
const MPS = 0xd3b15f;
/** Form definition: Map Medium Overlay, Medium Modification Control, Page Modification Control. */
const MMO = 0xd3b1df;
const MMC = 0xd3a788;
const PMC = 0xd3a7af;
/** Keywords of an MMC that name an overlay by its number: medium overlay, medium preprinted form overlay. */
const OVERLAY_KEYWORDS = new Set([0xf2, 0xd2]);
/** Triplet Resource Object Include: byte 2 the type of the resource, from byte 3 on its name. */
const INCLUDE_TRIPLET = 0x6c;
const UNITS_TRIPLET = 0x4b;

/**
 * A field that maps or includes overlays or page segments by name, without given ones.
 * @param {number} id Field identifier.
 * @param {Uint8Array} data Data.
 * @param {Set<string>} names Names of overlays and page segments left out.
 * @param {Set<number>} [numbers] Numbers under which the overlays left out are known (changed by a
 *   Map Medium Overlay); a Medium Modification Control is read with them.
 * @returns {Uint8Array|null} Data left, empty if nothing counts; null if all of it counts or the
 *   field is no such field.
 */
export function mapWithout(id, data, names, numbers = new Set()) {
  if (id === PMC || id === MMC) return modificationWithout(id, data, names, numbers);
  // MPS, MMO: the length of the groups, three reserved bytes, then the groups.
  const fixed = id === MPS || id === MMO;
  if (!names.size || (!fixed && id !== MPO)) return null;
  const groups = [];
  let left = 0;
  for (let at = fixed ? 4 : 0; at < data.length;) {
    const length = fixed ? data[0] : (data[at] << 8) | data[at + 1];
    if (length < 3) return null;
    const group = data.subarray(at, at + length);
    let name = fixed ? ebcdicName(group, 4, 8) : '';
    // MPO: triplets after the length; the Fully Qualified Name of type X'84' names the overlay.
    for (let t = 2; id === MPO && t < group.length && group[t] >= 2; t += group[t]) {
      if (group[t + 1] === 0x02 && group[t + 2] === 0x84) name = ebcdicName(group, t + 4, group[t] - 4);
    }
    if (names.has(name)) {
      left++;
      if (id === MMO) numbers.add(group[0]);
    } else {
      groups.push(group);
      if (id === MMO) numbers.delete(group[0]);
    }
    at += length;
  }
  if (!left) return null;
  return groups.length ? joined([...(fixed ? [data.subarray(0, 4)] : []), ...groups]) : new Uint8Array(0);
}

/**
 * A Page or Medium Modification Control without given overlays.
 * @param {number} id Field identifier (PMC, MMC).
 * @param {Uint8Array} data Data.
 * @param {Set<string>} names Names of the overlays left out.
 * @param {Set<number>} numbers Their numbers in the medium map.
 * @returns {Uint8Array|null} Data left, empty for a control that modifies nothing; null if all of
 *   it counts.
 */
function modificationWithout(id, data, names, numbers) {
  // Two bytes with the number of the control, then triplets, or pairs of a keyword and its value.
  const kept = [];
  let at = 2;
  while (at < data.length) {
    const length = id === MMC ? 2 : data[at];
    // What cannot be read counts.
    if (length < 2) return null;
    const part = data.subarray(at, at + length);
    const leftOut = id === MMC ? OVERLAY_KEYWORDS.has(part[0]) && numbers.has(part[1]) : part[1] === INCLUDE_TRIPLET && names.has(ebcdicName(part, 3, 8));
    if (!leftOut) kept.push(part);
    at += length;
  }
  // Measurement units alone (triplet X'4B') place nothing.
  if (kept.every((part) => id === PMC && part[1] === UNITS_TRIPLET)) return new Uint8Array(0);
  const out = joined([data.subarray(0, 2), ...kept]);
  return out.length === data.length ? null : out;
}

/**
 * Joins bytes.
 * @param {Uint8Array[]} parts Parts.
 * @returns {Uint8Array} All of them.
 */
function joined(parts) {
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}
