/**
 * EXI decoder against the W3C EXI interoperability framework (T455): every schema-less encoding
 * by EXIficient, Canon and OpenEXI decodes to the original XML (elements, attributes, text, and
 * comments and PIs where preserved). The framework stays outside the repository; set EXI_INTEROP
 * to its folder (ttfms-interop-18122013) to run this test, otherwise it is skipped.
 *
 * File names carry the options: name.exi%<preserve>%<options>%<valuePartitionCapacity>%
 * <valueMaxLength>%<blockSize>%…%<schema>, preserve c comments, d DTD, p PIs, x prefixes,
 * l lexical values; options a byte-alignment, p pre-compression, c compression, v strict,
 * f fragment, r selfContained, o options in the header, m cookie, i schema-informed (left out).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { decodeExi } from '../../src/lib/meta/exi.js';

const ROOT = process.env.EXI_INTEROP || null;
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XSI = 'http://www.w3.org/2001/XMLSchema-instance';

// Tolerant XML parser for the comparison: tree with resolved names.
function parse(text) {
  text = text.replace(/\r\n?/g, '\n');
  const root = { kind: 'doc', children: [] };
  const stack = [root];
  let pos = 0;
  const ent = (s) => s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, (m, r) => {
    if (r[0] === '#') return String.fromCodePoint(r[1] === 'x' ? parseInt(r.slice(2), 16) : Number(r.slice(1)));
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[r];
  });
  while (pos < text.length) {
    const top = stack[stack.length - 1];
    if (text.startsWith('<!--', pos)) { const e = text.indexOf('-->', pos); top.children.push({ kind: 'cm', text: text.slice(pos + 4, e) }); pos = e + 3; continue; }
    if (text.startsWith('<?', pos)) {
      const e = text.indexOf('?>', pos);
      const body = text.slice(pos + 2, e);
      const m = /^(\S+)\s*([\s\S]*)$/.exec(body);
      if (m[1] !== 'xml') top.children.push({ kind: 'pi', name: m[1], text: m[2] });
      pos = e + 2; continue;
    }
    if (text.startsWith('<![CDATA[', pos)) { const e = text.indexOf(']]>', pos); top.children.push({ kind: 'text', text: text.slice(pos + 9, e) }); pos = e + 3; continue; }
    if (text.startsWith('<!DOCTYPE', pos)) {
      let depth = 0; let i = pos;
      for (; i < text.length; i++) { if (text[i] === '[') depth++; else if (text[i] === ']') depth--; else if (text[i] === '>' && depth === 0) break; }
      pos = i + 1; continue;
    }
    if (text.startsWith('</', pos)) { const e = text.indexOf('>', pos); stack.pop(); pos = e + 1; continue; }
    if (text[pos] === '<') {
      const m = /^<([^\s/>]+)/.exec(text.slice(pos, pos + 300));
      pos += m[0].length;
      const el = { kind: 'el', name: m[1], attrs: [], children: [] };
      for (;;) {
        const ws = /^\s*/.exec(text.slice(pos))[0]; pos += ws.length;
        if (text.startsWith('/>', pos)) { pos += 2; top.children.push(el); break; }
        if (text[pos] === '>') { pos++; top.children.push(el); stack.push(el); break; }
        const a = /^([^\s=/>]+)\s*=\s*(["'])/.exec(text.slice(pos, pos + 300));
        pos += a[0].length;
        const e = text.indexOf(a[2], pos);
        if (el.attrs.some(([n]) => n === a[1])) throw new Error(`attribute ${a[1]} twice in one tag`);
        el.attrs.push([a[1], ent(text.slice(pos, e).replace(/[\t\n\r]/g, ' '))]);
        pos = e + 1;
      }
      continue;
    }
    const n = text.indexOf('<', pos);
    const raw = text.slice(pos, n < 0 ? text.length : n);
    pos = n < 0 ? text.length : n;
    if (stack.length > 1) top.children.push({ kind: 'text', text: ent(raw) });
  }
  return root;
}

function canon(doc, o, trim = false) {
  const out = [];
  const walk = (n, scope) => {
    if (n.kind === 'text') {
      if (out.length && out[out.length - 1].startsWith('CH ')) out[out.length - 1] += n.text; else out.push(`CH ${n.text}`);
      return;
    }
    if (n.kind === 'cm') { if (o.preserve.comments) out.push(`CM ${n.text}`); return; }
    if (n.kind === 'pi') { if (o.preserve.pis) out.push(`PI ${n.name} ${n.text}`); return; }
    const inner = new Map(scope);
    for (const [k, v] of n.attrs) { if (k === 'xmlns') inner.set('', v); else if (k.startsWith('xmlns:')) inner.set(k.slice(6), v); }
    const exp = (q, attr) => {
      const i = q.indexOf(':');
      const p = i < 0 ? '' : q.slice(0, i);
      const l = i < 0 ? q : q.slice(i + 1);
      const u = p === 'xml' ? XML_NS : attr && !p ? '' : inner.get(p) ?? '';
      return `{${u}}${l}`;
    };
    out.push(`SE ${exp(n.name, false)}`);
    const attrs = n.attrs.filter(([k]) => k !== 'xmlns' && !k.startsWith('xmlns:')).map(([k, v]) => {
      const e = exp(k, true);
      if (e === `{${XSI}}type` && !o.preserve.lexicalValues) v = exp(v.trim(), false);
      return `AT ${e}=${v}`;
    }).sort();
    out.push(...attrs);
    for (const c of n.children) walk(c, inner);
    out.push('EE');
  };
  for (const c of doc.children) walk(c, new Map([['', '']]));
  // Text pieces next to each other merge; empty text does not count.
  return out.filter((l) => !/^CH \s*$/.test(l)).map((l) => (trim && l.startsWith('CH ') ? `CH ${l.slice(3).trim().replace(/\s+/g, ' ')}` : l));
}

function optionsOf(name) {
  const f = name.split('%');
  const pres = f[1];
  const opt = f[2];
  const o = {
    alignment: opt.includes('a') ? 'byte' : opt.includes('p') ? 'pre-compress' : 'bit-packed',
    compression: opt.includes('c'), strict: opt.includes('v'), fragment: opt.includes('f'), selfContained: opt.includes('r'),
    preserve: { comments: pres.includes('c'), pis: pres.includes('p'), dtd: pres.includes('d'), prefixes: pres.includes('x'), lexicalValues: pres.includes('l') },
  };
  if (f[3]) o.valuePartitionCapacity = Number(f[3]);
  if (f[4]) o.valueMaxLength = Number(f[4]);
  if (f[5]) o.blockSize = Number(f[5]);
  return { o, schema: opt.includes('i'), dtrm: f[6] };
}

test('W3C EXI interoperability encodings decode to the original XML (EXI_INTEROP)', { skip: !ROOT && 'EXI_INTEROP not set' }, () => {
  let checked = 0;
  const failures = [];
  for (const impl of ['EXIficient', 'Canon', 'OpenEXI']) {
    const base = path.join(ROOT, 'encodings', impl, 'data');
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
    walk(base);
    for (const file of files) {
      const rel = path.relative(base, file);
      if (!rel.includes('.exi%')) continue;
      const { o, schema } = optionsOf(rel.slice(rel.indexOf('.exi%') + 4));
      // er-01: the encoders resolved an external entity that the original keeps as a reference.
      if (schema || rel.includes('er-01.exi')) continue;
      const stem = rel.slice(0, rel.indexOf('.exi%'));
      const orig = [path.join(ROOT, 'data', `${stem}.xml`), path.join(ROOT, 'data', stem)].find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (!orig) continue;
      checked++;
      try {
        const got = decodeExi(new Uint8Array(fs.readFileSync(file)), o);
        // Canon trims whitespace in text.
        const want = canon(parse(fs.readFileSync(orig, 'utf8')), got.options, impl === 'Canon').join('\n');
        const have = canon(parse(got.xml), got.options, impl === 'Canon').join('\n');
        if (want !== have) failures.push(`${impl} ${rel}: differs`);
      } catch (e) {
        failures.push(`${impl} ${rel}: ${e.message}`);
      }
    }
  }
  assert.deepEqual(failures, []);
  assert.ok(checked > 2700, `only ${checked} encodings found`);
});
