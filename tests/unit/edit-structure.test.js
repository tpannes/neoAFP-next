/**
 * The structure view in edit mode (feature 002, 3.0): the tree shows what the copy will have —
 * changed TLE values and NOP texts, added fields where they go, deleted, deactivated and
 * changed fields marked; details and bytes of a changed or added field are its new ones; a field
 * leads to its TLE (for editing) and to the page element it starts (for deactivating it).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, ebcdic, documentOf, page, nop } from '../helpers/afp-builder.js';
import { tle } from '../helpers/fixture-meta.js';

const ptx = (s) => field('D3EE9B', bytes(0x2b, 0xd3, 0x03 + s.length, 0xdb, ebcdic(s)));
const text = (...parts) => bytes(field('D3A89B', ebcdic('PT1', 8)), ...parts, field('D3A99B', ebcdic('PT1', 8)));

/**
 * Opens bytes with edit mode on.
 * @param {Uint8Array} data AFP bytes.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'structure.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/** The nodes inside the first page (BDT › BPG). */
async function pageNodes(ws, id) {
  const [bdt] = await ws.getTree(id);
  const bpg = (await ws.getTree(id, bdt.id)).find((n) => n.shortName === 'BPG');
  return ws.getTree(id, bpg.id);
}

const sample = () => documentOf('DOC1', page('PAGE1', tle(ebcdic('ACCOUNT'), ebcdic('A-1')), nop('HELLO'), text(ptx('ABC'))));

test('the tree shows changed TLE values and NOP texts, marked as changed', async () => {
  const { ws, id } = await open(sample());
  let nodes = await pageNodes(ws, id);
  const tleNode = nodes.find((n) => n.tle);
  const nopNode = nodes.find((n) => n.nop);
  assert.deepEqual([tleNode.tle.value, nopNode.nop, tleNode.edit, nopNode.edit], ['A-1', 'HELLO', undefined, undefined]);
  const t = await ws.getTleOfField(id, { row: tleNode.row });
  assert.deepEqual([t.name, t.value], ['ACCOUNT', 'A-1']);
  await ws.setTleValues(id, [{ id: t.id, value: 'B-22' }]);
  await ws.setNopText(id, [nopNode.row], 'WORLD!', 'nop');
  nodes = await pageNodes(ws, id);
  const [tleNow, nopNow] = [nodes.find((n) => n.tle), nodes.find((n) => n.nop)];
  assert.deepEqual([tleNow.tle.value, tleNow.edit, nopNow.nop, nopNow.edit], ['B-22', 'changed', 'WORLD!', 'changed']);
  assert.equal((await ws.getTleOfField(id, { row: tleNode.row })).value, 'B-22');
  // Its triplets, details and bytes are the new ones.
  const triplets = await ws.getTree(id, tleNow.id);
  assert.match(JSON.stringify(triplets.map((x) => x.preview)), /B-22/);
  const f = await ws.getField(id, tleNow.row);
  assert.equal(f.pending, true);
  assert.equal(f.offset, tleNode.offset);
  assert.match(JSON.stringify(f.triplets.map((x) => x.decoded)), /B-22/);
  const hex = (await ws.getHex(id, f.offset, f.length, 'ebcdic-273', { row: tleNow.row })).rows.map((r) => r.text).join('');
  assert.match(hex, /B-22/);
  // Deleting marks it deleted; undo brings the old value back unmarked.
  await ws.deleteNops(id, [nopNode.row], 'x');
  assert.equal((await pageNodes(ws, id)).find((n) => n.row === nopNode.row).edit, 'deleted');
  await ws.undo(id);
  await ws.undo(id);
  await ws.undo(id);
  nodes = await pageNodes(ws, id);
  assert.deepEqual([nodes.find((n) => n.tle).tle.value, nodes.find((n) => n.nop).nop, nodes.find((n) => n.nop).edit], ['A-1', 'HELLO', undefined]);
});

test('added fields appear where they go: after a field, or first in a page', async () => {
  const { ws, id } = await open(sample());
  const before = await pageNodes(ws, id);
  const nopNode = before.find((n) => n.nop);
  await ws.addNop(id, { after: nopNode.row }, 'AFTER HELLO', 'ebcdic-273');
  await ws.addNop(id, { pageStart: 1 }, 'PAGE START', 'ebcdic-273');
  const nodes = await pageNodes(ws, id);
  const shown = nodes.filter((n) => n.type === 'field').map((n) => n.nop ?? n.tle?.value ?? n.shortName);
  assert.deepEqual(shown.slice(0, 5), ['PAGE START', 'BAG', 'A-1', 'HELLO', 'AFTER HELLO']);
  const added = nodes.find((n) => n.nop === 'AFTER HELLO');
  assert.equal(added.edit, 'added');
  assert.equal(added.row, null);
  assert.equal(added.pageNumber, 1);
  // Details and bytes of an added field come from its key.
  const f = await ws.getField(id, null, added.key);
  assert.equal(f.shortName, 'NOP');
  assert.equal(f.offset, null);
  const hex = (await ws.getHex(id, 0, f.length, 'ebcdic-273', { key: added.key })).rows.map((r) => r.text).join('');
  assert.match(hex, /AFTER HELLO/);
  // Not repeated at the top level or in the text object.
  const [bdt] = await ws.getTree(id);
  assert.equal((await ws.getTree(id)).length, 1);
  assert.ok(!(await ws.getTree(id, bdt.id)).some((n) => n.edit === 'added'));
});

test('a field leads to the page element it starts; deactivating and activating mark it in the tree', async () => {
  const { ws, id } = await open(sample());
  const bpt = (await pageNodes(ws, id)).find((n) => n.shortName === 'BPT');
  const found = await ws.getContentElement(id, bpt.row);
  assert.equal(found.page, 1);
  assert.equal(found.element.type, 'text');
  // The only PTX field of a text object is no element of its own.
  assert.equal(await ws.getContentElement(id, bpt.row + 1), null);
  assert.equal(await ws.getContentElement(id, (await pageNodes(ws, id)).find((n) => n.nop).row), null);
  await ws.deactivateContent(id, 1, [bpt.row]);
  assert.equal((await pageNodes(ws, id)).find((n) => n.row === bpt.row).edit, 'deactivated');
  assert.equal((await ws.getField(id, bpt.row)).pending, undefined, 'a deactivated field shows its data as it is');
  await ws.activateContent(id, 1, [bpt.row]);
  assert.equal((await pageNodes(ws, id)).find((n) => n.row === bpt.row).edit, undefined, 'bytes put back are no change');
});

test('a TLE can be emptied, and brought back after it was deleted, with its value in the file', async () => {
  const { ws, id } = await open(sample());
  const node = async () => (await pageNodes(ws, id)).find((n) => n.shortName === 'TLE');
  const { row } = await node();
  const t = await ws.getTleOfField(id, { row });
  await ws.setTleValues(id, [{ id: t.id, value: '' }]);
  assert.deepEqual([(await node()).tle.value, (await node()).edit], ['', 'changed']);
  await ws.setTleValues(id, [{ id: t.id, value: null }]);
  assert.equal((await ws.getTleOfField(id, { row })).value, null);
  assert.equal((await node()).edit, 'deleted');
  // A value cannot bring it back (test report 4 finding 11); restoring does.
  await assert.rejects(ws.setTleValues(id, [{ id: t.id, value: 'X' }]), (e) => e.reason === 'unknownTle');
  const r = await ws.restoreTles(id, [t.id], 'back');
  assert.equal(r.touched, 1);
  assert.deepEqual([(await node()).tle.value, (await node()).edit], ['A-1', undefined]);
  assert.equal((await ws.getTleOfField(id, { row })).value, 'A-1');
  assert.equal((await ws.restoreTles(id, [t.id])).touched, 0, 'not deleted: skipped');
  await ws.undo(id);
  assert.equal((await node()).edit, 'deleted');
});
