/**
 * Deleting and deactivating page content (feature 002-afp-editor, US5, FR-040–FR-044, tasks
 * T037/T038): the elements of a page with where they are drawn; deleting leaves their fields out
 * of the copy; deactivating turns each field into a NOP of the same length with the same data, so
 * every other byte stays where it was; the page view and the structure tree show the pending
 * state; undo brings the element back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, ebcdic, documentOf, page, listFields, ID } from '../helpers/afp-builder.js';

const fixture = (name) => readFile(new URL(`../fixtures/synthetic/${name}`, import.meta.url)).then((b) => new Uint8Array(b));

/**
 * Opens bytes with edit mode on.
 * @param {Uint8Array} data AFP bytes.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'content.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/**
 * Builds the copy.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<Uint8Array>} Copy.
 */
async function copyOf(ws, id) {
  const { blob } = await ws.buildCopy(id);
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Opens bytes in a new workspace.
 * @param {Uint8Array} data Bytes.
 * @returns {Promise<{ws: object, id: string}>} Workspace and id.
 */
async function reopen(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'copy.afp')], 'file');
  return { ws, id: f.id };
}

/** The text drawn on a page. */
const textOf = async (ws, id, p) => (await ws.getRenderModel(id, p)).items.filter((i) => i.type === 'glyphRun').map((i) => i.text).join('|');

test('the content of a page: text, includes, objects with type, name, rows and where they are drawn', async () => {
  const { ws, id } = await open(await fixture('us1-overlay-segment.afp'));
  const list = (await ws.getPageContent(id, 1)).elements;
  assert.deepEqual(list.map((e) => [e.type, e.name]), [['text', 'PT000001'], ['pageSegment', 'S1NEOSEG'], ['overlay', 'O1NEOOVL']]);
  for (const e of list) {
    assert.ok(e.box && e.box.width > 0, `${e.type} has a box`);
    assert.ok(e.text, `${e.type} has a preview`);
    assert.equal(e.state, null);
  }
  const kinds = new Set();
  for (const name of ['us1-barcodes.afp', 'us1-images.afp', 'us1-graphics.afp', 'us1-object-containers.afp']) {
    const f = await open(await fixture(name));
    for (const e of (await f.ws.getPageContent(f.id, 1)).elements) kinds.add(e.type);
  }
  assert.deepEqual([...kinds].sort(), ['barcode', 'container', 'graphics', 'image']);
  await assert.rejects(ws.getPageContent(id, 2), (e) => e.reason === 'unknownPage');
});

test('a text object with several PTX fields lists each of them; a PTX directly in the page is an element too', async () => {
  const ptx = (s) => field('D3EE9B', bytes(0x2b, 0xd3, 0x03 + s.length, 0xdb, ebcdic(s)));
  const text = (...parts) => bytes(field('D3A89B', ebcdic('PT1', 8)), ...parts, field('D3A99B', ebcdic('PT1', 8)));
  const { ws, id } = await open(documentOf('DOC1', page('PAGE1', text(ptx('ONE'), ptx('TWO'))), page('PAGE2', ptx('LOOSE'))));
  const one = (await ws.getPageContent(id, 1)).elements;
  assert.deepEqual(one.map((e) => [e.type, e.parent === null]), [['text', true], ['ptx', false], ['ptx', false]]);
  const two = (await ws.getPageContent(id, 2)).elements;
  assert.deepEqual(two.map((e) => e.type), ['ptx']);
  // Deleting one PTX field leaves the other.
  await ws.deleteContent(id, 1, [one[1].id]);
  const copy = await copyOf(ws, id);
  assert.equal(listFields(copy).filter((f) => f.id === 'D3EE9B').length, 2);
  const after = (await ws.getPageContent(id, 1)).elements;
  assert.deepEqual(after.map((e) => e.state), [null, 'deleted', null]);
  // Deleting the object covers its fields.
  await ws.deleteContent(id, 1, [after[0].id, after[2].id]);
  assert.deepEqual(((await ws.getPageContent(id, 1)).elements).map((e) => e.state), ['deleted', 'deleted', 'deleted']);
  assert.equal(listFields(await copyOf(ws, id)).filter((f) => f.id === 'D3A89B').length, 0);
});

test('deactivate: every field of the element becomes a NOP of the same length; all other bytes stay', async () => {
  const original = await fixture('us1-overlay-segment.afp');
  const { ws, id } = await open(original);
  const [textEl, segment] = (await ws.getPageContent(id, 1)).elements;
  assert.match(await textOf(ws, id, 1), /ABC/);
  const r = await ws.deactivateContent(id, 1, [segment.id, textEl.id], 'off');
  assert.equal(r.touched, 2);
  const copy = await copyOf(ws, id);
  assert.equal(copy.length, original.length);
  const changed = [];
  for (let i = 0; i < copy.length; i++) if (copy[i] !== original[i]) changed.push(i);
  const fields = listFields(original);
  const expected = [];
  for (const row of [segment.id, ...Array.from({ length: textEl.to - textEl.from + 1 }, (_, k) => textEl.from + k)]) {
    const f = fields[row];
    for (const k of [3, 4, 5]) if (original[f.offset + k] !== [0xd3, 0xee, 0xee][k - 3]) expected.push(f.offset + k);
  }
  assert.deepEqual(changed, expected.sort((a, b) => a - b));
  // The copy draws neither; the overlay stays.
  const c = await reopen(copy);
  const drawn = await textOf(c.ws, c.id, 1);
  assert.doesNotMatch(drawn, /ABBA/);
  assert.match(drawn, /CAB/);
  assert.deepEqual(((await c.ws.getPageContent(c.id, 1)).elements).map((e) => e.type), ['overlay']);
});

test('delete: the fields leave the copy; the page view hides the element until undo', async () => {
  const { ws, id } = await open(await fixture('us1-barcodes.afp'));
  const list = (await ws.getPageContent(id, 1)).elements;
  const before = (await ws.getRenderModel(id, 1)).items.length;
  await ws.deleteContent(id, 1, [list[0].id], 'del');
  const hidden = (await ws.getRenderModel(id, 1)).items.length;
  assert.ok(hidden < before, 'fewer items drawn');
  assert.equal(((await ws.getPageContent(id, 1)).elements)[0].state, 'deleted');
  const copy = await reopen(await copyOf(ws, id));
  assert.equal(((await copy.ws.getPageContent(copy.id, 1)).elements).length, list.length - 1);
  assert.equal((await copy.ws.getRenderModel(copy.id, 1)).items.length, hidden);
  // Deleting again does nothing; undo shows it again.
  assert.equal((await ws.deleteContent(id, 1, [list[0].id])).touched, 0);
  await ws.undo(id);
  assert.equal((await ws.getRenderModel(id, 1)).items.length, before);
  assert.equal(((await ws.getPageContent(id, 1)).elements)[0].state, null);
  await assert.rejects(ws.deleteContent(id, 1, [99999]), (e) => e.reason === 'unknownContent');
});

test('the structure tree marks deleted and deactivated fields', async () => {
  const { ws, id } = await open(await fixture('us1-barcodes.afp'));
  const [a, b] = (await ws.getPageContent(id, 1)).elements;
  await ws.deleteContent(id, 1, [a.id]);
  await ws.deactivateContent(id, 1, [b.id]);
  const path = await ws.getTreePath(id, { row: a.id });
  const children = await ws.getTree(id, path.at(-2));
  const byRow = new Map(children.filter((n) => n.type === 'field').map((n) => [n.row, n.edit ?? null]));
  assert.equal(byRow.get(a.id), 'deleted');
  assert.equal(byRow.get(b.id), 'deactivated');
  assert.equal(byRow.get(b.to + 1) ?? null, null);
});

test('activate: a deactivated element gets back its fields as they were, a text correction included', async () => {
  const original = await fixture('us1-text.afp');
  const { ws, id } = await open(original);
  const runs = async () => (await ws.getRenderModel(id, 1)).items.filter((i) => i.type === 'glyphRun');
  const bac = (await runs()).find((r) => r.text === 'BAC');
  await ws.setText(id, 1, await ws.getTextPiece(id, bac, 0), 'CCA', 'fix');
  const fixed = await copyOf(ws, id);
  const elements = (await ws.getPageContent(id, 1)).elements;
  const textEl = elements.find((e) => e.type === 'text') ?? elements[0];
  await ws.deactivateContent(id, 1, [textEl.id], 'off');
  assert.ok(!(await runs()).some((r) => r.text === 'CCA'), 'deactivated: not drawn');
  // Activating again only undoes the deactivation: the correction stays.
  const r = await ws.activateContent(id, 1, [textEl.id], 'on');
  assert.equal(r.touched, 1);
  assert.equal((await ws.getPageContent(id, 1)).elements.find((e) => e.id === textEl.id).state, null);
  assert.ok((await runs()).some((x) => x.text === 'CCA'));
  assert.deepEqual(await copyOf(ws, id), fixed);
  assert.equal(r.count, 3, 'correction, deactivation and activation in the change list');
  // Undo of the activation deactivates it again; elements not deactivated are skipped.
  await ws.undo(id);
  assert.equal((await ws.getPageContent(id, 1)).elements.find((e) => e.id === textEl.id).state, 'deactivated');
  await ws.redo(id);
  assert.equal((await ws.activateContent(id, 1, [textEl.id])).touched, 0);
  // Deactivating after activating works again, and so does activating after that.
  await ws.deactivateContent(id, 1, [textEl.id]);
  await ws.activateContent(id, 1, [textEl.id]);
  assert.deepEqual(await copyOf(ws, id), fixed);
});
