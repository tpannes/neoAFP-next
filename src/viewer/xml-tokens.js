/**
 * XML text for the XMP view (FR-038): splits it into colored parts (tag names, attribute names
 * and values, text, entities, comments, processing instructions such as <?xpacket?>, CDATA) and
 * indents it on request. Both are tolerant: broken or cut XML is still split as far as it goes and
 * nothing is lost (the parts joined give the input back). Pure functions (no DOM), so they can be
 * tested on their own; xmp-view.js turns the parts into spans.
 */

/** Markup items: comment, CDATA, processing instruction, declaration, tag; unterminated ones run to the end. */
const ITEM = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<!(?:"[^"]*"|'[^']*'|[^'">])*>?|<\/?(?:"[^"]*"?|'[^']*'?|[^'">])*>?|[^<]+/g;

/** Inside a tag: space, name, "=", quoted value (maybe unterminated), end mark, anything else. */
const TAG_PART = /\s+|[^\s=/>"']+|=|"[^"]*"?|'[^']*'?|\/?>|./g;

/** Entities in text: &amp; &#x20; &#160; … */
const ENTITY = /&(?:#x[0-9a-f]+|#\d+|[a-z_][\w.-]*);/gi;

/**
 * Splits text into plain and entity parts.
 * @param {string} text Text between tags.
 * @param {{type: string, text: string}[]} out Parts to add to.
 */
function textParts(text, out) {
  let at = 0;
  for (const m of text.matchAll(ENTITY)) {
    if (m.index > at) out.push({ type: 'text', text: text.slice(at, m.index) });
    out.push({ type: 'entity', text: m[0] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ type: 'text', text: text.slice(at) });
}

/**
 * Splits a tag into its parts.
 * @param {string} tag Tag text from "<" to ">" (the ">" may be missing).
 * @param {{type: string, text: string}[]} out Parts to add to.
 */
function tagParts(tag, out) {
  const open = tag.startsWith('</') ? '</' : '<';
  out.push({ type: 'punct', text: open });
  const rest = tag.slice(open.length);
  const name = /^[^\s/>"'=]*/.exec(rest)[0];
  if (name) out.push({ type: 'tag', text: name });
  for (const m of rest.slice(name.length).matchAll(TAG_PART)) {
    const s = m[0];
    let type = 'attr';
    if (/^\s/.test(s)) type = 'text';
    else if (s === '=' || s === '>' || s === '/>') type = 'punct';
    else if (s[0] === '"' || s[0] === "'") type = 'value';
    else if (s.length === 1 && /[/"'=>]/.test(s)) type = 'text';
    out.push({ type, text: s });
  }
}

/**
 * Splits XML text into colored parts.
 * @param {string} xml XML text.
 * @returns {{type: 'tag'|'attr'|'value'|'punct'|'text'|'entity'|'comment'|'pi'|'cdata'|'doctype', text: string}[]}
 *   Parts in order; their texts joined give `xml` back.
 */
export function tokenizeXml(xml) {
  const out = [];
  for (const [s] of xml.matchAll(ITEM)) {
    if (s[0] !== '<') textParts(s, out);
    else if (s.startsWith('<!--')) out.push({ type: 'comment', text: s });
    else if (s.startsWith('<![CDATA[')) out.push({ type: 'cdata', text: s });
    else if (s.startsWith('<?')) out.push({ type: 'pi', text: s });
    else if (s.startsWith('<!')) out.push({ type: 'doctype', text: s });
    else tagParts(s, out);
  }
  return out;
}

/**
 * Indents XML text: one element per line, two spaces per level; an element holding only text
 * (also only spaces, or CDATA) stays on one line with its text unchanged. Space between tags (also
 * the padding of XMP packets) is dropped, other text is trimmed. Broken XML is indented as far as its tags go.
 * @param {string} xml XML text.
 * @returns {string} Indented text.
 */
export function formatXml(xml) {
  const all = [...xml.matchAll(ITEM)].map(([s]) => s);
  const isText = (s) => s !== undefined && (s[0] !== '<' || s.startsWith('<![CDATA['));
  const isOpen = (s) => s[0] === '<' && !/^<[/!?]/.test(s) && s.endsWith('>') && !s.endsWith('/>');
  const items = [];
  for (let i = 0; i < all.length; i++) {
    let end = i + 1;
    while (isText(all[end])) end++;
    if (isOpen(all[i]) && end > i + 1 && all[end]?.startsWith('</')) {
      // An element with text only: its text as one item.
      items.push(all[i], { text: all.slice(i + 1, end).join('') }, all[end]);
      i = end;
    } else if (all[i][0] === '<' || all[i].trim()) items.push(all[i]);
  }
  const lines = [];
  let depth = 0;
  // Very deep elements are not indented further: the text would grow with the square of the depth.
  const indent = (levels) => '  '.repeat(Math.min(levels, 100));
  const kind = (s) => {
    if (s.text !== undefined || s[0] !== '<') return 'text';
    if (s.startsWith('</')) return 'close';
    if (s.startsWith('<!') || s.startsWith('<?') || /\/>$/.test(s) || !s.endsWith('>')) return 'single';
    return 'open';
  };
  for (let i = 0; i < items.length; i++) {
    const s = items[i];
    const k = kind(s);
    const pad = indent(depth);
    if (k === 'open' && kind(items[i + 1] ?? '<') === 'text' && kind(items[i + 2] ?? '') === 'close') {
      lines.push(pad + s + (items[i + 1].text ?? items[i + 1]) + items[i + 2]);
      i += 2;
    } else if (k === 'open' && kind(items[i + 1] ?? '') === 'close') {
      lines.push(pad + s + items[i + 1]);
      i += 1;
    } else if (k === 'open') {
      lines.push(pad + s);
      depth++;
    } else if (k === 'close') {
      depth = Math.max(0, depth - 1);
      lines.push(indent(depth) + s);
    } else {
      lines.push(pad + (k === 'text' ? s.trim() : s));
    }
  }
  return lines.join('\n');
}
