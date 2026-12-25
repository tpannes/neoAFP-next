/**
 * Pictures of differing pages for the HTML report: both pages with the marks of the comparison
 * and the areas left out, as PNG data addresses, so that the report needs no other file.
 */

import { t } from '../i18n/i18n.js';
import { pairName } from '../../lib/compare/labels.js';

/** Resolution, and longest side in pixels for large pages. */
const DPI = 96;
const MAX_SIDE = 1600;
/** Color of the marks. */
const MARK = 'rgb(216, 110, 0)';

/**
 * Draws the marks over a page.
 * @param {CanvasRenderingContext2D} ctx Context of the frame.
 * @param {{side: 'left'|'right', result: object, areas: object[], scale: number}} o Side, result of
 *   the pair, areas that apply and pixels per page unit.
 * @returns {void}
 */
function drawMarks(ctx, { side, result, areas, scale }) {
  const { width, height } = ctx.canvas;
  for (const a of areas) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(a.x * scale, a.y * scale, a.w * scale, a.h * scale);
    ctx.clip();
    ctx.fillStyle = 'rgba(120, 120, 120, 0.15)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(90, 90, 90, 0.6)';
    ctx.beginPath();
    const [x, y, w, h] = [a.x, a.y, a.w, a.h].map((v) => v * scale);
    for (let d = 0; d < w + h; d += 9) {
      ctx.moveTo(x + d, y);
      ctx.lineTo(x + d - h, y + h);
    }
    ctx.stroke();
    ctx.restore();
  }
  // The same marks as on the screen: words are framed when the image does not show the change.
  const boxes = [...result.boxes, ...(result.reasons.includes('image') ? [] : result.words.flatMap((w) => w[side]))];
  ctx.strokeStyle = MARK;
  ctx.lineWidth = 2;
  for (const b of boxes) ctx.strokeRect(b.x * width - 2, b.y * height - 2, b.w * width + 4, b.h * height + 4);
}

/**
 * Reads a picture as a data address.
 * @param {Blob} blob Picture.
 * @returns {Promise<string>} Address.
 */
function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result));
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsDataURL(blob);
  });
}

/**
 * Draws the pages of a pair with their marks.
 * @param {object} o What to draw.
 * @param {import('../render/canvas-renderer.js').CanvasRenderer} o.renderer Renderer.
 * @param {(side: 'left'|'right', page: number) => Promise<object>} o.model Render model of a page.
 * @param {{left: number, right: number}} o.pair Pair.
 * @param {object} o.result Its result.
 * @param {import('../../lib/compare/areas.js').Area[]} o.areas Areas that apply to the pair.
 * @returns {Promise<{src: string, caption: string}[]>} One picture per page of the pair.
 */
export async function pairImages({ renderer, model, pair, result, areas }) {
  const sides = ['left', 'right'].filter((s) => pair[s]);
  const models = await Promise.all(sides.map((s) => model(s, pair[s])));
  const width = Math.max(...models.map((m) => m.widthUnits));
  const height = Math.max(...models.map((m) => m.heightUnits));
  const scale = Math.min(DPI / 1440, MAX_SIDE / Math.max(width, height));
  const out = [];
  for (const [i, side] of sides.entries()) {
    const page = document.createElement('canvas');
    await renderer.draw(page, models[i], { scale });
    const frame = document.createElement('canvas');
    frame.width = Math.max(1, Math.round(width * scale));
    frame.height = Math.max(1, Math.round(height * scale));
    const ctx = frame.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, frame.width, frame.height);
    ctx.drawImage(page, 0, 0);
    drawMarks(ctx, { side, result, areas, scale });
    const blob = await new Promise((resolve) => { frame.toBlob(resolve, 'image/png'); });
    if (!blob) throw new Error('page image could not be written');
    out.push({ src: await dataUrl(blob), caption: `${t(`compare.${side}`)}: ${pairName(t, { left: pair[side], right: 0 })}` });
  }
  return out;
}
