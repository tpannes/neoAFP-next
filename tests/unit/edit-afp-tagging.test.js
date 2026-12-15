/**
 * Rewriting AFP Tagging pointers for the edited copy (task T094, FR-006, research E11): counts
 * of BeginIndex/EndIndex/IndexElement, the `page` attribute and a DOMNode's fromPage/toPage
 * follow removed pages and deleted or deactivated content, so every pointer that keeps its
 * target finds the same data in the copy; the Metadata Object gets its new total length and is
 * re-split over Object Container Data fields; a compressed Metadata Object is listed instead.
 *
 * The test file: document DOC00001 with page group GROUP001 holding the Metadata Object, then
 * page PAGE000A (one text object) and page PAGE0001 (three text objects A, B, C).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { metadataObject } from '../helpers/fixture-meta.js';
import { bytes, field, uint, ebcdic, triplet, group, documentOf, environmentGroup, pageGroup, ID, listFields } from '../helpers/afp-builder.js';
import { fieldData } from '../../src/lib/modca/access.js';
import { setAttribute } from '../../src/lib/edit/afp-tagging.js';

const NS = 'https://www.afpconsortium.org/schemas/metadata/metadata-2/1.0';
const OCD = 'D3EE92';

/**
 * An AFPT Metadata Object; its data split over OCD fields of at most 30,000 bytes.
 * @param {string} body DOMNodes.
 * @param {{gzip?: boolean, pad?: number}} [o] GZIP-compressed; length of a comment that pads the XML.
 * @returns {Uint8Array} Begin Object Container … End Object Container.
 */
function taggingObject(body, o = {}) {
  const xml = `<DocumentObjectModel xmlns="${NS}" version="1.0" method="Index">${o.pad ? `<!--${'x'.repeat(o.pad)}-->` : ''}${body}</DocumentObjectModel>`;
  const mo = o.gzip
    ? metadataObject(xml, { format: 'AFPT', compression: 'GZIP', data: new Uint8Array(gzipSync(Buffer.from(xml))) })
    : metadataObject(xml, { format: 'AFPT' });
  const oid = triplet(0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x06, 0x07, 0x2b, 0x12, 0x00, 0x04, 0x01, 0x01, 67, ...Array(7).fill(0));
  const parts = [];
  for (let k = 0; k < mo.length; k += 30000) parts.push(field(ID.OCD, mo.subarray(k, k + 30000)));
  return bytes(field(ID.BOC, bytes(ebcdic('MO000001', 8), oid)), ...parts, field(ID.EOC, ebcdic('MO000001', 8)));
}

/**
 * A text object.
 * @param {string} name Object name.
 * @param {string} text Text.
 * @returns {Uint8Array} BPT … EPT.
 */
function text(name, text) {
  return group(ID.BPT, name, field(ID.PTX, bytes(0x2b, 0xd3, 0x04, 0xd3, uint(500, 2), text.length + 2, 0xda, ebcdic(text))));
}

/**
 * Builds the test file.
 * @param {string} body DOMNodes of the Metadata Object.
 * @param {object} [o] Options for taggingObject.
 * @returns {Uint8Array} File.
 */
function build(body, o) {
  return documentOf('DOC00001', pageGroup('GROUP001', taggingObject(body, o),
    group(ID.BPG, 'PAGE000A', environmentGroup(), text('TXTZ', 'ZERO')),
    group(ID.BPG, 'PAGE0001', environmentGroup(), text('TXTA', 'ALPHA'), text('TXTB', 'BRAVO'), text('TXTC', 'CHARLIE'))));
}

/** A DOMNode with one AFPTag. */
const node = (did, tag, page = 2, attrs = '') => `<DOMNode did="${did}"${attrs}><SemanticProperties><NodeType>P</NodeType></SemanticProperties><AFPTag tid="${did}" page="${page}">${tag}</AFPTag></DOMNode>`;
const PTX_C = '<IndexElement AFPId="PTX" count="3"/><Offset bytes="14" length="7"/>';
const RANGE_C = '<BeginIndex AFPId="BPT" count="3"/><EndIndex AFPId="EPT" count="1"/>';
const RANGE_BC = '<BeginIndex AFPId="BPT" count="2"/><EndIndex AFPId="EPT" count="2"/>';

/**
 * Opens a file in edit mode.
 * @param {Uint8Array} data File.
 * @returns {Promise<{ws: object, id: string}>} Workspace and id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'tagged.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/**
 * The data each AFPTag points to.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<(string|null)[]>} Hex of the target fields' data per tag.
 */
async function targetsOf(ws, id) {
  const file = ws.getFileRecord(id);
  const out = [];
  for (const packet of await ws.getXmp(id)) {
    const visit = async (nodes) => {
      for (const n of nodes) {
        for (const tag of n.tags) {
          const t = tag.target ?? {};
          const rows = t.row !== undefined ? [t.row] : t.fromRow !== undefined ? [t.fromRow, t.toRow] : [];
          out.push(rows.length ? (await Promise.all(rows.map(async (r) => Buffer.from(await fieldData(file, r)).toString('hex')))).join('|') : null);
        }
        await visit(n.children);
      }
    };
    if (packet.tagging) await visit(packet.tagging.nodes);
  }
  return out;
}

/**
 * Builds the copy and opens it.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<{ws: object, id: string, bytes: Uint8Array, packet: object}>} Copy.
 */
async function openCopy(ws, id) {
  const { blob } = await ws.buildCopy(id);
  const data = new Uint8Array(await blob.arrayBuffer());
  const copy = createWorkspace();
  const [f] = await copy.addFiles([createBufferSource(data, 'copy.afp')], 'file');
  return { ws: copy, id: f.id, bytes: data, packet: (await copy.getXmp(f.id)).find((p) => p.tagging) };
}

/** The afpTag references of prepareCopy. */
const tagRefs = async (ws, id) => (await ws.prepareCopy(id)).unsatisfiedRefs.filter((r) => r.kind === 'afpTag').map((r) => r.reason);

test('deleted content before the targets: the counts follow, the targets stay the same', async () => {
  const { ws, id } = await open(build(node(1, PTX_C) + node(2, RANGE_C) + node(3, RANGE_BC)));
  const before = await targetsOf(ws, id);
  assert.ok(before.every(Boolean), 'all tags resolve in the original');
  const a = (await ws.getPageContent(id, 2)).elements.find((e) => e.type === 'text');
  await ws.deleteContent(id, 2, [a.id]);
  assert.deepEqual(await tagRefs(ws, id), []);
  assert.equal((await ws.prepareCopy(id)).taggingUpdates, 3);
  const copy = await openCopy(ws, id);
  assert.deepEqual(await targetsOf(copy.ws, copy.id), before);
  assert.match(copy.packet.rawText, /<IndexElement AFPId="PTX" count="2"\/>/);
  // C: BPT 3 → 2; B … C: BPT 2 → 1, its end counts EPTs from B and stays 2.
  assert.match(copy.packet.rawText, /<AFPTag tid="2" page="2"><BeginIndex AFPId="BPT" count="2"\/><EndIndex AFPId="EPT" count="1"\/>/);
  assert.match(copy.packet.rawText, /<AFPTag tid="3" page="2"><BeginIndex AFPId="BPT" count="1"\/><EndIndex AFPId="EPT" count="2"\/>/);
  assert.deepEqual((await copy.ws.getDiagnostics({ fileId: copy.id })).filter((d) => d.severity === 'error'), []);
});

test('deactivated content: a tag counting past it is rewritten, one pointing to it is listed', async () => {
  const { ws, id } = await open(build(node(1, PTX_C) + node(2, '<IndexElement AFPId="PTX" count="2"/><Offset bytes="14" length="5"/>')));
  const before = await targetsOf(ws, id);
  const b = (await ws.getPageContent(id, 2)).elements.filter((e) => e.type === 'text')[1];
  await ws.deactivateContent(id, 2, [b.id]);
  assert.deepEqual(await tagRefs(ws, id), ['target']);
  const copy = await openCopy(ws, id);
  assert.equal((await targetsOf(copy.ws, copy.id))[0], before[0], 'CHARLIE found again');
});

test('a removed page: the page attribute and fromPage/toPage follow; a node on the removed page is listed', async () => {
  const body = node(1, PTX_C, 2, ' fromPage="2" toPage="2"') + node(2, '<IndexElement AFPId="PTX" count="1"/><Offset bytes="14" length="4"/>', 1, ' fromPage="1"');
  const { ws, id } = await open(build(body));
  const before = await targetsOf(ws, id);
  await ws.removePages(id, [1]);
  assert.deepEqual(await tagRefs(ws, id), ['target', 'page']);
  const copy = await openCopy(ws, id);
  assert.match(copy.packet.rawText, /<DOMNode did="1" fromPage="1" toPage="1">/);
  assert.match(copy.packet.rawText, /<AFPTag tid="1" page="1">/);
  assert.equal((await targetsOf(copy.ws, copy.id))[0], before[0]);
});

test('attributes are replaced in place or added when left out (default 1)', () => {
  assert.equal(setAttribute('<BeginIndex AFPId="BPT" count="3"/>', 'count', 2), '<BeginIndex AFPId="BPT" count="2"/>');
  assert.equal(setAttribute("<m:BeginIndex AFPId='BPT' m:count = ' 3 '/>", 'count', 2), "<m:BeginIndex AFPId='BPT' m:count = '2'/>");
  assert.equal(setAttribute('<BeginIndex AFPId="BPT"/>', 'count', 2), '<BeginIndex AFPId="BPT" count="2"/>');
  assert.equal(setAttribute('<AFPTag tid="1">', 'page', 4), '<AFPTag tid="1" page="4">');
  assert.equal(setAttribute('<DOMNode did="1" toPage="3">', 'fromPage', 2), '<DOMNode did="1" toPage="3" fromPage="2">', 'toPage is not fromPage');
});

test('an XML that grows past one field is re-split over Object Container Data fields', async () => {
  const pad = 32700 - 200;
  const { ws, id } = await open(build(node(1, PTX_C) + node(2, RANGE_C), { pad }));
  const fieldsBefore = listFields(build(node(1, PTX_C) + node(2, RANGE_C), { pad })).filter((f) => f.id === OCD).length;
  const before = await targetsOf(ws, id);
  const a = (await ws.getPageContent(id, 2)).elements.find((e) => e.type === 'text');
  await ws.deleteContent(id, 2, [a.id]);
  const copy = await openCopy(ws, id);
  const ocds = listFields(copy.bytes).filter((f) => f.id === OCD);
  assert.ok(ocds.length >= fieldsBefore, `${ocds.length} OCD fields`);
  assert.ok(ocds.every((f) => f.length <= 32768));
  assert.deepEqual(await targetsOf(copy.ws, copy.id), before);
});

test('a compressed Metadata Object is not rewritten: its affected tags are listed', async () => {
  const { ws, id } = await open(build(node(1, PTX_C), { gzip: true }));
  assert.ok((await targetsOf(ws, id))[0], 'the GZIP tagging is read');
  const a = (await ws.getPageContent(id, 2)).elements.find((e) => e.type === 'text');
  await ws.deleteContent(id, 2, [a.id]);
  assert.deepEqual(await tagRefs(ws, id), ['count']);
  assert.equal((await ws.prepareCopy(id)).taggingUpdates, 0);
});
