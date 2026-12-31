/**
 * The manual (specs/005-manual, constitution rule on the manual): German and English have the same
 * chapters, pictures and buttons; every text of the interface is quoted as the program shows it;
 * every button of the program is explained; no link, picture or icon is missing.
 *
 * When a test fails after a change of the program, correct manual/de.html and manual/en.html.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from '../conformance/fixtures.js';

const LANGUAGES = ['de', 'en'];
const pages = Object.fromEntries(await Promise.all(LANGUAGES.map(async (l) => [l, await readFile(join(ROOT, `manual/${l}.html`), 'utf8')])));
const messages = Object.fromEntries(await Promise.all(LANGUAGES.map(async (l) => [
  l, JSON.parse(await readFile(join(ROOT, `src/viewer/locales/${l}.json`), 'utf8')).messages,
])));
const iconsSource = await readFile(join(ROOT, 'src/viewer/icons.js'), 'utf8');

/**
 * Buttons the manual does not explain: they only close a window or show more of a list, or have the
 * name of a button that is explained.
 */
const PLAIN_BUTTONS = new Set([
  'about.close', 'editor.close', 'panel.close', 'fullscreen.close', 'fontGrid.closeEnlarged', 'about.showEmail',
  'contentEdit.delete', 'compare.structure.showMore',
]);

/**
 * Collects the first group of every match.
 * @param {string} text Text.
 * @param {RegExp} pattern Pattern with the flag g.
 * @returns {string[]} First groups.
 */
const all = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);

/**
 * Turns the text of the interface into the form the manual quotes: an ellipsis for a placeholder,
 * without a number in brackets, without the explanation after a colon, and without a colon or
 * ellipsis at the end ("Delete ({count})" → "Delete", "Show on page {page}" → "Show on page").
 * @param {string} text Text of the locale file.
 * @returns {string} Quoted form.
 */
const label = (text) => text.replace(/\{\w+\}/g, '…').split(': ')[0].replace(/ \([^)]*…[^)]*\)/, '').replace(/[\s:…]+$/, '');

/**
 * Decodes the character references used in the manual.
 * @param {string} text HTML text.
 * @returns {string} Plain text.
 */
const plain = (text) => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');

/**
 * Lists the JavaScript files of the viewer.
 * @param {string} dir Folder.
 * @returns {Promise<string[]>} Paths.
 */
async function sources(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((e) => e.isFile() && e.name.endsWith('.js')).map((e) => join(e.parentPath, e.name));
}

/** The ways the viewer creates a button; KEY stands for the locale key of its label. */
const BUTTON_FORMS = [
  "[bB]utton\\((?:'\\w+'|\\w+), KEY", //      iconButton('open', 'toolbar.open'), iconButton(name, `mode.${mode}`)
  '\\bbutton\\(KEY', //                       button('nav.first', 'first', …)
  "\\bsetup\\('\\w+', KEY", //                menu-button: setup('download', 'export.label', …)
  'labelKey: KEY', //                         … and its entries
  "\\badd\\('\\w+', KEY", //                  structure view: add('trash', 'structure.action.delete', …)
  "\\['\\w+', '\\w+', KEY\\]", //             ['simplex', 'page', 'view.simplex']
  "\\['\\w+', KEY, this\\.", //               ['info', 'about.open', this.app.about]
  "\\b(?:el|make)\\('button',.*?\\bt\\(KEY", // make('button', '', t('pagesEditor.tick'))
  "\\bel\\('button', \\{ i18n: KEY", //       el('button', { i18n: 'compare.retry' })
  '#label\\([\\w.]+, KEY', //                 this.#label(this.docRemove, 'pagesEditor.removeDocuments', …)
  "#rail\\('\\w+', KEY", //                   this.#rail('left', 'panel.showThumbnails', …)
].map((form) => new RegExp(form.replace('KEY', "(?:'([a-z]\\w*(?:\\.\\w+)+)'|`([a-z][\\w.]*\\.)\\$\\{\\w+\\}`)"), 'g'));

/**
 * Finds the labels of the buttons in a source. A key put together at run time (`severity.${severity}`)
 * and the name of a group (`'thumbs.mode'`) stand for all keys that begin with it.
 * @param {string} source JavaScript source.
 * @returns {string[]} Locale keys.
 */
function buttonLabels(source) {
  const known = Object.keys(messages.en);
  const below = (start) => known.filter((k) => k.startsWith(start) && !k.slice(start.length).includes('.'));
  return [
    ...BUTTON_FORMS.flatMap((form) => [...source.matchAll(form)]).flatMap(([, key, prefix]) => (prefix ? below(prefix) : [key])),
    ...all(source, /#group\(.*, '([\w.]+)'/g).flatMap((group) => below(`${group}.`)),
  ];
}

test('manual: both languages have the same sections, pictures, icons and quoted texts in the same order', () => {
  const order = (html) => ({
    sections: all(html, /<section id="([^"]+)"/g),
    pictures: all(html, /<img src="\.\.\/assets\/screenshots\/(?:de\/)?([^"]+)"/g),
    icons: all(html, /data-icon="([^"]+)"/g),
    texts: all(html, /data-ui="([^"]+)"/g).sort(),
  });
  assert.deepEqual(order(pages.de), order(pages.en));
});

for (const language of LANGUAGES) {
  const html = pages[language];

  test(`manual (${language}): quotes the texts of the interface as the program shows them`, () => {
    const wrong = [];
    for (const [, key, text] of html.matchAll(/data-ui="([^"]+)">([^<]*)</g)) {
      const expected = messages[language][key];
      if (expected === undefined) wrong.push(`${key}: no such text`);
      // An icon without text only names the button it belongs to.
      else if (text && plain(text) !== label(expected)) wrong.push(`${key}: "${plain(text)}" instead of "${label(expected)}"`);
    }
    assert.deepEqual(wrong, []);
  });

  test(`manual (${language}): the table of contents lists every section with its heading`, () => {
    const contents = html.slice(html.indexOf('<nav class="contents"'), html.indexOf('<main>'));
    const listed = [...contents.matchAll(/<a href="#([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);
    const headings = [...html.matchAll(/<section id="([^"]+)">\s*<h[23]>([^<]+)<\/h[23]>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(listed, headings);
  });

  test(`manual (${language}): links, pictures and icons exist, pictures have a description`, async () => {
    const ids = all(html, /\sid="([^"]+)"/g);
    assert.equal(new Set(ids).size, ids.length, 'every id once');
    const icons = new Set(all(iconsSource, /^ {2}(\w+): '</gm));
    assert.deepEqual(all(html, /data-icon="([^"]+)"/g).filter((name) => !icons.has(name)), [], 'icons');
    for (const target of all(html, /(?:href|src|srcset)="([^"]+)"/g)) {
      if (target.startsWith('https://')) continue;
      if (target.startsWith('#')) assert.ok(ids.includes(target.slice(1)), `no section ${target}`);
      else await access(join(ROOT, 'manual', target));
    }
    for (const [picture] of html.matchAll(/<img [^>]*>/g)) assert.match(picture, / alt="[^"]+"/);
  });

  test(`manual (${language}): no scripts or styles in the page (content security policy)`, () => {
    assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)/);
  });
}

test('manual: explains every button of the program', async () => {
  const buttons = new Set();
  for (const file of await sources(join(ROOT, 'src/viewer'))) for (const key of buttonLabels(await readFile(file, 'utf8'))) buttons.add(key);
  assert.ok(buttons.size > 90, `only ${buttons.size} buttons found; does the search still fit the source?`);
  const explained = new Set(all(pages.en, /data-ui="([^"]+)"/g));
  assert.deepEqual([...buttons].filter((key) => !explained.has(key) && !PLAIN_BUTTONS.has(key)).sort(), []);
});
