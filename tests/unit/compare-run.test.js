/** The run of a comparison (src/viewer/compare/compare-run.js) on real AFP, with a simple drawing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompareRun } from '../../src/viewer/compare/compare-run.js';
import { compareImages } from '../../src/lib/compare/image-compare.js';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { compareFile } from '../helpers/compare-samples.js';
import { alikePages, wordSignature } from '../../src/lib/compare/page-match.js';
import { bytes, field, uint, ID, group, documentOf, environmentGroup } from '../helpers/afp-builder.js';
import { AMI, AMB, SCFL, TRN, cs, mapCodedFont } from '../helpers/fixture-text.js';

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
      for (let y = Math.max(0, Math.round(run.y * k) - tall); y < run.y * k; y++) for (let q = x; q < x + 3; q++) pixels.fill(0, (y * width + q) * 4, (y * width + q) * 4 + 3);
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

test('a result found with a tolerance is not kept for the exact comparison (test report on beta.5, F-02)', async () => {
  const words = [{ text: 'Alpha', box: [1000, 1000, 1300, 1200] }, { text: 'Beta', box: [2000, 1000, 2300, 1200] }];
  const moved = [{ text: 'Beta', box: [2040, 1000, 2340, 1200] }, { text: 'Alpha', box: [1040, 1000, 1340, 1200] }];
  const model = { widthUnits: 11906, heightUnits: 16838, items: [] };
  const run = new CompareRun({
    request: async (method, [id]) => {
      if (method === 'getComparePage') return { model, words: id === 'a' ? words : moved };
      if (method === 'getDocumentOutline') throw new Error('none');
      return {};
    },
    raster,
    compare: async (...args) => compareImages(...args),
  });
  run.setFiles({ id: 'a', pageCount: 1 }, { id: 'b', pageCount: 1 });
  run.matched = true;
  run.setTolerance(2);
  await run.start();
  assert.deepEqual([states(run), run.results[0].identical], ['same', false]);
  run.setTolerance(0);
  await run.start();
  assert.equal(states(run), 'different');
});

test('page sizes that differ by one unit are different (GPT report on beta.5, 08)', async () => {
  for (const o of [{ width: 11907 }, { width: 11905 }, { height: 16839 }, { height: 16837 }]) {
    const run = await compare(compareFile([['A']]), compareFile([['A']], o), { tolerance: 2 });
    assert.ok(run.results[0].reasons.includes('pageSize'), JSON.stringify(o));
  }
});

test('areas chosen later or from the start give the same result (GPT report on beta.5, 01)', async () => {
  const [a, b] = [compareFile([['A']]), compareFile([['A']], { dx: 1 })];
  const area = { id: 'a', x: 1051, y: 0, w: 300, h: 2000, pages: 'all' };
  const later = await compare(a, b);
  later.setAreas([area]);
  await later.start();
  assert.equal(states(later), 'different');
  later.setAreas([]);
  await later.start();
  assert.equal(states(later), states(await compare(a, b)));
});

test('nothing counts as done while pages are paired again; a report can wait for it (GPT report on beta.5, 02)', async () => {
  const run = await compare(compareFile([['A'], ['B']]), compareFile([['B'], ['A']]));
  assert.deepEqual(run.counts(), { total: 3, done: 3, different: 2, failed: 0 });
  run.setAreas([{ id: 'a', x: 0, y: 0, w: 3000, h: 3000, pages: 'all' }]);
  assert.deepEqual(run.counts(), { total: 3, done: 0, different: 0, failed: 0 });
  let steps = 0;
  await run.whenMatched(() => { steps++; }, () => false);
  assert.ok(steps && run.matched);
  assert.equal(run.pairs.length, 2);
  run.setAreas([]);
  await run.whenMatched(() => {}, () => true);
  assert.equal(run.matched, false, 'cancelled');
});

test('waiting for the pairs ends when the comparison is stopped, not when an area changes (reports on beta.7, Gemini F-04)', async () => {
  const run = await compare(compareFile([['A'], ['B']]), compareFile([['B'], ['A']]));
  const area = (h) => [{ id: 'a', x: 0, y: 0, w: 3000, h, pages: 'all' }];
  run.setAreas(area(3000));
  let steps = 0;
  await run.whenMatched(() => { if (++steps === 1) run.setAreas(area(2900)); }, () => false);
  assert.deepEqual([run.matched, steps > 1], [true, true]);
  run.setAreas(area(2800));
  await run.whenMatched(() => run.pause(), () => false);
  assert.deepEqual([run.matched, run.running], [false, false]);
  const empty = new CompareRun({});
  await empty.whenMatched(() => {}, () => false);
  assert.equal(empty.running, false, 'without files there is nothing to wait for');
});

test('pages that cannot be read for the pairing are read again, else counted (second reports on beta.7, GPT 02)', async () => {
  const [left, right] = [compareFile([['A'], ['B']]), compareFile([['X'], ['A'], ['B']])];
  let failures = 0;
  const once = await compare(left, right, { fail: (method, [, page]) => method === 'getCompareSignature' && page === 1 && failures++ === 0 });
  assert.deepEqual([states(once), once.unread], ['onlyRight same same', 0]);
  let broken = true;
  const run = await compare(left, right, { fail: (method, [, page]) => broken && page === 1 && method === 'getCompareSignature' });
  assert.equal(run.unread, 2);
  // Trying a pair again pairs all pages again.
  broken = false;
  await run.retry(0);
  assert.deepEqual([states(run), run.unread], ['onlyRight same same', 0]);
});

test('without files nothing counts as paired (second reports on beta.7, Gemini N-01)', () => {
  const run = new CompareRun({});
  run.setFiles({ id: 'a', pageCount: 1 }, { id: 'b', pageCount: 1 });
  run.setFiles(null, null);
  assert.equal(run.matched, false);
});

test('a result tells on which sides a test print was found (GPT report on beta.8)', async () => {
  const run = await compare(compareFile(base), compareFile(base));
  assert.deepEqual(run.results[0].testPrint, { left: false, right: false });
  const request = run.request;
  run.request = async (method, args, high) => {
    const r = await request(method, args, high);
    return method === 'getComparePage' && args[0] === run.left.id ? { ...r, model: { ...r.model, items: [...r.model.items, { type: 'rule', testPrint: true }] } } : r;
  };
  run.setFiles(run.left, run.right);
  await run.start();
  assert.deepEqual(run.results.map((r) => r.testPrint), run.results.map(() => ({ left: true, right: false })));
});

/**
 * Compares two files whose pages have a letterhead and one line each.
 * @param {number[]} a Heights of the lines on the left (page units).
 * @param {number[]} b Heights on the right.
 * @param {{head?: string, areas?: object[]}} [o] Text on every page, areas that do not count.
 * @returns {Promise<string>} Pages paired, and what came out.
 */
async function comparePlaces(a, b, { head = 'ABC', areas = [] } = {}) {
  const file = (places) => documentOf('LINES', ...places.map((y, i) => group(ID.BPG, `P${i + 1}`, environmentGroup(11906, 16838, mapCodedFont()),
    field(ID.BPT), field(ID.PTX, bytes(SCFL(1), ...(head ? [AMI(1000), AMB(1000), TRN(head)] : []), AMI(1000), AMB(y), cs(0xe4, uint(8000, 2), uint(200, 2), 0))), field(ID.EPT))));
  const ws = createWorkspace({});
  const files = await ws.addFiles([createBufferSource(file(a), 'a.afp'), createBufferSource(file(b), 'b.afp')], 'file');
  const run = new CompareRun({
    request: async (method, args) => ws[method](...args),
    raster: async (model, dpi) => {
      const page = await raster(model, dpi);
      const k = dpi / 1440;
      for (const r of model.items.filter((i) => i.type === 'rule')) {
        for (let y = Math.round((r.y1 - r.thickness / 2) * k); y < Math.round((r.y1 + r.thickness / 2) * k); y++) for (let x = Math.round(r.x1 * k); x < r.x2 * k; x++) page.pixels.fill(0, (y * page.width + x) * 4, (y * page.width + x) * 4 + 3);
      }
      return page;
    },
    compare: async (...args) => compareImages(...args),
  });
  run.setFiles(files[0], files[1]);
  run.setAreas(areas);
  await run.start();
  return run.pairs.map((p, i) => `${p.left}/${p.right} ${run.results[i].state}`).join(', ');
}

test('pages with the same words are paired by their look (GPT 4.0.0-beta.9, 10)', async () => {
  const [left, right] = [[3000, 5000, 7000], [3000, 11000, 5000, 7000]];
  const inserted = '1/1 same, 0/2 onlyRight, 2/3 same, 3/4 same';
  assert.equal(await comparePlaces(left, right, { head: '' }), inserted, 'without a letterhead');
  assert.equal(await comparePlaces(left, right), inserted);
  assert.equal(await comparePlaces(right, left), '1/1 same, 2/0 onlyLeft, 3/2 same, 4/3 same');
  assert.equal(await comparePlaces([3000, 5000, 7000, 9000], [3000, 11000, 5000, 7000]), '1/1 same, 0/2 onlyRight, 2/3 same, 3/4 same, 4/0 onlyLeft', 'one added, one removed');
  const area = { id: 'a', x: 0, y: 2000, w: 11906, h: 12000, pages: 'all' };
  assert.equal(await comparePlaces(left, right, { areas: [area] }), '1/1 same, 2/2 same, 3/3 same, 0/4 onlyRight', 'an area over the lines');
});

test('only pages whose words leave their place open are looked at', () => {
  const pages = (text) => [...text].map((c) => wordSignature([c]));
  const alike = (a, b) => Object.values(alikePages(pages(a), pages(b))).map((list) => list.join());
  assert.deepEqual(alike('1t2t3t', '1t3t'), ['', ''], 'the same back of every letter');
  assert.deepEqual(alike('1tu2tu3tu', '1tu2tu3tu'), ['', ''], 'two of them');
  assert.deepEqual(alike('hhh', 'hhhh'), ['0,1,2', '0,1,2,3']);
  assert.deepEqual(alike('1hhh2h', '1h'), ['1,2,3,5', '1'], 'all pages with these words');
  assert.deepEqual(alike('htht', 'hththt'), ['0,1,2,3', '0,1,2,3,4,5']);
  assert.deepEqual(alike('hhh', 'xyz'), ['', '']);
});

test('areas can be chosen while only one file is there (Gemini 4.0.0-beta.9, F-09)', () => {
  const run = new CompareRun({ request: async () => null, raster: async () => null, compare: async () => null });
  run.setFiles({ id: 'a', pageCount: 1 }, null);
  run.setAreas([{ id: '1', x: 0, y: 0, w: 100, h: 100, pages: 'all' }]);
  assert.equal(run.areas.length, 1);
  assert.deepEqual(run.pairs, []);
});
