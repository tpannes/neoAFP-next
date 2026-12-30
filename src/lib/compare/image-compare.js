/**
 * Image comparison of two drawn pages (AFP compare, FR-020–FR-023).
 *
 * Both pages lie on a common frame (the larger width and height, top left corners together; what
 * a page does not cover is white). At radius 0 every pixel counts. With a radius, a pixel counts
 * only if nothing like it is found within the radius on the other page, tested in both
 * directions: content that only moved by up to the radius is then no change.
 *
 * Moves by parts of a pixel change the gray values of thin lines. Therefore both pages are
 * slightly blurred for this test (3 × 3 pixels: a line keeps its darkness wherever it falls on
 * the pixel grid), and a pixel may miss the values found by half of the contrast around it. A
 * mark that is missing on one page differs by its whole contrast, so pale marks are found too.
 *
 * Some browsers change the pixels a page reads back a little, against fingerprinting (Brave, and
 * Firefox and Safari in private windows). What they add (`noise`) is no difference.
 *
 * Boxes and overlay are taken over from neoPCL (same author and license).
 */

/** With a radius: difference of a color channel up to which a pixel is no change. At radius 0 there is none. */
const TOLERANCE = 8;
/** With a radius: marked pixels in the 3 × 3 surroundings from which a pixel counts. The blur spreads
 * a missing mark of one pixel over nine; fewer come from text that moved against a line below it. */
const MIN_CROWD = 4;
/** Boxes at most; the rest is joined into the last one. */
const MAX_BOXES = 300;
/** Resolution of the comparison in dots per inch. */
export const COMPARE_DPI = 150;
/** Colors of the overlay: ink only on the left, only on the right, changed ink. */
const ONLY_LEFT = [218, 38, 38];
const ONLY_RIGHT = [22, 110, 200];
const CHANGED = [232, 140, 0];

/** @typedef {{width: number, height: number, pixels: Uint8ClampedArray}} Image A drawn page (RGBA). */

/**
 * Converts a tolerance to pixels of the comparison.
 * @param {number} mm Tolerance in millimeters.
 * @returns {number} Radius in pixels, rounded up.
 */
export function toleranceRadius(mm) {
  return mm > 0 ? Math.ceil((mm / 25.4) * COMPARE_DPI - 1e-9) : 0;
}

/**
 * Compares two drawn pages.
 * @param {Image|null} a Left page, or null when there is none (white).
 * @param {Image|null} b Right page, or null.
 * @param {{radius?: number, overlay?: boolean, noise?: number, skip?: {x0: number, y0: number, x1: number, y1: number}[]}} [o]
 *   Largest shift in pixels that is no change; whether to draw the overlay image too; steps of a
 *   color channel by which the browser itself can make two equal pixels differ; pixel rectangles
 *   that do not count (x1 and y1 excluded).
 * @returns {{width: number, height: number, identical: boolean, changed: number,
 *   boxes: {x: number, y: number, w: number, h: number}[], overlay?: Uint8ClampedArray}} Frame
 *   size, whether not a single pixel differs by more than the noise (`skip` does not matter here), number of pixels that count as changed, changed
 *   areas (fractions of the frame) and the overlay.
 */
export function compareImages(a, b, { radius = 0, overlay = false, noise = 0, skip = [] } = {}) {
  const width = Math.max(a?.width ?? 0, b?.width ?? 0, 1);
  const height = Math.max(a?.height ?? 0, b?.height ?? 0, 1);
  const pa = framed(a, width, height);
  const pb = framed(b, width, height);
  const mask = new Uint8Array(width * height);
  // The rectangle around all differing pixels: nothing outside needs a closer look.
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  let changed = 0;
  let identical = true;
  const limit = Math.max(noise, radius > 0 ? TOLERANCE : 0);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const p = i * 4;
      if (pa[p] === pb[p] && pa[p + 1] === pb[p + 1] && pa[p + 2] === pb[p + 2]) continue;
      const step = Math.max(Math.abs(pa[p] - pb[p]), Math.abs(pa[p + 1] - pb[p + 1]), Math.abs(pa[p + 2] - pb[p + 2]));
      if (step > noise) identical = false;
      if (step <= limit) continue;
      mask[i] = 1;
      changed++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (changed && skip.length) changed = clearRects(mask, width, height, skip);
  if (changed && radius > 0) {
    changed = dropShifted(pa, pb, mask, { width, height, radius, x0, y0, x1, y1, skip });
  }
  const out = { width, height, identical, changed, boxes: changed ? maskBoxes(mask, width, height) : [] };
  if (overlay) out.overlay = drawOverlay(pa, pb, mask);
  return out;
}

/**
 * Takes the pixels of rectangles out of the changed ones.
 * @param {Uint8Array} mask Changed pixels; rewritten.
 * @param {number} width Frame width.
 * @param {number} height Frame height.
 * @param {{x0: number, y0: number, x1: number, y1: number}[]} rects Rectangles (x1 and y1 excluded).
 * @returns {number} Pixels that still count as changed.
 */
function clearRects(mask, width, height, rects) {
  fillRects(mask, width, height, rects, 0);
  let changed = 0;
  for (let i = 0; i < mask.length; i++) changed += mask[i];
  return changed;
}

/**
 * Fills rectangles with a value.
 * @param {Uint8Array|Uint8ClampedArray} values Values, row by row; changed.
 * @param {number} width Values per row.
 * @param {number} height Rows.
 * @param {{x0: number, y0: number, x1: number, y1: number}[]} rects Rectangles (x1 and y1 excluded).
 * @param {number} value Value.
 * @param {number} [size] Array elements per value (4 for RGBA pixels).
 * @returns {void}
 */
function fillRects(values, width, height, rects, value, size = 1) {
  for (const r of rects) {
    const x0 = Math.min(width, Math.max(0, r.x0));
    const x1 = Math.max(x0, Math.min(width, r.x1));
    for (let y = Math.max(0, r.y0); y < Math.min(height, r.y1); y++) values.fill(value, (y * width + x0) * size, (y * width + x1) * size);
  }
}

/**
 * The pixels of a page on the common frame.
 * @param {Image|null} image Page.
 * @param {number} width Frame width.
 * @param {number} height Frame height.
 * @returns {Uint8ClampedArray} RGBA pixels, white where the page does not reach.
 */
function framed(image, width, height) {
  if (image && image.width === width && image.height === height) return image.pixels;
  const out = new Uint8ClampedArray(width * height * 4).fill(255);
  if (image) {
    for (let y = 0; y < image.height; y++) out.set(image.pixels.subarray(y * image.width * 4, (y + 1) * image.width * 4), y * width * 4);
  }
  return out;
}

/**
 * Keeps only those changed pixels that have no counterpart within the radius on the other page.
 * What lies in a rectangle that does not count is no counterpart either, and its contrast does
 * not make the test around it more tolerant.
 * @param {Uint8ClampedArray} pa Left page on the frame.
 * @param {Uint8ClampedArray} pb Right page on the frame.
 * @param {Uint8Array} mask Changed pixels; rewritten.
 * @param {{width: number, height: number, radius: number, x0: number, y0: number, x1: number, y1: number,
 *   skip: {x0: number, y0: number, x1: number, y1: number}[]}} o
 *   Frame, radius, the rectangle around the changed pixels and the rectangles that do not count.
 * @returns {number} Pixels that still count as changed.
 */
function dropShifted(pa, pb, mask, o) {
  const { width, height, radius } = o;
  // One pixel more than the changed rectangle (the blur spreads a change by one pixel).
  const left = Math.max(0, o.x0 - 1);
  const top = Math.max(0, o.y0 - 1);
  const right = Math.min(width - 1, o.x1 + 1);
  const bottom = Math.min(height - 1, o.y1 + 1);
  // The part of the page the windows of these pixels reach.
  const px = Math.max(0, left - radius);
  const py = Math.max(0, top - radius);
  const w = Math.min(width - 1, right + radius) - px + 1;
  const h = Math.min(height - 1, bottom + radius) - py + 1;
  const part = { width, x: px, y: py, w, h, frameHeight: height };
  const skip = o.skip.map((r) => ({ x0: r.x0 - px, y0: r.y0 - py, x1: r.x1 - px, y1: r.y1 - py }));
  if (skip.length) {
    // White on both sides, so that the blur carries nothing out of the rectangles.
    [pa, pb] = [pa, pb].map((p) => {
      const copy = p.slice();
      fillRects(copy, width, height, o.skip, 255, 4);
      return copy;
    });
  }
  const keep = new Uint8Array(w * h);
  const channels = isGray(pa, part) && isGray(pb, part) ? [0] : [0, 1, 2];
  for (const c of channels) {
    const va = blurred(pa, c, part);
    const vb = blurred(pb, c, part);
    // The rectangles have no say in the smallest and largest values.
    for (const v of [va, vb]) fillRects(v, w, h, skip, 255);
    const lowA = extremes(va, w, h, radius, false);
    const lowB = extremes(vb, w, h, radius, false);
    for (const v of [va, vb]) fillRects(v, w, h, skip, 0);
    const highA = extremes(va, w, h, radius, true);
    const highB = extremes(vb, w, h, radius, true);
    for (let y = top - py; y <= bottom - py; y++) {
      for (let i = y * w + left - px, end = y * w + right - px; i <= end; i++) {
        const low = lowA[i] < lowB[i] ? lowA[i] : lowB[i];
        const high = highA[i] > highB[i] ? highA[i] : highB[i];
        const slack = TOLERANCE + (high - low) / 2;
        if (va[i] < lowB[i] - slack || va[i] > highB[i] + slack || vb[i] < lowA[i] - slack || vb[i] > highA[i] + slack) keep[i] = 1;
      }
    }
  }
  fillRects(keep, w, h, skip, 0);
  mask.fill(0);
  let changed = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!keep[y * w + x] || crowd(keep, x, y, w, h) < MIN_CROWD) continue;
      mask[(y + py) * width + x + px] = 1;
      changed++;
    }
  }
  return changed;
}

/**
 * Counts the marked pixels in the 3 × 3 surroundings of a pixel.
 * @param {Uint8Array} keep Marks, row by row.
 * @param {number} x Column.
 * @param {number} y Row.
 * @param {number} w Width.
 * @param {number} h Height.
 * @returns {number} Marked pixels, the pixel itself included.
 */
function crowd(keep, x, y, w, h) {
  let n = 0;
  for (let r = Math.max(0, y - 1); r <= Math.min(h - 1, y + 1); r++) {
    for (let c = Math.max(0, x - 1); c <= Math.min(w - 1, x + 1); c++) n += keep[r * w + c];
  }
  return n;
}

/**
 * Tells whether a part of a page has no colors (then one channel is enough).
 * @param {Uint8ClampedArray} p RGBA pixels.
 * @param {{width: number, x: number, y: number, w: number, h: number}} part Part.
 * @returns {boolean} True without colors.
 */
function isGray(p, part) {
  for (let y = part.y; y < part.y + part.h; y++) {
    for (let q = (y * part.width + part.x) * 4, end = q + part.w * 4; q < end; q += 4) {
      if (p[q] !== p[q + 1] || p[q] !== p[q + 2]) return false;
    }
  }
  return true;
}

/**
 * One color channel of a part of a page, each pixel the mean of its 3 × 3 surroundings (white
 * beyond the page).
 * @param {Uint8ClampedArray} p RGBA pixels of the frame.
 * @param {number} channel 0 red, 1 green, 2 blue.
 * @param {{width: number, x: number, y: number, w: number, h: number, frameHeight: number}} part Part.
 * @returns {Uint8Array} Values, row by row.
 */
function blurred(p, channel, part) {
  const { width, x: px, y: py, w, h, frameHeight } = part;
  const rows = new Uint16Array(w * (h + 2)); // sums of three pixels beside each other
  for (let y = -1; y <= h; y++) {
    const at = (y + 1) * w;
    if (py + y < 0 || py + y >= frameHeight) {
      rows.fill(765, at, at + w);
      continue;
    }
    const base = (py + y) * width;
    for (let x = 0; x < w; x++) {
      const q = px + x;
      rows[at + x] = p[(base + q) * 4 + channel]
        + (q > 0 ? p[(base + q - 1) * 4 + channel] : 255)
        + (q < width - 1 ? p[(base + q + 1) * 4 + channel] : 255);
    }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = (rows[i] + rows[i + w] + rows[i + 2 * w]) / 9;
  return out;
}

/**
 * Smallest or largest value within a square window around every pixel. Rows, then columns, with
 * the method of van Herk and Gil/Werman: the time does not depend on the size of the window.
 * @param {Uint8Array} v Values, row by row.
 * @param {number} w Width.
 * @param {number} h Height.
 * @param {number} radius Reach of the window to each side.
 * @param {boolean} max True for the largest, false for the smallest value.
 * @returns {Uint8Array} Values.
 */
function extremes(v, w, h, radius, max) {
  const out = new Uint8Array(v.length);
  const longest = Math.max(w, h) + 2 * radius;
  const line = new Uint8Array(longest);
  const fromLeft = new Uint8Array(longest);
  const fromRight = new Uint8Array(longest);
  const size = 2 * radius + 1;
  const outside = max ? 0 : 255;
  /**
   * Works on one row or column.
   * @param {Uint8Array} from Source.
   * @param {number} start Index of the first value.
   * @param {number} step Distance between values.
   * @param {number} n Number of values.
   * @returns {void}
   */
  const run = (from, start, step, n) => {
    const total = n + 2 * radius;
    line.fill(outside, 0, total);
    for (let i = 0, k = start; i < n; i++, k += step) line[i + radius] = from[k];
    for (let i = 0; i < total; i++) {
      const x = line[i];
      const y = fromLeft[i - 1];
      fromLeft[i] = i % size === 0 ? x : max ? (x > y ? x : y) : (x < y ? x : y);
    }
    for (let i = total - 1; i >= 0; i--) {
      const x = line[i];
      const y = fromRight[i + 1];
      fromRight[i] = i === total - 1 || (i + 1) % size === 0 ? x : max ? (x > y ? x : y) : (x < y ? x : y);
    }
    for (let i = 0, k = start; i < n; i++, k += step) {
      const x = fromRight[i];
      const y = fromLeft[i + size - 1];
      out[k] = max ? (x > y ? x : y) : (x < y ? x : y);
    }
  };
  for (let y = 0; y < h; y++) run(v, y * w, 1, w);
  for (let x = 0; x < w; x++) run(out, x, w, h);
  return out;
}

/**
 * Lays both pages over each other: common ink pale, changed pixels in the color of their kind.
 * @param {Uint8ClampedArray} pa Left page on the frame.
 * @param {Uint8ClampedArray} pb Right page on the frame.
 * @param {Uint8Array} mask Changed pixels.
 * @returns {Uint8ClampedArray} RGBA pixels.
 */
function drawOverlay(pa, pb, mask) {
  const out = new Uint8ClampedArray(pa.length);
  for (let i = 0, q = 0; i < mask.length; i++, q += 4) {
    const inkA = 255 - (pa[q] * 0.3 + pa[q + 1] * 0.59 + pa[q + 2] * 0.11);
    const inkB = 255 - (pb[q] * 0.3 + pb[q + 1] * 0.59 + pb[q + 2] * 0.11);
    if (mask[i]) {
      const c = inkA > inkB + 24 ? ONLY_LEFT : inkB > inkA + 24 ? ONLY_RIGHT : CHANGED;
      // The stronger ink of the two decides how strong the color is.
      const k = Math.max(0.35, Math.max(inkA, inkB) / 255);
      out[q] = 255 - (255 - c[0]) * k;
      out[q + 1] = 255 - (255 - c[1]) * k;
      out[q + 2] = 255 - (255 - c[2]) * k;
    } else out[q] = out[q + 1] = out[q + 2] = 255 - Math.max(inkA, inkB) * 0.3;
    out[q + 3] = 255;
  }
  return out;
}

/**
 * Boxes around the changed pixels.
 * @param {Uint8Array} mask Changed pixels.
 * @param {number} width Frame width.
 * @param {number} height Frame height.
 * @returns {{x: number, y: number, w: number, h: number}[]} Boxes (fractions of the frame), top to bottom.
 */
function maskBoxes(mask, width, height) {
  const block = Math.max(4, Math.round(Math.max(width, height) / 120));
  const bw = Math.ceil(width / block);
  const bh = Math.ceil(height / block);
  const blocks = new Uint8Array(bw * bh);
  for (let i = 0; i < mask.length; i++) if (mask[i]) blocks[Math.floor(Math.floor(i / width) / block) * bw + Math.floor((i % width) / block)] = 1;
  return joinBlocks(blocks, bw, bh).map((r) => ({
    x: (r.x0 * block) / width,
    y: (r.y0 * block) / height,
    w: (Math.min(width, (r.x1 + 1) * block) - r.x0 * block) / width,
    h: (Math.min(height, (r.y1 + 1) * block) - r.y0 * block) / height,
  }));
}

/**
 * Joins changed blocks that touch (also across a corner, or one empty block apart) into boxes.
 * @param {Uint8Array} blocks 1 for a changed block.
 * @param {number} bw Blocks per row.
 * @param {number} bh Rows of blocks.
 * @returns {{x0: number, y0: number, x1: number, y1: number}[]} Boxes in blocks, top to bottom.
 */
function joinBlocks(blocks, bw, bh) {
  const seen = new Uint8Array(blocks.length);
  const boxes = [];
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i] || seen[i]) continue;
    const box = { x0: bw, y0: bh, x1: -1, y1: -1 };
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % bw;
      const y = Math.floor(j / bw);
      box.x0 = Math.min(box.x0, x);
      box.x1 = Math.max(box.x1, x);
      box.y0 = Math.min(box.y0, y);
      box.y1 = Math.max(box.y1, y);
      for (let ny = Math.max(0, y - 2); ny <= Math.min(bh - 1, y + 2); ny++) {
        for (let nx = Math.max(0, x - 2); nx <= Math.min(bw - 1, x + 2); nx++) {
          const k = ny * bw + nx;
          if (!blocks[k] || seen[k]) continue;
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
    boxes.push(box);
  }
  boxes.sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0);
  while (boxes.length > MAX_BOXES) {
    const last = boxes.pop();
    const prev = boxes.at(-1);
    prev.x0 = Math.min(prev.x0, last.x0);
    prev.y0 = Math.min(prev.y0, last.y0);
    prev.x1 = Math.max(prev.x1, last.x1);
    prev.y1 = Math.max(prev.y1, last.y1);
  }
  return boxes;
}
