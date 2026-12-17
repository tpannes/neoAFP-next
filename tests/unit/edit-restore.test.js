/**
 * Bringing back what pending changes removed (feature 002, 3.0, edit/restore.js): a removed
 * document, page, page element or NOP comes back on its own; what else the same change removed
 * stays removed; one undo takes the restoring back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, ebcdic, documentOf, page, nop, listFields } from '../helpers/afp-builder.js';
import { tle } from '../helpers/fixture-meta.js';

/**
 * Opens bytes with edit mode on.
 * @param {Uint8Array} data AFP bytes.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'restore.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/** The bytes of the copy. */
const copyOf = async (ws, id) => new Uint8Array(await (await ws.buildCopy(id)).blob.arrayBuffer());

const ptx = (s) => field('D3EE9B', bytes(0x2b, 0xd3, 0x03 + s.length, 0xdb, ebcdic(s)));
const text = (name, ...parts) => bytes(field('D3A89B', ebcdic(name, 8)), ...parts, field('D3A99B', ebcdic(name, 8)));

const sample = () => bytes(
  documentOf('DOC1', nop('GENERATOR'), page('PAGE1', tle(ebcdic('ACCOUNT'), ebcdic('A-1')), nop('N1')), page('PAGE2', nop('N2')), page('PAGE3')),
  documentOf('DOC2', page('PAGE4', text('PT1', ptx('ONE')), text('PT2', ptx('TWO')))),
  documentOf('DOC3', page('PAGE5')));

test('a page removed with others comes back on its own; the others stay removed; undo takes it back', async () => {
  const { ws, id } = await open(sample());
  const original = await copyOf(ws, id);
  await ws.removePages(id, [1, 2], 'pages');
  assert.deepEqual(ws.getRemoved(id).pages, [1, 2]);
  const tleRow = listFields(original).findIndex((f) => f.id === 'D3A090');
  assert.equal((await ws.getTleOfField(id, { row: tleRow })).value, null, 'the TLE of page 1 goes with it');
  const bpg1 = (await ws.getFields(id)).findIndex((f) => f.shortName === 'BPG');
  assert.deepEqual(ws.getRestorable(id, bpg1), { page: 1 });
  const r = await ws.restoreRemoved(id, { page: 1 }, 'back');
  assert.equal(r.touched, 1);
  assert.equal(r.count, 2, 'one change more');
  assert.deepEqual(ws.getRemoved(id).pages, [2]);
  assert.equal(ws.getRestorable(id, bpg1), null);
  assert.equal((await ws.getTleOfField(id, { row: tleRow })).value, 'A-1');
  assert.deepEqual((await ws.queryTleTable(id, { count: 10 })).rows.length > 0, true);
  // Page 2 back as well: the copy is the original.
  await ws.restoreRemoved(id, { page: 2 });
  assert.deepEqual(ws.getRemoved(id).pages, []);
  assert.deepEqual(await copyOf(ws, id), original);
  await ws.undo(id);
  await ws.undo(id);
  assert.deepEqual(ws.getRemoved(id).pages, [1, 2]);
  assert.equal((await ws.getTleOfField(id, { row: tleRow })).value, null);
  await ws.redo(id);
  assert.deepEqual(ws.getRemoved(id).pages, [2]);
});

test('a removed document comes back with its NOPs; the moved NOPs go back too', async () => {
  const { ws, id } = await open(sample());
  const original = await copyOf(ws, id);
  await ws.removeDocuments(id, [1]);
  assert.ok((await ws.getNops(id)).some((n) => n.state === 'moved'));
  assert.deepEqual(ws.getRestorable(id, 0), { document: 1 });
  // A page of the removed document: the document comes back, not the page.
  assert.equal((await ws.restoreRemoved(id, { page: 2 })).touched, 0);
  await ws.restoreRemoved(id, { document: 1 });
  assert.deepEqual(ws.getRemoved(id).documents, []);
  assert.ok(!(await ws.getNops(id)).some((n) => n.state === 'moved'));
  assert.deepEqual(await copyOf(ws, id), original);
  // Two documents removed in one change: one comes back, the other's removal is made again.
  await ws.removeDocuments(id, [1, 2]);
  await ws.restoreRemoved(id, { document: 2 });
  assert.deepEqual(ws.getRemoved(id).documents, [1]);
  assert.ok((await ws.getNops(id)).some((n) => n.state === 'moved' && n.text === 'GENERATOR'));
});

test('a deleted page element and a deleted NOP come back; the content inside a removed page does not', async () => {
  const { ws, id } = await open(sample());
  const original = await copyOf(ws, id);
  const elements = (await ws.getPageContent(id, 4)).elements;
  await ws.deleteContent(id, 4, elements.map((e) => e.id), 'both');
  assert.deepEqual(ws.getRestorable(id, elements[1].id), { content: { page: 4, id: elements[1].id } });
  await ws.restoreRemoved(id, { content: { page: 4, id: elements[1].id } });
  assert.deepEqual((await ws.getPageContent(id, 4)).elements.map((e) => e.state), ['deleted', null]);
  await ws.restoreRemoved(id, ws.getRestorable(id, elements[0].id));
  const nopRow = (await ws.getNops(id)).find((n) => n.text === 'N1').id;
  await ws.deleteNops(id, [nopRow], 'x');
  assert.deepEqual(ws.getRestorable(id, nopRow), { nop: nopRow });
  await ws.restoreRemoved(id, { nop: nopRow });
  assert.equal((await ws.getNops(id)).find((n) => n.id === nopRow).state ?? null, null);
  assert.deepEqual(await copyOf(ws, id), original);
  // Inside a removed page: the page comes back first.
  await ws.deleteContent(id, 4, [elements[0].id]);
  await ws.removePages(id, [4]);
  await assert.rejects(ws.restoreRemoved(id, { content: { page: 4, id: elements[0].id } }), (e) => e.reason === 'pageRemoved');
});

test('the outline of documents and pages; several pages and documents come back in one change', async () => {
  const { ws, id } = await open(sample());
  let o = await ws.getDocumentOutline(id);
  assert.deepEqual(o.documents.map((d) => [d.name, d.firstPage, d.pageCount, d.removed]), [['DOC1', 1, 3, false], ['DOC2', 4, 1, false], ['DOC3', 5, 1, false]]);
  assert.equal(o.pageCount, 5);
  assert.deepEqual(await ws.getPageNames(id, 2, 3), ['PAGE2', 'PAGE3', 'PAGE4']);
  await ws.removePages(id, [1, 2, 3]);
  await ws.removeDocuments(id, [2]);
  o = await ws.getDocumentOutline(id);
  assert.deepEqual(o.removedPages, [1, 2, 3, 4]);
  assert.deepEqual(o.restorablePages, [1, 2, 3]);
  assert.deepEqual(o.documents.map((d) => [d.removed, d.restorable]), [[false, false], [true, true], [false, false]], 'a document without pages stays');
  const r = await ws.restoreRemoved(id, [{ page: 1 }, { page: 3 }, { document: 2 }], 'back');
  assert.equal(r.touched, 3);
  assert.deepEqual((await ws.getDocumentOutline(id)).removedPages, [2]);
  await ws.undo(id);
  assert.deepEqual((await ws.getDocumentOutline(id)).removedPages, [1, 2, 3, 4]);
});
