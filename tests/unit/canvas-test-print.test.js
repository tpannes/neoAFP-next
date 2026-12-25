/** Drawing without the test print (src/viewer/render/canvas-renderer.js), on a canvas that only counts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CanvasRenderer } from '../../src/viewer/render/canvas-renderer.js';

/**
 * A canvas whose context notes what is drawn.
 * @param {string[]} drawn Takes the names of the drawing calls.
 * @returns {object} Canvas.
 */
function countingCanvas(drawn) {
  const context = new Proxy({}, {
    get: (own, name) => own[name] ?? ((...args) => {
      if (['fill', 'stroke', 'fillRect'].includes(name)) drawn.push(`${name} ${args.length}`);
      return {};
    }),
    set: (own, name, value) => { own[name] = value; return true; },
  });
  return { width: 0, height: 0, getContext: () => context };
}

test('a hidden test print is not drawn, also not from a preprinted form overlay (check of beta.8)', async () => {
  const drawn = [];
  globalThis.OffscreenCanvas = class { constructor() { return countingCanvas(drawn); } };
  try {
    const renderer = new CanvasRenderer({});
    const rule = { type: 'rule', x1: 0, y1: 0, x2: 100, y2: 0, thickness: 10, color: '#000000' };
    const count = async (items) => {
      drawn.length = 0;
      await renderer.draw(countingCanvas(drawn), { widthUnits: 1000, heightUnits: 1000, items }, { scale: 1 });
      return drawn.length;
    };
    const items = [rule, { ...rule, testPrint: true }, { ...rule, blend: 'multiply' }, { ...rule, blend: 'multiply', testPrint: true }];
    const all = await count(items);
    renderer.hideTestPrint = true;
    assert.equal(await count(items), await count([items[0], items[2]]));
    assert.equal(all - await count(items), 2);
  } finally {
    delete globalThis.OffscreenCanvas;
  }
});
