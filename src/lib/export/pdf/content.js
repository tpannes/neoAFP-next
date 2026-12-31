/**
 * Content of PDF pages (ISO 32000-1, 7.8, 8, 9): turns the items of a render model (the display list
 * the canvas draws, see render/page-renderer.js) into the operators of content streams.
 *
 * All numbers are page units (1/1440 inch, y down): a matrix at the start of each page turns them into
 * points. Overlays and page segments become form XObjects of their own, so that equal ones are in the
 * file once. Preprinted form overlays are drawn as a group that is multiplied with the page, as on the
 * canvas (MO:DCA "Preprinted Form Overlay (PFO) Mixing").
 */

import { PATTERN_TILES, PATTERN_PEL } from '../../goca/patterns.js';
import { gradientStops, linearRange, radialRange } from '../../goca/gradients.js';
import { rotatedOrigin, layOutWords } from '../../render/text-layout.js';
import { colorOperator, num, nums, rgbOf, textString } from './syntax.js';
import { searchable } from './fonts.js';

/** Thinnest line in page units: 1/600 inch, so that lines do not vanish when the PDF is printed. */
const MIN_LINE = 2.4;
/** Distance in page units between a glyph and its place that is not corrected. */
const TOLERANCE = 0.5;
/** Most bytes of a string (annex C.2: 32,767), in glyphs of two bytes. */
const MOST_CODES = 16000;
/** Sets what the operators here change back to what a page begins with (8.4.1). */
const INITIAL_STATE = '0 g 0 G 1 w 0 J 0 j []0 d';
const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

/**
 * Multiplies two matrices: first `a`, then `b`.
 * @param {number[]} a Matrix [a b c d e f].
 * @param {number[]} b Matrix.
 * @returns {number[]} Product.
 */
export function multiply(a, b) {
  return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
}

/**
 * Turns placeholders of missing objects and the signs of encrypted ones into plain items, as the canvas
 * draws them.
 * @param {object} item Item of type 'placeholder' or 'encrypted'.
 * @returns {object[]} Paths and glyph runs.
 */
export function signItems(item) {
  const { x, y, width, height } = item.rect;
  const box = [['M', x, y], ['L', x + width, y], ['L', x + width, y + height], ['L', x, y + height], ['Z']];
  const path = (commands, more) => ({ type: 'path', commands, fill: null, stroke: null, lineWidth: 0, clip: item.clip ?? item.rect, ...more });
  const label = (text, left, base, size, room, color) => {
    // One word, so that it is narrowed as a whole when it is too long.
    const chars = [...String(text)].map((c) => (c === ' ' ? '\u00a0' : c));
    const step = Math.max(0, Math.min(size * 0.6, (room - size * 0.5) / Math.max(1, chars.length - 1)));
    return { type: 'glyphRun', x: left, y: base, rotation: 0, color, font: { kind: 'substitute', family: 'sans-serif', size }, chars, text: chars.join(''), dx: chars.map((_, i) => i * step) };
  };
  if (item.type === 'placeholder') {
    const hatch = [];
    for (let d = -height; d < width; d += 180) hatch.push(['M', x + d, y + height], ['L', x + d + height, y]);
    return [
      path(box, { fill: '#d97706', opacity: 0.08 }),
      ...(hatch.length ? [path(hatch, { stroke: '#d97706', lineWidth: 10, opacity: 0.25, clip: item.rect })] : []),
      path(box, { stroke: '#d97706', lineWidth: 10, clip: null }),
      label(item.resourceName ?? item.reason, x + 40, y + 160, 120, Math.max(width - 80, 200), '#92400e'),
    ];
  }
  const out = [];
  if (item.shade) out.push(path(box, { fill: '#64748b', opacity: 0.25 }));
  if (item.outline) out.push(path(box, { stroke: '#475569', lineWidth: Math.max(4, Math.min(width, height) / 100) }));
  let top = y;
  if (item.icon) {
    const s = Math.min(width, height) / 3;
    const [ix, iy] = [x + s * 0.2, y + s * 0.2];
    const [cx, cy, r] = [ix + s / 2, iy + s * 0.4, s * 0.25];
    const k = r * 0.5523;
    out.push(path([['M', cx - r, cy], ['C', cx - r, cy - k, cx - k, cy - r, cx, cy - r], ['C', cx + k, cy - r, cx + r, cy - k, cx + r, cy]], { stroke: '#475569', lineWidth: s * 0.1 }));
    const [l, t, rr, b] = [ix + s * 0.15, cy, ix + s * 0.85, cy + s * 0.55];
    out.push(path([['M', l, t], ['L', rr, t], ['L', rr, b], ['L', l, b], ['Z']], { fill: '#475569' }));
    top = iy + s;
  }
  if (item.text) {
    const size = Math.min(height / 4, (height - (top - y)) * 0.8);
    if (size > 0) out.push(label(item.text, x + width * 0.05, Math.min(top + size * 1.2, y + height), size, width * 0.9, '#1e293b'));
  }
  return out;
}

/** Operators of a content stream with the resources they name. */
class Stream {
  /**
   * Begins a stream.
   * @param {number[]} base Matrix from page units to the initial space of the stream, for patterns (8.7.3.1).
   */
  constructor(base) {
    this.base = base;
    this.ops = [];
    /** @type {Record<string, Map<string, string>>} Resources by kind (7.8.3): name → value. */
    this.resources = {};
    this.state = {};
    this.stack = [];
  }

  /**
   * Names an object of the file.
   * @param {string} kind Kind of resource, e.g. 'XObject'.
   * @param {string} prefix Prefix of its name.
   * @param {number} ref Object number, which makes the name: equal streams name it equally.
   * @returns {string} Name.
   */
  use(kind, prefix, ref) {
    const name = `/${prefix}${ref}`;
    (this.resources[kind] ??= new Map()).set(name, `${ref} 0 R`);
    return name;
  }

  /**
   * Writes an operator that sets something, unless it is set already.
   * @param {string} key What is set.
   * @param {string} op Operator with operands.
   * @returns {void}
   */
  set(key, op) {
    if (this.state[key] === op) return;
    this.state[key] = op;
    this.ops.push(op);
  }

  /** Keeps the graphics state (8.4.2). */
  save() {
    this.ops.push('q');
    this.stack.push({ ...this.state });
  }

  /** Goes back to the state kept last. */
  restore() {
    this.ops.push('Q');
    this.state = this.stack.pop();
  }

  /**
   * Sets the opacity of what follows (11.6.4.4).
   * @param {number} value 0–1.
   * @returns {void}
   */
  opacity(value) {
    if (this.state.opacity === undefined && value === 1) return;
    const name = `/A${Math.round(value * 1000)}`;
    (this.resources.ExtGState ??= new Map()).set(name, `<</ca ${num(value, 3)}/CA ${num(value, 3)}>>`);
    this.set('opacity', `${name} gs`);
  }

  /**
   * The resource dictionary.
   * @returns {string} Dictionary.
   */
  dictionary() {
    const kinds = Object.keys(this.resources).sort();
    return `<<${kinds.map((k) => `/${k}<<${[...this.resources[k]].sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, v]) => `${n} ${v}`).join('')}>>`).join('')}>>`;
  }
}

/**
 * Writes render items as page content.
 */
export class ContentWriter {
  /**
   * Creates a writer for the pages of a file.
   * @param {{file: import('./file.js').PdfFile, fonts: import('./fonts.js').PdfFonts,
   *   typefaces: import('./typefaces.js').Typefaces, images: import('./images.js').PdfImages,
   *   failed: (item: object, reason: string) => void, drawn?: (item: object, reason: string) => void}} parts Parts
   *   of the file; `failed` is told what could not be written, `drawn` which pages of embedded PDFs became
   *   images.
   */
  constructor(parts) {
    Object.assign(this, parts);
  }

  /**
   * Adds a page.
   * @param {{widthUnits: number, heightUnits: number, items: object[]}} model Render model.
   * @returns {Promise<void>} Resolves when the page is handed to the file.
   */
  async page(model) {
    // A page of PDF/A has at least 3 points (ISO 19005-2, 6.1.13); smaller ones get blank paper.
    const least = this.file.archive ? 60 : 1;
    const [width, height] = [Math.max(least, model.widthUnits), Math.max(least, model.heightUnits)];
    // A page has at most 14,400 units of default space (annex C.2); larger ones get larger units.
    const unit = Math.max(1, Math.ceil(Math.max(width, height) / 20 / 14400));
    const k = 0.05 / unit;
    const base = [k, 0, 0, -k, 0, height * k];
    const items = model.items.flatMap((i) => (i.type === 'placeholder' || i.type === 'encrypted' ? signItems(i).map((sign) => ({ ...i, ...sign })) : [i]));
    this.size = [width, height];
    await this.typefaces.prepare(items.filter((i) => i.type === 'glyphRun'));
    const s = new Stream(base);
    s.ops.push(`${nums(base, 8)} cm`);
    await this.#items(s, items);
    const contents = this.file.stream('', s.ops.join('\n'));
    this.file.page(`/MediaBox[0 0 ${num(width * k)} ${num(height * k)}]${unit > 1 ? `/UserUnit ${unit}` : ''}/Contents ${contents} 0 R/Resources${s.dictionary()}`
      + '/Group<</S/Transparency/CS/DeviceRGB>>');
  }

  /**
   * Writes items in their order; what belongs to one overlay or page segment becomes a form.
   * @param {Stream} s Stream.
   * @param {object[]} items Items.
   * @returns {Promise<void>} Resolves when written.
   */
  async #items(s, items) {
    const groupOf = (item) => {
      if (item.blend === 'multiply') return 'multiply';
      if (item.pmcOverlay || item.mediumOverlay) return `form ${item.pmcOverlay ?? item.mediumOverlay}`;
      const from = item.via?.[0];
      return from?.type === 'overlay' || from?.type === 'pageSegment' ? `${from.type} ${from.fileId} ${from.row}` : null;
    };
    for (let i = 0; i < items.length;) {
      const group = groupOf(items[i]);
      let end = i + 1;
      if (group) while (end < items.length && groupOf(items[end]) === group) end++;
      if (group) await this.#form(s, items.slice(i, end), group === 'multiply');
      else await this.#item(s, items[i]);
      i = end;
    }
  }

  /**
   * Writes items as a form XObject (8.10) and paints it.
   * @param {Stream} s Stream.
   * @param {object[]} items Items.
   * @param {boolean} blend Mix the form as a whole with the page by multiplication (11.3.5, 11.6.6).
   * @returns {Promise<void>} Resolves when written.
   */
  async #form(s, items, blend) {
    const inner = new Stream([1, 0, 0, 1, 0, 0]);
    for (const item of items) await this.#item(inner, item);
    if (!inner.ops.length) return;
    const group = blend ? '/Group<</S/Transparency/CS/DeviceRGB/I true>>' : '';
    const ref = this.file.shared(`/Type/XObject/Subtype/Form/BBox[0 0 ${nums(this.size)}]/Resources${inner.dictionary()}${group}`, inner.ops.join('\n'));
    const name = s.use('XObject', 'X', ref);
    s.save();
    if (blend) {
      (s.resources.ExtGState ??= new Map()).set('/Multiply', '<</BM/Multiply>>');
      s.ops.push('/Multiply gs');
    }
    // A form begins with the state it is painted in; its operators rely on the initial one.
    s.opacity(1);
    s.ops.push(INITIAL_STATE, `${name} Do`);
    s.restore();
  }

  /**
   * Writes one item, inside its clip rectangle if it has one. An item that cannot be written is left out.
   * @param {Stream} s Stream.
   * @param {object} item Item.
   * @returns {Promise<void>} Resolves when written.
   */
  async #item(s, item) {
    const [length, depth, state] = [s.ops.length, s.stack.length, { ...s.state }];
    try {
      if (item.clip) {
        const { x, y, width, height } = item.clip;
        s.save();
        s.ops.push(`${nums([x, y, width, height])} re W n`);
      }
      if (item.type === 'glyphRun') this.#text(s, item);
      else if (item.type === 'rule') this.#rule(s, item);
      else if (item.type === 'path') await this.#path(s, item);
      else if (item.type === 'image' || item.type === 'pdf') await this.#image(s, item);
      if (item.clip) s.restore();
    } catch (error) {
      s.ops.length = length;
      s.stack.length = depth;
      s.state = state;
      this.failed(item, String(error?.message ?? error));
    }
  }

  /**
   * Writes a line of text or a rule of the text.
   * @param {Stream} s Stream.
   * @param {{x1: number, y1: number, x2: number, y2: number, thickness: number, color: string}} r Rule.
   * @returns {void}
   */
  #rule(s, r) {
    s.opacity(1);
    this.#line(s, r.color, r.thickness);
    s.ops.push(`${nums([r.x1, r.y1])} m ${nums([r.x2, r.y2])} l S`);
  }

  /**
   * Sets color and shape of lines (8.4.3).
   * @param {Stream} s Stream.
   * @param {string} color Color.
   * @param {number} width Width.
   * @param {{cap?: string, join?: string, dash?: number[]|null, dashOffset?: number}} [shape] Shape of
   *   ends, corners and dashes.
   * @returns {void}
   */
  #line(s, color, width, { cap = 'butt', join = 'miter', dash = null, dashOffset = 0 } = {}) {
    s.set('stroke', colorOperator(color, true));
    s.set('width', `${num(Math.max(width, MIN_LINE))} w`);
    s.set('cap', `${CAPS[cap] ?? 0} J`);
    s.set('join', `${JOINS[join] ?? 0} j`);
    // Dashes of length zero only are not allowed.
    s.set('dash', dash?.some((d) => d > 0) ? `[${nums(dash)}]${num(dashOffset)} d` : '[]0 d');
  }

  /**
   * Writes the operators of a path (8.5.2).
   * @param {any[][]} commands Path commands.
   * @returns {string} Operators.
   */
  #commands(commands) {
    let [px, py] = [0, 0];
    let [sx, sy] = [0, 0];
    const out = [];
    for (const c of commands) {
      if (c[0] === 'Z') {
        out.push('h');
        [px, py] = [sx, sy];
        continue;
      }
      // A path has to begin with a move.
      if (!out.length && c[0] !== 'M') { out.push(`${nums(c.slice(-2))} m`); [sx, sy] = c.slice(-2); }
      if (c[0] === 'M') [sx, sy] = [c[1], c[2]];
      if (c[0] === 'Q') {
        // The same curve with two control points
        out.push(`${nums([px + ((c[1] - px) * 2) / 3, py + ((c[2] - py) * 2) / 3, c[3] + ((c[1] - c[3]) * 2) / 3, c[4] + ((c[2] - c[4]) * 2) / 3, c[3], c[4]])} c`);
      } else out.push(`${nums(c.slice(1))} ${{ M: 'm', L: 'l', C: 'c' }[c[0]]}`);
      [px, py] = c.slice(-2);
    }
    return out.join(' ');
  }

  /**
   * Writes a path: filled with a color, pattern or gradient, stroked, or both.
   * @param {Stream} s Stream.
   * @param {object} p Path item, see CanvasRenderer.
   * @returns {Promise<void>} Resolves when written.
   */
  async #path(s, p) {
    if (!p.commands.length || (!p.fill && !p.stroke)) return;
    const path = this.#commands(p.commands);
    const star = (p.fillRule ?? 'evenodd') === 'evenodd' ? '*' : '';
    s.opacity(p.opacity ?? 1);
    if (p.fill && p.gradient) {
      s.save();
      s.ops.push(`${path} W${star} n`);
      this.#gradient(s, p);
      s.restore();
    } else if (p.fill) {
      const pattern = p.tile ? await this.#tile(s, p.tile) : p.pattern && PATTERN_TILES[p.pattern] ? this.#pattern(s, PATTERN_TILES[p.pattern], p.fill) : null;
      if (pattern) s.set('fill', `/Pattern cs ${s.use('Pattern', 'P', pattern)} scn`);
      else s.set('fill', colorOperator(p.fill));
      if (!p.tile || pattern) s.ops.push(`${path} f${star}`);
    }
    if (p.stroke) {
      this.#line(s, p.stroke, p.lineWidth, { cap: p.lineCap, join: p.lineJoin ?? 'round', dash: p.dash, dashOffset: p.dashOffset });
      s.ops.push(`${path} S`);
    }
  }

  /**
   * Writes a tiling pattern (8.7.3).
   * @param {number} width Width of the cell.
   * @param {number} height Height of the cell.
   * @param {number[]} matrix From the cell to the initial space of the stream.
   * @param {Stream} cell Content of the cell.
   * @returns {number} Object number.
   */
  #cell(width, height, matrix, cell) {
    return this.file.shared(`/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 ${nums([width, height])}]/XStep ${num(width)}/YStep ${num(height)}`
      + `/Matrix[${nums(matrix, 6)}]/Resources${cell.dictionary()}`, cell.ops.join('\n'));
  }

  /**
   * A pattern of the GOCA default pattern set in a color; the background is left alone.
   * @param {Stream} s Stream that uses it.
   * @param {{width: number, height: number, rowBytes: number, bits: Uint8Array}} tile Tile.
   * @param {string} color Color.
   * @returns {number} Object number of the pattern.
   */
  #pattern(s, tile, color) {
    const cell = new Stream([1, 0, 0, 1, 0, 0]);
    cell.ops.push(colorOperator(color));
    for (let y = 0; y < tile.height; y++) {
      const on = (x) => x < tile.width && (tile.bits[y * tile.rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
      for (let x = 0; x < tile.width; x++) {
        if (!on(x)) continue;
        const from = x;
        while (on(x + 1)) x++;
        cell.ops.push(`${from} ${y} ${x + 1 - from} 1 re`);
      }
    }
    cell.ops.push('f');
    return this.#cell(tile.width, tile.height, multiply([PATTERN_PEL, 0, 0, PATTERN_PEL, 0, 0], s.base), cell);
  }

  /**
   * A GOCA custom pattern.
   * @param {Stream} s Stream that uses it.
   * @param {{width: number, height: number, items: object[], matrix: number[]}} tile Tile.
   * @returns {Promise<number|null>} Object number of the pattern, or null if it is empty.
   */
  async #tile(s, tile) {
    const cell = new Stream([1, 0, 0, 1, 0, 0]);
    for (const item of tile.items) await this.#item(cell, item);
    if (!cell.ops.length || !(tile.width > 0) || !(tile.height > 0)) return null;
    return this.#cell(tile.width, tile.height, multiply(tile.matrix, s.base), cell);
  }

  /**
   * Paints a GOCA gradient into the present clipping path, as an axial or radial shading (8.7.4.5). On a
   * side with the Outside value None nothing is painted beyond the gradient.
   * @param {Stream} s Stream.
   * @param {{commands: any[][], gradient: object}} p Path item.
   * @returns {void}
   */
  #gradient(s, p) {
    const g = p.gradient;
    const xs = [];
    const ys = [];
    for (const c of p.commands) for (let i = 1; i + 1 < c.length; i += 2) { xs.push(c[i]); ys.push(c[i + 1]); }
    const edges = (list) => list.reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
    const [[x0, x1], [y0, y1]] = [edges(xs), edges(ys)];
    let corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const linear = g.kind === 'linear';
    if (!linear) {
      // A radial gradient is drawn in its arc space, where its full arcs are circles.
      const [a, b, c, d, e, f] = g.matrix;
      const det = a * d - b * c;
      if (!det) return;
      corners = corners.map(([x, y]) => [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det]);
      s.ops.push(`${nums(g.matrix, 6)} cm`);
    }
    let [from, to] = linear ? linearRange(g.p0, g.p1, corners) : radialRange(g.c0, g.r0, g.c1, g.r1, corners);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return;
    if (g.outside[0] === 'none') from = 0;
    if (g.outside[1] === 'none') to = 1;
    const between = (a, b, t) => a + t * (b - a);
    const point = (a, b, t) => [between(a[0], b[0], t), between(a[1], b[1], t)];
    const at = (t) => (linear ? point(g.p0, g.p1, t) : [...point(g.c0, g.c1, t), Math.max(0, between(g.r0, g.r1, t))]);
    // The function with the colors by position (7.10.3, 7.10.4)
    const stops = gradientStops(g.stops, g.outside, from, to).filter((stop) => stop.color.startsWith('#'));
    const parts = [];
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].offset - stops[i - 1].offset < 1e-6) continue;
      parts.push({ end: stops[i].offset, body: `<</FunctionType 2/Domain[0 1]/N 1/C0[${nums(rgbOf(stops[i - 1].color), 4)}]/C1[${nums(rgbOf(stops[i].color), 4)}]>>` });
    }
    if (!parts.length) return;
    const colors = parts.length === 1 ? parts[0].body
      : `<</FunctionType 3/Domain[0 1]/Functions[${parts.map((q) => q.body).join('')}]/Bounds[${nums(parts.slice(0, -1).map((q) => q.end), 6)}]/Encode[${parts.map(() => '0 1').join(' ')}]>>`;
    const ref = this.file.sharedObject(`<</ShadingType ${linear ? 2 : 3}/ColorSpace/DeviceRGB/Coords[${nums([...at(from), ...at(to)], 4)}]/Function ${colors}`
      + `/Extend[${g.outside[0] !== 'none'} ${g.outside[1] !== 'none'}]>>`);
    s.ops.push(`${s.use('Shading', 'S', ref)} sh`);
  }

  /**
   * Writes an image, or the original page of an embedded PDF, into its rectangle, turned about the rectangle's
   * origin.
   * @param {Stream} s Stream.
   * @param {object} item Item of type 'image' or 'pdf'.
   * @returns {Promise<void>} Resolves when written.
   */
  async #image(s, item) {
    const image = await this.images.image(item);
    if (!image) throw new Error('the image cannot be shown');
    const { x, y, width, height } = item.rect;
    if (!width || !height) return;
    const rad = ((item.rotation ?? 0) * Math.PI) / 180;
    const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
    if (image.reason) this.drawn?.(item, image.reason);
    s.opacity(1);
    if (image.color) s.set('fill', colorOperator(image.color));
    s.save();
    // A page begins with the initial state. It has its own size; images fill the unit square with y up (8.9.5).
    if (image.size) s.ops.push(INITIAL_STATE);
    const [w, h] = image.size ?? [1, 1];
    s.ops.push(`${nums([(width / w) * cos, (width / w) * sin, (height / h) * sin, (-height / h) * cos], image.size ? 8 : 3)} ${nums([x - height * sin, y + height * cos], 3)} cm ${s.use('XObject', 'X', image.ref)} Do`);
    s.restore();
  }

  /**
   * Writes a glyph run (9.4).
   * @param {Stream} s Stream.
   * @param {object} run Glyph run.
   * @returns {void}
   */
  #text(s, run) {
    const { font } = run;
    const chars = run.chars ?? [...(run.text ?? '')];
    const count = run.dx.length;
    const glyphs = [];
    const lost = [];
    for (let i = 0; i < count; i++) {
      const g = this.typefaces.glyph(run, i);
      if (g?.lost) lost.push(g.char);
      else if (g) glyphs.push({ ...g, i, placed: this.fonts.glyph(g.face, g.id, g.shape, g.char) });
    }
    if (glyphs.length) {
      s.opacity(1);
      s.set('fill', colorOperator(run.color));
      const size = (glyphs[0].face.size ?? font.size) || 200;
      const line = { run, size, glyphs: glyphs.map((g) => ({ ...g.placed, x: run.dx[g.i], y: run.dy?.[g.i] ?? 0 })) };
      // Glyph runs bring their text (PTOCA GLC); its glyphs, e.g. ligatures, need not have characters.
      const text = run.glc ? searchable(run.text) : '';
      const actual = text !== '' && text !== glyphs.map((g) => searchable(g.char)).join('');
      if (actual) s.ops.push(`/Span<</ActualText${textString(text)}>>BDC`);
      s.ops.push('BT');
      const turned = font.charRotation && (font.kind === 'truetype' || font.glyphIds);
      if (font.kind === 'substitute') this.#substitute(s, line, glyphs, chars);
      else if (turned) {
        glyphs.forEach((g, k) => {
          const [ox, oy] = rotatedOrigin(font, run.widths?.[g.i] ?? size / 2);
          const rad = (font.charRotation * Math.PI) / 180;
          const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
          const { x, y } = line.glyphs[k];
          this.#show(s, { ...line, glyphs: [{ ...line.glyphs[k], x: 0, y: 0 }] }, { x: x + ox * cos - oy * sin, y: y + ox * sin + oy * cos, turn: font.charRotation });
        });
      } else {
        // One line for all glyphs on the same baseline
        for (let from = 0; from < line.glyphs.length;) {
          const { y } = line.glyphs[from];
          let to = from + 1;
          while (to < line.glyphs.length && line.glyphs[to].y === y) to++;
          this.#show(s, { ...line, glyphs: line.glyphs.slice(from, to) }, { y, stretch: font.kind === 'outline' ? font.stretch : 1 });
          from = to;
        }
      }
      s.ops.push('ET');
      if (actual) s.ops.push('EMC');
    }
    if (lost.length) this.failed(run, `no font for ${[...new Set(lost)].join(' ')}`);
  }

  /**
   * Writes text in a substitute font word by word, laid out as on the canvas.
   * @param {Stream} s Stream.
   * @param {{run: object, size: number, glyphs: object[]}} line Run and its glyphs.
   * @param {{i: number, char: string}[]} source The same glyphs with their positions in the run.
   * @param {string[]} chars Characters of the run.
   * @returns {void}
   */
  #substitute(s, line, source, chars) {
    const { run, size } = line;
    const at = new Map(source.map((g, k) => [g.i, line.glyphs[k]]));
    const width = (i) => ((at.get(i)?.width ?? 0) * size) / 1000;
    const measure = (from, to) => { let sum = 0; for (let i = from; i < to; i++) sum += width(i); return sum; };
    for (const { from, to, x, scale } of layOutWords(chars.slice(0, run.dx.length), run.dx, size, measure)) {
      const glyphs = [];
      let next = 0;
      // The blank behind a word goes with it, so that searched text has it.
      for (let i = from; i < Math.min(to + 1, run.dx.length); i++) {
        if (at.has(i)) glyphs.push({ ...at.get(i), x: next * scale });
        next += width(i);
      }
      if (glyphs.length) this.#show(s, { run, size, glyphs }, { x, stretch: scale });
    }
  }

  /**
   * Shows glyphs on one baseline. Where they are not at the end of the glyph before, the distance is
   * corrected (TJ, 9.4.3), always from the start, so that rounding does not add up.
   * @param {Stream} s Stream.
   * @param {{run: object, size: number, glyphs: {font: number, code: string, width: number, x: number}[]}} line
   *   Run, font size, glyphs with their places on the baseline.
   * @param {{x?: number, y?: number, turn?: number, stretch?: number}} [place] Start in the frame of the
   *   run, clockwise turn of the characters, horizontal stretch.
   * @returns {void}
   */
  #show(s, { run, size, glyphs }, { x = 0, y = 0, turn = 0, stretch = 1 } = {}) {
    const rad = ((run.rotation ?? 0) * Math.PI) / 180;
    const start = x + glyphs[0].x;
    const px = run.x + start * Math.cos(rad) - y * Math.sin(rad);
    const py = run.y + start * Math.sin(rad) + y * Math.cos(rad);
    const all = rad + (turn * Math.PI) / 180;
    const [cos, sin] = [Math.cos(all), Math.sin(all)];
    // The baseline goes along (cos, sin); glyphs have y up, the page has it down.
    s.ops.push(`${nums([cos * stretch, sin * stretch, sin, -cos], 5)} ${nums([px, py])} Tm`);
    const unit = (size * stretch) / 1000;
    let font = null;
    let at = 0;
    let codes = '';
    let array = '';
    const string = () => { if (codes) array += `<${codes}>`; codes = ''; };
    const end = () => { string(); if (array) s.ops.push(`[${array}]TJ`); array = ''; };
    for (const g of glyphs) {
      if (g.font !== font) {
        end();
        font = g.font;
        s.set('font', `${s.use('Font', 'F', font)} ${num(size)} Tf`);
      }
      const place = (g.x - glyphs[0].x) / unit;
      if (Math.abs(at - place) * unit > TOLERANCE) {
        const move = Number(num(at - place));
        string();
        array += num(move);
        at -= move;
      }
      codes += g.code;
      at += g.width;
      if (codes.length >= MOST_CODES * 4) string();
    }
    end();
  }
}
