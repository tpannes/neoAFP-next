/**
 * EXI decoder (Efficient XML Interchange Format 1.0, W3C Recommendation, second edition) for
 * Metadata Objects with MOCompression EXI (MOCA Reference AFPC-0013-02, T399). It turns an EXI
 * stream back into XML text, which then goes through the same path as uncompressed metadata.
 *
 * Supported: the header (cookie, version, the EXI Options document of Appendix C), schema-less
 * streams (built-in document, fragment and element grammars of section 8.4 with their learned
 * productions), all alignments (bit-packed, byte-alignment, pre-compression) and EXI compression
 * (blocks, channels and DEFLATE streams of section 9), the fidelity options (comments, PIs, DTD,
 * prefixes, lexical values), strict, selfContained, valueMaxLength, valuePartitionCapacity and
 * blockSize. Not supported: schema-informed streams (a schemaId naming a schema, or "" for the
 * built-in XML Schema types): their grammars come from a schema that the stream does not carry.
 *
 * Without a prefix-preserving stream, prefixes are chosen from the usual XMP prefixes (dc, xmp,
 * xmpMM, …) or numbered (ns1, ns2, …); every namespace is declared on the root element.
 */

import { inflateRaw } from '../ioca/decoders/inflate.js';
import { isName, isNcName, isXmlChar, charName } from './xml-chars.js';

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance';
const XSD_NS = 'http://www.w3.org/2001/XMLSchema';
const EXI_NS = 'http://www.w3.org/2009/exi';

/** Usual prefixes of namespaces, for streams that do not preserve prefixes. */
const PREFERRED = new Map([
  ['adobe:ns:meta/', 'x'],
  ['http://www.w3.org/1999/02/22-rdf-syntax-ns#', 'rdf'],
  ['http://purl.org/dc/elements/1.1/', 'dc'],
  ['http://ns.adobe.com/xap/1.0/', 'xmp'],
  ['http://ns.adobe.com/xap/1.0/mm/', 'xmpMM'],
  ['http://ns.adobe.com/xap/1.0/rights/', 'xmpRights'],
  ['http://ns.adobe.com/xap/1.0/bj/', 'xmpBJ'],
  ['http://ns.adobe.com/xap/1.0/t/pg/', 'xmpTPg'],
  ['http://ns.adobe.com/xap/1.0/g/', 'xmpG'],
  ['http://ns.adobe.com/xap/1.0/g/img/', 'xmpGImg'],
  ['http://ns.adobe.com/xap/1.0/sType/ResourceEvent#', 'stEvt'],
  ['http://ns.adobe.com/xap/1.0/sType/ResourceRef#', 'stRef'],
  ['http://ns.adobe.com/xap/1.0/sType/Dimensions#', 'stDim'],
  ['http://ns.adobe.com/xap/1.0/sType/Font#', 'stFnt'],
  ['http://ns.adobe.com/xap/1.0/sType/Job#', 'stJob'],
  ['http://ns.adobe.com/xap/1.0/sType/Version#', 'stVer'],
  ['http://ns.adobe.com/xmp/1.0/DynamicMedia/', 'xmpDM'],
  ['http://ns.adobe.com/pdf/1.3/', 'pdf'],
  ['http://ns.adobe.com/pdfx/1.3/', 'pdfx'],
  ['http://www.aiim.org/pdfa/ns/id/', 'pdfaid'],
  ['http://ns.adobe.com/photoshop/1.0/', 'photoshop'],
  ['http://ns.adobe.com/tiff/1.0/', 'tiff'],
  ['http://ns.adobe.com/exif/1.0/', 'exif'],
  ['http://ns.adobe.com/exif/1.0/aux/', 'aux'],
  ['http://ns.adobe.com/camera-raw-settings/1.0/', 'crs'],
  ['http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/', 'Iptc4xmpCore'],
  [XSI_NS, 'xsi'],
  [XSD_NS, 'xsd'],
  [EXI_NS, 'exi'],
]);

/**
 * Bits needed for m distinct values (⌈log2 m⌉, 0 for one value).
 * @param {number} m Number of values.
 * @returns {number} Bits.
 */
const bitsFor = (m) => (m <= 1 ? 0 : 32 - Math.clz32(m - 1));

/**
 * Removes empty groups of productions (8.3: the event codes stay contiguous).
 * @param {Array} prods Productions and groups.
 * @returns {Array} Productions without empty groups.
 */
const prune = (prods) => prods.map((p) => (Array.isArray(p) ? prune(p) : p)).filter((p) => !Array.isArray(p) || p.length);

/** Reader of EXI data: bit-packed, or byte-aligned (byte-alignment, pre-compression, compression). */
class Reader {
  /**
   * @param {Uint8Array|null} bytes Data, or null to load them on the first read.
   * @param {boolean} aligned Byte-aligned representation (7.1.9).
   * @param {(() => Uint8Array)|null} [load] Gives the data when `bytes` is null (a DEFLATE stream
   *   is only inflated when a channel has bytes, 9.3).
   */
  constructor(bytes, aligned, load = null) {
    this.d = bytes;
    this.aligned = aligned;
    this.load = load;
    this.pos = 0;
    this.bit = 0;
  }

  /** @returns {number} The next byte of the data. */
  next() {
    if (this.d === null) this.d = this.load();
    if (this.pos >= this.d.length) throw new Error('EXI data ends early');
    return this.d[this.pos];
  }

  /**
   * Reads n bits, most significant first (bit-packed).
   * @param {number} n Bits (up to 32).
   * @returns {number} Value.
   */
  bits(n) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const b = (this.next() >> (7 - this.bit)) & 1;
      v = v * 2 + b;
      if (++this.bit === 8) { this.bit = 0; this.pos++; }
    }
    return v;
  }

  /** @returns {number} One octet (8 bits when bit-packed). */
  octet() {
    if (!this.aligned) return this.bits(8);
    const b = this.next();
    this.pos++;
    return b;
  }

  /**
   * n-bit Unsigned Integer (7.1.9): n bits, or the bytes needed for n bits, least significant
   * byte first.
   * @param {number} n Bits.
   * @returns {number} Value.
   */
  nbit(n) {
    if (n === 0) return 0;
    if (!this.aligned) return this.bits(n);
    let v = 0;
    for (let i = 0, mul = 1; i < Math.ceil(n / 8); i++, mul *= 256) v += this.octet() * mul;
    return v;
  }

  /** @returns {number} Unsigned Integer (7.1.6): 7-bit groups, least significant first. */
  uint() {
    let v = 0;
    for (let mul = 1; ; mul *= 128) {
      const b = this.octet();
      v += (b & 0x7f) * mul;
      if (!(b & 0x80)) return v;
      if (mul > 2 ** 42) throw new Error('EXI unsigned integer too large');
    }
  }

  /** @returns {boolean} Boolean (7.1.2). */
  bool() {
    return this.nbit(1) === 1;
  }

  /**
   * Characters of a String (7.1.10): code points as Unsigned Integers.
   * @param {number} length Number of characters.
   * @returns {string} Text.
   */
  chars(length) {
    let s = '';
    for (let i = 0; i < length; i++) {
      const c = this.uint();
      // Also NUL and other characters XML 1.0 does not allow: the text could not be read as XML.
      if (!isXmlChar(c)) throw new Error(`EXI character ${charName(c)} not allowed in XML`);
      s += String.fromCodePoint(c);
    }
    return s;
  }

  /** @returns {string} String with its length (7.1.10). */
  string() {
    return this.chars(this.uint());
  }

  /** Skips to the next byte boundary. */
  align() {
    if (this.bit) { this.bit = 0; this.pos++; }
  }
}

/**
 * The string table (7.3) with its initial entries (Appendix D).
 * @param {boolean} schema Initial entries for a schema-informed stream (the XML Schema namespace).
 * @param {{uri: string, names: string[]}[]} [extra] Further namespaces with their local names.
 * @returns {object} String table.
 */
function stringTable(schema, extra = []) {
  const uris = ['', XML_NS, XSI_NS];
  const prefixes = [[''], ['xml'], ['xsi']];
  const names = [[], ['base', 'id', 'lang', 'space'], ['nil', 'type']];
  if (schema) {
    uris.push(XSD_NS);
    prefixes.push([]);
    names.push(['ENTITIES', 'ENTITY', 'ID', 'IDREF', 'IDREFS', 'NCName', 'NMTOKEN', 'NMTOKENS', 'NOTATION', 'Name', 'QName',
      'anySimpleType', 'anyType', 'anyURI', 'base64Binary', 'boolean', 'byte', 'date', 'dateTime', 'decimal', 'double', 'duration',
      'float', 'gDay', 'gMonth', 'gMonthDay', 'gYear', 'gYearMonth', 'hexBinary', 'int', 'integer', 'language', 'long',
      'negativeInteger', 'nonNegativeInteger', 'nonPositiveInteger', 'normalizedString', 'positiveInteger', 'short', 'string',
      'time', 'token', 'unsignedByte', 'unsignedInt', 'unsignedLong', 'unsignedShort']);
  }
  for (const e of extra) {
    uris.push(e.uri);
    prefixes.push([]);
    names.push([...e.names].sort());
  }
  return { uris, prefixes, names, local: new Map(), global: [], globalId: 0 };
}

/**
 * Decoder of one EXI body (or of the EXI Options document).
 */
class Body {
  /**
   * @param {Reader} r Reader.
   * @param {object} o Options: preserve {comments, pis, dtd, prefixes, lexicalValues}, strict,
   *   fragment, selfContained, valueMaxLength, valuePartitionCapacity, blockSize, and compressed
   *   (values in channels).
   * @param {object} table String table.
   */
  constructor(r, o, table) {
    this.r = r;
    this.o = o;
    this.t = table;
    this.grammars = new Map();
    this.fragLearned = [];
    const p = o.preserve;
    const strict = o.strict;
    this.cm = p.comments && !strict;
    this.pi = p.pis && !strict;
    this.dtd = p.dtd && !strict;
    this.ns = p.prefixes && !strict;
    this.sc = o.selfContained && !strict;
    /** Values of the current block (EXI compression): slots filled when the channels are read. */
    this.slots = [];
  }

  /** @returns {object[]} CM and PI productions that are not pruned (8.3), as a group. */
  cmPi() {
    return [this.cm && { t: 'CM' }, this.pi && { t: 'PI' }].filter(Boolean);
  }

  /**
   * Reads an event code and returns its production.
   * @param {Array} prods Productions in event code order; a nested array is the next part of the
   *   event code (empty groups are pruned).
   * @returns {object} Production.
   */
  event(prods) {
    let level = prune(prods);
    for (;;) {
      const i = this.r.nbit(bitsFor(level.length));
      const p = level[i];
      if (p === undefined) throw new Error(`invalid EXI event code ${i}`);
      if (!Array.isArray(p)) return p;
      level = p;
    }
  }

  // String table (7.3).

  /** @returns {number} Index of a uri in the uri partition (7.3.2). */
  uri() {
    const { uris } = this.t;
    const i = this.r.nbit(bitsFor(uris.length + 1));
    if (i > 0) {
      if (i > uris.length) throw new Error('invalid EXI uri identifier');
      return i - 1;
    }
    uris.push(this.r.string());
    this.t.prefixes.push([]);
    this.t.names.push([]);
    return uris.length - 1;
  }

  /**
   * @param {number} u Uri index.
   * @returns {string} Local name (7.3.3).
   */
  localName(u) {
    const names = this.t.names[u];
    const n = this.r.uint();
    if (n === 0) {
      const id = this.r.nbit(bitsFor(names.length));
      if (id >= names.length) throw new Error('invalid EXI local-name identifier');
      return names[id];
    }
    const s = this.r.chars(n - 1);
    names.push(s);
    return s;
  }

  /**
   * Prefix of an NS event (7.3.2).
   * @param {number} u Uri index.
   * @returns {string} Prefix.
   */
  nsPrefix(u) {
    const list = this.t.prefixes[u];
    const i = this.r.nbit(bitsFor(list.length + 1));
    if (i > 0) {
      if (i > list.length) throw new Error('invalid EXI prefix identifier');
      return list[i - 1];
    }
    const s = this.r.string();
    list.push(s);
    return s;
  }

  /**
   * Prefix component of a QName (7.1.7), when prefixes are preserved.
   * @param {number} u Uri index.
   * @returns {number} Compact identifier (resolved later for SE).
   */
  qnamePrefix(u) {
    return this.r.nbit(bitsFor(Math.max(this.t.prefixes[u].length, 1)));
  }

  /** @returns {{u: number, local: string}} QName of SE (*) or AT (*) (7.1.7). */
  qname() {
    const u = this.uri();
    return { u, local: this.localName(u) };
  }

  /**
   * A value content item (7.3.3).
   * @param {string} key Qname of the attribute or element in context.
   * @returns {string} Value.
   */
  value(key) {
    const t = this.t;
    const n = this.r.uint();
    if (n === 0) {
      const list = t.local.get(key) ?? [];
      const id = this.r.nbit(bitsFor(list.length));
      const v = list[id];
      if (v === undefined || v === null) throw new Error('invalid EXI local value identifier');
      return v;
    }
    if (n === 1) {
      const id = this.r.nbit(bitsFor(t.global.length));
      const e = t.global[id];
      if (!e) throw new Error('invalid EXI global value identifier');
      return e.value;
    }
    // The length counts characters (code points, 7.1.10), not UTF-16 units: U+20000 is one.
    const length = n - 2;
    const s = this.r.chars(length);
    const cap = this.o.valuePartitionCapacity;
    if (cap !== 0 && length > 0 && length <= this.o.valueMaxLength) {
      if (!t.local.has(key)) t.local.set(key, []);
      const list = t.local.get(key);
      const old = t.global[t.globalId];
      if (old) t.local.get(old.key)[old.localId] = null;
      t.global[t.globalId] = { value: s, key, localId: list.length };
      list.push(s);
      t.globalId++;
      if (t.globalId === cap) t.globalId = 0;
    }
    return s;
  }

  /**
   * Reads a value now, or (EXI compression) leaves a slot that the value channels fill.
   * @param {string} key Channel and local value partition.
   * @param {object} node Node whose `value` is set.
   */
  valueInto(key, node) {
    if (this.o.compressed) {
      this.slots.push({ key, node });
      if (this.slots.length === this.o.blockSize) this.o.endBlock();
    } else {
      node.value = this.value(key);
    }
  }

  /**
   * The element grammar of a qname (8.4.3), created on first use.
   * @param {string} key Qname key.
   * @returns {{start: object[], content: object[]}} Learned productions of StartTagContent and
   *   ElementContent, newest first.
   */
  grammar(key) {
    let g = this.grammars.get(key);
    if (!g) {
      g = { start: [], content: [] };
      this.grammars.set(key, g);
    }
    return g;
  }

  /**
   * A new element node; it keeps the uri itself, as a self-contained element has its own table.
   * @param {number} u Uri index.
   * @param {string} local Local name.
   * @returns {object} Element node.
   */
  element(u, local) {
    return { type: 'el', u, uri: this.t.uris[u], local, prefixId: 0, prefix: null, nsDecls: [], attrs: [], children: [] };
  }

  /**
   * Decodes an element after its SE event, with its content, up to and including its EE.
   * @param {object} el Element node (qname known).
   */
  elementContent(el) {
    const stack = [{ el, start: true, sc: null, resolved: false }];
    while (stack.length) {
      const f = stack[stack.length - 1];
      const key = `${f.el.u}:${f.el.local}`;
      const g = this.grammar(key);
      let p;
      if (f.start) {
        const group = [{ t: 'EE' }, { t: 'AT*' }, this.ns && { t: 'NS' }, this.sc && { t: 'SC' }, { t: 'SE*' }, { t: 'CH' },
          this.dtd && { t: 'ER' }, this.cmPi()].filter(Boolean);
        p = this.event([...g.start, group]);
      } else {
        const group = [{ t: 'SE*' }, { t: 'CH' }, this.dtd && { t: 'ER' }, this.cmPi()].filter(Boolean);
        p = this.event([...g.content, { t: 'EE' }, group]);
      }
      const list = f.start ? g.start : g.content;
      const learned = list.includes(p);
      if (!f.resolved && p.t !== 'NS' && p.t !== 'SC') {
        // The prefix of the element is known once its NS events are read (7.1.7).
        f.resolved = true;
        if (this.ns && f.el.prefix === null) f.el.prefix = this.t.prefixes[f.el.u][f.el.prefixId] ?? null;
      }
      switch (p.t) {
        case 'EE':
          if (!learned && f.start && !list.some((x) => x.t === 'EE')) list.unshift({ t: 'EE' });
          stack.pop();
          if (f.sc) this.endSelfContained(f);
          break;
        case 'AT*':
        case 'AT': {
          if (p.t === 'AT*') {
            const q = this.qname();
            const isType = q.u === 2 && q.local === 'type';
            if (!isType || !list.some((x) => x.t === 'AT' && x.u === 2 && x.local === 'type')) list.unshift({ t: 'AT', u: q.u, local: q.local });
            p = { t: 'AT', u: q.u, local: q.local };
          }
          const a = { uri: this.t.uris[p.u], local: p.local, prefix: null, value: null };
          if (this.ns) a.prefix = this.t.prefixes[p.u][this.qnamePrefix(p.u)] ?? null;
          f.el.attrs.push(a);
          if (p.u === 2 && p.local === 'type' && this.o.preserve.lexicalValues) {
            // The value of every xsi:type is in the structure channel (9.2.1), so it does not
            // count for the block size (9.1); with lexical values it is a String.
            a.value = this.value(`${p.u}:${p.local}`);
          } else if (p.u === 2 && p.local === 'type') {
            // xsi:type: a QName (7.1.7), in the structure channel (9.2.1).
            const tu = this.uri();
            a.typeName = { uri: this.t.uris[tu], local: this.localName(tu), prefix: this.ns ? this.t.prefixes[tu][this.qnamePrefix(tu)] ?? null : null };
          } else {
            this.valueInto(`${p.u}:${p.local}`, a);
          }
          break;
        }
        case 'NS': {
          const u = this.uri();
          const prefix = this.nsPrefix(u);
          const localElementNs = this.r.bool();
          f.el.nsDecls.push({ uri: this.t.uris[u], prefix });
          if (localElementNs) f.el.prefix = prefix;
          break;
        }
        case 'SC':
          this.startSelfContained(f);
          break;
        case 'SE*':
        case 'SE': {
          let u = p.u;
          let local = p.local;
          if (p.t === 'SE*') {
            ({ u, local } = this.qname());
            list.unshift({ t: 'SE', u, local });
          }
          const child = this.element(u, local);
          if (this.ns) child.prefixId = this.qnamePrefix(u);
          f.el.children.push(child);
          f.start = false;
          stack.push({ el: child, start: true, sc: null, resolved: false });
          break;
        }
        case 'CH': {
          if (!learned && !list.some((x) => x.t === 'CH')) list.unshift({ t: 'CH' });
          const text = { type: 'text', value: null };
          f.el.children.push(text);
          this.valueInto(key, text);
          f.start = false;
          break;
        }
        case 'ER':
          f.el.children.push({ type: 'er', name: this.r.string() });
          f.start = false;
          break;
        case 'CM':
          f.el.children.push({ type: 'cm', text: this.r.string() });
          f.start = false;
          break;
        case 'PI':
          f.el.children.push({ type: 'pi', name: this.r.string(), text: this.r.string() });
          f.start = false;
          break;
        default:
          throw new Error(`unexpected EXI event ${p.t}`);
      }
    }
  }

  /**
   * SC (8.4.3): the element is a fragment of its own, with new string tables and grammars, and
   * starts on a byte boundary.
   * @param {object} f Frame of the element.
   */
  startSelfContained(f) {
    f.sc = { t: this.t, grammars: this.grammars, fragLearned: this.fragLearned };
    this.r.align();
    this.t = stringTable(false);
    this.grammars = new Map();
    this.fragLearned = [];
    // SD, then SE (qname) of the same element in the fragment grammar.
    const p = this.event([{ t: 'SE*' }, { t: 'ED' }, this.cmPi()]);
    if (p.t !== 'SE*') throw new Error('invalid EXI self-contained element');
    const q = this.qname();
    this.fragLearned.unshift({ t: 'SE', u: q.u, local: q.local });
    if (q.local !== f.el.local || this.t.uris[q.u] !== f.el.uri) throw new Error('invalid EXI self-contained element name');
    if (this.ns) f.el.prefixId = this.qnamePrefix(q.u);
    f.el.u = q.u;
    f.start = true;
  }

  /**
   * End of a self-contained element: ED of its fragment, then the saved state.
   * @param {object} f Frame of the element.
   */
  endSelfContained(f) {
    const p = this.event([...this.fragLearned, { t: 'SE*' }, { t: 'ED' }, this.cmPi()]);
    if (p.t !== 'ED') throw new Error('invalid EXI self-contained element end');
    this.r.align();
    Object.assign(this, { t: f.sc.t, grammars: f.sc.grammars, fragLearned: f.sc.fragLearned });
  }

  /**
   * Decodes the body: an EXI document (8.4.1) or fragment (8.4.2).
   * @returns {object} Document node {children} with uri strings filled in.
   */
  decode() {
    const doc = { type: 'doc', children: [] };
    if (this.o.fragment) {
      for (;;) {
        const p = this.event([...this.fragLearned, { t: 'SE*' }, { t: 'ED' }, this.cmPi()]);
        if (p.t === 'ED') break;
        if (!this.misc(p, doc)) {
          let u = p.u;
          let local = p.local;
          if (p.t === 'SE*') {
            ({ u, local } = this.qname());
            this.fragLearned.unshift({ t: 'SE', u, local });
          }
          this.root(doc, u, local);
        }
      }
    } else {
      for (;;) {
        const p = this.event([{ t: 'SE*' }, [this.dtd && { t: 'DT' }, this.cmPi()].filter(Boolean)]);
        if (this.misc(p, doc)) continue;
        const { u, local } = this.qname();
        this.root(doc, u, local);
        break;
      }
      for (;;) {
        const p = this.event([{ t: 'ED' }, this.cmPi()]);
        if (p.t === 'ED') break;
        this.misc(p, doc);
      }
    }
    if (this.o.compressed) this.o.endBlock();
    return doc;
  }

  /**
   * Decodes a root element.
   * @param {object} doc Document node.
   * @param {number} u Uri index.
   * @param {string} local Local name.
   */
  root(doc, u, local) {
    const el = this.element(u, local);
    if (this.ns) el.prefixId = this.qnamePrefix(u);
    doc.children.push(el);
    this.elementContent(el);
  }

  /**
   * DT, CM and PI events outside the root element.
   * @param {object} p Production.
   * @param {object} doc Document node.
   * @returns {boolean} True if the event was one of these.
   */
  misc(p, doc) {
    const { r } = this;
    if (p.t === 'CM') doc.children.push({ type: 'cm', text: r.string() });
    else if (p.t === 'PI') doc.children.push({ type: 'pi', name: r.string(), text: r.string() });
    else if (p.t === 'DT') doc.children.push({ type: 'dt', name: r.string(), pub: r.string(), sys: r.string(), text: r.string() });
    else return false;
    return true;
  }
}

/**
 * Reads the EXI Options document (5.4, Appendix C): a schema-informed EXI body with strict
 * grammars from the options schema, bit-packed. Its grammars are written out here.
 * @param {Reader} r Reader positioned at the options.
 * @returns {object} Options.
 */
function readOptions(r) {
  const o = {
    alignment: 'bit-packed', compression: false, strict: false, fragment: false, selfContained: false,
    preserve: { dtd: false, prefixes: false, lexicalValues: false, comments: false, pis: false },
    schemaId: undefined, valueMaxLength: Infinity, valuePartitionCapacity: Infinity, blockSize: 1000000, userMeta: false,
  };
  let alignmentGiven = false;
  const exiNames = ['alignment', 'base64Binary', 'blockSize', 'boolean', 'byte', 'comments', 'common', 'compression',
    'datatypeRepresentationMap', 'date', 'dateTime', 'decimal', 'double', 'dtd', 'fragment', 'gDay', 'gMonth', 'gMonthDay', 'gYear',
    'gYearMonth', 'header', 'hexBinary', 'ieeeBinary32', 'ieeeBinary64', 'integer', 'lesscommon', 'lexicalValues', 'pis',
    'pre-compress', 'prefixes', 'preserve', 'schemaId', 'selfContained', 'strict', 'string', 'time', 'uncommon', 'valueMaxLength',
    'valuePartitionCapacity'];
  // Elements that the wildcards of the options schema match are read with built-in grammars.
  const body = new Body(r, { preserve: { ...o.preserve }, strict: true, valueMaxLength: Infinity, valuePartitionCapacity: Infinity },
    stringTable(true, [{ uri: EXI_NS, names: exiNames }]));
  const any = () => {
    const { u, local } = body.qname();
    body.elementContent(body.element(u, local));
  };
  /**
   * Reads one of the choices of a sequence of optional elements.
   * @param {number} n Number of SE productions left (the last code is EE).
   * @returns {number} Index of the element, or n for EE.
   */
  const pick = (n) => r.nbit(bitsFor(n + 1));

  // DocContent: SE (header), SE (*).
  if (r.nbit(1) !== 0) throw new Error('invalid EXI options document');
  // header: lesscommon?, common?, strict?
  let at = 0;
  const HEADER = ['lesscommon', 'common', 'strict'];
  while (at < 3) {
    const i = pick(3 - at);
    if (i === 3 - at) break;
    const name = HEADER[at + i];
    at += i + 1;
    if (name === 'strict') o.strict = true;
    else if (name === 'common') {
      let c = 0;
      while (c < 3) {
        const k = pick(3 - c);
        if (k === 3 - c) break;
        const which = ['compression', 'fragment', 'schemaId'][c + k];
        c += k + 1;
        if (which === 'compression') o.compression = true;
        else if (which === 'fragment') o.fragment = true;
        else {
          // schemaId: CH (string), or AT (xsi:nil) with a Boolean (8.5.4.4.2).
          for (;;) {
            if (r.nbit(1) === 0) {
              o.schemaId = body.value('schemaId');
              break;
            }
            if (r.bool()) { o.schemaId = null; break; }
          }
        }
      }
    } else {
      // lesscommon: uncommon?, preserve?, blockSize?
      let l = 0;
      while (l < 3) {
        const k = pick(3 - l);
        if (k === 3 - l) break;
        const which = ['uncommon', 'preserve', 'blockSize'][l + k];
        l += k + 1;
        if (which === 'blockSize') {
          o.blockSize = r.uint();
          if (o.blockSize < 1) throw new Error('invalid EXI blockSize');
        } else if (which === 'preserve') {
          const P = ['dtd', 'prefixes', 'lexicalValues', 'comments', 'pis'];
          let q = 0;
          while (q < 5) {
            const k2 = pick(5 - q);
            if (k2 === 5 - q) break;
            o.preserve[P[q + k2]] = true;
            q += k2 + 1;
          }
        } else {
          // uncommon: (any ##other)*, alignment?, selfContained?, valueMaxLength?,
          // valuePartitionCapacity?, datatypeRepresentationMap*
          const U = ['alignment', 'selfContained', 'valueMaxLength', 'valuePartitionCapacity', 'datatypeRepresentationMap'];
          let s = 0;
          for (;;) {
            // Productions: the SE (qname) left in schema order, SE (*) while still at the start, EE.
            const named = 5 - s;
            const wildcard = s === 0 ? 1 : 0;
            const k3 = r.nbit(bitsFor(named + wildcard + 1));
            if (k3 === named + wildcard) break;
            if (k3 === named) { any(); o.userMeta = true; continue; }
            const which2 = U[s + k3];
            s += k3 + (which2 === 'datatypeRepresentationMap' ? 0 : 1);
            if (which2 === 'alignment') {
              o.alignment = r.nbit(1) === 0 ? 'byte' : 'pre-compress';
              alignmentGiven = true;
            }
            else if (which2 === 'selfContained') o.selfContained = true;
            else if (which2 === 'valueMaxLength') o.valueMaxLength = r.uint();
            else if (which2 === 'valuePartitionCapacity') o.valuePartitionCapacity = r.uint();
            else { any(); any(); o.datatypeRepresentationMap = true; }
          }
        }
      }
    }
  }
  // Elements that must not stand together (5.4); only those present count, not default values.
  const conflict = (a, b) => { throw new Error(`invalid EXI options: ${a} together with ${b}`); };
  if (o.compression && alignmentGiven) conflict('alignment', 'compression');
  if (o.selfContained && (o.compression || o.alignment === 'pre-compress')) conflict('selfContained', o.compression ? 'compression' : 'pre-compress');
  if (o.strict) {
    for (const name of ['dtd', 'prefixes', 'comments', 'pis']) if (o.preserve[name]) conflict('strict', name);
    if (o.selfContained) conflict('strict', 'selfContained');
  }
  return o;
}

/**
 * Reads the EXI header (section 5).
 * @param {Uint8Array} d EXI stream.
 * @param {object} [outOfBand] Options for a header without them.
 * @returns {{options: object, reader: Reader}} Options and the reader after the header.
 */
function readHeader(d, outOfBand = {}) {
  const r = new Reader(d, false);
  if (d[0] === 0x24 && d[1] === 0x45 && d[2] === 0x58 && d[3] === 0x49) r.pos = 4;
  if (r.bits(2) !== 2) throw new Error('not an EXI stream (distinguishing bits)');
  const present = r.bits(1) === 1;
  const preview = r.bits(1) === 1;
  let version = 1;
  for (let v = 15; v === 15;) {
    v = r.bits(4);
    version += v;
  }
  const options = present ? readOptions(r) : {
    alignment: 'bit-packed', compression: false, strict: false, fragment: false, selfContained: false, schemaId: undefined,
    valueMaxLength: Infinity, valuePartitionCapacity: Infinity, blockSize: 1000000, ...outOfBand,
    preserve: { dtd: false, prefixes: false, lexicalValues: false, comments: false, pis: false, ...outOfBand.preserve },
  };
  // Preview versions (5.3) are read as version 1: the W3C interoperability data of 2013 has them.
  if (!preview && version !== 1) throw new Error(`EXI format version ${version} not supported`);
  return { options, reader: r };
}

/**
 * Decodes an EXI stream to XML text.
 * @param {Uint8Array} d EXI stream (header and body).
 * @param {object} [outOfBand] Options when the header has none (the default options otherwise).
 * @returns {{xml: string, options: object}} XML text and the options of the stream.
 * @throws {Error} If the stream is not EXI, uses a schema, or is damaged.
 */
export function decodeExi(d, outOfBand = {}) {
  const { options: o, reader: hr } = readHeader(d, outOfBand);
  if (o.schemaId !== undefined && o.schemaId !== null) {
    throw new Error(o.schemaId === '' ? 'EXI with built-in XML Schema types not supported' : `EXI schema "${o.schemaId}" not supported`);
  }
  const compressed = o.compression || o.alignment === 'pre-compress';
  const aligned = compressed || o.alignment === 'byte';
  if (aligned) hr.align();
  let r = hr;
  let body;
  if (!compressed) {
    r.aligned = aligned;
    body = new Body(r, { ...o, compressed: false }, stringTable(false));
  } else {
    // Section 9: each block is a structure channel and value channels, in compressed streams
    // (DEFLATE) or one after another (pre-compression).
    let raw = hr.pos;
    const stream = () => {
      if (!o.compression) return r;
      return new Reader(null, true, () => {
        const { bytes, end } = inflateRaw(d, raw);
        raw = end;
        return bytes;
      });
    };
    if (!o.compression) r = new Reader(d.subarray(hr.pos), true);
    r = stream();
    const opts = { ...o, compressed: true };
    body = new Body(r, opts, stringTable(false));
    opts.endBlock = () => {
      const slots = body.slots;
      body.slots = [];
      // Channels in order of their first value; at most 100 values: one stream with the
      // structure; otherwise the small channels in one stream, then each large channel.
      const channels = new Map();
      for (const s of slots) {
        if (!channels.has(s.key)) channels.set(s.key, []);
        channels.get(s.key).push(s);
      }
      const read = (list) => { for (const s of list) s.node.value = body.value(s.key); };
      if (slots.length <= 100) {
        for (const list of channels.values()) read(list);
      } else {
        const small = [...channels.values()].filter((l) => l.length <= 100);
        const large = [...channels.values()].filter((l) => l.length > 100);
        if (small.length) { body.r = stream(); for (const list of small) read(list); }
        for (const list of large) { body.r = stream(); read(list); }
      }
      // The next block starts with a new structure stream.
      body.r = stream();
    };
  }
  const doc = body.decode();
  return { xml: serialize(doc, o), options: o };
}

/**
 * Escapes text for XML.
 * @param {string} s Text.
 * @param {boolean} attr In an attribute value.
 * @returns {string} Escaped text.
 */
function escape(s, attr) {
  let out = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
  if (attr) out = out.replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;');
  return out;
}

/**
 * Writes the decoded events as XML text.
 * @param {object} doc Document node.
 * @param {object} o Options.
 * @returns {string} XML text.
 */
function serialize(doc, o) {
  const preserve = o.preserve.prefixes && !o.strict;
  // Prefixes for streams without them: one per namespace, declared on each root element.
  const chosen = new Map();
  const used = new Set(['xml', 'xmlns']);
  const prefixFor = (uri) => {
    if (uri === XML_NS) return 'xml';
    if (!chosen.has(uri)) {
      let p = PREFERRED.get(uri);
      for (let i = 1; !p || used.has(p); i++) p = `ns${i}`;
      used.add(p);
      chosen.set(uri, p);
    }
    return chosen.get(uri);
  };
  /**
   * The namespaces of an element and its descendants (not the xml namespace).
   * @param {object} root Element node.
   * @returns {string[]} Uris in document order.
   */
  const allUris = (root) => {
    const set = new Set();
    // A stack instead of recursion: the depth of the elements has no limit.
    const todo = [root];
    while (todo.length) {
      const n = todo.pop();
      if (n.type !== 'el') continue;
      set.add(n.uri);
      for (const a of n.attrs) {
        set.add(a.uri);
        if (a.typeName) set.add(a.typeName.uri);
      }
      for (let i = n.children.length - 1; i >= 0; i--) todo.push(n.children[i]);
    }
    set.delete('');
    set.delete(XML_NS);
    return [...set];
  };
  const out = [];
  const named = (name, ok, what) => {
    if (!ok(name)) throw new Error(`invalid ${what} "${name}" in EXI data`);
    return name;
  };
  /**
   * Writes a node other than an element.
   * @param {object} n Node.
   */
  const writeLeaf = (n) => {
    if (n.type === 'text') out.push(escape(n.value, false));
    else if (n.type === 'cm') {
      if (n.text.includes('--') || n.text.endsWith('-')) throw new Error('invalid comment in EXI data');
      out.push(`<!--${n.text}-->`);
    } else if (n.type === 'pi') {
      if (n.text.includes('?>') || n.name.toLowerCase() === 'xml') throw new Error('invalid processing instruction in EXI data');
      out.push(`<?${named(n.name, isName, 'processing instruction name')}${n.text ? ` ${n.text}` : ''}?>`);
    } else if (n.type === 'er') out.push(`&${named(n.name, isName, 'entity name')};`);
    else if (n.type === 'dt') {
      const id = n.pub ? ` PUBLIC "${n.pub}" "${n.sys}"` : n.sys ? ` SYSTEM "${n.sys}"` : '';
      out.push(`<!DOCTYPE ${named(n.name, isName, 'document type name')}${id}${n.text ? ` [${n.text}]` : ''}>`);
    }
  };
  /**
   * Writes the start tag of an element (or the whole tag of an empty one).
   * @param {object} n Element node.
   * @param {Map<string, string>} scope Prefix → uri of the enclosing elements.
   * @param {boolean} root Whether it is a root element.
   * @returns {{name: string, inner: Map<string, string>}} Name as written, and the scope inside.
   */
  const startTag = (n, scope, root) => {
    let inner = scope;
    /** Prefix → uri declared on this element. */
    const own = new Map();
    const declare = (prefix, uri) => {
      if (own.has(prefix)) {
        // The same NS event twice, e.g. before and inside a self-contained element: one
        // declaration, as a tag holds each attribute once (XML 3.1).
        if (own.get(prefix) === uri) return;
        throw new Error(`prefix "${prefix}" bound to two namespaces in one element of EXI data`);
      }
      if (prefix) named(prefix, isNcName, 'prefix');
      own.set(prefix, uri);
      if (inner === scope) inner = new Map(scope);
      inner.set(prefix, uri);
    };
    /**
     * A prefix bound to a uri in this element, declared if needed.
     * @param {string|null} wanted Preserved prefix, if any.
     * @param {string} uri Namespace.
     * @param {boolean} attr For an attribute (which needs a prefix for a namespace).
     * @returns {string} Prefix ('' for no prefix).
     */
    const bind = (wanted, uri, attr) => {
      if (uri === XML_NS) return 'xml';
      if (!uri && attr) return '';
      let p = preserve && wanted !== null && !(attr && wanted === '') ? wanted : uri ? prefixFor(uri) : '';
      if ((inner.get(p) ?? '') === uri) return p;
      // A prefix bound to another namespace here is not redeclared for an attribute or a
      // stream without prefixes: another one is taken.
      if (own.has(p)) p = prefixFor(uri);
      for (let i = 1; own.has(p) && own.get(p) !== uri; i++) p = `ns${i}`;
      if ((inner.get(p) ?? '') !== uri) declare(p, uri);
      return p;
    };
    for (const d of n.nsDecls) declare(d.prefix, d.uri);
    if (!preserve && root) for (const uri of allUris(n)) declare(prefixFor(uri), uri);
    const prefix = bind(n.prefix, n.uri, false);
    named(n.local, isNcName, 'element name');
    const name = prefix ? `${prefix}:${n.local}` : n.local;
    const attrs = [];
    const seen = new Set();
    for (const a of n.attrs) {
      named(a.local, isNcName, 'attribute name');
      const key = `${a.uri} ${a.local}`;
      if (seen.has(key)) throw new Error(`attribute "${a.local}" twice in one element of EXI data`);
      seen.add(key);
      const ap = bind(a.prefix, a.uri, true);
      let value = a.value;
      if (a.typeName) {
        const tp = a.typeName.uri ? bind(a.typeName.prefix, a.typeName.uri, true) : '';
        value = tp ? `${tp}:${a.typeName.local}` : a.typeName.local;
      }
      attrs.push(` ${ap ? `${ap}:` : ''}${a.local}="${escape(value, true)}"`);
    }
    const decls = [...own].map(([p, uri]) => (p ? ` xmlns:${p}="${escape(uri, true)}"` : ` xmlns="${escape(uri, true)}"`));
    out.push(`<${name}${decls.join('')}${attrs.join('')}${n.children.length ? '' : '/'}>`);
    return { name, inner };
  };
  /**
   * Writes a node with its descendants (with a stack: the depth has no limit).
   * @param {object} top Node.
   */
  const write = (top) => {
    if (top.type !== 'el') { writeLeaf(top); return; }
    const open = [];
    const enter = (n, scope, root) => {
      const { name, inner } = startTag(n, scope, root);
      if (n.children.length) open.push({ name, inner, children: n.children, at: 0 });
    };
    enter(top, new Map([['', '']]), true);
    while (open.length) {
      const f = open[open.length - 1];
      if (f.at === f.children.length) {
        out.push(`</${f.name}>`);
        open.pop();
        continue;
      }
      const c = f.children[f.at++];
      if (c.type === 'el') enter(c, f.inner, false);
      else writeLeaf(c);
    }
  };
  for (const c of doc.children) {
    write(c);
    if (c.type !== 'el' || o.fragment) out.push('\n');
  }
  return out.join('');
}
