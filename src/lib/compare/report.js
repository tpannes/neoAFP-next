/**
 * The report of a comparison (specs/003-afp-compare, FR-050–FR-054, research R8). reportModel()
 * turns the results into a list of blocks (headings, paragraphs, tables, pictures); reportHtml()
 * and reportMarkdown() write the same blocks, so both forms hold the same numbers.
 *
 * Texts from the compared files are marked as such (`{value}`) and can never act as markup: HTML
 * escapes them, Markdown puts them into code, where links, mentions and formatting have no meaning.
 */

import { pairName, truncatedNotes, placeName, partName, valueText, changeName, fieldName, countKinds, mmText, sizeText, KINDS } from './labels.js';

/** Entries of a list, and pages described, at most. */
const MAX_ENTRIES = 1000;
/** Pages listed in one sentence at most. */
const MAX_NAMES = 20;
/** Pages with pictures at most. */
export const MAX_IMAGE_PAGES = 50;

/** @typedef {string|{value: string}} Cell Text of neoAFP, or text from a file. */
/**
 * @typedef {{type: 'heading', level: 1|2|3, text: string}|{type: 'text', text: string|Cell[], warning?: boolean}
 *   |{type: 'table', head: string[], rows: Cell[][]}|{type: 'images', images: {src: string, caption: string}[]}} Block
 */

/**
 * @typedef {object} Comparison
 * @property {{left: object, right: object}} files Files (name, size, pageCount, truncatedAt).
 * @property {number} tolerance Tolerance in millimeters.
 * @property {string|null} template Name of the template.
 * @property {import('./areas.js').Area[]} areas Areas left out.
 * @property {{left: number, right: number}[]} pairs Page pairs.
 * @property {boolean} [unaligned] Whether some pages could only be paired in order.
 * @property {number} [unread] Pages that could not be read for the pairing.
 * @property {object[]} results Result per pair (CompareRun).
 * @property {{total: number, done: number, different: number, failed: number}} counts Numbers.
 * @property {{sections: object[], failed: number}|null} structure Structure comparison, null if left out.
 * @property {Map<number, {src: string, caption: string}[]>} [images] Pictures by position of the pair.
 */

/**
 * Whether a pair is described in the report.
 * @param {object} r Result.
 * @returns {boolean} True for pairs that differ or could not be compared.
 */
export const isReported = (r) => r.state !== 'same' && r.state !== 'waiting';

/**
 * The pairs the report describes.
 * @param {Comparison} c Comparison.
 * @returns {{listed: number[], total: number}} Positions of the described ones, and how many
 *   differ or could not be compared.
 */
export function describedPairs(c) {
  const all = c.pairs.map((_, i) => i).filter((i) => isReported(c.results[i]));
  return { listed: all.slice(0, MAX_ENTRIES), total: all.length };
}

/**
 * Builds the report.
 * @param {Comparison} c Comparison.
 * @param {{t: import('./labels.js').Translator, language: string, version: string, created: Date}} o
 *   Translator, language of dates and numbers, neoAFP's version, time.
 * @returns {Block[]} Blocks.
 */
export function reportModel(c, { t, language, version, created }) {
  const out = [];
  const heading = (level, text) => out.push({ type: 'heading', level, text });
  const text = (...parts) => out.push({ type: 'text', text: parts.filter(Boolean).join(' ') });
  const table = (head, rows) => rows.length && out.push({ type: 'table', head, rows });
  const { total, done, different, failed } = c.counts;
  const sides = [t('compare.left'), t('compare.right')];
  const { left, right } = c.files;

  heading(1, t('compare.title'));
  text(t('compare.report.created', { date: new Intl.DateTimeFormat(language, { dateStyle: 'long', timeStyle: 'medium' }).format(created), version }));
  if (done < total) out.push({ type: 'text', warning: true, text: t('compare.report.incomplete', { missing: total - done, count: total }) });
  for (const { before, name, after } of truncatedNotes(t, language, c.files)) out.push({ type: 'text', warning: true, text: [before, { value: name }, after] });
  if (c.unaligned) out.push({ type: 'text', warning: true, text: t('compare.unaligned') });
  if (c.unread) out.push({ type: 'text', warning: true, text: t('compare.unread', { count: c.unread }) });
  table(['', ...sides], [
    [t('compare.report.file'), { value: left.name }, { value: right.name }],
    [t('compare.report.size'), ...[left, right].map((f) => t('compare.structure.size', { count: f.size }))],
    [t('compare.report.pageCount'), ...[left, right].map((f) => new Intl.NumberFormat(language).format(f.pageCount))],
    // The word is looked for in what both files draw: how often it was found tells whether it was recognized.
    [t('compare.report.testPrintPages'), ...['left', 'right'].map((side) => new Intl.NumberFormat(language).format(c.results.filter((r) => r.testPrint?.[side]).length))],
  ]);

  heading(2, t('compare.report.settings'));
  table([t('compare.report.setting'), t('compare.report.value')], [
    [t('compare.tolerance'), c.tolerance ? t('compare.toleranceValue', { value: c.tolerance }) : t('compare.exact')],
    [t('compare.template'), c.template === null ? t('compare.template.none') : { value: c.template }],
    [t('compare.report.testPrint'), t('compare.report.testPrint.ignored')],
  ]);
  table([t('compare.areas'), ...['x', 'y', 'w', 'h', 'pages'].map((k) => t(`compare.area.${k}`))],
    c.areas.map((a, i) => [t('compare.area.name', { number: i + 1 }), ...[a.x, a.y, a.w, a.h].map((v) => mmText(language, v)), t(`compare.area.pages.${a.pages}`)]));

  heading(2, t('compare.report.summary'));
  text(different ? t('compare.different', { different, count: total }) : done < total || failed ? t('compare.noneDifferent') : t('compare.allSame', { count: total }),
    failed && t('compare.failed', { failed }));
  // Also on pages that look the same: a substitute can hide a difference.
  const substituted = c.pairs.filter((_, i) => c.results[i].substituted).map((p) => pairName(t, p));
  if (substituted.length) text(t('compare.report.substituted', { count: substituted.length }), `${substituted.slice(0, MAX_NAMES).join(', ')}${substituted.length > MAX_NAMES ? ', …' : ''}`);
  if (!c.structure) text(t('compare.report.noStructure'));
  else {
    const { counts, more } = countKinds(c.structure.sections);
    const found = Object.values(counts).reduce((n, v) => n + v, more);
    text(`${t('compare.level.structure')}:`, found ? t('compare.structure.found', { count: found }) : t(c.structure.failed ? 'compare.structure.noneFound' : 'compare.structure.none'),
      more && t('compare.structure.more', { count: more }), c.structure.failed && t('compare.structure.failed', { failed: c.structure.failed }));
    table([t('compare.structure.kinds'), t('compare.report.count')], KINDS.filter((k) => counts[k]).map((k) => [t(`compare.structure.kind.${k}`), new Intl.NumberFormat(language).format(counts[k])]));
  }

  const { listed, total: reported } = describedPairs(c);
  if (reported) {
    heading(2, t('compare.report.pages'));
    if (c.images) text(t('compare.report.images', { count: listed.filter((i) => c.images.get(i)?.length).length, total: reported }), t('compare.report.marks'));
    for (const i of listed) {
      const r = c.results[i];
      heading(3, pairName(t, c.pairs[i]));
      text(t(`compare.verdict.${r.state}`), !r.words.length && r.reasons.includes('image') && t('compare.imageOnly'), r.words.length && !r.reasons.includes('image') && t('compare.wordsOnly'));
      if (r.reasons.includes('pageSize')) table([t('compare.pageSize'), ...sides], [['', sizeText(language, r.sizes.left), sizeText(language, r.sizes.right)]]);
      if (r.words.length) {
        text(t('compare.wordChanges', { count: r.words.length }));
        table(sides, r.words.slice(0, MAX_ENTRIES).map((w) => [w.removed, w.added].map((v) => (v ? { value: v } : ''))));
        if (r.words.length > MAX_ENTRIES) text(t('compare.moreChanges', { count: r.words.length - MAX_ENTRIES }));
      }
      if (r.substituted) text(t('compare.substituted'));
      const images = c.images?.get(i);
      if (images) out.push({ type: 'images', images });
    }
    if (reported > listed.length) text(t('compare.report.morePages', { count: reported - listed.length }));
  }

  if (c.structure?.sections.length) {
    heading(2, t('compare.level.structure'));
    if (c.areas.length) text(t('compare.structure.areasNote'));
    for (const section of c.structure.sections) {
      heading(3, placeName(t, section));
      table([t('compare.report.field'), t('compare.structure.part'), ...sides], section.differences.flatMap((d) => differenceRows(t, d)));
      if (section.more) text(t('compare.structure.more', { count: section.more }));
    }
  }
  return out;
}

/**
 * The table rows of a structure difference: one per differing part.
 * @param {import('./labels.js').Translator} t Translator.
 * @param {object} d Difference.
 * @returns {Cell[][]} Rows: field, part, left, right.
 */
function differenceRows(t, d) {
  const field = { value: [fieldName(d), d.label].filter(Boolean).join(' ') };
  if (!d.parts.length) {
    const there = t('compare.structure.present');
    const missing = t('compare.structure.missing');
    const what = [changeName(t, d), d.fields > 1 && t('compare.structure.objectFields', { count: d.fields })].filter(Boolean).join(' ');
    return [[field, what, d.change === 'added' ? missing : there, d.change === 'removed' ? missing : there]];
  }
  const cell = (p, v) => (typeof v === 'string' && p.key !== 'content' ? { value: v } : valueText(t, p, v));
  const rows = d.parts.map((p) => [field, { value: partName(t, p) }, cell(p, p.left), cell(p, p.right)]);
  if (d.kind === 'encoding') rows.unshift([field, changeName(t, d), '', '']);
  if (d.moreParts) rows.push([field, t('compare.moreChanges', { count: d.moreParts }), '', '']);
  return rows;
}

/**
 * Makes a text fit on one line: control characters become spaces.
 * @param {string} text Text.
 * @returns {string} Text.
 */
const oneLine = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');

/**
 * Escapes a text for HTML content and attributes.
 * @param {string} text Text.
 * @returns {string} HTML.
 */
const html = (text) => oneLine(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Style of the HTML report: readable in light and dark and on paper. */
const STYLE = `:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;max-width:1100px;margin:0 auto;padding:24px 16px}
h1{font-size:1.6em}h2{font-size:1.25em;margin-top:2em;border-bottom:1px solid #8886;padding-bottom:4px}h3{font-size:1.05em;margin-top:1.6em}
table{border-collapse:collapse;margin:8px 0 16px;max-width:100%}th,td{border:1px solid #8886;padding:4px 8px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
th{background:#8882}code{font-family:ui-monospace,monospace;white-space:pre-wrap}.warning{border-left:4px solid #d97706;padding:6px 12px;background:#d9770622;font-weight:600}
.images{display:flex;flex-wrap:wrap;gap:16px}figure{margin:0;flex:1 1 320px;min-width:0;max-width:50%}figcaption{font-weight:600}img{width:100%;border:1px solid #8886;background:#fff}
@media(max-width:700px){figure{max-width:100%}}@media print{figure,tr{break-inside:avoid}h2,h3{break-after:avoid}}`;

/**
 * Writes the report as one HTML file without scripts and without anything from outside.
 * @param {Block[]} blocks Report.
 * @param {string} language Language tag.
 * @returns {string[]} Parts of the file in order (pictures make it long).
 */
export function reportHtml(blocks, language) {
  const cell = (c) => (typeof c === 'string' ? html(c) : `<code>${html(c.value)}</code>`);
  const write = {
    heading: (b) => `<h${b.level}>${html(b.text)}</h${b.level}>\n`,
    text: (b) => `<p${b.warning ? ' class="warning"' : ''}>${[b.text].flat().map(cell).join('')}</p>\n`,
    table: (b) => `<table><thead><tr>${b.head.map((h) => `<th scope="col">${html(h)}</th>`).join('')}</tr></thead><tbody>\n${b.rows.map((r) => `<tr>${r.map((c) => `<td>${cell(c)}</td>`).join('')}</tr>\n`).join('')}</tbody></table>\n`,
    images: (b) => `<div class="images">${b.images.map((i) => `<figure><figcaption>${html(i.caption)}</figcaption><img src="${html(i.src)}" alt="${html(i.caption)}"></figure>`).join('')}</div>\n`,
  };
  const title = blocks.find((b) => b.type === 'heading')?.text ?? '';
  return [`<!DOCTYPE html>
<html lang="${html(language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${html(title)}</title><style>${STYLE}</style></head><body>
`, ...blocks.map((b) => write[b.type](b)), '</body></html>\n'];
}

/**
 * A text of a file as Markdown code: nothing in it is read as markup, link or mention.
 * @param {string} value Text.
 * @param {boolean} [inTable] Whether it stands in a table cell.
 * @returns {string} Markdown.
 */
function code(value, inTable = true) {
  const text = oneLine(value);
  if (!text.trim()) return text ? `"${text}"` : '';
  // Readers disagree on whether a bar after two backslashes ends the table cell. Such a text is
  // written with every punctuation mark as a character reference, which none of them reads as markup.
  if (inTable && text.includes('\\|')) return `<code>${text.replace(/[!-/:-@[-`{-~]/g, (c) => `&#${c.charCodeAt(0)};`)}</code>`;
  // The fence is longer than every run of backticks in the text (CommonMark, "Code spans").
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = /^[` ]|[` ]$/.test(text) ? ' ' : '';
  // In a table a bar ends the cell even inside code (GFM, "Tables").
  const out = `${fence}${pad}${text}${pad}${fence}`;
  return inTable ? out.replaceAll('|', '\\|') : out;
}

/**
 * Escapes a text of neoAFP for Markdown.
 * @param {string} text Text.
 * @returns {string} Markdown.
 */
const markdown = (text) => oneLine(text).replace(/[\\`*_[\]<>|~#]/g, '\\$&').replaceAll('&', '&amp;');

/**
 * Writes the report as Markdown with tables (GitHub Flavored Markdown), without pictures.
 * @param {Block[]} blocks Report.
 * @returns {string} Markdown.
 */
export function reportMarkdown(blocks) {
  const cell = (c) => (typeof c === 'string' ? markdown(c) : code(c.value));
  const row = (cells) => `| ${cells.join(' | ')} |\n`;
  const write = {
    heading: (b) => `${'#'.repeat(b.level)} ${markdown(b.text)}\n`,
    text: (b) => {
      const text = [b.text].flat().map((c) => (typeof c === 'string' ? markdown(c) : code(c.value, false))).join('');
      return b.warning ? `> **${text}**\n` : `${text}\n`;
    },
    table: (b) => row(b.head.map(markdown)) + row(b.head.map(() => '---')) + b.rows.map((r) => row(r.map(cell))).join(''),
    images: () => '',
  };
  return blocks.map((b) => write[b.type](b)).filter(Boolean).join('\n');
}
