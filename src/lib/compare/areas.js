/**
 * Areas left out of the comparison (AFP compare, FR-030–FR-034): rectangles on the page, in named
 * templates. Positions in 1/1440 inch from the top left corner of the page, so that an area means
 * the same place on pages of other sizes. What is read from storage is checked here.
 */

/** Pages an area applies to: all, the first page of each document, or only the others. */
export const PAGE_RULES = ['all', 'first', 'following'];
/** Smallest width and height of an area. */
export const MIN_AREA = 20;
/** Largest position or size: 22.75 inches, the largest page of AFP presentation spaces (32,767 units). */
export const MAX_POSITION = 32767;
/** Areas per template, templates, and characters of a name at most. */
export const MAX_AREAS = 100;
export const MAX_TEMPLATES = 50;
export const MAX_NAME = 60;

/** @typedef {{id: string, x: number, y: number, w: number, h: number, pages: 'all'|'first'|'following'}} Area */
/** @typedef {{id: string, name: string, areas: Area[]}} Template */

/**
 * Brings an area to whole units and into the limits.
 * @param {Area} area Area.
 * @returns {Area} A new area.
 */
export function fitArea({ id, x, y, w, h, pages }) {
  const clamp = (v, low, high) => Math.min(high, Math.max(low, Math.round(v)));
  const left = clamp(x, 0, MAX_POSITION - MIN_AREA);
  const top = clamp(y, 0, MAX_POSITION - MIN_AREA);
  return { id, x: left, y: top, w: clamp(w, MIN_AREA, MAX_POSITION - left), h: clamp(h, MIN_AREA, MAX_POSITION - top), pages };
}

/**
 * Checks a stored area.
 * @param {any} a Stored value.
 * @returns {boolean} Whether it is a valid area.
 */
function isArea(a) {
  return Boolean(a) && typeof a.id === 'string' && a.id !== '' && PAGE_RULES.includes(a.pages)
    && [a.x, a.y, a.w, a.h].every(Number.isFinite) && a.x >= 0 && a.y >= 0 && a.w >= MIN_AREA && a.h >= MIN_AREA
    && a.x + a.w <= MAX_POSITION && a.y + a.h <= MAX_POSITION;
}

/**
 * Tells why a template name cannot be used.
 * @param {string} name Name, without spaces at the ends.
 * @param {Template[]} others The other templates.
 * @returns {'empty'|'long'|'taken'|null} Reason, or null if the name is fine.
 */
export function nameProblem(name, others) {
  if (!name) return 'empty';
  if ([...name].length > MAX_NAME) return 'long';
  return others.some((o) => o.name === name) ? 'taken' : null;
}

/**
 * Reads stored templates. What breaks a rule is left out, the rest stays.
 * @param {any} stored Stored value.
 * @returns {{templates: Template[], active: string|null}} Templates and the id of the active one.
 */
export function readTemplates(stored) {
  const templates = [];
  for (const v of Array.isArray(stored?.templates) ? stored.templates : []) {
    if (templates.length === MAX_TEMPLATES) break;
    if (!v || typeof v.id !== 'string' || !v.id || typeof v.name !== 'string') continue;
    const name = v.name.trim();
    if (templates.some((o) => o.id === v.id) || nameProblem(name, templates)) continue;
    const areas = [];
    for (const a of Array.isArray(v.areas) ? v.areas : []) {
      if (areas.length < MAX_AREAS && isArea(a) && !areas.some((o) => o.id === a.id)) areas.push(fitArea(a));
    }
    templates.push({ id: v.id, name, areas });
  }
  return { templates, active: templates.some((o) => o.id === stored?.active) ? stored.active : null };
}

/**
 * The areas that apply to a page.
 * @param {Area[]} areas Areas of the template.
 * @param {boolean} isFirst Whether the page is the first one of its document.
 * @returns {Area[]} Areas.
 */
export function areasOfPage(areas, isFirst) {
  return areas.filter((a) => a.pages === 'all' || (a.pages === 'first') === isFirst);
}

/**
 * The first page of every document of a file. Pages outside documents count as one document.
 * @param {{documents: {firstPage: number|null, pageCount: number}[], pageCount: number}} outline
 *   Documents of the file (workspace getDocumentOutline).
 * @returns {Set<number>} Page numbers.
 */
export function firstPages({ documents, pageCount }) {
  const first = new Set();
  const inside = new Uint8Array(pageCount + 2);
  for (const d of documents) {
    if (!d.firstPage) continue;
    first.add(d.firstPage);
    inside.fill(1, d.firstPage, d.firstPage + d.pageCount);
  }
  const loose = inside.indexOf(0, 1);
  if (loose <= pageCount) first.add(loose);
  return first;
}

/**
 * Leaves out the words in areas. A word belongs to the area its center lies in.
 * @param {import('./text-compare.js').Word[]} words Words of a page.
 * @param {Area[]} areas Areas of this page.
 * @returns {import('./text-compare.js').Word[]} The words that count.
 */
export function wordsOutside(words, areas) {
  if (!areas.length) return words;
  return words.filter(({ box: [x0, y0, x1, y1] }) => {
    const x = (x0 + x1) / 2;
    const y = (y0 + y1) / 2;
    return !areas.some((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
  });
}

/**
 * Areas in pixels of a drawn page; pixels an area touches belong to it.
 * @param {Area[]} areas Areas of this page.
 * @param {number} dpi Resolution of the drawn page.
 * @returns {{x0: number, y0: number, x1: number, y1: number}[]} Pixel rectangles (x1 and y1 excluded).
 */
export function areaPixels(areas, dpi) {
  const k = dpi / 1440;
  return areas.map((a) => ({ x0: Math.floor(a.x * k), y0: Math.floor(a.y * k), x1: Math.ceil((a.x + a.w) * k), y1: Math.ceil((a.y + a.h) * k) }));
}

/**
 * Paints areas of a drawn page white.
 * @param {{width: number, height: number, pixels: Uint8ClampedArray}} image Page (RGBA); changed.
 * @param {{x0: number, y0: number, x1: number, y1: number}[]} rects Pixel rectangles.
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray}} The same page.
 */
export function whiten(image, rects) {
  for (const r of rects) {
    const x0 = Math.min(r.x0, image.width);
    const x1 = Math.min(r.x1, image.width);
    for (let y = r.y0; y < Math.min(r.y1, image.height); y++) image.pixels.fill(255, (y * image.width + x0) * 4, (y * image.width + x1) * 4);
  }
  return image;
}
