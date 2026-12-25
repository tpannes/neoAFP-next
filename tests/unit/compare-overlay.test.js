/** The overlay of AFP compare after an error (second reports on 4.0.0-beta.7, GPT 07). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('an overlay that fails takes the old image away, the next one brings image and caption back', async () => {
  globalThis.HTMLElement ??= class {};
  globalThis.customElements ??= { define() {} };
  globalThis.ImageData ??= class { constructor(px) { this.px = px; } };
  const { ComparePages } = await import('../../src/viewer/components/compare-pages.js');
  const view = new ComparePages();
  const caption = {};
  const canvas = { style: {}, getContext: () => ({ putImageData() {} }) };
  view.token = 0;
  view.sheets = [{ side: 'overlay', element: { setAttribute() {}, removeAttribute() {}, querySelector: () => caption }, canvas }];
  const seen = [];
  for (const works of [true, false, true]) {
    view.overlay = async () => {
      if (!works) throw new Error('fail');
      return { width: 1, height: 1, overlay: new Uint8ClampedArray(4) };
    };
    view.refreshOverlay();
    await new Promise((done) => { setTimeout(done, 0); });
    seen.push([canvas.hidden, caption.textContent]);
  }
  assert.deepEqual(seen.map(([hidden]) => hidden), [false, true, false]);
  assert.equal(seen[2][1], seen[0][1]);
  assert.notEqual(seen[1][1], seen[0][1]);
});
