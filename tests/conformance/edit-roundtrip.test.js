/**
 * Editor round trip on the public samples (feature 002-afp-editor, SC-002, SC-005): a copy
 * without changes is byte-identical to the original; on the campaign sample (55,000 TLEs) a
 * search and replace over all rows is previewed and applied in time and the copy holds the new values.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { ROOT } from './fixtures.js';

const SAMPLES = join(ROOT, 'samples');

/**
 * Opens a sample in a new workspace with edit mode on.
 * @param {string} name File name in samples/.
 * @returns {Promise<{ws: object, id: string, data: Uint8Array}>} Workspace, file id and bytes.
 */
async function openSample(name) {
  const data = new Uint8Array(await readFile(join(SAMPLES, name)));
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, name)], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id, data };
}

test('every sample: a copy without changes is identical to the original', async () => {
  const names = (await readdir(SAMPLES)).filter((n) => n.endsWith('.afp'));
  assert.ok(names.length >= 7);
  for (const name of names) {
    const { ws, id, data } = await openSample(name);
    const { blob, name: copy } = await ws.buildCopy(id);
    assert.equal(copy, name.replace(/\.afp$/, '_edited.afp'));
    assert.equal(Buffer.compare(Buffer.from(await blob.arrayBuffer()), Buffer.from(data)), 0, name);
  }
});

test('campaign sample: search and replace over all TLE rows in time; the copy has the new values (SC-005)', async () => {
  const { ws, id } = await openSample('neoAFP-Kampagne-FR27.afp');
  const table = await ws.queryTleTable(id, { count: 1 });
  assert.ok(table.total >= 5000);
  const column = table.columns[0];
  const spec = { search: 'KD-', replacement: '#KD-', columns: [column], which: { view: {} } };
  let t = performance.now();
  const preview = await ws.previewTleReplace(id, spec);
  assert.ok(performance.now() - t < 2000, `preview took ${Math.round(performance.now() - t)} ms`);
  assert.ok(preview.count >= 5000);
  t = performance.now();
  await ws.applyTleReplace(id, spec);
  assert.ok(performance.now() - t < 5000, `apply took ${Math.round(performance.now() - t)} ms`);
  const before = (await ws.queryTleTable(id, { count: 3 })).rows.map((r) => r.values[column]);
  assert.ok(before.every((v) => v.startsWith('#')));
  const { blob } = await ws.buildCopy(id);
  const copy = createWorkspace();
  const [f] = await copy.addFiles([createBufferSource(new Uint8Array(await blob.arrayBuffer()), 'copy.afp')], 'file');
  const after = (await copy.queryTleTable(f.id, { count: 3 })).rows.map((r) => r.values[column]);
  assert.deepEqual(after, before);
  assert.equal(copy.getFileRecord(f.id).pageCount, ws.getFileRecord(id).pageCount);
});
