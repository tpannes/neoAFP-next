/**
 * Compare worker: compares drawn pages pixel by pixel (specs/003-afp-compare, research R3), so
 * that neither the page nor the parser worker waits for it. Same messages as the parser worker:
 * { id, method: 'compareImages', args } → { id, ok, result | error }.
 */

import { compareImages } from '../../lib/compare/image-compare.js';

self.addEventListener('message', ({ data: { id, args } }) => {
  try {
    const result = compareImages(...args);
    self.postMessage({ id, ok: true, result }, result.overlay ? [result.overlay.buffer] : []);
  } catch (error) {
    self.postMessage({ id, ok: false, error: { name: error?.name ?? 'Error', message: String(error?.message ?? error) } });
  }
});
