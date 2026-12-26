/**
 * TLE and metadata findings of the test reports (findings 03, 14, 15, 17): pending TLE changes
 * follow the code page chosen and are folded once per action; XML that is not well formed and bytes
 * that are not UTF-8 are not accepted.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { parseXmp } from '../../src/lib/meta/xmp.js';
import { isMultibyteUtf8 } from '../../src/lib/meta/nop.js';
import { uint, ebcdic, triplet, page, documentOf } from '../helpers/afp-builder.js';
import { tle } from '../helpers/fixture-meta.js';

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
  const added = ws.editSessions.get(id).changes.flatMap((c) => c.data.tles).filter((t) => t.add?.row === 1).map((t) => t.key);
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
    const { changes } = session;
    Object.defineProperty(session, 'changes', { get() { folds++; return changes; } });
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
