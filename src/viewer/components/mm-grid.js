/**
 * Millimetre grid over a page (taken over from neoPCL): graph paper with lines every 1, 5 and
 * 10 mm and the centimetres written along the top and left edges, measured from the upper left
 * corner of the sheet. It is drawn as SVG at the size the page has on screen, so it stays sharp
 * at every zoom; lines that would be too close together at the current zoom are left out.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Unique pattern ids (every page has its own SVG). */
let nextId = 0;

/**
 * Creates an SVG element with attributes.
 * @param {string} name Element name.
 * @param {Record<string, string|number>} attrs Attributes.
 * @returns {SVGElement} Element.
 */
function svg(name, attrs) {
  const e = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/**
 * A pattern of one line every `step` CSS pixels along both axes.
 * @param {string} id Pattern id.
 * @param {number} step Spacing in CSS pixels.
 * @param {number} width Line width in CSS pixels.
 * @param {string} cls Class of the lines (their color).
 * @returns {SVGPatternElement} Pattern.
 */
function linePattern(id, step, width, cls) {
  // The lines lie inside the tile at its left and top edge; the tile is shifted by half a line
  // so that each line is centred on its millimetre.
  const p = svg('pattern', { id, patternUnits: 'userSpaceOnUse', width: step, height: step, x: -width / 2, y: -width / 2 });
  p.append(
    svg('rect', { class: cls, x: 0, y: 0, width: step, height: width }),
    svg('rect', { class: cls, x: 0, y: 0, width, height: step }),
  );
  return p;
}

/**
 * Builds the grid for a page or sheet side.
 * @param {number} w Width on screen in CSS pixels.
 * @param {number} h Height on screen in CSS pixels.
 * @param {number} mm CSS pixels per millimetre at the current zoom.
 * @returns {SVGSVGElement} Grid (decorative, does not take clicks).
 */
export function mmGrid(w, h, mm) {
  const root = svg('svg', { class: 'mm-grid', width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' });
  const defs = svg('defs', {});
  root.append(defs);
  const id = `mm-grid-${nextId++}`;
  // Finer lines only when they are far enough apart to be told apart.
  const levels = [
    { step: 1, min: 3.5, width: 0.5, cls: 'mm1' },
    { step: 5, min: 6, width: 0.75, cls: 'mm5' },
    { step: 10, min: 4, width: 1, cls: 'mm10' },
  ];
  for (const level of levels) {
    if (level.step * mm < level.min) continue;
    const pid = `${id}-${level.step}`;
    defs.append(linePattern(pid, level.step * mm, level.width, level.cls));
    root.append(svg('rect', { x: 0, y: 0, width: w, height: h, fill: `url(#${pid})` }));
  }
  // Centimetre numbers along the top and left edges, thinned out when they would overlap.
  let every = 1;
  for (const n of [1, 2, 5, 10]) {
    every = n;
    if (n * 10 * mm >= 22) break;
  }
  const labels = svg('g', { class: 'mm-labels' });
  for (let cm = every; cm * 10 * mm < w - 8; cm += every) {
    const t = svg('text', { x: cm * 10 * mm, y: 2, 'text-anchor': 'middle', 'dominant-baseline': 'hanging' });
    t.textContent = String(cm);
    labels.append(t);
  }
  for (let cm = every; cm * 10 * mm < h - 8; cm += every) {
    const t = svg('text', { x: 3, y: cm * 10 * mm, 'dominant-baseline': 'central' });
    t.textContent = String(cm);
    labels.append(t);
  }
  root.append(labels);
  return root;
}
