/**
 * PTOCA interpreter: turns presentation text data (the content of Presentation Text Data fields)
 * into positioned text segments and rules.
 *
 * Presentation text is a stream of control sequences and characters. A control sequence starts
 * with the escape X'2BD3' (unless it is chained to the previous one), followed by its length
 * (counting length and type bytes), its type and its data. An odd type means "another control
 * sequence follows directly" (chained); an even type ends the chain. Bytes outside control
 * sequences are characters. Spec reference: PTOCA Reference (Presentation Text Object Content
 * Architecture), "Control Sequences".
 *
 * Positions use the text's inline (I) and baseline (B) axes. All values are converted to page
 * units (1/1440 inch) with the factors given by the caller: the I-axis takes the measurement unit
 * of the Xp/Yp axis parallel to it, the B-axis the unit of the other one (PTOCA "Measurement
 * Units", Pragmatics), so the factor of each axis follows the text orientation.
 */

import { ocaColorSpec, extendedColorSpec } from '../render/color-spec.js';
import { u, s, orientation } from '../modca/bytes.js';
import { colorComponents, signedComponent } from '../render/color-components.js';
import { specTable, shortNames } from '../spec-table.js';

/**
 * Unit direction of an axis given in degrees (clockwise from the Xp-axis, Yp pointing down).
 * @param {number} deg Direction.
 * @returns {[number, number]} Xp and Yp components.
 */
const axis = (deg) => [Math.round(Math.cos((deg * Math.PI) / 180) * 1e9) / 1e9, Math.round(Math.sin((deg * Math.PI) / 180) * 1e9) / 1e9];

/**
 * Maps a text position (inline i, baseline b) to Xp/Yp coordinates of the text space. The I,B
 * origin lies in the corner of the space the two axes start from (PTOCA "Location of I,B Origin").
 * @param {number} i Inline coordinate.
 * @param {number} b Baseline coordinate.
 * @param {number} iDeg Inline direction.
 * @param {number} bDeg Baseline direction.
 * @param {number} width Xp-extent of the space.
 * @param {number} height Yp-extent of the space.
 * @returns {[number, number]} Xp and Yp.
 */
export function textToSpace(i, b, iDeg, bDeg, width, height) {
  const [ix, iy] = axis(iDeg);
  const [bx, by] = axis(bDeg);
  const cornerX = ix < 0 || bx < 0 ? width : 0;
  const cornerY = iy < 0 || by < 0 ? height : 0;
  return [cornerX + i * ix + b * bx, cornerY + i * iy + b * by];
}

/**
 * Maps Xp/Yp coordinates of the text space to a text position (inverse of textToSpace).
 * @param {number} x Xp.
 * @param {number} y Yp.
 * @param {number} iDeg Inline direction.
 * @param {number} bDeg Baseline direction.
 * @param {number} width Xp-extent of the space.
 * @param {number} height Yp-extent of the space.
 * @returns {[number, number]|null} Inline and baseline coordinate; null if the axes are parallel.
 */
export function spaceToText(x, y, iDeg, bDeg, width, height) {
  const [ix, iy] = axis(iDeg);
  const [bx, by] = axis(bDeg);
  const det = ix * by - bx * iy;
  if (Math.abs(det) < 1e-9) return null;
  const dx = x - (ix < 0 || bx < 0 ? width : 0);
  const dy = y - (iy < 0 || by < 0 ? height : 0);
  return [(dx * by - bx * dy) / det, (ix * dy - dx * iy) / det];
}

/** Control sequence types (unchained, even values) handled here. */
export const CONTROL_SEQUENCE_TABLE = specTable('PTOCA Reference (AFPC-0009-04)', 'Control Sequences', [
  [0xc0, 'SIM', 'Set Inline Margin'], [0xc2, 'SIA', 'Set Intercharacter Adjustment'],
  [0xc4, 'SVI', 'Set Variable Space Character Increment'], [0xc6, 'AMI', 'Absolute Move Inline'],
  [0xc8, 'RMI', 'Relative Move Inline'], [0xd0, 'SBI', 'Set Baseline Increment'], [0xd2, 'AMB', 'Absolute Move Baseline'],
  [0xd4, 'RMB', 'Relative Move Baseline'], [0xd8, 'BLN', 'Begin Line'], [0xda, 'TRN', 'Transparent Data'],
  [0xe4, 'DIR', 'Draw I-axis Rule'], [0xe6, 'DBR', 'Draw B-axis Rule'], [0xee, 'RPS', 'Repeat String'],
  [0xf0, 'SCFL', 'Set Coded Font Local'], [0xf2, 'BSU', 'Begin Suppression'], [0xf4, 'ESU', 'End Suppression'],
  [0xf6, 'STO', 'Set Text Orientation'], [0xf8, 'NOP', 'No Operation'], [0x72, 'OVS', 'Overstrike'],
  [0x74, 'STC', 'Set Text Color'], [0x76, 'USC', 'Underscore'], [0x78, 'TBM', 'Temporary Baseline Move'],
  [0x80, 'SEC', 'Set Extended Text Color'],
]);
/** Control sequence type → short name. */
export const CONTROL_SEQUENCES = shortNames(CONTROL_SEQUENCE_TABLE);

/** Color of medium (X'FF08'): the paper, drawn opaque in paper white (IPDS "IPDS Default Mixing Rule", note 1). */
export const COLOR_OF_MEDIUM = '#ffffff';

/**
 * Standard OCA named colors as RGB hex (Standard OCA Color Value Table: PTOCA, GOCA, BCOCA, IPDS
 * Table 41, MO:DCA "Color Resources"). X'FF01'–X'FF06' are the same colors as X'0001'–X'0006';
 * the defaults X'0000', X'FF00', X'FF07' (printer default) and X'FFFF' (default hierarchy) are
 * black; X'FF08' is color of medium.
 */
export const NAMED_COLORS = Object.freeze({
  0x0001: '#0000ff', 0x0002: '#ff0000', 0x0003: '#ff00ff', 0x0004: '#00ff00', 0x0005: '#00ffff',
  0x0006: '#ffff00', 0x0007: '#ffffff', 0x0008: '#000000', 0x0009: '#0000aa', 0x000a: '#ff8000',
  0x000b: '#aa00aa', 0x000c: '#009200', 0x000d: '#0092aa', 0x000e: '#c4a020', 0x000f: '#838383',
  0x0010: '#903000',
  0xff01: '#0000ff', 0xff02: '#ff0000', 0xff03: '#ff00ff', 0xff04: '#00ff00', 0xff05: '#00ffff', 0xff06: '#ffff00',
  0x0000: '#000000', 0xff00: '#000000', 0xff07: '#000000', 0xffff: '#000000', 0xff08: COLOR_OF_MEDIUM,
});

/**
 * @typedef {object} TextFont
 * @property {(bytes: Uint8Array) => {code: number, length: number}[]} split Splits text bytes into
 *   code points (one or two bytes each).
 * @property {(code: number) => {id: string|number, unicode: string, advance: number,
 *   variableSpace: boolean}} glyph Glyph for a code point; advance in page units.
 * @property {number} baselineIncrement Default baseline increment in page units.
 * @property {{position: number, width: number}} underscore Underscore offset below the baseline
 *   and thickness, in page units.
 */

/**
 * @typedef {object} TextSegment
 * @property {'text'|'glyphRun'} type Segment type.
 * @property {number} i Inline position of the first glyph (page units).
 * @property {number} b Baseline position (page units).
 * @property {number} iDeg Inline direction in degrees.
 * @property {number} bDeg Baseline direction in degrees.
 * @property {number} lid Local font id.
 * @property {string} color RGB color.
 * @property {{id: string|number, unicode: string, code: number, di: number, at: number|null}[]} glyphs
 *   Glyphs with their code points (one or two bytes), inline offsets and byte positions in the
 *   part's data (null when not taken from it).
 * @property {{name: string|null}} [glyphRun] Set for a GLC chain (type 'glyphRun'): the glyphs are
 *   glyph IDs of the current TrueType/OpenType font (or the linked font `name`), with `db`
 *   baseline offsets; `text` holds the code points of the chain's UCT.
 */

/**
 * Joins two byte arrays.
 * @param {Uint8Array} a First.
 * @param {Uint8Array} b Second.
 * @returns {Uint8Array} Both.
 */
function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/**
 * Converts an extended color (Set Extended Text Color) to RGB.
 * @param {Uint8Array} d Control sequence data.
 * @returns {string|null} RGB color, or null if the color space is not supported.
 */
export function extendedColor(d) {
  const { space, sizes, values, max } = colorComponents(d);
  const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
  // Each component with its own bit size and maximum (T418).
  const unit = (k) => (max[k] ? values[k] / max[k] : 0);
  switch (space) {
    case 0x01: return hex(unit(0) * 255, unit(1) * 255, unit(2) * 255); // RGB
    case 0x04: { // CMYK
      const [c, m, y, k] = [0, 1, 2, 3].map(unit);
      return hex(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k));
    }
    case 0x06: { // highlight: simulated with black at the given coverage, plus shading (MO:DCA "Highlight Color Space")
      const coverage = sizes[1] === 8 ? Math.min(100, values[1]) : 100;
      const shading = sizes[2] === 8 ? values[2] : 0;
      const gray = 255 * (1 - Math.min(100, coverage + shading) / 100);
      return hex(gray, gray, gray);
    }
    case 0x08: return labToRgb(unit(0) * 100, signedComponent(values[1], sizes[1]), signedComponent(values[2], sizes[2])); // CIELab
    case 0x40: return NAMED_COLORS[values[0] & 0xffff] ?? '#000000'; // standard OCA
    default: return null;
  }
}

/**
 * Converts CIELab to RGB. The architecture's CIELab colors (PTOCA SEC, GOCA GSPCOL, MO:DCA
 * Color Specification) are relative to D50 (CIE 15-2); sRGB is a D65 space, so the XYZ values
 * are adapted with the Bradford transform before the sRGB matrix (T419).
 * @param {number} l Lightness 0–100.
 * @param {number} a a* value.
 * @param {number} b b* value.
 * @returns {string} RGB hex color.
 */
export function labToRgb(l, a, b) {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const f = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  // XYZ relative to the D50 white point.
  const [x50, y50, z50] = [0.96422 * f(fx), 1 * f(fy), 0.82521 * f(fz)];
  // Bradford chromatic adaptation D50 → D65.
  const x = 0.9555766 * x50 - 0.0230393 * y50 + 0.0631636 * z50;
  const y = -0.0282895 * x50 + 1.0099416 * y50 + 0.0210077 * z50;
  const z = 0.0122982 * x50 - 0.020483 * y50 + 1.3299098 * z50;
  const lin = [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
  const gamma = (c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return `#${lin.map((c) => Math.round(Math.max(0, Math.min(255, gamma(c)))).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Tells whether text data goes on in the next Presentation Text Data field: "a control sequence or
 * chain of control sequences, or a sequence of single- or multi-byte code points can start in one
 * PTX and continue or terminate in a following PTX" (PTOCA "Presentation Text Data (PTX)"). A field
 * that begins with an escape sequence always starts anew, so damaged data does not swallow it.
 * @param {Uint8Array} d Data of a field.
 * @param {Uint8Array} next Data of the field after it.
 * @returns {boolean} True when both are to be read as one.
 */
export function textGoesOn(d, next) {
  if (!d.length || !next.length || (next[0] === 0x2b && next[1] === 0xd3)) return false;
  let pos = 0;
  let chained = false;
  while (pos < d.length) {
    if (!chained) {
      // Code points standing free up to the end of the field may go on.
      while (pos < d.length && !(d[pos] === 0x2b && d[pos + 1] === 0xd3)) pos++;
      if (pos >= d.length) return true;
      pos += 2;
    }
    const length = d[pos];
    const type = d[pos + 1];
    if (!(length >= 2) || pos + length > d.length) return true;
    chained = (type & 0x01) === 1;
    pos += length;
    if ((type & 0xfe) === 0x6a) { // UCT: its code points follow and end the chain
      pos += u(d, pos - length + 4, 2);
      chained = false;
    }
  }
  return chained || pos > d.length;
}

/** Control sequences that continue a GLC chain: GIR, GAR, GOR, UCT (function types, unchained). */
const GLC_CHAIN = new Set([0x8a, 0x8c, 0x8e, 0x6a]);

/**
 * Runs presentation text and returns its text segments and rules.
 * @param {Uint8Array[]} parts Data of the object's Presentation Text Data fields, in order
 *   (the initial text conditions from the text descriptor may come first).
 * @param {object} ctx Context.
 * @param {number} ctx.k Factor from Xp measurement units to page units.
 * @param {number} [ctx.ky] Factor from Yp measurement units to page units (default `k`).
 * @param {{width: number, height: number}} [ctx.space] Extents of the text space in page units;
 *   Set Text Orientation keeps the current position on it (default: no extent).
 * @param {(lid: number) => TextFont} ctx.font Returns the font for a local id.
 * @param {(code: string, params: object) => void} ctx.report Records a problem.
 * @param {{color: string, spec: object|null}|null} [ctx.defaultColor] Initial text color from an
 *   including Include Object (MO:DCA IOB X'4E'); black otherwise.
 * @param {Set<number>} [ctx.suppressed] Active text suppression local IDs (MMC X'F3'): text between
 *   BSU and ESU with such an ID is not drawn but moves the position as if it were (PTOCA "BSU").
 * @returns {{segments: TextSegment[], rules: object[]}} Text segments and rules (page units,
 *   in the text's I/B coordinate system).
 */
export function runPtoca(parts, ctx) {
  const kx = ctx.k;
  const ky = ctx.ky ?? ctx.k;
  const space = ctx.space ?? { width: 0, height: 0 };
  const st = {
    i: 0, b: 0, margin: 0, baselineInc: null, sia: 0, svi: null, lid: 0, color: ctx.defaultColor?.color ?? '#000000', colorSpec: ctx.defaultColor?.spec ?? null,
    iDeg: 0, bDeg: 90, tbm: 0,
    // Intercharacter adjustment applies between the characters of a word only (PTOCA "SIA"):
    // inWord after an incrementing character, ended by spaces, BLN, AMI and RMI; noAdjustment
    // for the character after a non-incrementing one (coupled with it).
    inWord: false, noAdjustment: false,
    // Underscore field (USC … USC): bypass flags and the open underscore area.
    usc: null,
    // Local ID of the open text suppression (BSU … ESU) whose ID is active, else null.
    suppressing: null,
    // Overstrike field (OVS … OVS, T307): character, bypass flags, and the open overstrike area.
    ovs: null,
  };
  const segments = [];
  const rules = [];
  const unknown = new Set();
  /** Index of the part being run (each segment records the part its characters come from). */
  let part = 0;

  /** Current font. */
  const font = () => ctx.font(st.lid);
  /** Page units per measurement unit along the I-axis: the unit of the Xp/Yp axis parallel to it. */
  const ki = () => (Math.abs(axis(st.iDeg)[0]) >= 0.5 ? kx : ky);
  /** Page units per measurement unit along the B-axis. */
  const kb = () => (Math.abs(axis(st.bDeg)[0]) >= 0.5 ? kx : ky);
  /**
   * Current baseline increment: SBI or the initial text condition, else the default of the
   * object's default font; never the active font's (PTOCA "SBI", Note).
   */
  const baselineInc = () => st.baselineInc ?? ctx.font(0).baselineIncrement;

  /**
   * Ends the open underscore area: a solid line from its smallest to its largest inline
   * coordinate at the established baseline, placed by the font active when it began (PTOCA "USC").
   * @returns {void}
   */
  const uscClose = () => {
    const a = st.usc;
    if (!a || a.start === null) return;
    const { start, end } = a;
    a.start = null;
    if (end - start <= 0) return;
    const us = ctx.font(a.lid).underscore;
    rules.push({ axis: 'I', i: start, b: a.b + us.position, length: end - start, width: us.width,
      iDeg: a.iDeg, bDeg: a.bDeg, color: a.color, colorSpec: a.colorSpec, part: a.part });
  };

  /**
   * Underscores the inline stretch from `from` to `to` (a character with its adjustment, or
   * white space that is not bypassed): extends the open area, or begins a new one where the
   * position went back.
   * @param {number} from Start.
   * @param {number} to End.
   * @returns {void}
   */
  const uscMark = (from, to) => {
    const a = st.usc;
    if (!a || st.suppressing !== null) return;
    if (a.start !== null && from < a.end - 1e-9) uscClose();
    if (a.start === null) Object.assign(a, { start: from, end: from, b: st.b, iDeg: st.iDeg, bDeg: st.bDeg, lid: st.lid, color: st.color, colorSpec: st.colorSpec, part });
    a.end = Math.max(a.end, to);
  };

  /**
   * Starts an overstrike area at the current position, unless one is open.
   * @returns {void}
   */
  const ovsOpen = () => {
    const o = st.ovs;
    if (!o || o.start !== null || st.suppressing !== null) return;
    Object.assign(o, { start: st.i, end: st.i, b: st.b + st.tbm, iDeg: st.iDeg, bDeg: st.bDeg, color: st.color, colorSpec: st.colorSpec, lid: st.lid, part });
  };

  /**
   * Ends the open overstrike area: the overstrike character side by side over its length, as
   * many as fit (rounded down), at least one (PTOCA Reference, Overstrike semantics).
   * @returns {void}
   */
  const ovsClose = () => {
    const o = st.ovs;
    if (!o || o.start === null) return;
    const start = o.start;
    const length = o.end - start;
    o.start = null;
    if (length <= 0) return;
    const f = ctx.font(o.lid);
    const g = f.glyph(o.code);
    const count = g.advance > 0 ? Math.max(1, Math.floor(length / g.advance + 1e-9)) : 1;
    const glyphs = Array.from({ length: count }, (_, n) => ({ id: g.id, unicode: g.unicode, code: o.code, di: n * g.advance }));
    segments.push({ type: 'text', i: start, b: o.b, iDeg: o.iDeg, bDeg: o.bDeg, lid: o.lid, color: o.color, colorSpec: o.colorSpec, part: o.part, glyphs, overstrike: true });
  };

  /**
   * Moves the inline position inside an overstrike field: a backward move or a bypassed kind of
   * move ends the area, other moves are overstruck too.
   * @param {number} to New inline position.
   * @param {'ami'|'rmi'} kind Absolute or relative move.
   * @returns {void}
   */
  const moveInline = (to, kind) => {
    const o = st.ovs;
    if (o && o.start !== null) {
      if (to < st.i || o.bypass[kind]) ovsClose();
      else o.end = Math.max(o.end, to);
    }
    // Underscore: forward moves are underscored unless bypassed; a bypassed or backward move
    // ends the underscore area.
    if (st.usc) {
      if (to < st.i || st.usc.bypass[kind]) uscClose();
      else uscMark(st.i, to);
    }
    st.i = to;
    st.inWord = false;
  };

  /**
   * Places characters at the current position.
   * @param {Uint8Array} bytes Character bytes.
   * @returns {void}
   */
  const text = (bytes) => {
    if (bytes.length === 0) return;
    const f = font();
    const seg = { type: 'text', i: st.i, b: st.b + st.tbm, iDeg: st.iDeg, bDeg: st.bDeg, lid: st.lid, color: st.color, colorSpec: st.colorSpec, part, glyphs: [] };
    if (st.suppressing !== null) { ovsClose(); uscClose(); }
    // Where the characters lie in the part's data (for AFP Tagging byte ranges); null for text
    // that is not in the data as such (repeated strings, alternate text of encrypted data).
    const inPart = partData && bytes.buffer === partData.buffer && bytes.byteOffset >= partData.byteOffset
      && bytes.byteOffset + bytes.length <= partData.byteOffset + partData.length;
    let at = inPart ? bytes.byteOffset - partData.byteOffset : null;
    for (const { code, length } of f.split(bytes)) {
      const g = f.glyph(code);
      const from = at;
      if (at !== null) at += length ?? 1;
      const isSpace = g.variableSpace || g.unicode === ' ';
      // Intercharacter adjustment comes before a character inside a word (not around spaces).
      const adjustStart = st.i;
      if (!isSpace && st.inWord && !st.noAdjustment) st.i += st.sia;
      st.noAdjustment = false;
      // Code page flags (FOCA): a No Presentation character is not drawn, a No Increment
      // character does not move the position and is coupled with the next character.
      if (!g.noPresentation) seg.glyphs.push({ id: g.id, unicode: g.unicode, code, di: st.i - seg.i, at: from });
      if (g.noIncrement) { st.noAdjustment = true; continue; }
      // Overstrike and underscore: spaces end the area when the bypass flags say so, other
      // characters (with their adjustment) are covered.
      const bypassed = st.ovs && st.ovs.bypass.space && isSpace;
      if (bypassed) ovsClose(); else ovsOpen();
      const advance = g.variableSpace && st.svi !== null ? st.svi : g.advance;
      const start = st.i;
      st.i += advance;
      if (!bypassed && st.ovs && st.ovs.start !== null) st.ovs.end = Math.max(st.ovs.end, st.i);
      if (st.usc) {
        if (isSpace && st.usc.bypass.space) uscClose();
        else uscMark(Math.min(adjustStart, start), st.i);
      }
      st.inWord = !isSpace;
    }
    // Suppressed text (BSU/ESU, T284): positions move on as if it were there, nothing is drawn.
    if (st.suppressing !== null) return;
    segments.push(seg);
  };

  /**
   * Executes one control sequence.
   * @param {number} type Type with the chaining bit cleared.
   * @param {Uint8Array} d Data.
   * @returns {void}
   */
  const control = (type, d) => {
    switch (type) {
      case 0xc0: st.margin = u(d, 0, 2) * ki(); break; // SIM
      case 0xc2: st.sia = (d[2] === 1 ? -1 : 1) * u(d, 0, 2) * ki(); break; // SIA
      case 0xc4: st.svi = u(d, 0, 2) * ki(); break; // SVI
      case 0xc6: moveInline(u(d, 0, 2) * ki(), 'ami'); break; // AMI
      case 0xc8: moveInline(st.i + s(d, 0, 2) * ki(), 'rmi'); break; // RMI
      case 0xd0: st.baselineInc = u(d, 0, 2) * kb(); break; // SBI
      // Baseline moves and new lines end overstrike and underscore areas.
      case 0xd2: ovsClose(); uscClose(); st.b = u(d, 0, 2) * kb(); break; // AMB
      case 0xd4: ovsClose(); uscClose(); st.b += s(d, 0, 2) * kb(); break; // RMB
      case 0xd8: ovsClose(); uscClose(); st.i = st.margin; st.b += baselineInc(); st.inWord = false; break; // BLN
      case 0xda: text(d); break; // TRN
      case 0xe4: case 0xe6: { // DIR, DBR
        // DIR: length along I, width along B; DBR the other way round.
        const [kl, kw] = type === 0xe4 ? [ki(), kb()] : [kb(), ki()];
        // A length or width of zero draws nothing (PTOCA "DIR", Pragmatics); without RWIDTH, or
        // with the default indicator, the receiver default: the active font's underscore width.
        const length = s(d, 0, 2) * kl;
        const given = d.length >= 5 && !(d[2] === 0xff && d[3] === 0xff && d[4] === 0xff);
        const width = given ? (s(d, 2, 2) + d[4] / 256) * kw : font().underscore.width;
        if (st.suppressing === null && length !== 0 && width !== 0) rules.push({ axis: type === 0xe4 ? 'I' : 'B', i: st.i, b: st.b, length, width, iDeg: st.iDeg, bDeg: st.bDeg, color: st.color, colorSpec: st.colorSpec, part,
          // Where the parameters lie in the part's data (AFP compare finds the control sequence by it).
          at: partData && d.buffer === partData.buffer ? d.byteOffset - partData.byteOffset : null });
        break;
      }
      case 0xee: { // RPS: repeat a string until the given byte length is filled
        const total = u(d, 0, 2);
        const pattern = d.subarray(2);
        if (pattern.length) {
          const out = new Uint8Array(total);
          for (let n = 0; n < total; n++) out[n] = pattern[n % pattern.length];
          text(out);
        }
        break;
      }
      case 0xf0: uscClose(); st.lid = d[0]; break; // SCFL (the underscore goes on with the new font's position)
      case 0xf6: { // STO: the current presentation position (an Xp,Yp point) stays, Ic and Bc are
        // taken anew in the new axes (PTOCA "STO", Pragmatics); the temporary baseline offset stays.
        ovsClose();
        uscClose();
        const iDeg = orientation(u(d, 0, 2));
        const bDeg = orientation(u(d, 2, 2));
        const [x, y] = textToSpace(st.i, st.b + st.tbm, st.iDeg, st.bDeg, space.width, space.height);
        const ib = spaceToText(x, y, iDeg, bDeg, space.width, space.height);
        Object.assign(st, { iDeg, bDeg });
        if (ib) [st.i, st.b] = [ib[0], ib[1] - st.tbm];
        break;
      }
      case 0x74: uscClose(); st.color = NAMED_COLORS[u(d, 0, 2)] ?? st.color; st.colorSpec = ocaColorSpec(u(d, 0, 2)); break; // STC
      case 0x80: uscClose(); st.color = extendedColor(d) ?? st.color; st.colorSpec = extendedColorSpec(d) ?? st.colorSpec; break; // SEC
      case 0x76: { // USC: bits 4–7 of BYPSIDEN non-zero begin an underscore field (a new one ends
        // the previous), zero ends it; X'FF' (default indicator) means X'01', no bypass.
        uscClose();
        const flags = d.length && d[0] !== 0xff ? d[0] : 0x01;
        const all = (flags & 0x01) !== 0;
        st.usc = (flags & 0x0f) === 0 ? null
          : { start: null, end: 0, bypass: { rmi: !all && (flags & 0x08) !== 0, ami: !all && (flags & 0x04) !== 0, space: !all && (flags & 0x02) !== 0 } };
        break;
      }
      case 0x78: { // TBM
        ovsClose();
        uscClose();
        // X'02' subscript: away from the I-axis (+B); X'03' superscript: towards it (-B). Without
        // INCRMENT (or with the default indicator) half the current baseline increment is used.
        const dir = d[0];
        const inc = d.length >= 4 && u(d, 2, 2) !== 0xffff ? u(d, 2, 2) * kb() : baselineInc() / 2;
        st.tbm = dir === 1 ? 0 : dir === 2 ? st.tbm + inc : dir === 3 ? st.tbm - inc : st.tbm;
        break;
      }
      // BSU: suppression starts if its local ID is active (no nesting: a second BSU is ignored).
      case 0xf2: if (st.suppressing === null && ctx.suppressed?.has(d[0])) st.suppressing = d[0]; break;
      // ESU: ends the suppression with the same local ID (another ID is ignored).
      case 0xf4: if (st.suppressing === d[0]) st.suppressing = null; break;
      case 0x72: { // OVS: bits 4–7 of BYPSIDEN non-zero begin an overstrike field, zero ends it
        ovsClose();
        const flags = d[0];
        if ((flags & 0x0f) === 0) { st.ovs = null; break; }
        const all = (flags & 0x01) !== 0; // bit 7: no bypass, everything is overstruck
        st.ovs = { code: u(d, 1, 2), start: null, end: 0,
          bypass: { rmi: !all && (flags & 0x08) !== 0, ami: !all && (flags & 0x04) !== 0, space: !all && (flags & 0x02) !== 0 } };
        break;
      }
      case 0xf8: break; // NOP
      case 0x9c: // SEA: alternate text for encrypted data; consecutive SEAs of a chain are joined, LENGTH 6 resets
        if (d.length <= 4) sea = null;
        else sea = previous === 0x9c && sea ? concatBytes(sea, d.subarray(4)) : d.slice(4);
        break;
      case 0x98: // ENC: encrypted text, not decrypted here: the alternate text (SEA) is drawn once per run of ENCs
        encrypted = true;
        if (previous !== 0x98 && sea) text(sea);
        break;
      case 0x9a: break; // SKI: key information for ENC
      case 0x6c: { // GLC: IADVNCE, OIDLGTH, FFNLGTH, 4 reserved, font OID, full font name (UTF-16BE)
        const oidLen = d[2] ?? 0;
        const nameBytes = d.subarray(8 + oidLen, 8 + oidLen + (d[3] ?? 0));
        let name = '';
        for (let x = 0; x + 1 < nameBytes.length; x += 2) name += String.fromCharCode((nameBytes[x] << 8) | nameBytes[x + 1]);
        // OIDLGTH X'00': the font of the previous GLC in the text object that gave one (PTOCA
        // "GLC"; code review on 2.0.7 F-06).
        if (oidLen > 0) glcFont = name || null;
        glc = { advance: s(d, 0, 2) * ki(), start: st.i, b: st.b + st.tbm, name: glcFont, glyphs: [], last: [], text: null,
          at: partData && d.buffer === partData.buffer ? d.byteOffset - partData.byteOffset - 2 : null };
        break;
      }
      case 0x8a: // GIR: glyph IDs of a grouping
        if (glc) glc.last = Array.from({ length: (d.length - 2) >> 1 }, (_, x) => u(d, 2 + 2 * x, 2));
        break;
      case 0x8c: // GAR: advance of each glyph from the start of the chain (i-direction)
        if (glc) {
          glc.last.forEach((id, x) => glc.glyphs.push({ id, di: (d.length >= 4 + 2 * x ? u(d, 2 + 2 * x, 2) : 0) * ki(), db: 0 }));
          glc.group = glc.glyphs.length - glc.last.length;
        }
        break;
      case 0x8e: // GOR: offsets from the baseline, positive towards the i-axis
        if (glc) glc.last.forEach((_, x) => { const g = glc.glyphs[glc.group + x]; if (g) g.db = -s(d, 2 + 2 * x, 2) * kb() || 0; });
        break;
      case 0x6a: break; // UCT: its code points are handled by the main loop
      default: unknown.add(type);
    }
  };
  /** Open Glyph Layout Control chain: the advance applied when the chain ends (PTOCA "GLC"). */
  let glc = null;
  /** Full font name of the last GLC in the text object that gave a font OID. */
  let glcFont = null;

  /**
   * Ends the open GLC chain: its glyphs are drawn from the chain's start position (unless
   * suppressed), then the current inline position moves by IADVNCE (PTOCA "GLC").
   * @returns {void}
   */
  const endGlc = () => {
    if (st.suppressing === null && glc.glyphs.length) {
      const f = font();
      const unicode = glc.text ? f.split(glc.text).map(({ code }) => f.glyph(code).unicode).join('') : null;
      segments.push({ type: 'glyphRun', i: glc.start, b: glc.b, iDeg: st.iDeg, bDeg: st.bDeg, lid: st.lid, color: st.color, colorSpec: st.colorSpec,
        part, glyphs: glc.glyphs.map((g) => ({ id: g.id, di: g.di, db: g.db, unicode: '', code: g.id, at: glc.at })), glyphRun: { name: glc.name }, text: unicode });
    }
    // Overstrike and underscore have no effect on GLC presentation (PTOCA Table 11): their areas
    // end before the chain's advance, which is neither overstruck nor underscored (code review on
    // 2.0.7 F-05).
    if (glc.advance) {
      ovsClose();
      uscClose();
      st.i += glc.advance;
      st.inWord = false;
    }
    glc = null;
  };
  /** Data of the part being read (text byte positions are counted in it). */
  let partData = null;
  /** Alternate text for encrypted data (PTOCA "SEA"; modal, not an initial text condition). */
  let sea = null;
  /** Whether encrypted text (ENC) was met. */
  let encrypted = false;
  /** Type of the control sequence just before in the current chain (null after text or a new chain). */
  let previous = null;

  for (const [n, data] of parts.entries()) {
    part = n;
    partData = data;
    let pos = 0;
    let chained = false;
    let textStart = 0;
    while (pos < data.length) {
      if (!chained) {
        if (data[pos] === 0x2b && data[pos + 1] === 0xd3) {
          text(data.subarray(textStart, pos));
          pos += 2;
          chained = true;
          previous = null;
        } else {
          pos++;
          continue;
        }
      }
      const len = data[pos];
      const type = data[pos + 1];
      if (len < 2 || pos + len > data.length) break;
      const body = data.subarray(pos + 2, pos + len);
      // A control sequence other than GIR, GAR, GOR or UCT chained after the chain's glyphs ends
      // the GLC chain before it acts (PTOCA "GAR"; code review on 2.0.7 F-07).
      if (glc && !GLC_CHAIN.has(type & 0xfe)) endGlc();
      control(type & 0xfe, body);
      previous = type & 0xfe;
      pos += len;
      chained = (type & 0x01) === 1;
      textStart = pos;
      if ((type & 0xfe) === 0x6a) {
        // UCT: CTLNGTH bytes of code points follow, none of them a control sequence prefix. In a
        // GLC chain they only describe the glyphs and are not drawn; a stand-alone UCT is drawn
        // like TRN data (PTOCA "Unicode Complex Text", no complex text processing here).
        const n = Math.min(u(body, 2, 2), data.length - pos);
        if (!glc) text(data.subarray(pos, pos + n));
        else glc.text = data.subarray(pos, pos + n);
        pos += n;
        textStart = pos;
        chained = false;
      }
      if (glc && !chained) endGlc();
    }
    if (!chained) text(data.subarray(textStart, data.length));
  }
  ovsClose(); // the end of the text object ends overstrike and underscore fields
  uscClose();
  for (const type of unknown) ctx.report('unsupportedObject', { reason: `PTOCA control sequence X'${type.toString(16).toUpperCase()}'` });
  if (encrypted) ctx.report('unsupportedObject', { reason: 'PTOCA encrypted text (ENC) is not decrypted; its alternate text (SEA), if any, is shown' });
  return { segments, rules };
}
