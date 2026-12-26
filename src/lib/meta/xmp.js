/**
 * XMP metadata (FR-038, research R13): a small XML parser (no DOMParser, so it runs in workers
 * and Node.js), the RDF/XML property reader, and the Metadata Object header.
 *
 * - XML: elements, attributes, text, CDATA, comments, processing instructions, the five
 *   predefined entities and character references; anything else is an error.
 * - XMP (Adobe XMP Specification Part 1, RDF serialization): every rdf:Description gives
 *   properties from its attributes (except rdf:, xml: and xmlns attributes) and its child
 *   elements: simple values (text or rdf:resource), arrays (rdf:Bag, rdf:Seq, rdf:Alt with the
 *   xml:lang of Alt items), and structures (rdf:parseType="Resource" or a nested
 *   rdf:Description), whose fields are named "parent/field"; structures in arrays (e.g.
 *   xmpMM:History) are named "parent[n]/field". An empty element with property attributes is a
 *   structure as well (RDF/XML 2.12); rdf:value as an attribute gives a simple value.
 * - Metadata Object (MOCA Reference AFPC-0013-02, Table 4 "MO Syntax"): MOLength, HeaderLength,
 *   MOType, MOFormat, MOCompression (NONE, GZIP, EXI: schema-less EXI streams, meta/exi.js,
 *   T399), MOName, MOData.
 */

import { decodeExi } from './exi.js';
import { isName, isXmlChar, charName, forbiddenChar } from './xml-chars.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
/** Deepest nesting of structures read (each level makes the names of the fields longer). */
const MAX_DEPTH = 200;
const ENTITIES = new Map([['lt', '<'], ['gt', '>'], ['amp', '&'], ['quot', '"'], ['apos', "'"]]);

/**
 * @typedef {object} XmlElement
 * @property {string} name Qualified name.
 * @property {[string, string][]} attrs Attributes in order.
 * @property {(XmlElement|string)[]} children Child elements and text.
 * @property {number} start Position of its start tag in the text.
 * @property {number} end Position after its start tag.
 */

/**
 * Replaces entity and character references.
 * @param {string} s Text with references.
 * @returns {string} Text.
 * @throws {Error} If an "&" begins no reference this reader knows (XML 2.4, 4.1).
 */
function unescape(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[^\s&;#<]+)?;?/g, (m, ref) => {
    if (!ref) throw new Error('"&" without a valid reference');
    if (!m.endsWith(';')) throw new Error(`unterminated reference ${m}`);
    if (ref[0] === '#') {
      const c = ref[1] === 'x' ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      if (!isXmlChar(c)) throw new Error(`character ${charName(c)} not allowed`);
      return String.fromCodePoint(c);
    }
    if (!ENTITIES.has(ref)) throw new Error(`unknown entity &${ref};`);
    return ENTITIES.get(ref);
  });
}

/**
 * Reports an attribute that stands twice in a tag, also with two prefixes of one namespace (XML
 * 3.1, Namespaces in XML 6.3).
 * @param {[string, string][]} attrs Attributes.
 * @param {Map<string, string>} scope Prefix → URI at the element.
 * @throws {Error} If there is one.
 */
function checkUnique(attrs, scope) {
  const seen = new Set();
  for (const [name] of attrs) {
    const i = name.indexOf(':');
    const uri = i > 0 ? scope.get(name.slice(0, i)) : undefined;
    for (const key of uri === undefined ? [name] : [name, `${uri} ${name.slice(i + 1)}`]) {
      if (seen.has(key)) throw new Error(`attribute ${name} twice in one tag`);
      seen.add(key);
    }
  }
}

/**
 * Prefixes bound inside an element.
 * @param {[string, string][]} attrs Its attributes.
 * @param {Map<string, string>} scope Prefix → URI of the enclosing elements.
 * @returns {Map<string, string>} The same map if the element declares nothing.
 */
function innerScope(attrs, scope) {
  let inner = scope;
  for (const [name, value] of attrs) {
    if (name !== 'xmlns' && !name.startsWith('xmlns:')) continue;
    if (inner === scope) inner = new Map(scope);
    inner.set(name.slice(6), value);
  }
  return inner;
}

/**
 * Parses XML into an element tree.
 * @param {string} text XML text.
 * @returns {XmlElement} Root element.
 * @throws {Error} If the text is not well-formed XML.
 */
export function parseXml(text) {
  const bad = forbiddenChar(text);
  if (bad) throw new Error(`character ${bad.char} not allowed at ${bad.at}`);
  const stack = [{ name: '#document', attrs: [], children: [] }];
  const scopes = [new Map([['xml', XML_NS]])];
  let pos = 0;
  // Names are matched at the position itself: they have no maximum length.
  const at = (re) => { re.lastIndex = pos; return re.exec(text); };
  const top = () => stack[stack.length - 1];
  const until = (end, what) => {
    const i = text.indexOf(end, pos);
    if (i < 0) throw new Error(`unterminated ${what} at ${pos}`);
    const s = text.slice(pos, i);
    pos = i + end.length;
    return s;
  };
  while (pos < text.length) {
    if (text.startsWith('<?', pos)) { pos += 2; until('?>', 'processing instruction'); continue; }
    if (text.startsWith('<!--', pos)) {
      const start = pos;
      pos += 4;
      const comment = until('-->', 'comment');
      if (comment.includes('--') || comment.endsWith('-')) throw new Error(`"--" in the comment at ${start}`);
      continue;
    }
    if (text.startsWith('<![CDATA[', pos)) { pos += 9; top().children.push(until(']]>', 'CDATA section')); continue; }
    if (text.startsWith('<!', pos)) { pos += 2; until('>', 'declaration'); continue; }
    if (text.startsWith('</', pos)) {
      pos += 2;
      const name = until('>', 'end tag').trim();
      const open = stack.pop();
      scopes.pop();
      if (stack.length === 0 || open.name !== name) throw new Error(`end tag </${name}> does not match <${open.name}>`);
      continue;
    }
    if (text[pos] === '<') {
      const m = at(/<([^\s/>]+)/y);
      if (!m || !isName(m[1])) throw new Error(`invalid tag at ${pos}`);
      const el = { name: m[1], attrs: [], children: [], start: pos, end: pos };
      pos += m[0].length;
      for (;;) {
        // All the white space, however long (code review F-21, test report 8 finding 21).
        const start = pos;
        while (pos < text.length && /\s/.test(text[pos])) pos++;
        const ws = text.slice(start, pos);
        const empty = text.startsWith('/>', pos);
        if (empty || text[pos] === '>') {
          const scope = innerScope(el.attrs, scopes[scopes.length - 1]);
          if (el.attrs.length > 1) checkUnique(el.attrs, scope);
          pos += empty ? 2 : 1;
          el.end = pos;
          top().children.push(el);
          if (!empty) { stack.push(el); scopes.push(scope); }
          break;
        }
        const a = at(/([^\s=/>]+)\s*=\s*(["'])/y);
        if (!a || !isName(a[1]) || ws.length === 0) throw new Error(`invalid attribute at ${pos}`);
        pos += a[0].length;
        const value = until(a[2], 'attribute value');
        if (value.includes('<')) throw new Error(`"<" in the value of attribute ${a[1]}`);
        el.attrs.push([a[1], unescape(value)]);
      }
      continue;
    }
    const next = text.indexOf('<', pos);
    const raw = text.slice(pos, next < 0 ? text.length : next);
    pos = next < 0 ? text.length : next;
    if (stack.length === 1) {
      if (raw.replace(/^﻿/, '').trim()) throw new Error('text outside the root element');
    } else {
      if (raw.includes(']]>')) throw new Error('"]]>" outside a CDATA section');
      top().children.push(unescape(raw));
    }
  }
  if (stack.length !== 1) throw new Error(`element <${top().name}> is not closed`);
  const roots = stack[0].children.filter((c) => typeof c !== 'string');
  if (roots.length !== 1) throw new Error('no single root element');
  return roots[0];
}

/**
 * Resolves the namespace of an element and its attributes (xmlns declarations).
 * @param {XmlElement} el Element.
 * @param {Map<string, string>} scope Prefix → URI of the enclosing elements.
 * @returns {{node: object, inner: Map<string, string>}} Element with `ns`, `prefix`, `local`,
 *   resolved `attrs` and (not yet resolved) `children`; the prefixes inside it.
 */
function resolveElement(el, scope) {
  const inner = innerScope(el.attrs, scope);
  const split = (qname, isAttr) => {
    const i = qname.indexOf(':');
    const prefix = i < 0 ? '' : qname.slice(0, i);
    const local = i < 0 ? qname : qname.slice(i + 1);
    const ns = prefix === 'xml' ? XML_NS : (isAttr && !prefix ? null : inner.get(prefix) ?? null);
    return { prefix, local, ns };
  };
  const node = {
    ...split(el.name, false),
    attrs: el.attrs.filter(([n]) => n !== 'xmlns' && !n.startsWith('xmlns:')).map(([n, value]) => ({ ...split(n, true), value })),
    children: el.children,
  };
  return { node, inner };
}

/**
 * Resolves the namespaces of an element tree (with a stack: the depth has no limit).
 * @param {XmlElement} root Root element.
 * @returns {object} Resolved tree (see resolveElement).
 */
function resolve(root) {
  const first = resolveElement(root, new Map([['xml', XML_NS]]));
  const todo = [first];
  while (todo.length) {
    const { node, inner } = todo.pop();
    node.children = node.children.map((c) => {
      if (typeof c === 'string') return c;
      const child = resolveElement(c, inner);
      todo.push(child);
      return child.node;
    });
  }
  return first.node;
}

/**
 * Child elements of an element (without text).
 * @param {object} el Resolved element.
 * @returns {object[]} Child elements.
 */
const elements = (el) => el.children.filter((c) => typeof c !== 'string');
/**
 * Text content of an element and its descendants.
 * @param {object} el Resolved element.
 * @returns {string} Text.
 */
function textOf(el) {
  let s = '';
  const todo = [el];
  while (todo.length) {
    const n = todo.pop();
    if (typeof n === 'string') s += n;
    else for (let i = n.children.length - 1; i >= 0; i--) todo.push(n.children[i]);
  }
  return s;
}
/**
 * Tells whether a node is a given RDF element.
 * @param {object} node Resolved element.
 * @param {string} local Local name, e.g. "Bag".
 * @returns {boolean} True if it is rdf:<local>.
 */
const isRdf = (node, local) => node.ns === RDF && node.local === local;
/**
 * Value of an attribute by namespace and local name.
 * @param {object} el Resolved element.
 * @param {string|null} ns Namespace URI.
 * @param {string} local Local name.
 * @returns {string|undefined} Value.
 */
const attr = (el, ns, local) => el.attrs.find((a) => a.ns === ns && a.local === local)?.value;
/**
 * Tells whether an attribute is a property: not an RDF or xml attribute (rdf:about, xml:lang …)
 * and not one without a namespace.
 * @param {{ns: string|null}} a Resolved attribute.
 * @returns {boolean} True for a property attribute.
 */
const isPropertyAttr = (a) => a.ns !== RDF && a.ns !== XML_NS && a.ns !== null;
/**
 * Tells whether an empty element is a structure with its fields as attributes (RDF/XML 2.12): not
 * one with a value of its own (rdf:resource, rdf:value), whose attributes are qualifiers.
 * @param {object} el Resolved property element or rdf:li.
 * @returns {boolean} True for such a structure.
 */
const isAttributeStruct = (el) => el.attrs.some(isPropertyAttr) && attr(el, RDF, 'resource') === undefined && attr(el, RDF, 'value') === undefined
  && el.children.every((c) => typeof c === 'string' && !c.trim());
/**
 * Simple value of a property element or rdf:li.
 * @param {object} el Resolved element.
 * @returns {string} Its rdf:resource, rdf:value or text.
 */
const simpleValue = (el) => attr(el, RDF, 'resource') ?? attr(el, RDF, 'value') ?? textOf(el);

/**
 * Names a property or a structure field. Fields keep the namespace and prefix of the top-level
 * property and are named by their path with their own qualified name, e.g. "History[1]/stEvt:action"
 * of the property xmpMM:History.
 * @param {{ns: string|null, prefix: string|null, local: string}} node Resolved attribute or element.
 * @param {string} path Path of the enclosing structure ("" at top level).
 * @param {{namespace: string, prefix: string}|null} top The top-level property, inside a structure.
 * @returns {{namespace: string, prefix: string, name: string}} Name.
 */
const nameOf = (node, path, top) => (top
  ? { namespace: top.namespace, prefix: top.prefix, name: `${path}${node.prefix ? `${node.prefix}:` : ''}${node.local}` }
  : { namespace: node.ns, prefix: node.prefix, name: node.local });

/**
 * Reads the properties of an rdf:Description (or a structure) into a list.
 * @param {object} desc Resolved element.
 * @param {string} path Name prefix for structure fields ("" at top level).
 * @param {object[]} out Properties.
 * @param {{namespace: string, prefix: string}|null} [top] The top-level property, inside a structure.
 * @param {number} [depth] Enclosing structures.
 * @returns {void}
 */
function readDescription(desc, path, out, top = null, depth = 0) {
  if (depth > MAX_DEPTH) throw new Error(`structures nested more than ${MAX_DEPTH} levels deep`);
  for (const a of desc.attrs) if (isPropertyAttr(a)) out.push({ ...nameOf(a, path, top), value: a.value });
  for (const prop of elements(desc)) readProperty(prop, path, out, top, depth);
}

/**
 * Reads one property element.
 * @param {object} prop Resolved property element.
 * @param {string} path Name prefix.
 * @param {object[]} out Properties.
 * @param {{namespace: string, prefix: string}|null} [top] The top-level property, inside a structure.
 * @param {number} [depth] Enclosing structures.
 * @returns {void}
 */
function readProperty(prop, path, out, top = null, depth = 0) {
  const base = nameOf(prop, path, top);
  const owner = top ?? base;
  const resource = attr(prop, RDF, 'resource');
  if (resource !== undefined) { out.push({ ...base, value: resource }); return; }
  if (attr(prop, RDF, 'parseType') === 'Resource' || isAttributeStruct(prop)) { readDescription(prop, `${base.name}/`, out, owner, depth + 1); return; }
  const [first] = elements(prop);
  if (first && ['Bag', 'Seq', 'Alt'].some((k) => isRdf(first, k))) {
    const items = elements(first).filter((li) => isRdf(li, 'li'));
    // Items that are structures (rdf:parseType="Resource", fields as attributes or a nested
    // rdf:Description) give their fields as "name[n]/field", like structure properties; the other
    // items are the values.
    const structOf = (li) => (attr(li, RDF, 'parseType') === 'Resource' || isAttributeStruct(li) ? li : elements(li).find((e) => isRdf(e, 'Description')) ?? null);
    const simple = items.filter((li) => !structOf(li));
    const fields = [];
    items.forEach((li, i) => { const st = structOf(li); if (st) readDescription(st, `${base.name}[${i + 1}]/`, fields, owner, depth + 1); });
    if (simple.length || !fields.length) {
      const entry = { ...base, arrayType: first.local, values: simple.map(simpleValue) };
      const langs = simple.map((li) => attr(li, XML_NS, 'lang') ?? null);
      if (first.local === 'Alt' && langs.some((l) => l !== null)) entry.languages = langs;
      out.push(entry);
    }
    out.push(...fields);
    return;
  }
  if (first && isRdf(first, 'Description')) { readDescription(first, `${base.name}/`, out, owner, depth + 1); return; }
  out.push({ ...base, value: simpleValue(prop) });
}

/**
 * Reads the properties of an XMP packet.
 * @param {string} rawText XMP text (with or without xpacket wrapper).
 * @param {(d: {severity: string, code: string, params: object}) => void} [report] Records a
 *   diagnostic when the text is not well-formed XML.
 * @returns {{rawText: string, properties: object[], error?: string}} The original text and the
 *   properties ({namespace, prefix, name, value} or {…, arrayType, values[, languages]}); `error`
 *   when they could not be read.
 */
export function parseXmp(rawText, report = () => {}) {
  try {
    const properties = [];
    const todo = [resolve(parseXml(rawText))];
    while (todo.length) {
      const el = todo.pop();
      if (isRdf(el, 'Description')) readDescription(el, '', properties);
      else todo.push(...elements(el).reverse());
    }
    return { rawText, properties };
  } catch (e) {
    const error = `XMP: ${e.message}`;
    report({ severity: 'warning', code: 'decodeFailed', params: { reason: error } });
    return { rawText, properties: [], error };
  }
}

/**
 * Reads a UTF-16BE field of a Metadata Object header.
 * @param {Uint8Array} d Bytes.
 * @param {number} at Offset.
 * @param {number} n Length in bytes.
 * @param {boolean} [padded] Fixed-width field padded with "@" (MOType, MOFormat, compression):
 *   the padding is removed. MOName is length-coded and keeps every character (T422).
 * @returns {string} Text.
 */
function utf16Field(d, at, n, padded = true) {
  let s = '';
  for (let i = at; i + 1 < at + n && i + 1 < d.length; i += 2) s += String.fromCharCode((d[i] << 8) | d[i + 1]);
  return padded ? s.replace(/@+$/, '') : s;
}

/**
 * Decodes XML bytes (UTF-8 unless a UTF-16 byte order mark is present).
 * @param {Uint8Array} d Bytes.
 * @returns {string} Text.
 */
export function decodeXmlBytes(d) {
  if (d[0] === 0xfe && d[1] === 0xff) return new TextDecoder('utf-16be').decode(d.subarray(2));
  if (d[0] === 0xff && d[1] === 0xfe) return new TextDecoder('utf-16le').decode(d.subarray(2));
  return new TextDecoder('utf-8').decode(d);
}

/**
 * Inflates GZIP data with the platform's DecompressionStream (browsers and Node.js).
 * @param {Uint8Array} d GZIP bytes.
 * @param {'gzip'|'deflate'} [format] Format.
 * @returns {Promise<Uint8Array>} Inflated bytes.
 */
export async function inflate(d, format = 'gzip') {
  const stream = new Blob([d]).stream().pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Reads a Metadata Object.
 * @param {Uint8Array} d MO bytes (the object container data).
 * @returns {Promise<{name: string, type: string, format: string, compression: string, rawText: string}>}
 *   Header values and the metadata text.
 * @throws {Error} If the header is invalid or the compression is not supported; when the header
 *   could be read, the error carries it as `header` ({name, type, format, compression}).
 */
export async function readMetadataObject(d) {
  if (d.length < 50) throw new Error('metadata object shorter than its header');
  const headerLength = (d[4] << 8) | d[5];
  if (headerLength < 46 || 4 + headerLength > d.length) throw new Error(`invalid MO header length ${headerLength}`);
  const nameLength = (d[48] << 8) | d[49];
  const header = {
    name: utf16Field(d, 50, Math.min(nameLength, headerLength - 46), false),
    type: utf16Field(d, 6, 6),
    format: utf16Field(d, 12, 8),
    compression: utf16Field(d, 20, 20),
  };
  let data = d.subarray(4 + headerLength);
  try {
    if (header.compression === 'EXI') return { ...header, rawText: decodeExi(data).xml };
    if (header.compression === 'GZIP') {
      // The platform may give no message for damaged data (M4): the reason is named here.
      try {
        data = await inflate(data);
      } catch (e) {
        throw new Error(`GZIP decompression failed${e?.message ? `: ${e.message}` : ''}`);
      }
    } else if (header.compression !== 'NONE') throw new Error(`metadata compression ${header.compression} not supported`);
  } catch (e) {
    // The header stays readable, so it is shown with the message (EXI with a schema, damaged
    // GZIP or EXI data; re-review W3).
    throw Object.assign(new Error(e.message), { header });
  }
  return { ...header, rawText: decodeXmlBytes(data) };
}
