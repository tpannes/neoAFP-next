/** Splitting presentation text into control sequences (PTOCA "Control Sequences"). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitControls } from '../../src/lib/compare/text-controls.js';
import { bytes, ebcdic, uint } from '../helpers/afp-builder.js';
import { AMI, AMB, SCFL, TRN } from '../helpers/fixture-text.js';

const names = (d) => splitControls(d).map((c) => c.name ?? (c.type === null ? 'text' : c.type));

test('unchained and chained sequences give the same controls', () => {
  const plain = bytes(SCFL(1), AMI(100), AMB(200), TRN('Hello'));
  // Escape once, then odd function types; the last one is even and ends the chain.
  const chained = bytes(0x2b, 0xd3, 3, 0xf1, 1, 4, 0xc7, uint(100, 2), 4, 0xd3, uint(200, 2), 7, 0xda, ebcdic('Hello'));
  assert.deepEqual(names(plain), ['SCFL', 'AMI', 'AMB', 'TRN']);
  assert.deepEqual(names(chained), names(plain));
  assert.deepEqual(splitControls(chained).map((c) => [...c.data]), splitControls(plain).map((c) => [...c.data]));
  assert.deepEqual(splitControls(chained).map((c) => c.chained), [true, true, true, false]);
  assert.deepEqual(splitControls(plain).map((c) => c.at), [0, 5, 11, 17]);
});

test('characters outside control sequences, unknown types, UCT with its text', () => {
  assert.deepEqual(names(bytes(ebcdic('AB'), AMI(1), ebcdic('C'))), ['text', 'AMI', 'text']);
  assert.deepEqual(names(bytes(0x2b, 0xd3, 3, 0x10, 9)), [0x10]);
  // CTLNGTH 4: the text looks like a control sequence but is none.
  const uct = splitControls(bytes(0x2b, 0xd3, 6, 0x6a, 1, 0, 0, 4, 0x2b, 0xd3, 4, 0xc6, AMB(5)));
  assert.deepEqual(uct.map((c) => c.name), ['UCT', 'AMB']);
  assert.equal(uct[0].data.length, 8);
});

test('damaged data end as one piece, nothing is lost', () => {
  for (const tail of [[0x2b, 0xd3], [0x2b, 0xd3, 1, 0xc6], [0x2b, 0xd3, 9, 0xc6, 1]]) {
    const all = splitControls(bytes(AMI(1), tail));
    assert.deepEqual(all.map((c) => c.name), ['AMI', null]);
    assert.equal(all[1].data.length, tail.length);
  }
  assert.deepEqual(splitControls(new Uint8Array(0)), []);
});
