/**
 * Locale file tests (task T018, SC-010): every listed language has a complete file with the
 * same placeholders as English.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from '../conformance/fixtures.js';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { OBJECT_NODE_KINDS } from '../../src/lib/modca/document-model.js';
import { bytes, documentOf, ebcdic, field, group, page, uint } from '../helpers/afp-builder.js';

const DIR = join(ROOT, 'src/viewer/locales');

/**
 * Reads a JSON file.
 * @param {string} name File name in the locales folder.
 * @returns {Promise<object>} Parsed content.
 */
async function json(name) {
  return JSON.parse(await readFile(join(DIR, name), 'utf8'));
}

/**
 * Lists the {placeholders} of a message.
 * @param {string} text Message.
 * @returns {string[]} Sorted placeholder names.
 */
function placeholders(text) {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

const index = await json('index.json');
const en = await json('en.json');

test('English is complete', () => {
  assert.ok(index.languages.includes('en'));
  assert.equal(index.fallback, 'en');
  for (const [key, value] of Object.entries(en.messages)) {
    assert.ok(typeof value === 'string' && value.trim() !== '', `en.json: empty value for ${key}`);
  }
});

for (const tag of index.languages) {
  test(`${tag}.json has every key with the same placeholders`, async () => {
    const locale = await json(`${tag}.json`);
    assert.equal(locale.meta.tag, tag);
    assert.ok(locale.meta.name);
    for (const [key, value] of Object.entries(en.messages)) {
      assert.ok(key in locale.messages, `${tag}: missing ${key}`);
      assert.deepEqual(placeholders(locale.messages[key]), placeholders(value), `${tag}: placeholders of ${key}`);
    }
  });
}

test('German and Dutch address the reader in one form each: "du" and "u"', async () => {
  // In German a capital "Sie" or "Ihr" within a sentence is always the formal address; at the start
  // of a sentence or after a colon it can be the pronoun of a thing ("die Kopie … Sie würde").
  const formal = /(?<![.:!?] |^)\b(Sie|Ihr(e[nmrs]?)?|Ihnen)\b|(?<=^|[.:!?] )Sie (dürfen|können|müssen|sollten)\b/;
  const informal = /\b(je|jij|jou|jouw)\b/;
  const found = async (name, pattern) => Object.entries((await json(name)).messages).filter(([, text]) => pattern.test(text)).map(([key]) => key);
  assert.deepEqual(await found('de.json', formal), []);
  assert.deepEqual(await found('nl.json', informal), []);
});

test('every kind of object on a page has a name (Details panel, tab "Page")', async () => {
  const include = (type) => field('D3AFC3', bytes(ebcdic('OBJ00001', 8), 0, type, uint(0, 3), uint(0, 3), uint(0, 2), uint(0x2d00, 2), uint(0, 3), uint(0, 3), 1));
  const objects = ['D3A89B', 'D3A8FB', 'D3A87B', 'D3A8BB', 'D3A8EB', 'D3A892'].map((id, i) => group(id, `OBJ${i}`));
  const ws = createWorkspace();
  const [file] = await ws.addFiles([createBufferSource(documentOf('DOC', page('PAGE0001', ...objects, include(0x5f), include(0x92))), 'a.afp')], 'file');
  const kinds = (await ws.getPageInfo(file.id, 1)).objects.map((o) => o.kind);
  assert.deepEqual([...new Set(kinds)].sort(), Object.keys(OBJECT_NODE_KINDS).sort());
  for (const kind of kinds) assert.ok(en.messages[`node.${OBJECT_NODE_KINDS[kind]}`], `no name for ${kind}`);
});
