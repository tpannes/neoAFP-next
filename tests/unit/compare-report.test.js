/** The report of a comparison as HTML and Markdown (specs/003-afp-compare, user story 5). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wordMarks } from '../../src/lib/compare/labels.js';
import { describedPairs, reportModel, reportHtml, reportMarkdown } from '../../src/lib/compare/report.js';

const en = JSON.parse(readFileSync(new URL('../../src/viewer/locales/en.json', import.meta.url), 'utf8'));
const texts = en.messages ?? en;
const used = new Set();
/** Translates with the English texts; plural forms take the second word. */
const t = (key, values = {}) => {
  used.add(key);
  return (texts[key] ?? `MISSING ${key}`).replace(/\{(\w+)\|([^|}]*)\|([^}]*)\}/g, (m, k, one, other) => (values[k] === 1 ? one : other)).replace(/\{(\w+)\}/g, (m, k) => String(values[k] ?? m));
};
const NASTY = '<img src=x onerror=alert(1)> | `a`` [x](http://e.org) @user & "q"\n# h';
const blank = { reasons: [], boxes: [], words: [], sizes: null, substituted: false };
const difference = (o) => ({ kind: 'content', change: 'changed', idHex: 'D3EE9B', shortName: 'PTX', label: '', fields: 1, parts: [], moreParts: 0, ...o });
const comparison = (o = {}) => ({
  files: { left: { name: 'a.afp', size: 100, pageCount: 3 }, right: { name: 'b.afp', size: 120, pageCount: 3 } },
  tolerance: 0.5, template: 'Dates', areas: [{ id: '1', x: 1440, y: 0, w: 720, h: 720, pages: 'first' }],
  pairs: [{ left: 1, right: 1 }, { left: 2, right: 3 }, { left: 3, right: 0 }],
  results: [{ ...blank, state: 'same' }, { ...blank, state: 'different', reasons: ['words', 'pageSize'], sizes: { left: [1440, 1440], right: [1440, 2880] }, words: [{ removed: '100.00', added: '180.00', left: [], right: [] }] }, { ...blank, state: 'onlyLeft' }],
  counts: { total: 3, done: 3, different: 2, failed: 0 },
  structure: { failed: 0, sections: [
    { place: 'page', pair: { left: 2, right: 3 }, more: 0, differences: [difference({ parts: [{ name: 'AMB – Absolute Move Baseline', left: '1400', right: '1420' }] })] },
    { place: 'after', pair: { left: 2, right: 3 }, more: 7, differences: [difference({ kind: 'page', change: 'removed', shortName: 'BPG', label: 'P3', fields: 12 })] },
  ] },
  ...o,
});
const write = (c) => {
  const blocks = reportModel(c, { t, language: 'en', version: '4.0.0', created: new Date(2026, 11, 25, 12, 0) });
  return { page: reportHtml(blocks, 'en').join(''), md: reportMarkdown(blocks) };
};

test('both forms hold files, time, settings, summary and every difference (FR-051)', () => {
  const { page, md } = write(comparison());
  for (const text of ['4.0.0', 'December 25, 2026', 'a.afp', 'b.afp', '100 bytes', '120 bytes', '±0.5 mm', 'Dates', '25.4', '12.7', '2 of 3', 'Page 2 ↔ 3', 'Page 3', '100.00', '180.00', '25.4 × 50.8 mm', 'AMB – Absolute Move Baseline', '1400', '1420', 'BPG P3', '12 fields', 'not present', '9 differences', 'one by one: 7']) {
    for (const [form, out] of [['HTML', page], ['Markdown', md]]) assert.ok(out.includes(text), `${form}: ${text}`);
  }
  assert.ok(!page.includes('MISSING') && !md.includes('MISSING'));
  assert.ok(!page.includes('incomplete'));
});

test('texts from files never act as markup (FR-054)', () => {
  const { page, md } = write(comparison({
    files: { left: { name: NASTY, size: 1, pageCount: 1 }, right: { name: 'b', size: 1, pageCount: 1 } }, template: NASTY,
    structure: { failed: 0, sections: [{ place: 'resources', pair: null, more: 0, differences: [difference({ label: NASTY, parts: [{ name: NASTY, left: NASTY, right: null }] })] }] },
  }));
  assert.ok(!/<img|<script/i.test(page));
  assert.ok(page.includes('&#60;img src=x onerror=alert(1)&#62; | `a`` [x](http://e.org) @user &#38; &#34;q&#34; # h'));
  const lines = md.split('\n').filter((l) => l.includes('onerror'));
  assert.equal(lines.length, 3);
  for (const line of lines) {
    // Outside of code spans nothing of the text is left, and the row keeps its cells.
    const rest = line.replace(/(?<!`)(`+)(?!`)(.*?)(?<!`)\1(?!`)/g, 'CODE');
    assert.ok(!/onerror|@user|http/.test(rest), rest);
  }
  assert.equal(lines[0].split(/(?<!\\)\|/).length, 5);
});

test('the HTML file needs nothing from outside and runs nothing (FR-052)', () => {
  const src = 'data:image/png;base64,AAAA';
  const { page, md } = write(comparison({ images: new Map([[1, [{ src, caption: 'Left: Page 2' }]]]) }));
  assert.match(page, /default-src 'none'/);
  assert.ok(!/<script|<link|@import|url\(|https?:/i.test(page));
  assert.deepEqual([...page.matchAll(/src="([^"]*)"/g)].map((m) => m[1]), [src]);
  assert.ok(page.includes('1 of 2') && !md.includes('base64'));
});

test('incomplete comparisons and shortened lists say so (FR-051, FR-053)', () => {
  const words = Array.from({ length: 1005 }, (_, i) => ({ removed: `w${i}`, added: '', left: [], right: [] }));
  const results = [{ ...blank, state: 'waiting' }, { ...blank, state: 'different', reasons: ['words'], words }, { ...blank, state: 'failed' }];
  const { page, md } = write(comparison({ results, counts: { total: 3, done: 2, different: 1, failed: 1 }, structure: null }));
  for (const out of [page, md]) {
    assert.match(out, /1 of 3/);
    assert.ok(out.includes('incomplete') && out.includes('w999') && !out.includes('w1000'));
    assert.match(out, /More changes: 5|: 5\b/);
    assert.ok(out.includes(t('compare.report.noStructure')));
  }
  assert.ok(!page.includes('MISSING'));
});

test('equal files give a short report', () => {
  const { md } = write(comparison({ results: [blank, blank, blank].map((r) => ({ ...r, state: 'same' })), counts: { total: 3, done: 3, different: 0, failed: 0 }, structure: { sections: [], failed: 0 } }));
  assert.ok(md.includes(t('compare.allSame', { count: 3 })) && md.includes(t('compare.structure.none')));
  assert.ok(!md.includes(t('compare.report.pages')));
});

test('a bar after a backslash does not end the table cell (test report on beta.5, F-10)', () => {
  const md = reportMarkdown([{ type: 'table', head: ['A', 'B'], rows: [[{ value: 'a\\|<b>@x.y' }, { value: 'c|d' }]] }]);
  const row = md.trim().split('\n').at(-1);
  assert.equal(row, '| <code>a&#92;&#124;&#60;b&#62;&#64;x&#46;y</code> | `c\\|d` |');
});

test('substitutes on equal pages and files that end early are named (GPT report on beta.5, 03 and 13)', () => {
  const results = [{ ...blank, state: 'same', substituted: true }, { ...blank, state: 'same' }, { ...blank, state: 'same', substituted: true }];
  const files = { left: { name: 'a.afp', size: 100, pageCount: 3, truncatedAt: null }, right: { name: 'b.afp', size: 1200, pageCount: 3, truncatedAt: 1183 } };
  const { page, md } = write(comparison({ files, results, counts: { total: 3, done: 3, different: 0, failed: 0 } }));
  for (const out of [page, md]) {
    assert.match(out, /hide differences: 2\\?\. Page 1, Page 3/);
    assert.match(out, /up to byte 1,183/);
    assert.ok(!/a\\?\.afp is cut off/.test(out));
  }
  assert.match(page, /class="warning"><code>b\.afp<\/code> is cut off/);
});

test('words are framed where no changed area of the image is (GPT report on beta.5, 12)', () => {
  const at = (x) => ({ x, y: 0.1, w: 0.1, h: 0.1 });
  const words = [{ left: [at(0.12)], right: [] }, { left: [at(0.8)], right: [at(0.7)] }];
  assert.deepEqual(wordMarks({ boxes: [at(0.1)], words }, ['left']), [[], [at(0.8)]]);
  assert.deepEqual(wordMarks({ boxes: [at(0.1)], words }, ['left', 'right']), [[], [at(0.8), at(0.7)]]);
});

test('names of cut-off files are code in the notes too (reports on beta.7, Gemini F-07)', () => {
  const name = 'https://example.org/a|b@user.afp';
  const file = { name, size: 100, pageCount: 1, truncatedAt: 50 };
  const { page, md } = write(comparison({ files: { left: file, right: { ...file, truncatedAt: null } }, unaligned: true }));
  assert.ok(md.includes(`> **\`${name}\` is cut off`), md);
  assert.ok(page.includes(`<code>${name}</code> is cut off`));
  for (const out of [page, md]) assert.match(out, /only paired in order/);
});

test('only pictures that are in the report are counted (reports on beta.7, GPT 07)', () => {
  const picture = [{ src: 'data:image/png;base64,AA==', caption: 'x' }];
  const results = Array.from({ length: 1001 }, (_, i) => ({ ...blank, state: i === 1000 ? 'different' : 'failed' }));
  const c = comparison({ results, pairs: results.map((_, i) => ({ left: i + 1, right: i + 1 })), counts: { total: 1001, done: 1001, different: 1, failed: 1000 }, images: new Map([[1000, picture]]) });
  assert.deepEqual([describedPairs(c).listed.length, describedPairs(c).total], [1000, 1001]);
  const { page } = write(c);
  assert.ok(!page.includes('<img '));
  assert.match(page, /0 of 1,?001/);
});

test('pages that could not be read for the pairing are named (second reports on beta.7, GPT 02)', () => {
  const { page, md } = write(comparison({ unread: 2 }));
  for (const out of [page, md]) assert.match(out, /could not be read for matching: 2/);
});

test('the report tells on how many compared pages a test print was found (GPT report on beta.8)', () => {
  const c = comparison();
  c.results[0].testPrint = { left: true, right: false };
  c.results[1].testPrint = { left: true, right: false };
  const { page, md } = write(c);
  assert.match(md, /Compared pages with a recognized test print *\| 2 *\| 0/);
  for (const out of [page, md]) assert.ok(out.includes('left out where recognized'));
});
