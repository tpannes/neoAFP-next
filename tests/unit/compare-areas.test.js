/** Areas left out of the comparison: rules, stored templates, effect on words and image. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areasOfPage, areaPixels, firstPages, fitArea, nameProblem, readTemplates, whiten, wordsOutside, MAX_AREAS, MAX_POSITION, MAX_TEMPLATES } from '../../src/lib/compare/areas.js';
import { compareImages } from '../../src/lib/compare/image-compare.js';
import { TemplateStore, STORAGE_KEY } from '../../src/viewer/compare/template-store.js';

const area = (o = {}) => ({ id: 'a', x: 100, y: 100, w: 200, h: 100, pages: 'all', ...o });

test('stored templates: what breaks a rule is left out, the rest stays', () => {
  for (const damaged of [null, undefined, 5, 'x', [], {}, { templates: 7 }, { templates: [null, 3, {}, { id: 'a' }, { id: 1, name: 'x' }] }]) {
    assert.deepEqual(readTemplates(damaged), { templates: [], active: null });
  }
  const bad = [area({ w: 5 }), area({ x: -1 }), area({ x: NaN }), area({ y: '3' }), area({ pages: 'odd' }), area({ x: MAX_POSITION }), area({ id: '' }), null];
  const read = readTemplates({ active: 't1', templates: [
    { id: 't1', name: ' Invoice ', areas: [...bad, area(), area({ x: 7 }), area({ id: 'b', x: 10.4, extra: 'no' })] },
    { id: 't1', name: 'Same id', areas: [] }, { id: 't2', name: 'Invoice', areas: [] }, { id: 't3', name: 'x'.repeat(61), areas: [] }, { id: 't4', name: '  ' }, { id: 't5', name: 'No list' }] });
  assert.deepEqual(read, { active: 't1', templates: [{ id: 't1', name: 'Invoice', areas: [area(), area({ id: 'b', x: 10 })] }, { id: 't5', name: 'No list', areas: [] }] });
  assert.equal(readTemplates({ active: 'gone', templates: [{ id: 't', name: 'T' }] }).active, null);
  const many = readTemplates({ templates: Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, areas: Array.from({ length: 120 }, (_, k) => area({ id: `a${k}` })) })) });
  assert.deepEqual([many.templates.length, many.templates[0].areas.length], [MAX_TEMPLATES, MAX_AREAS]);
});

test('names and limits', () => {
  assert.deepEqual(['', 'A', 'B', 'y'.repeat(61)].map((n) => nameProblem(n, [{ name: 'A' }])), ['empty', 'taken', null, 'long']);
  assert.deepEqual(fitArea(area({ x: -5, y: 1.6, w: 3, h: 1e9 })), area({ x: 0, y: 2, w: 20, h: MAX_POSITION - 2 }));
});

test('page rule and first pages; pages outside documents count as one document', () => {
  const areas = [area({ id: 'all' }), area({ id: 'first', pages: 'first' }), area({ id: 'next', pages: 'following' })];
  assert.deepEqual(areasOfPage(areas, true).map((a) => a.id), ['all', 'first']);
  assert.deepEqual(areasOfPage(areas, false).map((a) => a.id), ['all', 'next']);
  const doc = (firstPage, pageCount) => ({ firstPage, pageCount });
  assert.deepEqual([...firstPages({ documents: [doc(1, 3), doc(null, 0), doc(4, 2)], pageCount: 5 })], [1, 4]);
  assert.deepEqual([...firstPages({ documents: [], pageCount: 4 })], [1]);
  assert.deepEqual([...firstPages({ documents: [doc(1, 2)], pageCount: 4 })], [1, 3]);
});

test('a word belongs to the area its center lies in', () => {
  const word = (text, ...box) => ({ text, box });
  const words = [word('in', 120, 120, 180, 150), word('half', 250, 120, 330, 150), word('out', 280, 120, 380, 150), word('above', 120, 40, 180, 90)];
  assert.deepEqual(wordsOutside(words, [area()]).map((w) => w.text), ['out', 'above']);
  assert.equal(wordsOutside(words, []), words);
});

test('image: differences in an area do not count, those beside it do, at every radius', () => {
  const page = (...marks) => {
    const img = { width: 100, height: 80, pixels: new Uint8ClampedArray(100 * 80 * 4).fill(255) };
    for (const [x, y] of marks) for (let r = y; r < y + 6; r++) img.pixels.fill(0, (r * 100 + x) * 4, (r * 100 + x + 6) * 4);
    return img;
  };
  // The mark fills the area to its edges.
  const skip = [{ x0: 20, y0: 20, x1: 26, y1: 26 }];
  for (const radius of [0, 1, 3]) {
    const masked = compareImages(page([20, 20]), page(), { radius, skip });
    assert.deepEqual([masked.changed, masked.identical, masked.boxes.length], [0, false, 0], `radius ${radius}`);
    const both = compareImages(page([20, 20], [60, 40]), page(), { radius, skip });
    assert.equal(both.boxes.length, 1, `radius ${radius}`);
    assert.ok(both.boxes[0].x > 0.5);
  }
  assert.equal(compareImages(page([20, 20]), page(), { skip: [{ x0: 500, y0: 500, x1: 600, y1: 600 }] }).changed, 36, 'an area beyond the page');
  assert.equal(compareImages(page(), page(), { skip }).identical, true);
  assert.ok(whiten(page([20, 20]), skip).pixels.every((v) => v === 255));
  assert.deepEqual(areaPixels([area({ x: 100, y: 0, w: 100, h: 20 })], 150), [{ x0: 10, y0: 0, x1: 21, y1: 3 }]);
});

/**
 * A storage like localStorage.
 * @param {{full?: boolean}} [o] Whether writing fails.
 * @returns {object} Storage.
 */
function memory({ full = false } = {}) {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { if (full) throw new Error('full'); map.set(k, v); } };
}

test('store: templates and the active one are there again; other tabs are followed', () => {
  const storage = memory();
  const store = new TemplateStore(storage);
  const first = store.create('Invoice');
  store.setAreas([area()]);
  const copy = store.duplicate('Invoice 2');
  assert.deepEqual([copy.areas.length, store.active.id === copy.id, copy.areas[0].id === 'a'], [1, true, false]);
  store.rename('Letter');
  store.select(first.id);
  const again = new TemplateStore(storage);
  assert.deepEqual([again.templates.map((o) => o.name), again.active.name, again.areas], [['Invoice', 'Letter'], 'Invoice', [area()]]);
  let heard = 0;
  store.addEventListener('change', () => heard++);
  again.select(null);
  store.follow({ key: STORAGE_KEY, newValue: storage.map.get(STORAGE_KEY) });
  store.follow({ key: 'other', newValue: '{}' });
  assert.deepEqual([store.active, store.areas, heard], [null, [], 1]);
  again.select(copy.id);
  again.remove();
  assert.deepEqual([again.templates.length, again.active], [1, null]);
});

test('store: damaged or missing storage keeps the templates for the session', () => {
  const storage = memory();
  storage.map.set(STORAGE_KEY, '{broken');
  assert.equal(new TemplateStore(storage).templates.length, 0);
  for (const s of [null, memory({ full: true })]) {
    const store = new TemplateStore(s);
    store.create('A');
    store.setAreas([area()]);
    assert.deepEqual([store.kept, store.areas.length], [false, 1]);
  }
});

test('store: names are checked, and no more templates than allowed', () => {
  const store = new TemplateStore(memory());
  store.create('A');
  assert.throws(() => store.create(' A '), (e) => e.reason === 'taken');
  store.rename('A');
  for (let i = 1; i < MAX_TEMPLATES; i++) store.create(`T${i}`);
  assert.throws(() => store.create('more'), (e) => e.reason === 'full');
});

test('more areas than a template holds are refused, none is dropped (reports on beta.7, GPT 03)', () => {
  const store = new TemplateStore(null);
  const many = Array.from({ length: MAX_AREAS }, (_, i) => ({ id: String(i), x: i, y: 0, w: 100, h: 100, pages: 'all' }));
  store.create('A', many);
  assert.throws(() => store.setAreas([{ ...many[0], id: 'new' }, ...many]), (e) => e.reason === 'full');
  assert.deepEqual(store.areas.map((a) => a.id), many.map((a) => a.id));
});
