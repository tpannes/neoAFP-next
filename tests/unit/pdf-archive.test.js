/**
 * PDF/A-2b checked by an independent validator (specs/004-pdf-export). veraPDF is a local test tool that needs
 * Java and takes seconds, so the test runs only when asked for: NEOAFP_VERAPDF=1 npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportPdf } from '../../src/lib/export/pdf/pdf-export.js';
import { createWorkspace } from '../../src/lib/workspace.js';
import { createBlobSource } from '../../src/lib/io/byte-source.js';

const ROOT = new URL('../../', import.meta.url);
const FONTS = { serif: 'FoxitSerif.pfb', 'sans-serif': 'LiberationSans-Regular.ttf', monospace: 'FoxitFixed.pfb' };
const substituteFont = async (family) => ({ name: family, bytes: new Uint8Array(await readFile(new URL(`vendor/pdfjs/standard_fonts/${FONTS[family]}`, ROOT))) });
const drawChar = () => ({ width: 8, height: 8, rowBytes: 1, bits: new Uint8Array(8).fill(0xff), a: 0, baseOffset: 8, advance: 10, emPels: 10 });
const pixelsOf = async () => ({ width: 40, height: 40, rgba: new Uint8ClampedArray(6400).map((_, i) => i % 251) });

test('veraPDF accepts the PDF/A-2b files and refuses damaged ones', { skip: !process.env.NEOAFP_VERAPDF }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'neoafp-pdfa-'));
  const write = async (name, options) => {
    const chunks = [];
    await exportPdf({ archive: true, sink: (b) => chunks.push(Buffer.from(b)), ...options });
    const file = Buffer.concat(chunks);
    await writeFile(join(folder, name), file);
    return file;
  };
  try {
    for (const sample of (await readdir(new URL('samples/', ROOT))).filter((n) => n.endsWith('.afp'))) {
      const workspace = createWorkspace();
      await workspace.addFiles([createBlobSource(new Blob([await readFile(new URL(`samples/${sample}`, ROOT))]), sample)], 'file');
      const [{ id, pageCount }] = workspace.listDocuments();
      await write(`good-${sample}.pdf`, { pages: Array.from({ length: Math.min(pageCount, 10) }, (_, i) => i + 1), model: (n) => workspace.getRenderModel(id, n),
        source: { call: (method, ...args) => workspace[method](...args), substituteFont, drawChar, pixelsOf } });
    }
    const text = (chars, y, more) => ({ type: 'glyphRun', x: 1440, y, rotation: 0, color: '#c00000', chars: [...chars], text: chars, dx: [...chars].map((_, i) => i * 120),
      font: { kind: 'substitute', family: 'serif', size: 200, name: 'X' }, ...more });
    const area = { type: 'path', commands: [['M', 0, 0], ['L', 3000, 0], ['L', 3000, 3000], ['Z']], fill: '#00ff00', stroke: '#0000ff', lineWidth: 20 };
    const tile = { width: 90, height: 90, matrix: [1, 0, 0, 1, 0, 0], items: [{ ...area, opacity: 0.4 }] };
    const items = [{ ...text('fi', 900, { glc: true, chars: [''], ids: [1], dx: [0] }), font: { kind: 'outline', ref: 'g', name: 'G', size: 200 } }, text('A\u00a0b €漢', 1440), text('x'.repeat(40000), 3000, { rotation: 90 }), area, { ...area, opacity: 0.5 }, { ...area, tile }, { ...area, pattern: 9 },
      { ...area, gradient: { kind: 'linear', p0: [0, 0], p1: [900, 0], outside: ['none', 'pad'], stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] } },
      { ...area, blend: 'multiply' }, { type: 'image', imageRef: 'i', rect: { x: 0, y: 0, width: 900, height: 900 } },
      { type: 'placeholder', rect: { x: 4000, y: 100, width: 2000, height: 900 }, resourceName: 'S1', reason: 'missing' }];
    const call = async (method) => (method === 'getGlyphs' ? { unitsPerEm: 1000, design: 'g', glyphs: [{ id: 1, path: area.commands, advance: 600 }] } : { mimeType: 'image/png', encodedBytes: new Uint8Array(8), width: 40, height: 40 });
    const good = (await write('good-items.pdf', { pages: [1, 2], source: { call, substituteFont, drawChar, pixelsOf },
      model: async (n) => ({ widthUnits: n === 1 ? 11906 : 20, heightUnits: 16838, items: n === 1 ? items : [] }) })).toString('latin1');
    // Damage that keeps the length, so that the cross-reference table stays right
    const damaged = { identifier: good.replace('/ID[', '/IX['), part: good.replace('<pdfaid:part>2<', '<pdfaid:part>7<'), profile: good.replace('/OutputIntents', '/OutputXntents'),
      widths: good.replace(/\/W\[1\[\d/, (m) => m.slice(0, -1) + ((Number(m.at(-1)) + 5) % 10)) };
    for (const [name, bytes] of Object.entries(damaged)) {
      assert.notEqual(bytes, good, name);
      await writeFile(join(folder, `bad-${name}.pdf`), Buffer.from(bytes, 'latin1'));
    }
    const names = (await readdir(folder)).filter((n) => n.endsWith('.pdf'));
    const { stdout, error } = spawnSync('verapdf', ['--flavour', '2b', '--format', 'text', ...names.map((n) => join(folder, n))], { encoding: 'utf8', maxBuffer: 1e8 });
    assert.equal(error, undefined);
    for (const name of names) {
      const line = stdout.split('\n').find((l) => l.includes(name)) ?? '';
      assert.match(line, name.startsWith('good') ? /^PASS / : /^FAIL /, `${name}: ${line}`);
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
