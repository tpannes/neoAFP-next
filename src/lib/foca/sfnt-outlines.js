/**
 * Glyph outlines of TrueType/OpenType fonts by glyph ID (T395, PTOCA glyph runs): TrueType
 * outlines from the glyf/loca tables (simple and composite glyphs, quadratic curves turned into
 * cubic ones) and OpenType CFF outlines (Type 2 charstrings with local and global subroutines,
 * CID-keyed fonts with FDArray/FDSelect). Paths use the commands of type1.js: ['M', x, y],
 * ['L', x, y], ['C', x1, y1, x2, y2, x, y], ['Z'] in font units, y up.
 *
 * Specifications: OpenType "glyf", "loca", "head", "maxp", "CFF" tables; Adobe Technical Notes
 * #5176 (CFF) and #5177 (Type 2 charstrings).
 */

import { fontOffsets, tableDirectory } from './opentype.js';
import { STANDARD_ENCODING } from './type1.js';

/**
 * Reads an unsigned 16-bit big-endian number.
 * @param {Uint8Array} d Bytes.
 * @param {number} at Offset.
 * @returns {number} Value.
 */
function u16(d, at) { return (d[at] << 8) | d[at + 1]; }

/**
 * Reads a signed 16-bit big-endian number.
 * @param {Uint8Array} d Bytes.
 * @param {number} at Offset.
 * @returns {number} Value.
 */
function s16(d, at) { const v = u16(d, at); return v & 0x8000 ? v - 0x10000 : v; }

/**
 * Reads an unsigned 32-bit big-endian number.
 * @param {Uint8Array} d Bytes.
 * @param {number} at Offset.
 * @returns {number} Value.
 */
function u32(d, at) { return ((d[at] << 24) >>> 0) + (d[at + 1] << 16) + (d[at + 2] << 8) + d[at + 3]; }

/**
 * Creates an outline reader for one font of a font file.
 * @param {Uint8Array} d Font file bytes (TTF, OTF or TTC).
 * @param {number} [fontIndex] Font in a collection.
 * @returns {{unitsPerEm: number, outline: (gid: number) => {path: Array<Array<string|number>>}|null}|null}
 *   Reader, or null when the font has neither glyf nor CFF outlines.
 */
export function sfntOutlineReader(d, fontIndex = 0) {
  const tables = tableDirectory(d, fontOffsets(d)[fontIndex] ?? 0);
  const head = tables.get('head');
  const unitsPerEm = head ? u16(d, head.offset + 18) || 1000 : 1000;
  const cache = new Map();
  let get = null;
  if (tables.has('glyf') && tables.has('loca')) get = glyfReader(d, tables, head);
  else if (tables.has('CFF ')) {
    const font = readCff(d.subarray(tables.get('CFF ').offset));
    get = (gid) => font.outline(gid)?.path;
  }
  if (!get) return null;
  return {
    unitsPerEm,
    outline(gid) {
      if (!cache.has(gid)) {
        let path = null;
        try { path = get(gid); } catch { path = null; }
        cache.set(gid, path ? { path } : null);
      }
      return cache.get(gid);
    },
  };
}

/**
 * TrueType outlines (glyf, loca).
 * @param {Uint8Array} d Font bytes.
 * @param {Map<string, {offset: number}>} tables Table directory.
 * @param {{offset: number}} head head table.
 * @returns {(gid: number) => Array<Array<string|number>>} Path of a glyph.
 */
function glyfReader(d, tables, head) {
  const glyf = tables.get('glyf').offset;
  const loca = tables.get('loca').offset;
  const longLoca = head && s16(d, head.offset + 50) === 1;
  const numGlyphs = tables.has('maxp') ? u16(d, tables.get('maxp').offset + 4) : 0xffff;
  const range = (gid) => (longLoca
    ? [u32(d, loca + 4 * gid), u32(d, loca + 4 * gid + 4)]
    : [u16(d, loca + 2 * gid) * 2, u16(d, loca + 2 * gid + 2) * 2]);
  /**
   * Reads one glyph's contours as point lists, with composite glyphs resolved.
   * @param {number} gid Glyph ID.
   * @param {number} depth Nesting depth of composite glyphs.
   * @returns {{x: number, y: number, on: boolean}[][]} Contours.
   */
  const contours = (gid, depth) => {
    if (gid >= numGlyphs || depth > 8) return [];
    const [from, to] = range(gid);
    if (to <= from) return []; // empty glyph (e.g. space)
    const at = glyf + from;
    const n = s16(d, at);
    if (n >= 0) return simple(at, n);
    const out = [];
    let p = at + 10;
    for (let more = true; more;) {
      const flags = u16(d, p);
      const child = u16(d, p + 2);
      p += 4;
      let dx;
      let dy;
      if (flags & 0x0001) { dx = s16(d, p); dy = s16(d, p + 2); p += 4; } else { dx = (d[p] << 24) >> 24; dy = (d[p + 1] << 24) >> 24; p += 2; }
      let [a, b, c, e] = [1, 0, 0, 1];
      const f2 = (q) => s16(d, q) / 16384;
      if (flags & 0x0008) { a = e = f2(p); p += 2; } else if (flags & 0x0040) { a = f2(p); e = f2(p + 2); p += 4; } else if (flags & 0x0080) { a = f2(p); b = f2(p + 2); c = f2(p + 4); e = f2(p + 6); p += 8; }
      // ARGS_ARE_XY_VALUES: an offset; otherwise point matching, approximated by no offset.
      if (!(flags & 0x0002)) { dx = 0; dy = 0; }
      for (const contour of contours(child, depth + 1)) {
        out.push(contour.map((pt) => ({ x: a * pt.x + c * pt.y + dx, y: b * pt.x + e * pt.y + dy, on: pt.on })));
      }
      more = (flags & 0x0020) !== 0;
    }
    return out;
  };
  /**
   * Reads a simple glyph.
   * @param {number} at Offset of the glyph.
   * @param {number} n Number of contours.
   * @returns {{x: number, y: number, on: boolean}[][]} Contours.
   */
  const simple = (at, n) => {
    const ends = [];
    for (let i = 0; i < n; i++) ends.push(u16(d, at + 10 + 2 * i));
    const count = n ? ends[n - 1] + 1 : 0;
    let p = at + 10 + 2 * n;
    p += 2 + u16(d, p); // instructions
    const flags = [];
    while (flags.length < count) {
      const f = d[p++];
      flags.push(f);
      if (f & 0x08) for (let r = d[p++]; r > 0; r--) flags.push(f);
    }
    const coords = (short, same) => {
      const out = [];
      let v = 0;
      for (const f of flags) {
        if (f & short) { const delta = d[p++]; v += f & same ? delta : -delta; } else if (!(f & same)) { v += s16(d, p); p += 2; }
        out.push(v);
      }
      return out;
    };
    const xs = coords(0x02, 0x10);
    const ys = coords(0x04, 0x20);
    const out = [];
    let start = 0;
    for (const end of ends) {
      const c = [];
      for (let i = start; i <= end; i++) c.push({ x: xs[i], y: ys[i], on: (flags[i] & 1) === 1 });
      out.push(c);
      start = end + 1;
    }
    return out;
  };
  return (gid) => toPath(contours(gid, 0));
}

/**
 * Turns quadratic TrueType contours into a cubic path.
 * @param {{x: number, y: number, on: boolean}[][]} contours Contours.
 * @returns {Array<Array<string|number>>} Path.
 */
function toPath(contours) {
  const path = [];
  for (const c of contours) {
    if (c.length < 2) continue;
    // Start at an on-curve point (or the midpoint of two off-curve points).
    let first = c.findIndex((p) => p.on);
    let pts = c;
    if (first < 0) {
      const mid = { x: (c[0].x + c[1].x) / 2, y: (c[0].y + c[1].y) / 2, on: true };
      pts = [mid, ...c.slice(1), c[0]];
      first = 0;
    } else {
      pts = [...c.slice(first), ...c.slice(0, first)];
    }
    let cur = pts[0];
    path.push(['M', cur.x, cur.y]);
    const quad = (q, end) => {
      path.push(['C', cur.x + (2 / 3) * (q.x - cur.x), cur.y + (2 / 3) * (q.y - cur.y),
        end.x + (2 / 3) * (q.x - end.x), end.y + (2 / 3) * (q.y - end.y), end.x, end.y]);
      cur = end;
    };
    for (let i = 1; i <= pts.length; i++) {
      const p = pts[i % pts.length];
      if (p.on) {
        if (i < pts.length || p !== pts[0]) path.push(['L', p.x, p.y]);
        cur = p;
        continue;
      }
      const next = pts[(i + 1) % pts.length];
      const end = next.on ? next : { x: (p.x + next.x) / 2, y: (p.y + next.y) / 2, on: true };
      quad(p, end);
      if (next.on) i++;
    }
    path.push(['Z']);
  }
  return path;
}

/**
 * Reads a CFF INDEX.
 * @param {Uint8Array} d Bytes.
 * @param {number} at Offset of the INDEX.
 * @returns {{items: Uint8Array[], end: number}} Items and the offset after the INDEX.
 */
function cffIndex(d, at) {
  const count = u16(d, at);
  if (count === 0) return { items: [], end: at + 2 };
  const size = d[at + 2];
  const off = (i) => { let v = 0; for (let k = 0; k < size; k++) v = v * 256 + d[at + 3 + i * size + k]; return v; };
  const base = at + 3 + (count + 1) * size - 1;
  const items = [];
  for (let i = 0; i < count; i++) items.push(d.subarray(base + off(i), base + off(i + 1)));
  return { items, end: base + off(count) };
}

/**
 * Reads a CFF DICT.
 * @param {Uint8Array} d DICT bytes.
 * @returns {Map<number, number[]>} Operator (12 x as 1200 + x) → operands.
 */
function cffDict(d) {
  const out = new Map();
  let ops = [];
  for (let i = 0; i < d.length;) {
    const b = d[i];
    if (b <= 21) {
      const op = b === 12 ? 1200 + d[i + 1] : b;
      i += b === 12 ? 2 : 1;
      out.set(op, ops);
      ops = [];
    } else if (b === 28) { ops.push(s16(d, i + 1)); i += 3; }
    else if (b === 29) { ops.push((d[i + 1] << 24) | (d[i + 2] << 16) | (d[i + 3] << 8) | d[i + 4]); i += 5; }
    else if (b === 30) {
      let s = '';
      i++;
      for (let done = false; !done && i < d.length; i++) {
        for (const nib of [d[i] >> 4, d[i] & 15]) {
          if (nib === 15) { done = true; break; }
          s += ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'E', 'E-', '', '-'][nib];
        }
      }
      ops.push(Number(s));
    } else if (b >= 32 && b <= 246) { ops.push(b - 139); i++; }
    else if (b >= 247 && b <= 250) { ops.push((b - 247) * 256 + d[i + 1] + 108); i += 2; }
    else if (b >= 251 && b <= 254) { ops.push(-(b - 251) * 256 - d[i + 1] - 108); i += 2; }
    else i++;
  }
  return out;
}

/**
 * Bias of subroutine numbers (Type 2 charstrings).
 * @param {number} count Number of subroutines.
 * @returns {number} Bias.
 */
const bias = (count) => (count < 1240 ? 107 : count < 33900 ? 1131 : 32768);

/** Names of the standard strings after those of StandardEncoding, from 150 on (#5176, appendix A). */
const MORE_STRINGS = ('onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters '
  + 'twosuperior registered minus eth multiply threesuperior copyright Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute '
  + 'Ecircumflex Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron Uacute '
  + 'Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron aacute acircumflex adieresis agrave aring atilde ccedilla eacute ecircumflex '
  + 'edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute ucircumflex '
  + 'udieresis ugrave yacute ydieresis zcaron'
  + ' exclamsmall Hungarumlautsmall dollaroldstyle dollarsuperior ampersandsmall Acutesmall parenleftsuperior parenrightsuperior '
  + 'twodotenleader onedotenleader zerooldstyle oneoldstyle twooldstyle threeoldstyle fouroldstyle fiveoldstyle sixoldstyle '
  + 'sevenoldstyle eightoldstyle nineoldstyle commasuperior threequartersemdash periodsuperior questionsmall asuperior bsuperior '
  + 'centsuperior dsuperior esuperior isuperior lsuperior msuperior nsuperior osuperior rsuperior ssuperior tsuperior ff ffi ffl '
  + 'parenleftinferior parenrightinferior Circumflexsmall hyphensuperior Gravesmall Asmall Bsmall Csmall Dsmall Esmall Fsmall Gsmall '
  + 'Hsmall Ismall Jsmall Ksmall Lsmall Msmall Nsmall Osmall Psmall Qsmall Rsmall Ssmall Tsmall Usmall Vsmall Wsmall Xsmall Ysmall '
  + 'Zsmall colonmonetary onefitted rupiah Tildesmall exclamdownsmall centoldstyle Lslashsmall Scaronsmall Zcaronsmall Dieresissmall '
  + 'Brevesmall Caronsmall Dotaccentsmall Macronsmall figuredash hypheninferior Ogoneksmall Ringsmall Cedillasmall questiondownsmall '
  + 'oneeighth threeeighths fiveeighths seveneighths onethird twothirds zerosuperior foursuperior fivesuperior sixsuperior '
  + 'sevensuperior eightsuperior ninesuperior zeroinferior oneinferior twoinferior threeinferior fourinferior fiveinferior sixinferior '
  + 'seveninferior eightinferior nineinferior centinferior dollarinferior periodinferior commainferior Agravesmall Aacutesmall '
  + 'Acircumflexsmall Atildesmall Adieresissmall Aringsmall AEsmall Ccedillasmall Egravesmall Eacutesmall Ecircumflexsmall '
  + 'Edieresissmall Igravesmall Iacutesmall Icircumflexsmall Idieresissmall Ethsmall Ntildesmall Ogravesmall Oacutesmall '
  + 'Ocircumflexsmall Otildesmall Odieresissmall OEsmall Oslashsmall Ugravesmall Uacutesmall Ucircumflexsmall Udieresissmall '
  + 'Yacutesmall Thornsmall Ydieresissmall 001.000 001.001 001.002 001.003 Black Bold Book Light Medium Regular Roman Semibold').split(' ');

/** Number of standard strings; higher string numbers are in the font. */
const STANDARD_STRINGS = 391;

/**
 * Reads a bare CFF font whose glyphs have names (not CID-keyed), such as the Foxit fonts of pdf.js.
 * @param {Uint8Array} d CFF data.
 * @returns {CffFont|null} Font, or null if it is not such a font.
 */
export function cffFont(d) {
  if (d[0] !== 1 || d.length < 8) return null;
  const font = readCff(d);
  return font.keyed || !font.count ? null : font;
}

/**
 * A font in the Compact Font Format.
 * @typedef {object} CffFont
 * @property {boolean} keyed The glyphs have numbers (CIDs) instead of names.
 * @property {boolean} sound The parts of the font are where it says, and complete.
 * @property {number} unitsPerEm Units per em.
 * @property {number} count Glyphs.
 * @property {Map<string|number, number>} glyphs Name or CID → glyph number, without the missing character.
 * @property {() => string[]} encoding Gives the names of its encoding by code.
 * @property {(gid: number) => {path: Array<Array<string|number>>, advance: number}|null} outline Outline and width.
 */

/**
 * Reads the first font of CFF data (#5176).
 * @param {Uint8Array} d CFF data.
 * @returns {CffFont} Font.
 */
export function readCff(d) {
  const topIdx = cffIndex(d, cffIndex(d, d[2]).end);
  const strings = cffIndex(d, topIdx.end);
  const gsubrs = cffIndex(d, strings.end).items;
  const top = cffDict(topIdx.items[0] ?? new Uint8Array(0));
  const charStrings = top.has(17) ? cffIndex(d, top.get(17)[0]).items : [];
  const keyed = top.has(1230);
  const privateOf = (dict) => {
    const [size, off] = dict.get(18) ?? [0, 0];
    const priv = cffDict(d.subarray(off, off + size));
    return { priv, subrs: priv.has(19) ? cffIndex(d, off + priv.get(19)[0]).items : [] };
  };
  // CID-keyed fonts have a Private DICT (and local subroutines) for each font of the FDArray.
  const parts = top.has(1236) ? cffIndex(d, top.get(1236)[0]).items.map(cffDict) : [top];
  const privates = parts.map(privateOf);
  const select = top.get(1237)?.[0];
  const partOf = (gid) => {
    if (select === undefined) return 0;
    if (d[select] === 0) return d[select + 1 + gid];
    for (let i = u16(d, select + 1) - 1; i >= 0; i--) if (gid >= u16(d, select + 3 + i * 3)) return d[select + 5 + i * 3];
    return 0;
  };

  const standard = [null, ...Object.values(STANDARD_ENCODING), ...MORE_STRINGS];
  const nameOf = (sid) => (sid < STANDARD_STRINGS ? standard[sid] : String.fromCharCode(...(strings.items[sid - STANDARD_STRINGS] ?? [])));
  const glyphs = new Map();
  const note = (gid, id) => {
    const key = keyed ? id : nameOf(id);
    if (key) glyphs.set(key, gid);
  };
  const charset = top.get(15)?.[0] ?? 0;
  const offsets = [15, 16, 17, 1236, 1237].map((key) => top.get(key)?.[0] ?? 0);
  // Operators of the Top DICT (#5176, table 9)
  const known = (op) => op <= 5 || (op >= 13 && op <= 18) || (op >= 1200 && op <= 1208) || (op >= 1220 && op <= 1223) || (op >= 1230 && op <= 1238);
  const complete = [...top.keys()].every(known) && offsets.every((at) => at >= 0 && at < d.length)
    && parts.map((dict) => dict.get(18) ?? [0, 0]).every(([size, off]) => size >= 0 && off >= 0 && off + size <= d.length);
  if (charset <= 2) {
    // Predefined: ISOAdobe has the standard strings in their order.
    if (charset === 0) for (let gid = 1; gid < charStrings.length; gid++) note(gid, gid);
  } else {
    const format = d[charset];
    for (let gid = 1, at = charset + 1; gid < charStrings.length && at + 1 < d.length;) {
      const first = u16(d, at);
      const left = format === 0 ? 0 : format === 1 ? d[at + 2] : u16(d, at + 2);
      for (let i = 0; i <= left && gid < charStrings.length; i++, gid++) note(gid, first + i);
      at += 2 + format;
    }
  }
  return {
    keyed,
    // Each glyph but the first has a name or number and a program.
    sound: complete && glyphs.size === charStrings.length - 1 && charStrings.every((code) => code.length > 0),
    unitsPerEm: Math.round(1 / ((top.get(1207) ?? parts[0].get(1207))?.[0] || 0.001)),
    count: charStrings.length,
    glyphs,
    encoding: () => cffEncoding(d, top.get(16)?.[0] ?? 0, glyphs, nameOf),
    outline: (gid) => {
      if (!charStrings[gid]) return null;
      const { priv, subrs } = privates[partOf(gid)] ?? { priv: new Map(), subrs: [] };
      const metrics = {};
      const path = type2(charStrings[gid], subrs, gsubrs, metrics);
      return { path, advance: metrics.width === undefined ? priv.get(20)?.[0] ?? 0 : (priv.get(21)?.[0] ?? 0) + metrics.width };
    },
  };
}

/**
 * Reads the encoding of a CFF font (#5176, 12).
 * @param {Uint8Array} d CFF data.
 * @param {number} at Its offset; 0 for StandardEncoding, 1 for the one of expert fonts, which is not known here.
 * @param {Map<string|number, number>} glyphs Name → glyph number.
 * @param {(sid: number) => string|undefined} nameOf Gives the string of a number.
 * @returns {string[]} Names by code.
 */
function cffEncoding(d, at, glyphs, nameOf) {
  if (at <= 1) return at ? [] : STANDARD_ENCODING;
  const names = [...glyphs].reduce((list, [name, gid]) => { list[gid] = name; return list; }, []);
  const out = [];
  let gid = 1;
  let pos = at + 2;
  for (let i = d[at + 1]; i > 0; i--) {
    const first = d[pos++];
    for (let left = d[at] & 127 ? d[pos++] : 0, code = first; left >= 0; left--) out[code++] = names[gid++];
  }
  // Codes of glyphs that have several
  if (d[at] & 128) for (let i = d[pos++]; i > 0; i--, pos += 3) out[d[pos]] = nameOf(u16(d, pos + 1));
  return out;
}

/**
 * Runs a Type 2 charstring.
 * @param {Uint8Array} code Charstring.
 * @param {Uint8Array[]} subrs Local subroutines.
 * @param {Uint8Array[]} gsubrs Global subroutines.
 * @param {{width?: number}} [metrics] Gets the width that the charstring gives, relative to nominalWidthX.
 * @returns {Array<Array<string|number>>} Path.
 */
function type2(code, subrs, gsubrs, metrics = {}) {
  const path = [];
  const stack = [];
  let x = 0;
  let y = 0;
  let stems = 0;
  let open = false;
  let widthDone = false;
  const moveTo = (dx, dy) => {
    if (open) path.push(['Z']);
    x += dx; y += dy;
    path.push(['M', x, y]);
    open = true;
  };
  const lineTo = (dx, dy) => { x += dx; y += dy; path.push(['L', x, y]); };
  const curveTo = (a, b, c, e, f, g) => {
    const x1 = x + a; const y1 = y + b; const x2 = x1 + c; const y2 = y1 + e;
    x = x2 + f; y = y2 + g;
    path.push(['C', x1, y1, x2, y2, x, y]);
  };
  // The first stack-clearing operator may carry the advance width first (an extra operand).
  const width = (expectEven) => {
    if (!widthDone) { widthDone = true; if (stack.length && (stack.length % 2 === 1) === expectEven) metrics.width = stack.shift(); }
  };
  let depth = 0;
  const run = (cs) => {
    if (++depth > 10) return true;
    for (let i = 0; i < cs.length;) {
      const b = cs[i];
      if (b >= 32) {
        if (b <= 246) { stack.push(b - 139); i++; }
        else if (b <= 250) { stack.push((b - 247) * 256 + cs[i + 1] + 108); i += 2; }
        else if (b <= 254) { stack.push(-(b - 251) * 256 - cs[i + 1] - 108); i += 2; }
        else { stack.push(((cs[i + 1] << 24) | (cs[i + 2] << 16) | (cs[i + 3] << 8) | cs[i + 4]) / 65536); i += 5; }
        continue;
      }
      if (b === 28) { stack.push(s16(cs, i + 1)); i += 3; continue; }
      i++;
      switch (b) {
        case 1: case 3: case 18: case 23: // hstem, vstem, hstemhm, vstemhm
          width(true); stems += stack.length >> 1; stack.length = 0; break;
        case 19: case 20: // hintmask, cntrmask (implicit vstem)
          width(true); stems += stack.length >> 1; stack.length = 0; i += (stems + 7) >> 3; break;
        case 21: width(true); moveTo(stack[0], stack[1]); stack.length = 0; break;
        case 22: width(false); moveTo(stack[0], 0); stack.length = 0; break;
        case 4: width(false); moveTo(0, stack[0]); stack.length = 0; break;
        case 5: for (let k = 0; k + 1 < stack.length; k += 2) lineTo(stack[k], stack[k + 1]); stack.length = 0; break;
        case 6: case 7: { // hlineto, vlineto: alternating
          let h = b === 6;
          for (const v of stack) { if (h) lineTo(v, 0); else lineTo(0, v); h = !h; }
          stack.length = 0;
          break;
        }
        case 8: for (let k = 0; k + 5 < stack.length; k += 6) curveTo(...stack.slice(k, k + 6)); stack.length = 0; break;
        case 24: { // rcurveline
          let k = 0;
          for (; k + 6 < stack.length - 1; k += 6) curveTo(...stack.slice(k, k + 6));
          lineTo(stack[k], stack[k + 1]);
          stack.length = 0;
          break;
        }
        case 25: { // rlinecurve
          let k = 0;
          for (; k + 2 <= stack.length - 6; k += 2) lineTo(stack[k], stack[k + 1]);
          curveTo(...stack.slice(k, k + 6));
          stack.length = 0;
          break;
        }
        case 26: { // vvcurveto
          let k = 0;
          let dx1 = 0;
          if (stack.length % 4 === 1) dx1 = stack[k++];
          for (; k + 3 < stack.length; k += 4) { curveTo(dx1, stack[k], stack[k + 1], stack[k + 2], 0, stack[k + 3]); dx1 = 0; }
          stack.length = 0;
          break;
        }
        case 27: { // hhcurveto
          let k = 0;
          let dy1 = 0;
          if (stack.length % 4 === 1) dy1 = stack[k++];
          for (; k + 3 < stack.length; k += 4) { curveTo(stack[k], dy1, stack[k + 1], stack[k + 2], stack[k + 3], 0); dy1 = 0; }
          stack.length = 0;
          break;
        }
        case 30: case 31: { // vhcurveto, hvcurveto: alternating start direction
          let h = b === 31;
          for (let k = 0; k + 3 < stack.length; k += 4) {
            const last = k + 8 > stack.length ? (stack[k + 4] ?? 0) : 0;
            if (h) curveTo(stack[k], 0, stack[k + 1], stack[k + 2], last, stack[k + 3]);
            else curveTo(0, stack[k], stack[k + 1], stack[k + 2], stack[k + 3], last);
            h = !h;
          }
          stack.length = 0;
          break;
        }
        case 10: case 29: { // callsubr, callgsubr
          const list = b === 10 ? subrs : gsubrs;
          const sub = list[stack.pop() + bias(list.length)];
          if (sub && run(sub)) return true;
          break;
        }
        case 11: depth--; return false; // return
        case 14: // endchar
          width(true);
          if (open) path.push(['Z']);
          open = false;
          return true;
        case 12: {
          const e = cs[i++];
          const s = stack;
          if (e === 35) { curveTo(s[0], s[1], s[2], s[3], s[4], s[5]); curveTo(s[6], s[7], s[8], s[9], s[10], s[11]); } // flex
          else if (e === 34) { curveTo(s[0], 0, s[1], s[2], s[3], 0); curveTo(s[4], 0, s[5], -s[2], s[6], 0); } // hflex
          else if (e === 36) { curveTo(s[0], s[1], s[2], s[3], s[4], 0); curveTo(s[5], 0, s[6], s[7], s[8], -(s[1] + s[3] + s[7])); } // hflex1
          else if (e === 37) { // flex1
            const x0 = x; const y0 = y;
            const ddx = s[0] + s[2] + s[4] + s[6] + s[8];
            const ddy = s[1] + s[3] + s[5] + s[7] + s[9];
            curveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
            const horizontal = Math.abs(ddx) > Math.abs(ddy);
            curveTo(s[6], s[7], s[8], s[9], horizontal ? s[10] : x0 - x - s[6] - s[8], horizontal ? y0 - y - s[7] - s[9] : s[10]);
          }
          stack.length = 0;
          break;
        }
        default: stack.length = 0;
      }
    }
    depth--;
    return false;
  };
  run(code);
  if (open) path.push(['Z']);
  return path;
}
