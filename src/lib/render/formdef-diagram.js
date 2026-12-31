/**
 * Form definition diagrams for the resource viewer: one medium map drawn as a sheet of paper
 * (front, and back next to it for duplex), with
 * - the page areas of the map, numbered in the order pages fill the sheet (as in the sheet model,
 *   formdef/sheets.js): for N-up the equal partitions of the sheet (page positions are offsets
 *   inside a partition), otherwise the area from the page position to the sheet edge; each number
 *   is turned like its page;
 * - the medium overlays of the map, drawn in place on every side.
 * The back of a tumble duplex sheet is upside down, as in the sheet view.
 * Words are left to the viewer (translated captions and settings table); the drawing has only
 * numbers. Without a medium size, the sheet is A4 portrait.
 */

import { readFormDefinition } from '../formdef/formdef.js';
import { mediumFrame, partitionPlacement } from '../formdef/sheets.js';
import { readEnvironment, renderContent } from './page-renderer.js';
import { placeItem } from './transform.js';

const A4 = { width: 11906, height: 16838 };
const ACCENT = '#2563eb';

/**
 * Lists the medium maps of a form definition with their settings.
 * @param {object} file File record.
 * @param {number} row Row of Begin Form Map.
 * @returns {Promise<{name: string, mediumMaps: object[]}>} Form definition (medium sizes and
 *   page positions in page units, 1/1440 inch).
 */
export async function formDefinitionSummary(file, row) {
  const fd = await readFormDefinition(file, row);
  return { name: fd.name, mediumMaps: [...fd.mediumMaps.values()].map((m) => ({ ...m, pagePositions: m.pagePositions.map((p) => ({ ...p })) })) };
}

/**
 * Page areas on one side of a sheet.
 * @param {{nUp: number, pagePositions: object[], mediumSize: {width: number, height: number},
 *   mediumOrientation?: number}} map Medium map with a sheet size.
 * @param {boolean} [back] The back side.
 * @returns {{number: number, x: number, y: number, width: number, height: number, rotation: number}[]}
 *   One area per page of the side, with the page's number on the sheet and its turn.
 */
export function pageAreas(map, back = false) {
  const { width, height } = map.mediumSize;
  const n = Math.max(1, map.nUp);
  const onSide = map.pagePositions.map((group, i) => ({ group, number: i + 1 })).filter(({ group }) => (group.side === 'back') === back);
  const group = onSide[0]?.group ?? map.pagePositions[0] ?? { x: 0, y: 0, rotation: 0 };
  if (n === 1) {
    const x = Math.min(Math.max(0, group.x), width - 1);
    const y = Math.min(Math.max(0, group.y), height - 1);
    return [{ number: back ? 2 : 1, x, y, width: width - x, height: height - y, rotation: group.rotation }];
  }
  // Explicit placement: every repeating group names its partition; default: the partitions in order.
  const pages = map.pagePositions.some((g) => g.partition > 0)
    ? onSide.map((p) => ({ number: p.number, partition: Math.min(n, Math.max(1, p.group.partition)), turn: p.group.rotation }))
    : Array.from({ length: n }, (_, i) => ({ number: (back ? n : 0) + i + 1, partition: i + 1, turn: group.rotation }));
  // Partitions divide the longer side of the sheet, or both sides with 4-up.
  const across = n === 4 ? 2 : width > height ? n : 1;
  const w = width / across;
  const h = height / (n === 4 ? 2 : n / across);
  return pages.map(({ number, partition, turn }) => {
    const { partitionOrigin: o, rotation } = partitionPlacement(map, n, partition, { x: 0, y: 0, rotation: turn });
    const frame = mediumFrame(map, n).rotation;
    return { number, x: frame === 90 ? o.x - w : o.x, y: frame === 270 ? o.y - h : o.y, width: w, height: h, rotation };
  });
}

/**
 * A number drawn as text (substitute font, so no font resource is needed).
 * @param {string} text Digits.
 * @param {number} cx Center x.
 * @param {number} cy Center y.
 * @param {number} size Font size in page units.
 * @param {number} rotation Rotation in degrees (clockwise).
 * @returns {object} Glyph run.
 */
function label(text, cx, cy, size, rotation) {
  const chars = [...text];
  const advance = size * 0.6;
  const half = (advance * chars.length) / 2;
  // Start point of the baseline, turned around the center.
  const rad = (rotation * Math.PI) / 180;
  const ox = -half;
  const oy = size * 0.35;
  return {
    type: 'glyphRun', x: cx + ox * Math.cos(rad) - oy * Math.sin(rad), y: cy + ox * Math.sin(rad) + oy * Math.cos(rad),
    rotation, color: ACCENT, font: { kind: 'substitute', family: 'sans-serif', size, charRotation: 0, name: 'diagram' },
    ids: chars, dx: chars.map((_, i) => i * advance), chars, text, codes: [],
  };
}

/**
 * A rectangle as a path item.
 * @param {number} x Left.
 * @param {number} y Top.
 * @param {number} w Width.
 * @param {number} h Height.
 * @param {string|null} fill Fill color.
 * @param {string|null} stroke Stroke color.
 * @param {number} lineWidth Line width.
 * @returns {object} Path item.
 */
function rect(x, y, w, h, fill, stroke, lineWidth) {
  return { type: 'path', commands: [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']], fill, stroke, lineWidth };
}

/**
 * Draws one medium map of a form definition.
 * @param {object} ctx Render context (catalog, files, fonts) of the form definition's file.
 * @param {object} file File record.
 * @param {number} row Row of Begin Form Map.
 * @param {string|null} mapName Medium map name; null for the first one.
 * @returns {Promise<{widthUnits: number, heightUnits: number, items: object[]}>} Render model.
 */
export async function formDefinitionDiagram(ctx, file, row, mapName) {
  const fd = await readFormDefinition(file, row);
  const found = (mapName && fd.mediumMaps.get(mapName)) || fd.first;
  const sheet = found?.mediumSize ?? A4;
  const src = { sourceField: row, fileId: file.id };
  if (!found) return { widthUnits: sheet.width, heightUnits: sheet.height, items: [{ ...rect(0, 0, sheet.width, sheet.height, '#ffffff', '#5b6470', sheet.width * 0.006), ...src }] };
  const map = { ...found, mediumSize: sheet };
  const sides = map.duplex === 'simplex' ? 1 : 2;
  const gap = sheet.width * 0.08;
  const { x: dx, y: dy, rotation } = mediumFrame(map, map.nUp);
  const items = [];
  for (let side = 0; side < sides; side++) {
    const ox = side * (sheet.width + gap);
    const back = side === 1;
    const place = back && map.duplex === 'tumble' ? { dx: ox + sheet.width, dy: sheet.height, rotation: 180 } : { dx: ox };
    items.push({ ...rect(ox, 0, sheet.width, sheet.height, back ? '#f4f6f9' : '#ffffff', null, 0), ...src });
    for (const name of (back && map.backMediumOverlays) || map.mediumOverlays) {
      const entry = await ctx.catalog.lookup('overlay', name, ctx.lookupContext);
      if (!entry) continue;
      const ov = ctx.getFile(entry.fileId);
      const drawn = await renderContent(ctx, ov, entry.beginRow, await readEnvironment(ov, entry.beginRow), { x: 0, y: 0 });
      for (const it of drawn) items.push(placeItem(placeItem(it, { dx, dy, rotation }), place));
    }
    for (const a of pageAreas(map, back)) {
      const inset = Math.min(a.width, a.height) * 0.03;
      const size = Math.min(a.width, a.height) * 0.3;
      items.push({ ...placeItem(rect(a.x + inset, a.y + inset, a.width - 2 * inset, a.height - 2 * inset, 'rgba(37, 99, 235, 0.07)', ACCENT, sheet.width * 0.004), place), ...src });
      items.push({ ...placeItem(label(String(a.number), a.x + a.width / 2, a.y + a.height / 2, size, a.rotation), place), ...src });
    }
    items.push({ ...rect(ox, 0, sheet.width, sheet.height, null, '#5b6470', sheet.width * 0.006), ...src });
  }
  return { widthUnits: sides * sheet.width + (sides - 1) * gap, heightUnits: sheet.height, items };
}
