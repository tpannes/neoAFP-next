/** The run of a comparison (src/viewer/compare/compare-run.js) on real AFP, with a simple drawing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompareRun } from '../../src/viewer/compare/compare-run.js';
import { compareImages } from '../../src/lib/compare/image-compare.js';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { compareFile } from '../helpers/compare-samples.js';

const UNITS_PER_MM = 1440 / 25.4;

/**
 * Draws every glyph run as a bar per character (enough to see moves and changes).
 * @param {object} model Render model.
 * @param {number} dpi Resolution.
 * @returns {Promise<object>} Page.
 */
async function raster(model, dpi) {
  const k = dpi / 1440;
  const width = Math.round(model.widthUnits * k);
  const height = Math.round(model.heightUnits * k);
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  for (const run of model.items.filter((i) => i.type === 'glyphRun')) {
    (run.chars ?? [...run.text]).forEach((c, i) => {
      if (c === ' ') return;
      const x = Math.round((run.x + (run.dx[i] ?? 0)) * k);
      const tall = 2 + (c.charCodeAt(0) % 12);
      for (let y = Math.round(run.y * k) - tall; y < run.y * k; y++) for (let q = x; q < x + 3; q++) pixels.fill(0, (y * width + q) * 4, (y * width + q) * 4 + 3);
    });
  }
  return { width, height, pixels };
}

/**
 * Compares two synthetic files.
 * @param {Uint8Array} a Left file.
 * @param {Uint8Array} b Right file.
 * @param {{tolerance?: number, fail?: (method: string, args: any[]) => boolean}} [o] Tolerance and requests that fail.
 * @returns {Promise<CompareRun>} The run when done.
 */
async function compare(a, b, { tolerance = 0, fail = () => false } = {}) {
  const ws = createWorkspace({});
  const files = await ws.addFiles([createBufferSource(a, 'a.afp'), createBufferSource(b, 'b.afp')], 'file');
  const run = new CompareRun({
    request: async (method, args) => {
      if (fail(method, args)) throw new Error('broken page');
      return ws[method](...args);
    },
    raster,
    compare: async (...args) => compareImages(...args),
  });
  run.setFiles(files[0], files[1]);
  run.setTolerance(tolerance);
  await run.start();
  return run;
}
const states = (run) => run.results.map((r) => r.state).join(' ');
const base = [['Alpha one', 'Total 100.00'], ['Beta two', 'Total 200.00'], ['Gamma three', 'Total 300.00']];

test('equal files, a changed word and an inserted page', async () => {
  assert.equal(states(await compare(compareFile(base), compareFile(base))), 'same same same');
  const changed = await compare(compareFile(base), compareFile([base[0], ['Beta two', 'Total 280.00'], base[2]]));
  assert.equal(states(changed), 'same different same');
  assert.deepEqual(changed.results[1].reasons, ['image', 'words']);
  assert.deepEqual([changed.results[1].words[0].removed, changed.results[1].words[0].added], ['200.00', '280.00']);
  assert.deepEqual(changed.counts(), { total: 3, done: 3, different: 1, failed: 0 });
  assert.equal(changed.nextDifference(1), 1);
  const inserted = await compare(compareFile(base), compareFile([base[0], ['Extra page', 'here'], base[1], base[2]]));
  assert.equal(states(inserted), 'same onlyRight same same');
});

test('a shift of 0.3 mm: different at 0, same at 0.5 mm; a changed word stays at every tolerance', async () => {
  const moved = compareFile(base, { dy: Math.round(0.3 * UNITS_PER_MM) });
  assert.equal(states(await compare(compareFile(base), moved)), 'different different different');
  const run = await compare(compareFile(base), moved, { tolerance: 0.5 });
  assert.equal(states(run), 'same same same');
  run.setTolerance(0);
  await run.start();
  assert.equal(states(run), 'different different different');
  const word = compareFile([['Alpha one', 'Total 100.01'], base[1], base[2]]);
  for (const tolerance of [0, 1, 2]) assert.equal(states(await compare(compareFile(base), word, { tolerance })), 'different same same');
});

test('another page size is a difference although the image is the same (V4)', async () => {
  const run = await compare(compareFile(base), compareFile(base, { width: 11906 + 60 }));
  assert.deepEqual(run.results.map((r) => r.reasons.join()), ['pageSize', 'pageSize', 'pageSize']);
});

test('a page that cannot be compared is failed, not different, and can be tried again (V7)', async () => {
  let broken = true;
  const run = await compare(compareFile(base), compareFile(base), { fail: (method, args) => broken && method === 'getComparePage' && args[1] === 2 });
  assert.equal(states(run), 'same failed same');
  assert.deepEqual(run.counts(), { total: 3, done: 3, different: 0, failed: 1 });
  assert.equal(run.nextDifference(1), -1);
  broken = false;
  await run.retry(1);
  assert.equal(states(run), 'same same same');
});

test('the same file on both sides needs no work; pausing stops and start goes on', async () => {
  const run = await compare(compareFile(base), compareFile(base));
  run.setFiles(run.left, run.left);
  assert.equal(states(run), 'same same same');
  const again = await compare(compareFile(base), compareFile([base[0], base[1], ['Gamma three', 'Total 301.00']]));
  again.setFiles(again.left, again.right);
  const work = again.start();
  again.pause();
  await work;
  assert.ok(states(again).includes('waiting'));
  await again.start();
  assert.equal(states(again), 'same same different');
});

test('an area over the changed number: same; without it different again; the page rule counts (FR-032)', async () => {
  // Line 2 of a page has its baseline at 1400 (1/1440 inch).
  const area = (pages, o = {}) => ({ id: 'a', x: 900, y: 1150, w: 6000, h: 350, pages, ...o });
  const other = compareFile(base.map(([a, b]) => [a, b.replace('00.00', '99.99')]));
  const run = await compare(compareFile(base), other);
  assert.equal(states(run), 'different different different');
  const expect = { all: 'same same same', first: 'same different different', following: 'different same same' };
  for (const [pages, result] of Object.entries(expect)) {
    run.setAreas([area(pages)]);
    await run.start();
    assert.equal(states(run), result, pages);
  }
  run.setAreas([area('all', { y: 5000 })]);
  await run.start();
  assert.equal(states(run), 'different different different', 'an area elsewhere');
  run.setAreas([area('all')]);
  run.setTolerance(0.5);
  await run.start();
  assert.equal(states(run), 'same same same');
  run.setAreas([]);
  await run.start();
  assert.equal(states(run), 'different different different');
});

test('words in an area have no say in the pairing (FR-011); results it does not touch are kept', async () => {
  // Without the area, every page shares more words with its neighbor than with its counterpart.
  const page = (n, stamp) => [`Page ${n} body${n}`, `${stamp} ${stamp}a ${stamp}b ${stamp}c ${stamp}d`];
  const run = await compare(compareFile([page(1, 'p'), page(2, 'q'), page(3, 'r')]), compareFile([page(1, 'q'), page(2, 'r'), page(3, 's')]));
  assert.notDeepEqual(run.pairs.map((p) => [p.left, p.right]), [[1, 1], [2, 2], [3, 3]]);
  run.setAreas([{ id: 'a', x: 900, y: 1150, w: 9000, h: 350, pages: 'all' }]);
  await run.start();
  assert.deepEqual(run.pairs.map((p) => [p.left, p.right]), [[1, 1], [2, 2], [3, 3]]);
  assert.equal(states(run), 'same same same');

  const equal = await compare(compareFile(base), compareFile([base[0], base[1], ['Gamma three', 'Total 301.00']]));
  const [kept] = equal.results;
  equal.setAreas([{ id: 'a', x: 900, y: 1150, w: 6000, h: 350, pages: 'all' }]);
  assert.equal(states(equal), 'same same waiting');
  await equal.start();
  assert.equal(states(equal), 'same same same');
  assert.equal(equal.results[0], kept);
});
