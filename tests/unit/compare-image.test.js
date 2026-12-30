/** Image comparison with a tolerance for shifts (src/lib/compare/image-compare.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareImages, toleranceRadius } from '../../src/lib/compare/image-compare.js';

const W = 240;
const H = 200;
/** Marks: x, y, width, height in pixels and color: lines, dots, letters of bars, pale and colored areas. */
const MARKS = [
  [20, 20, 180, 1], [20, 30, 180, 0.6], [20, 40, 180, 2], [30, 50, 1, 60], [40, 50, 2.4, 60], [60, 60, 1, 1], [70, 60, 1.5, 1.5],
  [80, 60, 3, 3], [100, 60, 20, 20], ...Array.from({ length: 20 }, (_, i) => [130 + i * 4, 60, 1.4, 11]), ...Array.from({ length: 20 }, (_, i) => [130 + i * 4, 80 + (i % 3) * 2, 2.6, 1.2]),
  [20, 130, 60, 20, [255, 255, 170]], [100, 130, 60, 20, [200, 40, 40]], [180, 130, 30, 20, [235, 235, 235]],
];

/**
 * Draws marks with exact coverage (like a renderer with smoothed edges), moved by dx and dy.
 * @param {any[][]} marks Marks.
 * @param {number} [dx] Shift.
 * @param {number} [dy] Shift.
 * @param {number} [width] Page width.
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray}} Page.
 */
function draw(marks, dx = 0, dy = 0, width = W) {
  const pixels = new Uint8ClampedArray(width * H * 4).fill(255);
  const cover = (from, to, at) => Math.max(0, Math.min(to, at + 1) - Math.max(from, at));
  for (const [x, y, w, h, color = [0, 0, 0]] of marks) {
    for (let r = Math.floor(y + dy); r < y + dy + h; r++) {
      for (let c = Math.floor(x + dx); c < x + dx + w; c++) {
        const k = cover(x + dx, x + dx + w, c) * cover(y + dy, y + dy + h, r);
        for (let n = 0; n < 3; n++) pixels[(r * width + c) * 4 + n] = Math.round(pixels[(r * width + c) * 4 + n] * (1 - k) + color[n] * k);
      }
    }
  }
  return { width, height: H, pixels };
}

test('exact: equal pages are identical, one changed pixel counts', () => {
  const a = draw(MARKS);
  assert.deepEqual(compareImages(a, draw(MARKS)), { width: W, height: H, identical: true, changed: 0, boxes: [] });
  const b = draw(MARKS);
  b.pixels[(150 * W + 200) * 4] = 100;
  const r = compareImages(a, b);
  assert.equal(r.changed, 1);
  assert.equal(r.boxes.length, 1);
  const [box] = r.boxes;
  assert.ok(box.x * W <= 200 && (box.x + box.w) * W > 200 && box.y * H <= 150 && (box.y + box.h) * H > 150);
});

test('millimeters to pixels', () => {
  assert.deepEqual([0, 0.1, 0.17, 0.3, 0.5, 2].map(toleranceRadius), [0, 1, 2, 2, 3, 12]);
});

test('shifts up to the tolerance are no change, also by parts of a pixel', () => {
  const a = draw(MARKS);
  for (const radius of [1, 2, 3, 6, 12]) {
    for (const f of [0.1, 0.25, 0.5, 0.75, 1]) {
      for (const [sx, sy] of [[1, 0], [0, 1], [1, 1], [-1, 0.5], [-0.3, -1]]) {
        const d = radius - 1 + f;
        const r = compareImages(a, draw(MARKS, sx * d, sy * d), { radius });
        assert.equal(r.changed, 0, `radius ${radius}, shift ${sx * d}/${sy * d}: ${r.changed} pixels`);
        assert.equal(r.identical, false);
      }
    }
  }
});

test('larger shifts count', () => {
  const a = draw(MARKS);
  for (const radius of [0, 1, 2, 3]) assert.ok(compareImages(a, draw(MARKS, radius + 1.5, 0), { radius }).changed, `radius ${radius}`);
});

test('missing marks count at every tolerance, also pale and small ones, in both directions', () => {
  const a = draw(MARKS);
  for (const radius of [0, 1, 3]) {
    for (const [i, name] of [[0, 'line'], [8, 'square'], [MARKS.length - 3, 'pale yellow'], [MARKS.length - 1, 'pale gray'], [7, 'dot'], [5, 'dot of one pixel']]) {
      const b = draw(MARKS.filter((_, k) => k !== i));
      assert.ok(compareImages(a, b, { radius }).changed, `${name} missing right at ${radius}`);
      assert.ok(compareImages(b, a, { radius }).changed, `${name} missing left at ${radius}`);
    }
  }
});

test('missing page, other page size and overlay', () => {
  const a = draw(MARKS);
  const none = compareImages(a, null, { radius: 2, overlay: true });
  assert.ok(none.changed);
  assert.equal(none.overlay.length, W * H * 4);
  const p = (70 * W + 110) * 4; // inside the square: only on the left, red
  assert.ok(none.overlay[p] > none.overlay[p + 1] + 100);
  const wide = compareImages(a, draw(MARKS, 0, 0, W + 30));
  assert.equal(wide.width, W + 30);
  assert.equal(wide.changed, 0); // the extra margin is white; the page size is compared separately
});

test('what lies in an excluded area is no counterpart for a change beside it (test report on beta.5, F-01)', () => {
  const skip = [{ x0: 40, y0: 40, x1: 80, y1: 80 }];
  const inside = draw([[72, 50, 8, 20]]);
  for (const color of [[0, 0, 0], [235, 235, 235]]) {
    const beside = draw([[83, 53, 6, 8, color]]);
    for (const [a, b] of [[inside, beside], [beside, inside]]) {
      const r = compareImages(a, b, { radius: 6, skip });
      assert.ok(r.changed >= 20, `${color}: ${r.changed}`);
    }
  }
  assert.equal(compareImages(inside, draw([]), { radius: 6, skip }).changed, 0, 'only the area differs');
  assert.equal(compareImages(draw([[72, 50, 8, 20], [90, 50, 5, 20]]), draw([[91, 50, 5, 20]]), { radius: 6, skip }).changed, 0, 'moved beside the area');
  const before = inside.pixels.slice();
  compareImages(inside, draw([]), { radius: 6, skip });
  assert.deepEqual(inside.pixels, before, 'the page itself stays as it is');
});

test('exact: every step of a color counts, with a tolerance pale noise does not (GPT report on beta.5, 04)', () => {
  const a = draw([]);
  for (const step of [1, 8, 9]) {
    for (const channel of [0, 1, 2]) {
      const b = draw([]);
      for (let y = 50; y < 60; y++) for (let x = 50; x < 60; x++) b.pixels[(y * W + x) * 4 + channel] -= step;
      const { changed, identical } = compareImages(a, b);
      assert.deepEqual([changed, identical], [100, false], `${step} in channel ${channel}`);
      const tolerant = compareImages(a, b, { radius: 1 });
      assert.deepEqual([tolerant.changed, tolerant.identical], [0, false]);
    }
  }
});

test('pixels the browser changes against fingerprinting are no difference, a real change is', () => {
  // Like Brave: the lowest bit of some channels is flipped, elsewhere on each page.
  const noisy = (page, seed) => {
    for (let i = seed; i < page.pixels.length; i += 1777) if (i % 4 !== 3) page.pixels[i] ^= 1;
    return page;
  };
  const a = noisy(draw(MARKS), 5);
  assert.ok(compareImages(a, noisy(draw(MARKS), 90)).changed > 50, 'without the measured noise');
  assert.deepEqual(compareImages(a, noisy(draw(MARKS), 90), { noise: 2 }), { width: W, height: H, identical: true, changed: 0, boxes: [] });
  const changed = noisy(draw([...MARKS, [100, 160, 10, 10, [252, 255, 255]]]), 90);
  const r = compareImages(a, changed, { noise: 2 });
  assert.deepEqual([r.identical, r.changed >= 98 && r.changed <= 100, r.boxes.length], [false, true, 1]);
});

test('the noise of the browser is measured once; made-up pixels are refused', async (t) => {
  // A canvas that only knows filled rectangles and gives its pixels back through `change`.
  const canvasClass = (change) => class {
    width = 1;
    height = 1;
    getContext() {
      const fills = [];
      return {
        fillStyle: '',
        fillRect(x, y, w, h) { fills.push([x, y, w, h, this.fillStyle.match(/\d+/g).map(Number)]); },
        getImageData(x0, y0, width, height) {
          const data = new Uint8ClampedArray(width * height * 4).fill(255);
          for (const [x, y, w, h, color] of fills) for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) data.set(color, (r * width + c) * 4);
          return { width, height, data: change(data) };
        },
      };
    }
  };
  const load = (change, name) => {
    globalThis.OffscreenCanvas = canvasClass(change);
    return import(`../../src/viewer/compare/page-raster.js?${name}`);
  };
  t.after(() => { delete globalThis.OffscreenCanvas; });
  const page = { widthUnits: 1440, heightUnits: 1440, items: [] };
  const renderer = { draw: async () => {} };
  assert.equal((await load((d) => d, 'plain')).readbackNoise(), 0);
  const brave = await load((d) => { d[4 * 1000] ^= 1; return d; }, 'brave');
  assert.equal(brave.readbackNoise(), 2);
  assert.equal((await brave.rasterPage(renderer, page, 150)).width, 1);
  await assert.rejects((await load((d) => d.map((_, i) => (i * 97) % 256), 'made-up')).rasterPage(renderer, page, 150), /does not let/);
});
