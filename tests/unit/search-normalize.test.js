/**
 * Search normalization and tokenization (T143, FR-061, research R10): Unicode NFKD, diacritics
 * removed, lowercase (ß as "ss"), words of letters and digits with their position in the original
 * text; text without blanks between words (Chinese, Japanese) is one word per run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWord, tokenize } from '../../src/lib/search/normalize.js';
import { SearchIndex, describeHit } from '../../src/lib/search/search-index.js';
import { wordFilter } from '../../src/lib/search/text-filter.js';

const words = (text) => tokenize(text).map((t) => t.word);

test('NFKD, diacritics, case, ß, compatibility characters', () => {
  assert.equal(normalizeWord('Müller'), 'muller');
  assert.equal(normalizeWord('ÉCOLE'), 'ecole');
  assert.equal(normalizeWord('Straße'), 'strasse');
  assert.equal(normalizeWord('ﬁle'), 'file');
  assert.equal(normalizeWord('ＡＢＣ１２'), 'abc12');
});

test('words with positions in the original text', () => {
  assert.deepEqual(tokenize('Müller-Straße 12, ÉCOLE'), [
    { word: 'muller', start: 0, end: 6 }, { word: 'strasse', start: 7, end: 13 },
    { word: '12', start: 14, end: 16 }, { word: 'ecole', start: 18, end: 23 },
  ]);
  assert.deepEqual(words('  ·· --- '), []);
});

test('CJK text is one word per run; kana keep their voicing marks', () => {
  assert.deepEqual(tokenize('東京都に住む。札'), [{ word: '東京都に住む', start: 0, end: 6 }, { word: '札', start: 7, end: 8 }]);
  assert.deepEqual(words('Tokyo東京 カード'), ['tokyo東京', 'カード']);
  assert.notEqual(normalizeWord('が'), normalizeWord('か'));
  assert.equal(normalizeWord('か\u3099'), 'が');
  assert.equal(normalizeWord('ｶﾞｽ'), 'ガス', 'halfwidth kana');
  assert.equal(normalizeWord('\u1112\u1161\u11ab'), '한', 'a Hangul syllable written as single letters');
});

test('the same letter in different Unicode forms is the same word (test report, finding 04)', () => {
  const forms = ['Müller', 'Mu\u0308ller'];
  const rows = [...forms, 'Mu foo ller', 'Muster toller'].map((v) => words(v));
  for (const query of forms) assert.deepEqual(rows.map(wordFilter(query)), [true, true, false, false], query);
  assert.deepEqual(tokenize(forms[1]), [{ word: 'muller', start: 0, end: 7 }]);
  assert.equal(normalizeWord('ΟΣ'), normalizeWord('ος'), 'final sigma');
});

test('occurrences: contiguous, each place once and in text order, counted as marked (test report, finding 13)', () => {
  const cases = [
    ['東京都', '京', [[1, 2]]], ['東京 ABC 京都', '東京都', null], ['あがる', 'が', [[1, 2]]], ['ΟΣ', 'ος', [[0, 2]]],
    ['121A', 'A 12', [[0, 2], [3, 4]]], ['ß', 's', [[0, 1]]], ['Straße', 's ss', [[0, 1], [4, 5]]], ['ﬃ', 'f', [[0, 1]]],
    ['Masse', 's', [[2, 3], [3, 4]]], ['ßaßaß', 'sas', [[0, 3]]], ['Mu\u0308ller', 'Müller', [[0, 7]]], ['한국어', '국', [[1, 2]]],
  ];
  for (const [text, query, expected] of cases) {
    const index = new SearchIndex();
    index.putPage('f', 1, text);
    const [hit] = index.search({ text: query });
    assert.equal(Boolean(hit), Boolean(expected), `${text} / ${query}`);
    if (!hit) continue;
    const { marks } = describeHit(text, [{ start: 0, end: text.length, itemIndex: 0, sourceField: 0 }], hit.word, hit.term, hit.terms);
    assert.deepEqual(marks.map((m) => [m.charStart, m.charEnd]), expected, `${text} / ${query}`);
    assert.equal(hit.occurrences, expected.length, `${text} / ${query}: count`);
  }
});

test('only the matched part of a word is located, also across ß, umlauts and combining marks', async () => {
  const { locatePart } = await import('../../src/lib/search/normalize.js');
  assert.deepEqual(locatePart('Künstlersozialkasse', 'kunstlersozial'), { start: 0, end: 14 });
  assert.deepEqual(locatePart('Straße', 'strasse'), { start: 0, end: 6 });
  assert.deepEqual(locatePart('Straße', 'sse'), { start: 4, end: 6 }, 'part of ß: the whole ß');
  assert.deepEqual(locatePart('Mu\u0308ller', 'ller'), { start: 3, end: 7 });
  assert.equal(locatePart('Rechnung', 'xyz'), null);
});

test('a hit marks only the part of the page word that matches the search term', () => {
  const text = 'Rechnung für Künstlersozialkasse';
  const runs = [{ start: 0, end: text.length, itemIndex: 3, sourceField: 7 }];
  const hit = describeHit(text, runs, 'kunstlersozialkasse', 'sozial');
  assert.equal(hit.match, 'sozial');
  assert.deepEqual(hit.run, { itemIndex: 3, sourceField: 7, charStart: 21, charEnd: 27 });
  assert.equal(hit.excerpt.slice(hit.highlight.start, hit.highlight.end), 'sozial');
  assert.equal(describeHit(text, runs, 'rechnung').match, 'Rechnung', 'without a term: the whole word');
});

test('every occurrence of the query words on the page is listed for marking', async () => {
  const { locateParts } = await import('../../src/lib/search/normalize.js');
  assert.deepEqual(locateParts('Kundekunde', ['kunde']), [{ start: 0, end: 5 }, { start: 5, end: 10 }]);
  const first = 'Kundennummer KD-1';
  const second = 'Rechnungen oder Kundenbriefe für Kunden';
  const text = `${first} ${second}`;
  const runs = [{ start: 0, end: first.length, itemIndex: 2, sourceField: 1 }, { start: first.length + 1, end: text.length, itemIndex: 5, sourceField: 1 }];
  const hit = describeHit(text, runs, 'kundennummer', 'kunde');
  assert.deepEqual(hit.run, { itemIndex: 2, sourceField: 1, charStart: 0, charEnd: 5 });
  assert.deepEqual(hit.marks, [
    { itemIndex: 2, charStart: 0, charEnd: 5 }, { itemIndex: 5, charStart: 16, charEnd: 21 }, { itemIndex: 5, charStart: 33, charEnd: 38 },
  ]);
  // Several query words: each one's occurrences.
  assert.equal(describeHit(text, runs, 'kundennummer', 'kunde', ['kunde', 'rechnung']).marks.length, 4);
});

test('the index counts the occurrences of the query words per page as the hit marks them', async () => {
  const { SearchIndex } = await import('../../src/lib/search/search-index.js');
  const index = new SearchIndex();
  const pages = ['Kunde Kundennummer Kunde', 'Rechnung', 'Kundekunde und Rechnung für Kunden'];
  pages.forEach((text, i) => index.putPage('f', i + 1, text));
  for (const query of ['kunde', 'Kunde Rechnung', 'nummer']) {
    for (const r of index.search({ text: query, fileId: 'f' })) {
      const text = pages[r.pageNumber - 1];
      const hit = describeHit(text, [{ start: 0, end: text.length, itemIndex: 0, sourceField: 0 }], r.word, r.term, r.terms);
      assert.equal(r.occurrences, hit.marks.length, `${query} on page ${r.pageNumber}`);
    }
  }
  assert.deepEqual(index.search({ text: 'kunde', fileId: 'f' }).map((r) => r.occurrences), [3, 3]);
});
