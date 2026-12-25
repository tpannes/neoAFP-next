/**
 * Cache of drawn images: made once, limited by pixels, the longest unused ones go first.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DrawableCache } from '../../src/viewer/render/drawable-cache.js';

test('an image is made once and the oldest ones go when there are too many pixels', async () => {
  const cache = new DrawableCache(250);
  const made = [];
  const get = (key, side = 10) => cache.get(key, async () => {
    made.push(key);
    return { width: side, height: side };
  });
  await Promise.all([get('a'), get('a')]);
  assert.deepEqual(made, ['a'], 'also when asked for twice at once');
  await get('b');
  await get('a'); // used again: b is now the oldest
  await get('c');
  assert.deepEqual([...cache.entries.keys()], ['a', 'c']);
  assert.equal(cache.pixels, 200);
  await get('large', 20);
  assert.deepEqual([...cache.entries.keys()], ['large'], 'one too large image is kept until the next one');
  await get('b');
  assert.deepEqual([...cache.entries.keys()], ['b']);
});

test('images that fail or come after clearing are not counted', async () => {
  const cache = new DrawableCache(250);
  await assert.rejects(cache.get('x', () => Promise.reject(new Error('broken'))));
  assert.equal(await cache.get('none', async () => null), null);
  const late = cache.get('late', async () => ({ width: 10, height: 10 }));
  cache.clear();
  await late;
  assert.equal(cache.pixels, 0);
  assert.equal(cache.entries.size, 0);
});

test('a failed image is made again at the next use (test report on 4.0.0-beta.5, F-08)', async () => {
  const cache = new DrawableCache(250);
  await assert.rejects(cache.get('x', () => Promise.reject(new Error('broken'))));
  assert.deepEqual(await cache.get('x', async () => ({ width: 1, height: 1 })), { width: 1, height: 1 });
});
