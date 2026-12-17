/**
 * References the edited copy may no longer satisfy (task T086, FR-006, research E11): AFP
 * Tagging pointers that count TLEs or point to a changed or deleted TLE, Link Logical Elements
 * naming a deleted TLE, and the note on a document index kept in a separate file.
 *
 * The test file has a page group GROUP001 with a group TLE and a Metadata Object of format AFPT
 * (outside the page, so it counts in the page given by the AFPTag's `page` attribute), then page
 * PAGE0001 with two TLEs (ACCOUNT, CHANNEL) and text, and page group GROUP002 with its own TLE.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { metadataObject, tle } from '../helpers/fixture-meta.js';
import { bytes, field, uint, ebcdic, triplet, group, documentOf, environmentGroup, pageGroup, page, ID } from '../helpers/afp-builder.js';

const NS = 'https://www.afpconsortium.org/schemas/metadata/metadata-2/1.0';
const LLE = 'D3B490';

/**
 * An AFPT Metadata Object with one DOMNode per tag.
 * @param {string[]} tags AFPTag contents (BeginIndex/EndIndex or IndexElement/Offset).
 * @param {number} [page] The tags' page attribute.
 * @returns {Uint8Array} Begin Object Container … End Object Container.
 */
function taggingObject(tags, page = 1) {
  const xml = `<DocumentObjectModel xmlns="${NS}" version="1.0" method="Index">${tags
    .map((t, i) => `<DOMNode did="${i + 1}"><SemanticProperties><NodeType>P</NodeType></SemanticProperties><AFPTag tid="${i + 1}" page="${page}">${t}</AFPTag></DOMNode>`)
    .join('')}</DocumentObjectModel>`;
  const oid = triplet(0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x06, 0x07, 0x2b, 0x12, 0x00, 0x04, 0x01, 0x01, 67, ...Array(7).fill(0));
  return bytes(field(ID.BOC, bytes(ebcdic('MO000001', 8), oid)), field(ID.OCD, metadataObject(xml, { format: 'AFPT' })), field(ID.EOC, ebcdic('MO000001', 8)));
}

/**
 * A Link Logical Element whose source names a TLE by its Process Element Name (FQN X'0C').
 * @param {string} name TLE name.
 * @returns {Uint8Array} The LLE.
 */
function link(name) {
  const source = bytes(triplet(0x02, 0x0c, 0x00, ebcdic(name)));
  const target = bytes(triplet(0x02, 0x87, 0x00, ebcdic('PAGE0001', 8)));
  return field(LLE, bytes(0x01, 0x00, uint(source.length + 3, 2), 0x02, source, uint(target.length + 3, 2), 0x03, target));
}

/**
 * Builds the test file.
 * @param {{tags?: string[], links?: string[]}} [o] AFPTags of the Metadata Object; names the
 *   LLEs after GROUP002 refer to.
 * @returns {Uint8Array} The file.
 */
function build(o = {}) {
  const text = group(ID.BPT, 'TXT1', field(ID.PTX, bytes(0x2b, 0xd3, 0x04, 0xd3, uint(500, 2), ebcdic('HELLO'))));
  const page1 = group(ID.BPG, 'PAGE0001', environmentGroup(),
    tle(ebcdic('ACCOUNT'), ebcdic('A-100'), { extra: [triplet(0x02, 0x0c, 0x00, ebcdic('TAGA'))] }),
    tle(ebcdic('CHANNEL'), ebcdic('PRINT')), text);
  return documentOf('DOC00001',
    pageGroup('GROUP001', tle(ebcdic('CUSTOMER'), ebcdic('C1')), ...(o.tags ? [taggingObject(o.tags)] : []), page1),
    pageGroup('GROUP002', tle(ebcdic('CUSTOMER'), ebcdic('C2')), page('PAGE0002')),
    ...(o.links ?? []).map(link));
}

/**
 * Opens a file in edit mode.
 * @param {Uint8Array} data File.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'refs.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/**
 * Row of a TLE owner in the TLE table.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @param {string} owner Owner name.
 * @returns {Promise<number>} Row.
 */
async function rowOf(ws, id, owner) {
  const { rows } = await ws.queryTleTable(id, { count: 100 });
  return rows.find((r) => r.ownerName === owner).row;
}

/**
 * Sets a TLE value.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @param {string} owner Owner name.
 * @param {string} name TLE name.
 * @param {string} value New value.
 * @returns {Promise<void>} Resolves when set.
 */
async function setValue(ws, id, owner, name, value) {
  const [t] = await ws.getTleCell(id, await rowOf(ws, id, owner), name);
  await ws.setTleValues(id, [{ id: t.id, value }]);
}

/**
 * The references of prepareCopy without the separate-index note.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<object[]>} References.
 */
async function refs(ws, id) {
  return (await ws.prepareCopy(id)).unsatisfiedRefs.filter((r) => r.kind !== 'separateIndex');
}


/**
 * The data of what each AFPTag points to, in a file (open in a workspace).
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<(string|null)[]>} Per tag: hex of its target fields' data, or null.
 */
async function targetsOf(ws, id) {
  const file = ws.getFileRecord(id);
  const out = [];
  const { fieldData } = await import('../../src/lib/modca/access.js');
  for (const packet of await ws.getXmp(id)) {
    if (!packet.tagging) continue;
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
    await visit(packet.tagging.nodes);
  }
  return out;
}

/**
 * Builds the copy and opens it.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<{ws: object, id: string, xml: string}>} The copy and its tagging XML.
 */
async function openCopy(ws, id) {
  const { blob } = await ws.buildCopy(id);
  const copy = createWorkspace();
  const [f] = await copy.addFiles([createBufferSource(new Uint8Array(await blob.arrayBuffer()), 'copy.afp')], 'file');
  const xml = (await copy.getXmp(f.id)).find((p) => p.tagging)?.rawText ?? '';
  return { ws: copy, id: f.id, xml };
}

const SECOND_TLE = '<IndexElement AFPId="TLE" count="2"/><Offset bytes="9" length="3"/>';
const FIRST_TLE = '<IndexElement AFPId="TLE" count="1"/><Offset bytes="9" length="3"/>';
const TEXT = '<IndexElement AFPId="PTX" count="1"/><Offset bytes="14" length="5"/>';

test('the AFPTags of the test file point where they should', async () => {
  const { ws, id } = await open(build({ tags: [SECOND_TLE, TEXT] }));
  const [packet] = await ws.getXmp(id);
  const [a, b] = packet.tagging.nodes;
  const index = ws.getFileRecord(id).index;
  assert.equal(index.id[a.tags[0].target.row], 0xd3a090, 'a TLE of PAGE0001');
  assert.equal(index.id[b.tags[0].target.row], 0xd3ee9b);
});

test('a changed TLE an AFPTag points into is listed', async () => {
  const { ws, id } = await open(build({ tags: [SECOND_TLE, TEXT] }));
  await setValue(ws, id, 'PAGE0001', 'CHANNEL', 'MAIL');
  assert.deepEqual((await refs(ws, id)).map((r) => [r.kind, r.reason, r.pageNumber]), [['afpTag', 'bytes', 1]]);
});

test('a deleted TLE: the tag pointing to it is listed, a tag counting past it is rewritten (T094)', async () => {
  const { ws, id } = await open(build({ tags: [FIRST_TLE, SECOND_TLE, TEXT] }));
  const before = await targetsOf(ws, id);
  await ws.deleteTleColumn(id, { rows: [await rowOf(ws, id, 'PAGE0001')] }, 'ACCOUNT');
  assert.deepEqual((await refs(ws, id)).filter((r) => r.kind === 'afpTag').map((r) => r.reason), ['target']);
  assert.equal((await ws.prepareCopy(id)).taggingUpdates, 1);
  const copy = await openCopy(ws, id);
  const after = await targetsOf(copy.ws, copy.id);
  assert.deepEqual(after.slice(1), before.slice(1), 'CHANNEL and the text found again');
  assert.match(copy.xml, /<IndexElement AFPId="TLE" count="1"\/><Offset bytes="9" length="3"\/><\/AFPTag><\/DOMNode><DOMNode did="2">/);
});

test('a TLE added after the TLE targets changes no count; tags still find their data', async () => {
  // New TLEs go after the owner's last TLE: after CHANNEL, so before the text, after both TLEs.
  // The range TLE 1 … PTX 1 counts its end from its begin: the new TLE is no PTX.
  const { ws, id } = await open(build({ tags: [FIRST_TLE, SECOND_TLE, '<BeginIndex AFPId="TLE" count="1"/><EndIndex AFPId="PTX" count="1"/>'] }));
  const before = await targetsOf(ws, id);
  await ws.addTle(id, { rows: [await rowOf(ws, id, 'PAGE0001')] }, 'NEWTAG', 'X');
  assert.deepEqual(await refs(ws, id), []);
  assert.equal((await ws.prepareCopy(id)).taggingUpdates, 0);
  const copy = await openCopy(ws, id);
  assert.deepEqual(await targetsOf(copy.ws, copy.id), before);
});

test('TLE changes elsewhere and tags that do not count TLEs are not listed', async () => {
  const { ws, id } = await open(build({ tags: [SECOND_TLE, TEXT] }));
  await setValue(ws, id, 'GROUP002', 'CUSTOMER', 'C2-LONGER');
  await ws.deleteTleColumn(id, { rows: [await rowOf(ws, id, 'GROUP001')] }, 'CUSTOMER');
  assert.deepEqual(await refs(ws, id), []);
});

test('a link naming a deleted TLE is listed with the name', async () => {
  const { ws, id } = await open(build({ links: ['TAGA', 'OTHER'] }));
  await setValue(ws, id, 'PAGE0001', 'ACCOUNT', 'A-200');
  assert.deepEqual(await refs(ws, id), [], 'a changed value keeps the TLE and its name');
  await ws.deleteTleColumn(id, { rows: [await rowOf(ws, id, 'PAGE0001')] }, 'ACCOUNT');
  assert.deepEqual((await refs(ws, id)).map((r) => [r.kind, r.name]), [['link', 'TAGA']]);
});

test('without an index of its own, edits that move bytes note a separate index', async () => {
  const { ws, id } = await open(build());
  await setValue(ws, id, 'PAGE0001', 'CHANNEL', 'PRINX');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs, [], 'same length: nothing moves');
  await setValue(ws, id, 'PAGE0001', 'CHANNEL', 'PRINT AND MAIL');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs, [{ kind: 'separateIndex' }]);
});

// Version 3.0 (T043): removed pages, deleted or deactivated content, changed text.

/**
 * The test file with a third group whose page an LLE names, for page removal.
 * @param {string[]} tags AFPTags.
 * @param {number} [tagPage] Their page attribute.
 * @returns {Uint8Array} File.
 */
function buildWithLinkToPage(tags = [], tagPage = 1) {
  const toPage = (name) => {
    const source = bytes(triplet(0x02, 0x87, 0x00, ebcdic('PAGE0001', 8)));
    const target = bytes(triplet(0x02, 0x87, 0x00, ebcdic(name, 8)));
    return field(LLE, bytes(0x01, 0x00, uint(source.length + 3, 2), 0x02, source, uint(target.length + 3, 2), 0x03, target));
  };
  const text = group(ID.BPT, 'TXT1', field(ID.PTX, bytes(0x2b, 0xd3, 0x04, 0xd3, uint(500, 2), 0x07, 0xda, ebcdic('HELLO'))));
  const page1 = group(ID.BPG, 'PAGE0001', environmentGroup(), tle(ebcdic('ACCOUNT'), ebcdic('A-100')), text);
  return documentOf('DOC00001',
    pageGroup('GROUP001', ...(tags.length ? [taggingObject(tags, tagPage)] : []), page('PAGE000A'), page1),
    pageGroup('GROUP002', page('PAGE0002')),
    toPage('PAGE0002'), toPage('PAGE0001'));
}

test('3.0: a link naming a removed page is listed; one naming a kept page is not', async () => {
  const { ws, id } = await open(buildWithLinkToPage());
  await ws.removePages(id, [3]);
  assert.deepEqual((await refs(ws, id)).filter((r) => r.kind === 'link').map((r) => r.name), ['PAGE0002']);
});

const ON_TEXT = '<IndexElement AFPId="PTX" count="1"/><Offset bytes="14" length="5"/>';
const COUNTS_BPT = '<BeginIndex AFPId="BPT" count="1"/><EndIndex AFPId="EPT" count="1"/>';

test('3.0: a page removed before the tagged page: its page attribute is rewritten (T094)', async () => {
  const { ws, id } = await open(buildWithLinkToPage([ON_TEXT], 2));
  const before = await targetsOf(ws, id);
  assert.deepEqual(await refs(ws, id), [], 'no changes');
  await ws.removePages(id, [1]);
  assert.deepEqual((await refs(ws, id)).filter((r) => r.kind === 'afpTag'), []);
  const copy = await openCopy(ws, id);
  assert.match(copy.xml, /<AFPTag tid="1" page="1">/);
  assert.deepEqual(await targetsOf(copy.ws, copy.id), before);
});

test('3.0: deactivated content a tag points to or counts is listed', async () => {
  const { ws, id } = await open(buildWithLinkToPage([ON_TEXT, COUNTS_BPT], 2));
  const text = (await ws.getPageContent(id, 2)).elements.find((e) => e.type === 'text');
  await ws.deactivateContent(id, 2, [text.id], 'x');
  assert.deepEqual((await refs(ws, id)).filter((r) => r.kind === 'afpTag').map((r) => r.reason), ['target', 'target']);
});
