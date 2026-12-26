/**
 * Editor and metadata findings of the review of 4.0.0-beta.9 (GPT 01, 05, 08, 09, 14, 15): fields
 * split into segments are read as one when the use of resources, Include Pages and links is
 * checked; resource names are compared as the lookup does; AFP tagging is rewritten where its
 * reader finds it; XML that is not well formed and bytes that are not UTF-8 are not accepted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { parseXmp } from '../../src/lib/meta/xmp.js';
import { isMultibyteUtf8 } from '../../src/lib/meta/nop.js';
import { setAttribute } from '../../src/lib/edit/afp-tagging.js';
import { bytes, field, uint, ebcdic, triplet, group, page, pageGroup, documentOf, resourceGroup, resource, environmentGroup, utf16be, ID } from '../helpers/afp-builder.js';
import { tle, metadataObject } from '../helpers/fixture-meta.js';

const IPG = 'D3AFAF';
const IPS = 'D3AF5F';
const LLE = 'D3B490';

/**
 * Opens bytes with edit mode on.
 * @param {Uint8Array} data AFP bytes.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'review.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/**
 * A field in segments.
 * @param {string} id Identifier.
 * @param {Uint8Array} data Data.
 * @param {number[]} cuts Places the data is cut at.
 * @returns {Uint8Array} The segments.
 */
function segmented(id, data, cuts) {
  const ends = [...cuts, data.length];
  return bytes(...ends.map((end, k) => field(id, data.subarray(k ? ends[k - 1] : 0, end), { segmented: k < ends.length - 1 })));
}

const segment = (name) => resource(name, 0x5f, group(ID.BPS, name));
const ipsData = (name) => bytes(name, uint(0, 3), uint(0, 3));

/** Lower case of an EBCDIC name: capital letters less X'40'. */
const lower = (name) => name.map((b) => (b >= 0xc1 && b <= 0xe9 ? b - 0x40 : b));

/**
 * The resources offered for removal once page 2, which uses the page segment as well, is gone.
 * @param {Uint8Array} use The field of page 1 that names the page segment S1TEST01.
 * @returns {Promise<string[]>} Their names.
 */
async function offered(use) {
  const { ws, id } = await open(bytes(
    resourceGroup(segment('S1TEST01'), segment('S1TEST02')),
    documentOf('DOC00001', page('PAGE0001', use), page('PAGE0002', field(IPS, ipsData(ebcdic('S1TEST01'))), field(IPS, ipsData(ebcdic('S1TEST02')))))));
  await ws.removePages(id, [2]);
  return (await ws.prepareCopy(id)).orphanResources.map((r) => r.name);
}

test('GPT 01: a resource a kept page names in a segmented field is not offered, wherever the name is cut', async () => {
  const data = ipsData(ebcdic('S1TEST01'));
  for (let cut = 0; cut <= data.length; cut++) assert.deepEqual(await offered(segmented(IPS, data, [cut])), ['S1TEST02'], `cut after ${cut}`);
  assert.deepEqual(await offered(segmented(IPS, data, [1, 2, 3, 4, 5, 6, 7])), ['S1TEST02'], 'a byte in each segment');
});

test('GPT 01: a resource named in lower or mixed case is not offered', async () => {
  const name = ebcdic('S1TEST01');
  const mixed = name.map((b, i) => (i % 2 ? b : lower(name)[i]));
  for (const used of [lower(name), mixed]) {
    assert.deepEqual(await offered(field(IPS, ipsData(used))), ['S1TEST02']);
    assert.deepEqual(await offered(segmented(IPS, ipsData(used), [3])), ['S1TEST02']);
  }
  // In a triplet, as UTF-16BE text.
  const fqn = triplet(0x02, 0x01, 0x00, utf16be('s1test01'));
  assert.deepEqual(await offered(field(IPS, bytes(ipsData(ebcdic('OTHER', 8)), fqn))), ['S1TEST02']);
});

test('GPT 08: a page a segmented Include Page names cannot be removed; the field is one Include Page', async () => {
  const data = bytes(ebcdic('PAGE0002', 8), uint(0, 3), uint(0, 3), uint(0, 2), uint(0, 2), uint(0, 2), 0x00);
  for (const cuts of [[4], [8], [3, 12], [data.length]]) {
    const { ws, id } = await open(documentOf('DOC00001', page('PAGE0001', segmented(IPG, data, cuts)), page('PAGE0002'), page('PAGE0003')));
    await assert.rejects(ws.removePages(id, [2]), (e) => e.reason === 'includedPage' && e.page === 2, `cut at ${cuts}`);
    assert.equal((await ws.removePages(id, [3])).touched, 1, `the other page can go, cut at ${cuts}`);
  }
});

test('GPT 09: a link that names a deleted segmented TLE is listed', async () => {
  const element = tle(ebcdic('ACCOUNT'), ebcdic('A-100'), { extra: [triplet(0x02, 0x0c, 0x00, ebcdic('TAGA'))] }).subarray(9);
  const source = triplet(0x02, 0x0c, 0x00, ebcdic('TAGA'));
  const target = triplet(0x02, 0x87, 0x00, ebcdic('PAGE0001', 8));
  const link = field(LLE, bytes(0x01, 0x00, uint(source.length + 3, 2), 0x02, source, uint(target.length + 3, 2), 0x03, target));
  for (const cuts of [[element.length - 4], [element.length - 8], [10, element.length - 2]]) {
    const { ws, id } = await open(documentOf('DOC00001',
      pageGroup('GROUP001', segmented(ID.TLE, element, cuts), tle(ebcdic('OTHER'), ebcdic('X')), page('PAGE0001')), page('PAGE0002'), link));
    await ws.removePages(id, [1]);
    const refs = (await ws.prepareCopy(id)).unsatisfiedRefs.filter((r) => r.kind === 'link');
    assert.ok(refs.some((r) => r.name === 'TAGA'), `cut at ${cuts}: ${JSON.stringify(refs)}`);
  }
});

const NS = 'https://www.afpconsortium.org/schemas/metadata/metadata-2/1.0';
const TAG = (count, did = 1) => `<DOMNode did="${did}"><SemanticProperties><NodeType>P</NodeType></SemanticProperties><AFPTag tid="${did}" page="1"><BeginIndex AFPId="BPT" count="${count}"/><EndIndex AFPId="EPT" count="1"/></AFPTag></DOMNode>`;

/**
 * Deletes the first text object of a page with two and returns the tagging XML of the copy.
 * @param {string} body XML inside the DocumentObjectModel.
 * @returns {Promise<{xml: string, kept: string[]}>} XML; reasons of the tags listed instead.
 */
async function rewritten(body) {
  const text = (name, t) => group(ID.BPT, name, field(ID.PTX, bytes(0x2b, 0xd3, 0x04, 0xd3, uint(500, 2), t.length + 2, 0xda, ebcdic(t))));
  const xml = `<DocumentObjectModel xmlns="${NS}" version="1.0" method="Index">${body}</DocumentObjectModel>`;
  const oid = triplet(0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x06, 0x07, 0x2b, 0x12, 0x00, 0x04, 0x01, 0x01, 67, ...Array(7).fill(0));
  const object = bytes(field(ID.BOC, bytes(ebcdic('MO000001', 8), oid)), field(ID.OCD, metadataObject(xml, { format: 'AFPT' })), field(ID.EOC, ebcdic('MO000001', 8)));
  const { ws, id } = await open(documentOf('DOC00001', pageGroup('GROUP001', object, group(ID.BPG, 'PAGE0001', environmentGroup(), text('TXTA', 'ALPHA'), text('TXTB', 'BRAVO')))));
  const first = (await ws.getPageContent(id, 1)).elements.find((e) => e.type === 'text');
  await ws.deleteContent(id, 1, [first.id]);
  const kept = (await ws.prepareCopy(id)).unsatisfiedRefs.filter((r) => r.kind === 'afpTag').map((r) => r.reason);
  const { blob } = await ws.buildCopy(id);
  const copy = createWorkspace();
  const [f] = await copy.addFiles([createBufferSource(new Uint8Array(await blob.arrayBuffer()), 'copy.afp')], 'file');
  return { xml: (await copy.getXmp(f.id)).find((p) => p.tagging).rawText, kept };
}

test('GPT 05: tags in processing instructions, comments and CDATA sections are not taken for tags', async () => {
  const around = {
    'processing instruction': `<?note ${TAG(2)}?>`,
    comment: `<!-- ${TAG(2)} -->`,
    'CDATA section': `<Private><![CDATA[${TAG(2)}]]></Private>`,
  };
  for (const [what, inert] of Object.entries(around)) {
    const { xml, kept } = await rewritten(inert + TAG(2, 7));
    assert.deepEqual(kept, [], what);
    assert.ok(xml.includes(inert), `${what} unchanged`);
    assert.ok(xml.endsWith(`${TAG(1, 7)}</DocumentObjectModel>`), `${what}: ${xml}`);
  }
});

test('GPT 05: ">" in an attribute value and attribute text in another value do not mislead the rewriting', async () => {
  const node = TAG(2).replace('<BeginIndex AFPId="BPT"', '<BeginIndex note="a > b count=\'9\' c" AFPId="BPT"');
  const { xml, kept } = await rewritten(node);
  assert.deepEqual(kept, []);
  assert.ok(xml.includes('<BeginIndex note="a > b count=\'9\' c" AFPId="BPT" count="1"/>'), xml);
  assert.equal(setAttribute('<BeginIndex note="x count=\'9\'"/>', 'count', 2), '<BeginIndex note="x count=\'9\'" count="2"/>');
});

test('GPT 14: XML that is not well formed is reported, the text stays', () => {
  const wrap = (inner, attrs = '') => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="urn:dc" rdf:about=""${attrs}>${inner}</rdf:Description></rdf:RDF></x:xmpmeta>`;
  const bad = {
    'inherited key': wrap('<dc:a>&constructor;</dc:a>'), toString: wrap('<dc:a>&toString;</dc:a>'),
    'lone &': wrap('<dc:a>A & B</dc:a>'), '& at the end': wrap('<dc:a>A &</dc:a>'), '&;': wrap('<dc:a>&;</dc:a>'),
    'bad hex': wrap('<dc:a>&#xZZ;</dc:a>'), 'empty number': wrap('<dc:a>&#;</dc:a>'), 'entity name with a digit': wrap('<dc:a>&a1;</dc:a>'),
    ']]>': wrap('<dc:a>x ]]> y</dc:a>'), '-- in a comment': wrap('<!-- a -- b --><dc:a>x</dc:a>'), '--->': wrap('<!-- a ---><dc:a>x</dc:a>'),
    '< in a value': wrap('', ' dc:a="x < y"'), '& in a value': wrap('', ' dc:a="x & y"'),
  };
  for (const [what, xml] of Object.entries(bad)) {
    const report = [];
    const xmp = parseXmp(xml, (d) => report.push(d));
    assert.equal(xmp.rawText, xml);
    assert.deepEqual([xmp.properties, report.map((d) => d.code)], [[], ['decodeFailed']], what);
  }
  const good = parseXmp(wrap('<!-- a - b --><!----><dc:a>&lt;&amp;&#65;&#x42;&quot;&apos;&gt; ]] ></dc:a>', ' dc:b="1 > 0 &lt; 2"'));
  assert.deepEqual(good.properties.map((p) => p.value), ['1 > 0 < 2', '<&AB"\'> ]] >']);
});

test('GPT 15: only valid UTF-8 counts as UTF-8', () => {
  for (const text of ['Grüße', 'ࠀ', '퟿', '\u{10000}', '\u{10FFFF}', '€ 漢字']) assert.equal(isMultibyteUtf8(new TextEncoder().encode(text)), true, text);
  for (const bad of [[0xe0, 0x80, 0x80], [0xe0, 0x9f, 0xbf], [0xed, 0xa0, 0xa0], [0xed, 0xbf, 0xbf], [0xf0, 0x80, 0x80, 0x80], [0xf0, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xc1, 0x81], [0xc3], [0x41]]) {
    assert.equal(isMultibyteUtf8(Uint8Array.from(bad)), false, Buffer.from(bad).toString('hex'));
  }
  // The same answer as the platform's strict decoder, for every pair of lead and second byte.
  const valid = (b) => { try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; } };
  for (let a = 0x80; a < 0x100; a++) {
    for (let b = 0; b < 0x100; b++) {
      const n = a >= 0xf0 ? 4 : a >= 0xe0 ? 3 : 2;
      const d = Uint8Array.of(a, b, 0x80, 0xbf).subarray(0, n);
      assert.equal(isMultibyteUtf8(d), valid(d), Buffer.from(d).toString('hex'));
    }
  }
});

/** PTOCA controls as data of a PTX field, chained. */
const AMI = (n) => [4, 0xc7, n >> 8, n & 0xff];
const AMB = (n) => [4, 0xd3, n >> 8, n & 0xff];
const STC = (color) => [5, 0x75, color >> 8, color & 0xff, 0x00];
const TRN = (t) => [t.length + 2, 0xda, ...ebcdic(t)];
const chain = (...controls) => {
  const last = controls.pop();
  return bytes(0x2b, 0xd3, ...controls.map((c) => Uint8Array.from(c)), Uint8Array.from([last[0], last[1] & 0xfe, ...last.slice(2)]));
};

/** What a page draws, without the field rows (they differ in the copy). */
const drawn = async (ws, id, n = 1) => (await ws.getRenderModel(id, n)).items.map((i) => (i.type === 'glyphRun'
  ? [i.text, Math.round(i.x), Math.round(i.y), i.color] : [i.type, i.x1, i.y1, i.x2, i.y2, i.color]));

test('GPT 02: the page shown while editing is the one the copy prints', async () => {
  const ptx = (...controls) => field(ID.PTX, chain(...controls));
  const data = documentOf('DOC00001', group(ID.BPG, 'PAGE0001', environmentGroup(),
    group(ID.BPT, 'TXT1', ptx(AMB(400), AMI(100), TRN('ABC')), ptx(AMB(3500), AMI(2000), STC(2), TRN('BB')), ptx(TRN('CCC')), ptx(AMB(700), TRN('A'))),
    group(ID.BPT, 'TXT2', ptx(TRN('AA')))));
  const probe = await open(data);
  const elements = (await probe.ws.getPageContent(probe.id, 1)).elements;
  const fields = elements.filter((e) => e.type === 'ptx');
  assert.equal(fields.length, 4);
  const original = await drawn(probe.ws, probe.id);
  assert.ok(original.length >= 5, 'the page has text');
  // Every selection of the four fields, deleted and deactivated.
  for (const method of ['deleteContent', 'deactivateContent']) {
    for (let mask = 1; mask < 15; mask++) {
      const { ws, id } = await open(data);
      const chosen = (await ws.getPageContent(id, 1)).elements.filter((e) => e.type === 'ptx').filter((_, k) => mask & (1 << k)).map((e) => e.id);
      await ws[method](id, 1, chosen);
      const { blob } = await ws.buildCopy(id);
      const copy = createWorkspace();
      const [f] = await copy.addFiles([createBufferSource(new Uint8Array(await blob.arrayBuffer()), 'copy.afp')], 'file');
      assert.deepEqual(await drawn(ws, id), await drawn(copy, f.id), `${method} ${mask}`);
      // The frames of the elements that stay are where they are drawn now, the others where they were.
      const now = (await ws.getPageContent(id, 1)).elements;
      for (const e of now.filter((x) => x.type === 'ptx' && x.state)) assert.deepEqual(e.box, elements.find((x) => x.id === e.id).box);
      if (mask === 2) {
        const c = now.find((e) => e.id === fields[2].id);
        assert.notDeepEqual(c.box, elements.find((e) => e.id === c.id).box);
      }
      if (method === 'deactivateContent') await ws.activateContent(id, 1, chosen);
      else await ws.undo(id);
      assert.deepEqual(await drawn(ws, id), original, `${method} ${mask} taken back`);
    }
  }
});

/**
 * Opens a copy with the TLE code page of a workspace and returns its rows.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<object[]>} Per row its values.
 */
async function savedRows(ws, id) {
  const { blob } = await ws.buildCopy(id);
  const copy = createWorkspace();
  const [f] = await copy.addFiles([createBufferSource(new Uint8Array(await blob.arrayBuffer()), 'copy.afp')], 'file');
  copy.setCodePageOverride('tle', ws.getCodePageOverrides().tle);
  return rowsOf(copy, f.id);
}

/** The values of the TLE table, row by row. */
const rowsOf = async (ws, id) => (await ws.queryTleTable(id, { count: 1000 })).rows.map((r) => ({ ...r.values }));

test('GPT 03: pending TLE changes are shown in the code page chosen, as the copy reads', async () => {
  const doc = () => documentOf('DOC00001', page('PAGE0001', tle(ebcdic('KEY'), ebcdic('A')), tle(ebcdic('OLD'), ebcdic('B'))));
  const { ws, id } = await open(doc());
  const [key] = await ws.getTleCell(id, 0, 'KEY');
  await ws.setTleValues(id, [{ id: key.id, value: 'Ä' }]);
  await ws.addTle(id, { rows: [0] }, 'HÖHE', 'Ö');
  assert.deepEqual(await rowsOf(ws, id), [{ KEY: 'Ä', OLD: 'B', HÖHE: 'Ö' }]);

  ws.setCodePageOverride('tle', 'ebcdic-500');
  assert.deepEqual(await rowsOf(ws, id), [{ KEY: '[', OLD: 'B', 'H\\HE': '\\' }]);
  assert.deepEqual(await savedRows(ws, id), await rowsOf(ws, id));
  // The name is taken in the code page it would be added in.
  await assert.rejects(ws.addTle(id, { rows: [0] }, 'H\\HE', 'Y'), (e) => e.reason === 'nameExists');
  // A change now is written in the code page shown, for changed and added TLEs alike.
  const [added] = await ws.getTleCell(id, 0, 'H\\HE');
  await ws.setTleValues(id, [{ id: added.id, value: '\\2' }]);
  assert.equal((await ws.applyTleReplace(id, { search: '[', replacement: '[]', which: { rows: [0] } })).touched, 1);
  assert.deepEqual(await rowsOf(ws, id), [{ KEY: '[]', OLD: 'B', 'H\\HE': '\\2' }]);
  assert.deepEqual(await savedRows(ws, id), await rowsOf(ws, id));

  // Undo after switching back: the earlier texts are there again, in the code page chosen now.
  await ws.undo(id);
  await ws.undo(id);
  ws.setCodePageOverride('tle', null);
  assert.deepEqual(await rowsOf(ws, id), [{ KEY: 'Ä', OLD: 'B', HÖHE: 'Ö' }]);
  await ws.redo(id);
  await ws.redo(id);
  assert.deepEqual(await rowsOf(ws, id), await savedRows(ws, id));
  // A deleted TLE brought back has the file's text, whatever was chosen when.
  await ws.setTleValues(id, [{ id: key.id, value: null }]);
  await ws.restoreTles(id, [key.id]);
  ws.setCodePageOverride('tle', 'windows-1252');
  assert.deepEqual(await rowsOf(ws, id), await savedRows(ws, id));
});

test('GPT 03: bytes the chosen code page cannot read are only deleted; without a choice the declared one applies', async () => {
  const declared = triplet(0x01, 0, 0, uint(273, 2));
  const { ws, id } = await open(documentOf('DOC00001',
    page('PAGE0001', tle(ebcdic('KEY'), ebcdic('A'), { before: [declared] })), page('PAGE0002', tle(ebcdic('KEY'), ebcdic('A')))));
  await ws.setTleColumn(id, { rows: [0, 1] }, 'KEY', 'Ä');
  await ws.addTle(id, { rows: [0, 1] }, 'NEW', 'Ö');
  ws.setCodePageOverride('tle', 'utf-8');
  const rows = await rowsOf(ws, id);
  assert.deepEqual(rows, await savedRows(ws, id));
  assert.equal(rows.length, 2);
  // Unreadable as UTF-8: refused, so no replacement characters are written; deleting works.
  const added = (await ws.editSessions.get(id).active).flatMap((c) => c.data.tles).filter((t) => t.add?.row === 1).map((t) => t.key);
  await assert.rejects(ws.setTleValues(id, [{ id: added[0], value: 'x' }]), (e) => e.reason === 'damagedValue');
  assert.equal((await ws.setTleValues(id, [{ id: added[0], value: null }])).active, true);
  ws.setCodePageOverride('tle', null);
  assert.deepEqual((await rowsOf(ws, id)).map((r) => [r.KEY, r.NEW]), [['Ä', 'Ö'], ['Ä', undefined]]);
  // In EBCDIC 500 the second TLE reads otherwise; the first one declares 273, but is shown as chosen.
  ws.setCodePageOverride('tle', 'ebcdic-500');
  assert.deepEqual((await rowsOf(ws, id)).map((r) => [r.KEY, r.NEW]), [['[', '\\'], ['[', undefined]]);
  assert.deepEqual(await rowsOf(ws, id), await savedRows(ws, id));
});

test('GPT 17: an action on many rows folds the pending changes a fixed number of times', async () => {
  const counts = [];
  for (const n of [20, 200]) {
    const { ws, id } = await open(documentOf('DOC00001', ...Array.from({ length: n }, (_, k) => page(`P${String(k).padStart(7, '0')}`, tle(ebcdic('A'), ebcdic('1'))))));
    const which = { rows: Array.from({ length: n }, (_, k) => k) };
    await ws.setTleColumn(id, which, 'A', 'x');
    await ws.addTle(id, which, 'B', 'y');
    const session = ws.editSessions.get(id);
    let folds = 0;
    const { get } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(session), 'active');
    Object.defineProperty(session, 'active', { configurable: true, get() { folds++; return get.call(this); } });
    const per = [];
    for (const step of [() => ws.setTleColumn(id, which, 'A', 'z'), () => ws.applyTleReplace(id, { search: 'y', replacement: 'w', which }), () => ws.deleteTleColumn(id, which, 'B')]) {
      folds = 0;
      assert.equal((await step()).touched, n);
      per.push(folds);
    }
    counts.push(per);
    assert.deepEqual((await rowsOf(ws, id))[n - 1], { A: 'z' });
  }
  assert.deepEqual(counts[0], counts[1]);
});
