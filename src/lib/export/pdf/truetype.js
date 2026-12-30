/**
 * TrueType font files with only the glyphs used (OpenType specification: glyf, head, hhea, hmtx, loca,
 * maxp), made from outlines, whatever kind of font these come from (after afpkit,
 * crates/afpkit-raster/src/truetype.rs and crates/afpkit-pdf/src/font/truetype.rs).
 *
 * Outlines use the path commands of foca/type1.js: ['M', x, y], ['L', x, y],
 * ['C', x1, y1, x2, y2, x, y], ['Z'], in font units with y up.
 */

/** Largest distance between a cubic curve and the quadratic ones that replace it, in font units. */
const TOLERANCE = 0.125;
/** Most halvings of a curve; stops outlines with absurd coordinates. */
const MAX_DEPTH = 8;
/** Largest distance of a point from the origin, so that distances of two points fit into 16 bits. */
const MAX_POSITION = 16383;
/**
 * Units per em up to which the units of a font are divided, because its cubic curves are only
 * approximated. Fonts of 2048 units, as most TrueType fonts have, stay as they are.
 */
const FINE_UNITS = 4096;
/** Value that makes the checksum of a font file right. */
const CHECKSUM = 0xb1b0afba;

/**
 * Replaces a cubic curve by quadratic ones. The quadratic curve with the control point
 * (3c1 − p0 + 3c2 − p3) / 4 deviates by at most √3/36 · |p3 − 3c2 + 3c1 − p0|; the curve is halved
 * until that is small enough. A curve that was quadratic once comes back unchanged.
 * @param {[number, number][]} curve Start, two control points, end.
 * @param {number} [depth] Halvings so far.
 * @returns {[number, number, number, number][]} Control point and end of each quadratic curve.
 */
export function quadratics([p0, c1, c2, p3], depth = 0) {
  const third = (k) => p3[k] - 3 * c2[k] + 3 * c1[k] - p0[k];
  if ((third(0) ** 2 + third(1) ** 2) / 432 <= TOLERANCE ** 2 || depth === MAX_DEPTH) {
    const control = (k) => (3 * c1[k] - p0[k] + 3 * c2[k] - p3[k]) / 4;
    return [[control(0), control(1), p3[0], p3[1]]];
  }
  const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [a, b, c] = [middle(p0, c1), middle(c1, c2), middle(c2, p3)];
  const [d, e] = [middle(a, b), middle(b, c)];
  const center = middle(d, e);
  return [...quadratics([p0, a, d, center], depth + 1), ...quadratics([center, e, c, p3], depth + 1)];
}

/**
 * Turns a path into TrueType contours.
 * @param {any[][]} path Path commands.
 * @param {number} scale Units of the target font per unit of the path.
 * @returns {{x: number, y: number, on: boolean}[][]} Contours (closed; whole units).
 */
function contoursOf(path, scale) {
  const contours = [];
  let points = null;
  let at = [0, 0];
  const to = (x, y) => [x * scale, y * scale];
  const add = ([x, y], on) => {
    if (!points) contours.push(points = [{ x: at[0], y: at[1], on: true }]);
    points.push({ x, y, on });
  };
  for (const c of path) {
    if (c[0] === 'M') {
      at = to(c[1], c[2]);
      contours.push(points = [{ x: at[0], y: at[1], on: true }]);
    } else if (c[0] === 'L') {
      const end = to(c[1], c[2]);
      add(end, true);
      at = end;
    } else if (c[0] === 'C') {
      const end = to(c[5], c[6]);
      for (const [cx, cy, x, y] of quadratics([at, to(c[1], c[2]), to(c[3], c[4]), end])) {
        add([cx, cy], false);
        add([x, y], true);
      }
      at = end;
    } else if (c[0] === 'Z' && points) {
      at = [points[0].x, points[0].y];
      points = null;
    }
  }
  return contours.map(tidy).filter((c) => c.length > 1);
}

/**
 * Rounds the points of a closed contour and leaves out superfluous ones: the end that repeats the
 * start, equal neighbours, and points in the middle of two control points, which are implied.
 * @param {{x: number, y: number, on: boolean}[]} points Points.
 * @returns {{x: number, y: number, on: boolean}[]} Points in whole units.
 */
function tidy(points) {
  const first = points[0];
  const last = points[points.length - 1];
  const near = (a, b) => Math.abs(a - b) < 0.01;
  if (points.length > 1 && last.on && near(first.x, last.x) && near(first.y, last.y)) points = points.slice(0, -1);
  const n = points.length;
  const whole = (v) => Math.max(-MAX_POSITION, Math.min(MAX_POSITION, Math.round(v) || 0));
  const out = [];
  points.forEach((p, i) => {
    const before = points[(i + n - 1) % n];
    const after = points[(i + 1) % n];
    if (p.on && n > 2 && !before.on && !after.on && near(p.x, (before.x + after.x) / 2) && near(p.y, (before.y + after.y) / 2)) return;
    const q = { x: whole(p.x), y: whole(p.y), on: p.on };
    const prev = out[out.length - 1];
    if (!prev || prev.x !== q.x || prev.y !== q.y || prev.on !== q.on) out.push(q);
  });
  return out;
}

/**
 * Writes 16-bit numbers, high byte first.
 * @param {number[]} values Numbers, also negative ones.
 * @returns {number[]} Bytes.
 */
function words(values) {
  return values.flatMap((v) => [(v >> 8) & 0xff, v & 0xff]);
}

/**
 * Encodes a glyph as in the glyf table.
 * @param {any[][]} path Path commands.
 * @param {number} scale Units of the target font per unit of the path.
 * @returns {{data: number[], bounds: [number, number, number, number], points: number, contours: number}}
 *   Data (none for a blank), box (left, bottom, right, top), numbers of points and contours.
 */
export function encodeGlyph(path, scale) {
  const contours = contoursOf(path, scale);
  const points = contours.flat();
  if (!points.length || points.length > 65535 || contours.length > 32767) return { data: [], bounds: [0, 0, 0, 0], points: 0, contours: 0 };
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) {
    bounds[0] = Math.min(bounds[0], p.x);
    bounds[1] = Math.min(bounds[1], p.y);
    bounds[2] = Math.max(bounds[2], p.x);
    bounds[3] = Math.max(bounds[3], p.y);
  }
  let end = -1;
  const ends = contours.map((c) => { end += c.length; return end; });
  const [flags, xs, ys] = [[], [], []];
  let [x, y] = [0, 0];
  // Flags: on the curve X'01', short X X'02' and Y X'04', repeated X'08', X X'10' and Y X'20' same or positive.
  const delta = (d, bytes, short, same) => {
    if (d === 0) return same;
    if (Math.abs(d) < 256) { bytes.push(Math.abs(d)); return short | (d > 0 ? same : 0); }
    bytes.push((d >> 8) & 0xff, d & 0xff);
    return 0;
  };
  for (const p of points) {
    flags.push((p.on ? 1 : 0) | delta(p.x - x, xs, 0x02, 0x10) | delta(p.y - y, ys, 0x04, 0x20));
    [x, y] = [p.x, p.y];
  }
  const packed = [];
  for (let i = 0; i < flags.length;) {
    let run = 1;
    while (run < 256 && flags[i + run] === flags[i]) run++;
    if (run > 1) packed.push(flags[i] | 0x08, run - 1); else packed.push(flags[i]);
    i += run;
  }
  const data = words([contours.length, ...bounds, ...ends, 0]);
  for (const part of [packed, xs, ys]) for (const b of part) data.push(b);
  while (data.length % 4) data.push(0);
  return { data, bounds, points: points.length, contours: contours.length };
}

/**
 * Adds bytes as 32-bit numbers (checksum of a table).
 * @param {Uint8Array} d Bytes, a multiple of four.
 * @returns {number} Sum modulo 2^32.
 */
function checksum(d) {
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum = (sum + ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3])) >>> 0;
  return sum;
}

/**
 * A font file that gets glyphs. Glyph 0, for missing characters, is empty and never shown.
 */
export class TrueTypeFont {
  /**
   * Begins a font.
   * @param {number} sourceUnits Units per em of the outlines.
   */
  constructor(sourceUnits) {
    this.sourceUnits = sourceUnits > 0 ? sourceUnits : 1000;
    /** Units per em: at least 1000, so that widths can be given in thousandths (ISO 19005-2, 6.2.11.5). */
    this.units = this.sourceUnits >= 1000 && this.sourceUnits <= 16384 && Number.isInteger(this.sourceUnits)
      ? this.sourceUnits * (this.sourceUnits < 2000 ? Math.floor(FINE_UNITS / this.sourceUnits) : 1) : 2000;
    this.glyphs = [encodeGlyph([], 1)];
    this.advances = [0];
  }

  /**
   * Adds a glyph.
   * @param {any[][]} path Outline.
   * @param {number} advance Advance in units of the outline.
   * @returns {{gid: number, width: number}} Glyph number, and its advance in thousandths of the em as the
   *   file has it.
   */
  add(path, advance) {
    const scale = this.units / this.sourceUnits;
    const whole = Math.max(0, Math.min(65535, Math.round(advance * scale) || 0));
    this.glyphs.push(encodeGlyph(path, scale));
    this.advances.push(whole);
    return { gid: this.glyphs.length - 1, width: (whole * 1000) / this.units };
  }

  /**
   * Box around all glyphs.
   * @returns {[number, number, number, number]} Left, bottom, right, top in font units.
   */
  get bounds() {
    const out = [0, 0, 0, 0];
    for (const { bounds: b } of this.glyphs) {
      out[0] = Math.min(out[0], b[0]);
      out[1] = Math.min(out[1], b[1]);
      out[2] = Math.max(out[2], b[2]);
      out[3] = Math.max(out[3], b[3]);
    }
    return out;
  }

  /**
   * Ascent and descent, with the usual values at least: some viewers find no text in a font without a
   * descent, as one of digits only would be.
   * @returns {[number, number]} Font units.
   */
  get heights() {
    const [, bottom, , top] = this.bounds;
    return [Math.max(top, Math.round(this.units * 0.8)), Math.min(bottom, Math.round(this.units * -0.2))];
  }

  /**
   * Writes the font file.
   * @returns {Uint8Array} File.
   */
  bytes() {
    const count = this.glyphs.length;
    const box = this.bounds;
    const [ascent, descent] = this.heights;
    const outlines = [];
    const loca = [0, 0, 0, 0];
    let at = 0;
    for (const { data } of this.glyphs) {
      outlines.push(data);
      at += data.length;
      loca.push((at >>> 24) & 0xff, (at >>> 16) & 0xff, (at >>> 8) & 0xff, at & 0xff);
    }
    // Some programs take a table without data for a missing one.
    const glyf = new Uint8Array(Math.max(4, at));
    let pos = 0;
    for (const data of outlines) { glyf.set(data, pos); pos += data.length; }
    const zeros = (n) => new Array(n).fill(0);
    const most = (key) => this.glyphs.reduce((m, g) => Math.max(m, g[key]), 0);
    const tables = [
      ['glyf', glyf],
      // Version, revision, checksum, magic number, flags, units, times; box, style, smallest size,
      // direction, long offsets, glyph format
      ['head', [...words([1, 0, 1, 0, 0, 0, 0x5f0f, 0x3cf5, 0, this.units]), ...zeros(16), ...words([...box, 0, 6, 2, 1, 0])]],
      ['hhea', [...words([1, 0, ascent, descent, 0, this.advances.reduce((a, b) => Math.max(a, b), 0), box[0], 0, box[2], 1]), ...zeros(14), ...words([count])]],
      ['hmtx', this.glyphs.flatMap((g, i) => words([this.advances[i], g.bounds[0]]))],
      ['loca', loca],
      ['maxp', [...words([1, 0, count, most('points'), most('contours'), 0, 0, 1]), ...zeros(16)]],
    ].map(([tag, data]) => {
      const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
      padded.set(data);
      return { tag, data: padded, length: data.length };
    });
    const start = 12 + 16 * tables.length;
    const out = new Uint8Array(tables.reduce((n, t) => n + t.data.length, start));
    const view = new DataView(out.buffer);
    // Version 1.0, number of tables, search range, entry selector, range shift
    out.set(words([1, 0, tables.length, 64, 2, 32]));
    let offset = start;
    let headAt = 0;
    tables.forEach((t, i) => {
      const entry = 12 + 16 * i;
      for (let k = 0; k < 4; k++) out[entry + k] = t.tag.charCodeAt(k);
      view.setUint32(entry + 4, checksum(t.data));
      view.setUint32(entry + 8, offset);
      view.setUint32(entry + 12, t.length);
      out.set(t.data, offset);
      if (t.tag === 'head') headAt = offset;
      offset += t.data.length;
    });
    view.setUint32(headAt + 8, (CHECKSUM - checksum(out)) >>> 0);
    return out;
  }
}
