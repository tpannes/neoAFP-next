/**
 * XMP metadata as shown in the Details panels (FR-038): the structure view's Details for a
 * Metadata Object or an image or PDF object carrying XMP, and the File tab for all packets of the
 * file. One packet shows where it comes from (Metadata Object or embedded in JPEG, PNG, TIFF or
 * PDF), its format and compression, what it belongs to, its properties as a table ("prefix:name",
 * the namespace in the tooltip; arrays one value per line, language alternatives with their
 * language) and, folded, the XML text: colored, and indented on request. AFP Tagging packets
 * (format AFPT) also show their document structure with links to the tagged content (T400).
 */

import { t } from '../i18n/i18n.js';
import { tokenizeXml, formatXml } from '../xml-tokens.js';

/** Longest XML text shown (the rest is cut, the properties are complete). */
const RAW_LIMIT = 20000;

/**
 * Creates an element with text.
 * @param {string} tag Tag name.
 * @param {string} [text] Text.
 * @param {string} [className] Class.
 * @returns {HTMLElement} Element.
 */
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

/**
 * Names where a packet comes from.
 * @param {{source: string}} packet XMP packet.
 * @returns {string} E.g. "Metadata Object" or "Embedded in JPEG".
 */
function sourceText(packet) {
  return packet.source === 'metadataObject' ? t('xmp.source.metadataObject') : t('xmp.source.embedded', { format: packet.source.toUpperCase() });
}

/**
 * Names what a packet belongs to.
 * @param {{ownerType: string, ownerName: string|null, pageNumber: number|null}} packet XMP packet.
 * @returns {string} E.g. "Page 3 (PAGE0003)".
 */
export function xmpOwnerText(packet) {
  const name = packet.ownerName?.trim() || null;
  if (packet.ownerType === 'file') return t('xmp.owner.file');
  if (packet.ownerType === 'page' && packet.pageNumber) return t('xmp.owner.page', { page: packet.pageNumber }) + (name ? ` (${name})` : '');
  const kind = t(`xmp.owner.${['document', 'pageGroup', 'printFile', 'overlay', 'resource', 'formMap', 'mediumMap', 'image', 'graphics', 'barCode', 'text', 'objectContainer'].includes(packet.ownerType) ? packet.ownerType : 'object'}`);
  return name ? `${kind} ${name}` : kind;
}

/**
 * Fills a pre with colored XML: one span per part, set as text (never as HTML).
 * @param {HTMLElement} pre Target.
 * @param {string} xml XML text.
 */
function fillXml(pre, xml) {
  // Not between the two halves of a character beyond U+FFFF.
  const high = xml.charCodeAt(RAW_LIMIT - 1);
  const cut = high >= 0xd800 && high <= 0xdbff ? RAW_LIMIT - 1 : RAW_LIMIT;
  const text = xml.length > RAW_LIMIT ? `${xml.slice(0, cut)}\n…` : xml;
  const frag = document.createDocumentFragment();
  for (const part of tokenizeXml(text)) {
    frag.append(part.type === 'text' ? part.text : el('span', part.text, `xml-${part.type}`));
  }
  pre.replaceChildren(frag);
}

/**
 * Builds the folded XML text with its "Format" switch (shown only when indenting changes it).
 * @param {string} rawText XML text of the packet.
 * @returns {HTMLElement} Details element.
 */
function rawBlock(rawText) {
  const raw = el('details', undefined, 'xmp-raw');
  raw.append(el('summary', t('xmp.raw')));
  const pre = el('pre', undefined, 'mono xml-text');
  let formatted = null;
  raw.addEventListener('toggle', () => {
    if (!raw.open || pre.firstChild) return;
    fillXml(pre, rawText);
    formatted = formatXml(rawText);
    if (formatted === rawText.trim()) return;
    const label = el('label', undefined, 'xmp-pretty');
    const box = el('input');
    box.type = 'checkbox';
    box.addEventListener('change', () => fillXml(pre, box.checked ? formatted : rawText));
    label.append(box, ` ${t('xmp.pretty')}`);
    pre.before(label);
  });
  raw.append(pre);
  return raw;
}

/**
 * Builds the value cell of a property.
 * @param {{value?: string, values?: string[], languages?: (string|null)[]}} p Property.
 * @returns {HTMLElement} Cell.
 */
function valueCell(p) {
  const td = el('td', undefined, 'mono');
  if (!p.values) {
    td.textContent = p.value ?? '';
    return td;
  }
  const lines = el('div', undefined, 'detail-lines');
  p.values.forEach((v, i) => {
    const line = el('div');
    const lang = p.languages?.[i];
    if (lang) line.append(el('span', lang, 'xmp-lang'), ' ');
    line.append(v);
    lines.append(line);
  });
  td.append(lines);
  return td;
}

/**
 * Shows one XMP packet.
 * @param {object} packet Data-model XmpPacket (getXmp, getFieldXmp).
 * @param {{owner?: boolean}} [options] `owner`: name what the packet belongs to (File tab).
 * @returns {HTMLElement} The packet's facts, properties and XML text.
 */
export function xmpBlock(packet, { owner = false } = {}) {
  const box = el('div', undefined, 'xmp-block');
  const dl = el('dl', undefined, 'detail-facts');
  const rows = [
    ['xmp.name', packet.name?.trim() || null],
    ['xmp.owner', owner ? xmpOwnerText(packet) : null],
    ['xmp.source', sourceText(packet)],
    ['xmp.format', packet.format],
    ['xmp.compression', packet.compression && packet.compression !== 'NONE' ? packet.compression : null],
  ];
  for (const [key, value] of rows) if (value) dl.append(el('dt', t(key)), el('dd', value));
  box.append(dl);
  if (packet.encrypted) {
    box.append(el('p', t('xmp.encrypted'), 'detail-note'));
    if (packet.alternateText) box.append(el('p', packet.alternateText));
    return box;
  }
  // Not read is not the same as empty: the reason stands here too, not only in the Log Viewer.
  if (packet.error) box.append(el('p', t('xmp.failed', { reason: packet.error }), 'detail-note'));
  if (packet.properties.length) {
    const table = el('table', undefined, 'param-table xmp-properties');
    for (const p of packet.properties) {
      const tr = el('tr');
      const th = el('th', p.prefix ? `${p.prefix}:${p.name}` : p.name);
      th.title = p.namespace;
      tr.append(th, valueCell(p));
      table.append(tr);
    }
    box.append(table);
  } else if (!packet.tagging && !packet.error) {
    box.append(el('p', t(packet.format === 'XMP' ? 'xmp.noProperties' : 'xmp.otherFormat', { format: packet.format ?? '?' }), 'detail-note'));
  }
  if (packet.tagging) box.append(taggingBlock(packet.tagging));
  if (packet.rawText) box.append(rawBlock(packet.rawText));
  return box;
}

/**
 * Shows a text of a structure node; an empty one, or one with space at its ends, in quotes with
 * all its spaces, so that it does not look like a missing one.
 * @param {string} text Text.
 * @returns {string|HTMLElement} Content.
 */
function factText(text) {
  return text && text === text.trim() ? text : el('span', `"${text}"`, 'tagging-exact');
}

/**
 * Collects the resolved targets of a node and its descendants.
 * @param {object} node Tagging node.
 * @returns {object[]} Targets that point to a page.
 */
function targetsOf(node) {
  return [...node.tags.map((t) => t.target).filter((t) => t?.pageNumber), ...node.children.flatMap(targetsOf)];
}

/**
 * Builds the AFP Tagging tree (T400): one line per structure node with its type, its place in
 * the reading order, its texts, link and languages; "Show" marks what the node tags on its page.
 * @param {object} tagging Tagging model (lib meta/afp-tagging.js, with resolved targets).
 * @returns {HTMLElement} Section.
 */
function taggingBlock(tagging) {
  const box = el('details', undefined, 'xmp-tagging');
  box.open = true;
  const lang = tagging.afpLang ?? tagging.xmlLang;
  box.append(el('summary', `${t('tagging.title')} · ${t('tagging.tags', { count: tagging.tagCount })}${lang ? ` · ${lang}` : ''}`));
  const list = (nodes) => {
    const ul = el('ul', undefined, 'tagging-tree');
    for (const node of nodes) ul.append(item(node));
    return ul;
  };
  const item = (node) => {
    const li = el('li');
    const line = el('div', undefined, 'tagging-node');
    line.append(el('span', node.type || '?', 'tagging-type mono'));
    if (node.order) {
      const order = el('span', `#${node.order}`, 'tagging-order');
      order.title = t('tagging.order', { n: node.order });
      line.append(order);
    }
    const lang = node.afpLang ?? node.xmlLang;
    if (lang) line.append(el('span', lang, 'xmp-lang'));
    if (node.fromPage) line.append(el('span', node.toPage && node.toPage !== node.fromPage ? t('tagging.pages', { from: node.fromPage, to: node.toPage }) : t('tagging.page', { page: node.fromPage }), 'detail-note'));
    const targets = targetsOf(node);
    if (targets.length) {
      const show = el('button', t('tagging.show'), 'link-button');
      show.addEventListener('click', () => show.dispatchEvent(new CustomEvent('showtagging', {
        bubbles: true, composed: true, detail: { fileId: tagging.fileId, targets },
      })));
      line.append(show);
    }
    li.append(line);
    const facts = [];
    for (const a of node.actualText) facts.push([t('tagging.actualText'), a.text, a.lang]);
    for (const a of node.alt) facts.push([t('tagging.alt'), a.text, a.lang]);
    if (node.hyperlink) facts.push([t('tagging.link'), node.hyperlink, null]);
    for (const tag of node.tags) if (tag.target?.error) facts.push([t('tagging.unresolved'), tag.target.error, null]);
    if (node.hasPrivate) facts.push([t('tagging.private'), null, null]);
    for (const [label, text, factLang] of facts) {
      const fact = el('div', undefined, 'tagging-fact');
      fact.append(el('span', label, 'tagging-label'), ' ');
      if (factLang) fact.append(el('span', factLang, 'xmp-lang'), ' ');
      if (text !== null) fact.append(factText(text));
      li.append(fact);
    }
    if (node.children.length) li.append(list(node.children));
    return li;
  };
  box.append(list(tagging.nodes));
  return box;
}
