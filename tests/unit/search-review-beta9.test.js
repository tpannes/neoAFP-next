/**
 * Page text search, findings of the test reports on 4.0.0-beta.9 (GPT 11, 12, 16; FR-060–FR-063):
 * the index follows resources and pending changes, words that text controls split are found and
 * marked, and every page with hits can be reached however many there are.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, ID, group, documentOf, environmentGroup, uint, resourceGroup, resource, ebcdic } from '../helpers/afp-builder.js';
import { AMI, AMB, RMI, SCFL, STC, TRN, cs, mapCodedFont, fontCharacterSet, codePage } from '../helpers/fixture-text.js';

const textObject = (...controls) => bytes(field(ID.BPT), field(ID.PTX, bytes(SCFL(1), AMI(300), AMB(2000), ...controls)), field(ID.EPT));
const page = (...content) => group(ID.BPG, 'PAGE', environmentGroup(11906, 16838, mapCodedFont()), ...content);
const fonts = () => resourceGroup(fontCharacterSet(), codePage());

async function open(...parts) {
  const ws = createWorkspace();
  const [file] = await ws.addFiles([createBufferSource(bytes(...parts), 'test.afp')], 'file');
  return { ws, id: file.id };
}

async function find(ws, id, text) {
  while (!(await ws.buildSearchIndex({ budgetMs: 1000 })).done);
  const found = await ws.search({ text, fileId: id });
  assert.equal(found.indexing, false);
  assert.equal(found.results.length, found.pages.length);
  for (const r of found.results) assert.ok(r.match, 'a result shows its match');
  return found;
}

test('resources opened later: their text is found (GPT 11)', async () => {
  const include = field('D3AF5F', bytes(ebcdic('S1LATE', 8), uint(0, 3), uint(0, 3)));
  const { ws, id } = await open(fonts(), documentOf('D', page(include)));
  assert.equal((await find(ws, id, 'ABC')).pages.length, 0);
  await ws.addFiles([createBufferSource(resourceGroup(resource('S1LATE', 0x5f, group(ID.BPS, 'S1LATE', textObject(TRN('ABC'))))), 's1late.afp')], 'file');
  assert.equal((await ws.search({ text: 'ABC', fileId: id })).indexing, true);
  assert.deepEqual([...(await find(ws, id, 'ABC')).pages], [1]);
});

test('deleted, deactivated and restored text: only what the page shows is found (GPT 11)', async () => {
  for (const action of ['deleteContent', 'deactivateContent']) {
    for (const indexedBefore of [true, false]) {
      const { ws, id } = await open(fonts(), documentOf('D', page(textObject(TRN('ABC'))), page(textObject(TRN('ABC')))));
      ws.startEdit(id);
      if (indexedBefore) assert.deepEqual([...(await find(ws, id, 'ABC')).pages], [1, 2]);
      const [element] = (await ws.getPageContent(id, 1)).elements;
      await ws[action](id, 1, [element.id]);
      // At once, before the page is indexed again: no hit on it.
      assert.ok(![...(await ws.search({ text: 'ABC', fileId: id })).pages].includes(1));
      assert.deepEqual([...(await find(ws, id, 'ABC')).pages], [2], `${action}, indexed before: ${indexedBefore}`);
      await ws.undo(id);
      assert.deepEqual([...(await find(ws, id, 'ABC')).pages], [1, 2], 'undo');
      await ws.redo(id);
      assert.deepEqual([...(await find(ws, id, 'ABC')).pages], [2], 'redo');
      await ws.stopEdit(id, { discard: true });
      assert.deepEqual([...(await find(ws, id, 'ABC')).pages], [1, 2], 'discarded');
    }
  }
});

test('corrected text is found, the old one not (GPT 11)', async () => {
  const { ws, id } = await open(fonts(), documentOf('D', page(textObject(TRN('ABC')))));
  ws.startEdit(id);
  assert.equal((await find(ws, id, 'ABC')).pages.length, 1);
  const { items } = await ws.getRenderModel(id, 1);
  await ws.setText(id, 1, await ws.getTextPiece(id, items.find((i) => i.type === 'glyphRun'), 0), 'CAB');
  assert.equal((await find(ws, id, 'ABC')).pages.length, 0);
  assert.equal((await find(ws, id, 'CAB')).pages.length, 1);
});

test('a word split by controls is one word; a real gap stays one (GPT 12)', async () => {
  const cases = [
    [[TRN('ABC')], 1], [[TRN('AB'), TRN('C')], 1], [[TRN('AB'), STC(2), TRN('C')], 1], [[TRN('AB'), cs(248, 5), TRN('C')], 1],
    [[TRN('A'), TRN('B'), TRN('C')], 1],
    [[TRN('AB'), RMI(144), TRN('C')], 0], [[TRN('AB '), TRN('C')], 0], [[TRN('AB'), AMI(300), AMB(3000), TRN('C')], 0],
    // Printed twice at the same place (bold): not "ABCABC".
    [[TRN('ABC'), AMI(302), TRN('ABC')], 2],
  ];
  for (const [controls, count] of cases) {
    const { ws, id } = await open(fonts(), documentOf('D', page(textObject(...controls))));
    const found = await find(ws, id, 'ABC');
    assert.equal(found.occurrences[0] ?? 0, count);
    if (!count) continue;
    const { items } = await ws.getRenderModel(id, 1);
    const { marks } = found.results[0].location;
    assert.equal(marks.length, count);
    for (const m of marks) assert.equal([m, ...(m.more ?? [])].map((r) => items[r.itemIndex].text.slice(r.charStart, r.charEnd)).join(''), 'ABC');
    assert.equal((await find(ws, id, 'ABCABC')).pages.length, 0);
  }
});

test('every page with hits is known, beyond the results returned (GPT 16)', async () => {
  const one = page(textObject(TRN('ABC')));
  const { ws, id } = await open(fonts(), documentOf('D', ...Array.from({ length: 30 }, () => one)));
  while (!(await ws.buildSearchIndex({ budgetMs: 1000 })).done);
  const { results, pages, occurrences, terms } = await ws.search({ text: 'abc', fileId: id }, 3);
  assert.equal(results.length, 3);
  assert.deepEqual([...pages], Array.from({ length: 30 }, (_, i) => i + 1));
  assert.ok(occurrences.every((n) => n === 1));
  const last = await ws.resolveSearchHit({ terms, location: { fileId: id, pageNumber: 30 } });
  assert.equal(last.match, 'ABC');
  assert.equal(last.location.marks.length, 1);
});

test('the search box reaches the last page, wraps around and keeps its place after a correction (GPT 16)', async () => {
  // The component without a page: only what its logic touches.
  globalThis.HTMLElement ??= class extends EventTarget {};
  globalThis.customElements ??= { define() {} };
  globalThis.window ??= { matchMedia: () => new EventTarget() };
  globalThis.document ??= { documentElement: { dataset: {}, removeAttribute() {}, setAttribute() {} } };
  const { PageSearch } = await import('../../src/viewer/components/page-search.js');
  const n = 10001;
  let hits = Array.from({ length: n }, () => [{ itemIndex: 1, charStart: 0, charEnd: 3 }, { itemIndex: 4, charStart: 2, charEnd: 5 }]);
  const methods = {
    buildSearchIndex: () => ({ done: true }),
    search: () => {
      const pages = hits.flatMap((m, i) => (m.length ? [i + 1] : []));
      return { results: [], terms: ['abc'], pages: Int32Array.from(pages), occurrences: Uint32Array.from(pages, (p) => hits[p - 1].length), indexing: false, limited: null };
    },
    resolveSearchHit: ({ location }) => ({ location: { ...location, marks: hits[location.pageNumber - 1] } }),
  };
  const search = new PageSearch();
  search.client = { request: async ({ method, args }) => methods[method](...args) };
  search.input = { value: 'abc' };
  search.fileId = 'f1';
  const shown = [];
  search.addEventListener('hit', (e) => { if (e.detail.itemIndex !== undefined) shown.push([e.detail.pageNumber, e.detail.itemIndex]); });
  await search.run();
  while (shown.length < 1) await new Promise((r) => setTimeout(r));
  assert.equal(search.total, 2 * n);
  await search.step(-1);
  await search.step(-1);
  await search.step(1);
  await search.step(1);
  assert.deepEqual(shown, [[1, 1], [n, 4], [n, 1], [n, 4], [1, 1]]);

  // The hit shown is corrected: the next step goes to the one after it, not past it.
  hits = hits.map((m, i) => (i === 0 ? m.slice(1) : m));
  search.invalidate();
  await new Promise((r) => setTimeout(r, 20));
  await search.step(1);
  assert.deepEqual(shown.at(-1), [1, 4]);
  await search.step(1);
  assert.deepEqual(shown.at(-1), [2, 1]);
  // Its page has no hits left: on to the next page.
  hits = hits.map((m, i) => (i === 1 ? [] : m));
  search.invalidate();
  await new Promise((r) => setTimeout(r, 20));
  await search.step(1);
  assert.deepEqual(shown.at(-1), [3, 1]);
});
