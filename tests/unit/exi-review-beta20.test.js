/**
 * Test report on 3.0.0-beta.20, EXI metadata (findings 01–10): duplicate declarations, lexical
 * xsi:type, RDF property attributes, unreadable packets in the view, long names, spaces of
 * ActualText, invalid characters and attributes, option conflicts, deep trees and the cut preview.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { decodeExi } from '../../src/lib/meta/exi.js';
import { parseXml, parseXmp } from '../../src/lib/meta/xmp.js';
import { parseTagging } from '../../src/lib/meta/afp-tagging.js';
import { formatXml } from '../../src/viewer/xml-tokens.js';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { encodeExi } from '../helpers/exi-encoder.js';
import { metadataObject } from '../helpers/fixture-meta.js';
import { bytes, field, group, triplet, uint, ebcdic, ID } from '../helpers/afp-builder.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const U = 'urn:probe';
const AFPT = 'https://www.afpconsortium.org/schemas/metadata/metadata-2/1.0';
const hex = (s) => new Uint8Array(Buffer.from(s, 'hex'));
const e = (local, children = [], attrs = [], uri = U) => ({ uri, local, children, attrs });
const rdf = (local, children, attrs) => e(local, children, attrs, RDF);
const packet = (...children) => encodeExi(rdf('RDF', [rdf('Description', children, [[RDF, 'about', '']])]));

/**
 * Loads EXI data as Metadata Objects of one AFP document.
 * @param {[Uint8Array, string?][]} list Data and format of each object.
 * @returns {Promise<{packets: object[], reasons: string[]}>} Packets and reported reasons.
 */
async function load(...list) {
  const oc = triplet(16, 0, 80, 0, 0, uint(0, 2), bytes(6, 7, 43, 18, 0, 4, 1, 1, 67, new Uint8Array(7)));
  const objects = list.map(([data, format = 'XMP'], i) => {
    const name = ebcdic(`META000${i}`, 8);
    return bytes(field(ID.BOC, bytes(name, oc)), field(ID.OCD, metadataObject(null, { format, compression: 'EXI', data })), field(ID.EOC, name));
  });
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(group(ID.BDT, 'METADOC1', ...objects), 'probe.afp')], 'file');
  const packets = await ws.getXmp(f.id);
  return { packets, reasons: ws.getDiagnostics().map((d) => d.params?.reason).filter(Boolean) };
}

/** A DOM stand-in: elements with their text, children and listeners. */
class Node {
  constructor(tag) { this.tag = tag; this.items = []; this.on = {}; this.own = ''; }

  append(...v) { this.items.push(...v); }

  before() {}

  addEventListener(k, f) { this.on[k] = f; }

  replaceChildren(...v) { this.items = v; }

  get firstChild() { return this.items[0]; }

  set textContent(v) { this.own = v; }

  get textContent() { return this.own + this.items.map((i) => (typeof i === 'string' ? i : i.textContent)).join(''); }
}

/**
 * Builds a packet's view with the DOM stand-in (texts are i18n keys).
 * @param {object} p Packet.
 * @returns {Promise<Node>} View.
 */
async function view(p) {
  globalThis.document = { createElement: (t) => new Node(t), createDocumentFragment: () => new Node('#fragment') };
  const { xmpBlock } = await import('../../src/viewer/components/xmp-view.js');
  return xmpBlock(p);
}

test('01 the same declaration before and inside a self-contained element is written once', { skip: !process.env.EXI_INTEROP && 'EXI_INTEROP not set' }, () => {
  const dir = `${process.env.EXI_INTEROP}/encodings/EXIficient/data/interop/schemaInformedGrammar/undeclaredProductions`;
  const o = { selfContained: true, preserve: { prefixes: true } };
  for (const [name, more] of [['r', {}], ['ra', { alignment: 'byte' }], ['ro', {}]]) {
    const { xml } = decodeExi(new Uint8Array(fs.readFileSync(`${dir}/sc-02.exi%x%${name}%%%%%`)), { ...o, ...more });
    assert.equal(xml.split('>')[0].match(/xmlns:foo=/g).length, 1, name);
  }
});

/** SE r, then NS events with the prefix p for each uri, EE; bit-packed, prefixes preserved. */
function nsEvents(uris) {
  let bits = '10000000'; // header without options
  const put = (v, n) => { bits += v.toString(2).padStart(n, '0'); };
  const text = (s) => { put(s.length, 8); for (const c of s) put(c.charCodeAt(0), 8); };
  put(1, 2); put(2, 8); put(0x72, 8); // uri '', local name "r"
  const table = ['', 'xml', 'xsi'];
  for (const u of uris) {
    put(2, 3); // StartTagContent: EE, AT, NS, SE, CH
    const width = Math.ceil(Math.log2(table.length + 1));
    const i = table.indexOf(u);
    put(i + 1, width);
    if (i < 0) { text(u); table.push(u); text('p'); } else put(1, 1);
    put(0, 1); // local-element-ns
  }
  put(0, 3);
  return hex(BigInt(`0b${bits.padEnd(Math.ceil(bits.length / 8) * 8, '0')}`).toString(16));
}

test('01 equal NS events give one declaration, two namespaces for one prefix are an error', () => {
  const o = { preserve: { prefixes: true } };
  assert.equal(decodeExi(nsEvents(['urn:a', 'urn:a']), o).xml, '<r xmlns:p="urn:a"/>');
  assert.throws(() => decodeExi(nsEvents(['urn:a', 'urn:b']), o), /prefix "p" bound to two namespaces/);
});

test('02 a lexical xsi:type is read from the structure channel (pre-compression and DEFLATE)', async () => {
  const body = hex('0102720103000103540100');
  const { packets, reasons } = await load([bytes(hex('a000c158'), body)], [bytes(hex('a00aa140'), new Uint8Array(deflateRawSync(body)))]);
  assert.deepEqual(reasons, []);
  for (const p of packets) assert.equal(p.rawText, '<r xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="T"/>');
  // The value after the end of the element is not where it belongs.
  assert.throws(() => decodeExi(hex('a000c1580102720103000101000354')));
});

test('02 a lexical xsi:type does not count for the block size', () => {
  // <r xsi:type="T" b="B">A</r>, blockSize 2: the block ends after "A", so the event code of "A"
  // stands before the values of b and r.
  const o = { alignment: 'pre-compress', blockSize: 2, preserve: { lexicalValues: true } };
  const xml = decodeExi(hex('80' + '010272' + '010300010354' + '0101010262' + '0203' + '0342' + '0341' + '00'), o).xml;
  assert.equal(xml.replace(/ xmlns:xsi="[^"]*"/, ''), '<r xsi:type="T" b="B">A</r>');
});

test('03 property attributes of empty elements and list items are structure fields', () => {
  const fields = [[U, 'city', 'Bonn'], [U, 'zip', '53111']];
  const lang = ['http://www.w3.org/XML/1998/namespace', 'lang', 'de'];
  const read = (...c) => parseXmp(decodeExi(packet(...c)).xml).properties.map((p) => [p.name, p.value ?? p.values]);
  const nested = read(e('address', [rdf('Description', [], fields)]), e('list', [rdf('Seq', [rdf('li', [], []), rdf('li', [rdf('Description', [], fields)])])]));
  const short = read(e('address', [], [...fields, lang]), e('list', [rdf('Seq', [rdf('li', [], []), rdf('li', [], fields)])]));
  assert.deepEqual(short, nested);
  assert.deepEqual(short, [['address/ns1:city', 'Bonn'], ['address/ns1:zip', '53111'], ['list', ['']], ['list[2]/ns1:city', 'Bonn'], ['list[2]/ns1:zip', '53111']]);
});

test('03 with rdf:value, rdf:resource or text the attributes are no fields', () => {
  const read = (...c) => parseXmp(decodeExi(packet(...c)).xml).properties.map((p) => [p.name, p.value ?? p.values]);
  const q = [U, 'q', 'x'];
  assert.deepEqual(read(e('a', [], [[RDF, 'value', 'V'], q]), e('b', [], [[RDF, 'resource', 'urn:r'], q]), e('c', ['T'], [q]), e('d', [], [['', 'x', '1']])),
    [['a', 'V'], ['b', 'urn:r'], ['c', 'T'], ['d', '']]);
});

test('04 an unreadable packet says why, an empty one that it has no properties', async () => {
  const { packets } = await load([hex('80')], [hex('80'), 'AFPT'], [encodeExi(rdf('RDF', []))]);
  const texts = [];
  for (const p of packets) texts.push((await view(p)).items[1].textContent);
  assert.match(texts[0], /xmp\.failed/);
  assert.match(texts[1], /xmp\.failed/);
  assert.match(texts[2], /xmp\.noProperties/);
  assert.deepEqual(packets.map((p) => p.error), ['metadata object: EXI data ends early', 'metadata object: EXI data ends early', undefined]);
  assert.deepEqual([packets[0].format, packets[0].compression], ['XMP', 'EXI']);
});

test('04 XML that cannot be read is marked as well, with its text', async () => {
  const broken = parseXmp('<a><b></a>');
  assert.match(broken.error, /does not match/);
  const box = await view({ source: 'metadataObject', format: 'XMP', ...broken });
  assert.match(box.items[1].textContent, /xmp\.failed/);
  assert.equal(box.items.at(-1).tag, 'details');
  const { packets } = await load([encodeExi(e('other')), 'AFPT']);
  assert.match(packets[0].error, /AFP tagging: root element/);
});

test('05 names have no maximum length', () => {
  const long = 'z'.repeat(260);
  const xmp = parseXmp(decodeExi(packet(e('ok', ['A']), e(long, ['B'], [[U, `a${long}`, 'C']]))).xml);
  assert.deepEqual(xmp.properties.map((p) => [p.name, p.value]), [['ok', 'A'], [long, 'B']]);
  const prefix = 'p'.repeat(300);
  assert.equal(parseXml(`<${prefix}:a xmlns:${prefix}="urn:x" ${prefix}:b="1"/>`).attrs[1][1], '1');
});

test('06 the spaces of ActualText and Alt are kept and shown, the node type is trimmed', async () => {
  const a = (local, children, attrs) => e(local, children, attrs, AFPT);
  const data = encodeExi(a('DocumentObjectModel', [a('DOMNode', [a('SemanticProperties', [a('NodeType', [' P ']), a('ActualText', [' A ']),
    a('ActualText', ['   ']), a('ActualText', []), a('Alt', ['B '])])])]));
  const { packets } = await load([data, 'AFPT']);
  const [node] = packets[0].tagging.nodes;
  assert.deepEqual([node.type, node.actualText.map((x) => x.text), node.alt.map((x) => x.text)], ['P', [' A ', '   ', ''], ['B ']]);
  const shown = (await view(packets[0])).textContent;
  for (const s of ['" A "', '"   "', '""', '"B "']) assert.ok(shown.includes(s), s);
});

test('06 indenting keeps the text of an element without child elements', () => {
  assert.equal(formatXml('<a><b>   </b>  <c><![CDATA[ x ]]> y</c><d></d></a>'), '<a>\n  <b>   </b>\n  <c><![CDATA[ x ]]> y</c>\n  <d></d>\n</a>');
});

test('07 characters and attributes XML does not allow are reported, the header stays', async () => {
  const { packets, reasons } = await load([packet(e('id', ['A\0B']))], [packet(e('id', ['A'], [[U, 'a', '1'], [U, 'a', '2']]))]);
  for (const p of packets) assert.deepEqual([p.format, p.compression, p.rawText, p.properties], ['XMP', 'EXI', '', []]);
  assert.match(reasons[0], /U\+0000 not allowed/);
  assert.match(reasons[1], /attribute "a" twice/);
  assert.throws(() => decodeExi(encodeExi(e('a b'))), /invalid element name/);
});

test('07 the XML reader refuses them too, also in uncompressed metadata', () => {
  const cases = ['<a b="1" b="2"/>', '<a xmlns:p="urn:x" xmlns:q="urn:x" p:b="1" q:b="2"/>', '<a>\u0001</a>', '<a>&#0;</a>', '<a>&#xD800;</a>', '<1a/>', '<a 1b="x"/>'];
  for (const xml of cases) assert.throws(() => parseXml(xml), Error, xml);
  for (const xml of ['<a b="1" B="2"/>', '<a xmlns:p="urn:x" xmlns:q="urn:y" p:b="1" q:b="2" b="3"/>', '<ä:ö xmlns:ä="urn:x">\u{1F600}&#x1F600;\t</ä:ö>']) assert.ok(parseXml(xml));
  // A declaration ends with its element.
  assert.ok(parseXml('<a xmlns:p="urn:x"><b xmlns:q="urn:x"/><c xmlns:q="urn:y" p:b="1" q:b="2"/></a>'));
});

/** Bits of an EXI Options document (Appendix C) as a stream with <r/> as its body. */
function withOptions(bits, aligned = true) {
  const head = `10100000${bits}`;
  const all = aligned ? head.padEnd(Math.ceil(head.length / 8) * 8, '0') : head;
  return hex(BigInt(`0b${all.padEnd(Math.ceil(all.length / 8) * 8, '0')}`).toString(16));
}

test('08 options that must not stand together are an error', async () => {
  const { packets } = await load([hex('a000482863642a620000')]);
  assert.match(packets[0].error, /alignment together with compression/);
  // header: lesscommon (uncommon (selfContained)), then common (compression) or strict.
  const selfContained = '0' + '00' + '00' + '001' + '11' + '10';
  assert.throws(() => decodeExi(withOptions(`${selfContained}00${'00'}10${'1'}`)), /selfContained together with compression/);
  assert.throws(() => decodeExi(withOptions(`${selfContained}01`)), /strict together with selfContained/);
  for (const [i, name] of ['dtd', 'prefixes', undefined, 'comments', 'pis'].entries()) {
    // lesscommon (preserve (one option)), strict; lexicalValues may stand with strict.
    const left = 5 - i - 1;
    const width = Math.ceil(Math.log2(left + 1));
    const preserve = `0${'00'}${'01'}${i.toString(2).padStart(3, '0')}${width ? left.toString(2).padStart(width, '0') : ''}${'1'}${'01'}`;
    if (name) assert.throws(() => decodeExi(withOptions(preserve)), new RegExp(`strict together with ${name}`));
    else assert.equal(decodeExi(withOptions(`${preserve}${'01'}00000010${'01110010'}${'00'}`, false)).options.preserve.lexicalValues, true);
  }
});

test('08 default values are no conflict', () => {
  assert.doesNotThrow(() => decodeExi(bytes(hex('a00aa140'), new Uint8Array(deflateRawSync(hex('0102720103000103540100'))))));
});

test('09 deep trees are written, and the next packet is read', async () => {
  const deep = bytes(hex('a0004a01026e020100'), new Uint8Array(5998), 1, new Uint8Array(6000));
  const { packets, reasons } = await load([deep], [packet(e('ok', ['A']))]);
  assert.deepEqual(reasons, []);
  assert.equal(packets[0].rawText.match(/<n/g).length, 6000);
  assert.equal(packets[1].properties[0].value, 'A');
  assert.ok(formatXml(packets[0].rawText).length < 5_000_000);
});

test('09 structures nested too deep give a clear message', () => {
  const n = 5000;
  const xmp = `<r:RDF xmlns:r="${RDF}" xmlns:p="urn:p"><r:Description>${'<p:a r:parseType="Resource">'.repeat(n)}${'</p:a>'.repeat(n)}</r:Description></r:RDF>`;
  assert.match(parseXmp(xmp).error, /nested more than/);
  assert.throws(() => parseTagging(`<DocumentObjectModel>${'<DOMNode>'.repeat(n)}${'</DOMNode>'.repeat(n)}</DocumentObjectModel>`), /nested more than/);
});

test('10 the preview is not cut inside a character', async () => {
  for (const at of [19998, 19999, 20000]) {
    const rawText = `<v>${'a'.repeat(at - 3)}\u{1F600}</v>`;
    const raw = (await view({ source: 'metadataObject', format: 'XMP', properties: [], rawText })).items.at(-1);
    raw.open = true;
    raw.on.toggle();
    const shown = raw.items[1].textContent;
    assert.ok(shown.isWellFormed(), String(at));
    assert.equal(shown.includes('\u{1F600}'), at === 19998, String(at));
  }
});
