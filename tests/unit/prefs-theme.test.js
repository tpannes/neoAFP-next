/**
 * Theme preference (FR-095): "light" or "dark" chosen with the theme button is kept across
 * sessions; without a stored value (or with an invalid one) neoAFP follows the system setting.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
};
const { loadPrefs, savePrefs } = await import('../../src/viewer/prefs.js');

test('theme: null by default, light or dark when stored, anything else ignored', () => {
  store.clear();
  assert.equal(loadPrefs().theme, null);
  savePrefs({ theme: 'dark' });
  assert.equal(loadPrefs().theme, 'dark');
  assert.equal(JSON.parse(store.get('neoafp.prefs')).theme, 'dark');
  savePrefs({ theme: 'light' });
  assert.equal(loadPrefs().theme, 'light');
  store.set('neoafp.prefs', JSON.stringify({ theme: 'blue' }));
  assert.equal(loadPrefs().theme, null);
  savePrefs({ theme: null });
  assert.equal(loadPrefs().theme, null);
});

test('thumbnail width: any width from 64 to 320 px (stepless zoom), older forms taken over', () => {
  store.clear();
  assert.equal(loadPrefs().thumbWidth, 120);
  savePrefs({ thumbWidth: 133 });
  assert.equal(loadPrefs().thumbWidth, 133);
  savePrefs({ thumbWidth: 251.6 });
  assert.equal(loadPrefs().thumbWidth, 252);
  for (const bad of [10, 900, 'big', null]) {
    store.set('neoafp.prefs', JSON.stringify({ thumbWidth: bad }));
    assert.equal(loadPrefs().thumbWidth, 120, String(bad));
  }
  store.set('neoafp.prefs', JSON.stringify({ thumbSize: 'large' }));
  assert.equal(loadPrefs().thumbWidth, 170);
});

test('millimetre grid: off by default, remembered when switched on', () => {
  store.clear();
  assert.equal(loadPrefs().showGrid, false);
  savePrefs({ showGrid: true });
  assert.equal(loadPrefs().showGrid, true);
  store.set('neoafp.prefs', JSON.stringify({ showGrid: 'yes' }));
  assert.equal(loadPrefs().showGrid, false);
});

test('TLE column widths: kept per column key, invalid entries dropped', () => {
  store.clear();
  assert.deepEqual(loadPrefs().tleColumnWidths, {});
  savePrefs({ tleColumnWidths: { 'tle:NAME': 240, owner: 180 } });
  assert.deepEqual(loadPrefs().tleColumnWidths, { 'tle:NAME': 240, owner: 180 });
  store.set('neoafp.prefs', JSON.stringify({ tleColumnWidths: { 'tle:A': 'wide', 'tle:B': 5, 'tle:C': 300 } }));
  assert.deepEqual(loadPrefs().tleColumnWidths, { 'tle:C': 300 });
  store.set('neoafp.prefs', JSON.stringify({ tleColumnWidths: [1, 2] }));
  assert.deepEqual(loadPrefs().tleColumnWidths, {});
});
