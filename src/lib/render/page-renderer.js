/**
 * Page renderer: turns a page (or overlay, or page segment) into a render model — a display list
 * of positioned items in page units (1/1440 inch) that the viewer draws (research R4,
 * data-model "RenderModel").
 *
 * A page has an active environment group (page size, measurement units, font mappings) followed
 * by objects: presentation text, images, graphics, bar codes, object containers, and includes of
 * page segments (which use the page's environment) and overlays (which have their own). Objects
 * that cannot be shown become placeholders with a diagnostic; one failing object never stops the
 * page (FR-040, FR-080).
 */

import { fieldData, childRows, mergeSegments, concat } from '../modca/access.js';
import {
  decodePGD, decodePTD, decodeMCF1, decodeMCF2, decodeMDR, decodeInclude, decodeOBP, decodeOBD, decodeBeginName, encryptionOf,
} from '../modca/structures.js';
import { toPageUnits } from '../modca/bytes.js';
import { OID_METADATA } from '../objcontainer/object-types.js';
import { runPtoca, textGoesOn, extendedColor, COLOR_OF_MEDIUM, textToSpace } from '../ptoca/ptoca.js';
import { extendedColorSpec, colorSpecField } from './color-spec.js';
import { placeItems } from './transform.js';
import { decodeIncludePage, findIncludedPage } from './include-page.js';
import { logicalData, segmentedData, isContinuation } from '../meta/owner.js';

const ID = {
  BAG: 0xd3a8c9, PGD: 0xd3a6af, PTD1: 0xd3a69b, PTD2: 0xd3b19b, MCF1: 0xd3b18a, MCF2: 0xd3ab8a,
  MDR: 0xd3abc3, BPT: 0xd3a89b, PTX: 0xd3ee9b, IPS: 0xd3af5f, IPO: 0xd3afd8, BII: 0xd3a87b,
  BIM: 0xd3a8fb, BGR: 0xd3a8bb, BBC: 0xd3a8eb, BOC: 0xd3a892, IOB: 0xd3afc3, BOG: 0xd3a8c7,
  OBD: 0xd3a66b, OBP: 0xd3ac6b, IPG: 0xd3afaf, BPG: 0xd3a8af, BMO: 0xd3a8df,
};

/** Map Image Object, Map Graphics Object, Map Bar Code Object, Map Container Data. */
const MAP_FIELDS = new Set([0xd3abfb, 0xd3abbb, 0xd3abeb, 0xd3ab92]);

/** Object types whose renderers are added by later tasks; registered with registerObjectRenderer. */
const objectRenderers = new Map();

/**
 * Registers a renderer for an object type (e.g. IM image, IOCA image, graphics).
 * @param {number} beginId Begin field identifier of the object.
 * @param {(r: object, file: object, row: number, env: object, origin: object, area?: object) => Promise<object[]>} renderer
 *   Returns render items in page units; `area` (optional) replaces the object's own object area
 *   when the object is included with Include Object.
 * @returns {void}
 */
export function registerObjectRenderer(beginId, renderer) {
  objectRenderers.set(beginId, ENCRYPTABLE.has(beginId) ? unlessEncrypted(renderer) : renderer);
}

/** Begin fields of the data objects that can be encrypted: BBC, BGR, BIM, BPT, BOC (MO:DCA "Encrypted Data Objects"). */
const ENCRYPTABLE = new Set([0xd3a8eb, 0xd3a8bb, 0xd3a8fb, 0xd3a89b, 0xd3a892]);
export { encryptionOf };

/**
 * Wraps an object renderer: an encrypted object (neoAFP does not decrypt) is replaced by the
 * failure indications its Encrypted Alternate triplet asks for, in the object area; without
 * that triplet nothing is shown (MO:DCA triplet X'EA'). Either way a diagnostic says so.
 * @param {Function} renderer Object renderer.
 * @returns {Function} Renderer.
 */
function unlessEncrypted(renderer) {
  return async (r, file, row, env, origin, areaOverride) => {
    const enc = encryptionOf(await fieldData(file, row));
    if (!enc) return renderer(r, file, row, env, origin, areaOverride);
    return encryptedItems(r, file, row, env, origin, areaOverride, enc);
  };
}

/**
 * Builds the failure indication item of an encrypted object and reports it.
 * @param {object} r Render context.
 * @param {object} file File record.
 * @param {number} row Begin field row.
 * @param {object} env Environment.
 * @param {{x: number, y: number}} origin Origin in page units.
 * @param {object|null} areaOverride Object area from an Include Object.
 * @param {{method: number, alternate: object|null}} enc Encryption (encryptionOf).
 * @returns {Promise<object[]>} Render items.
 */
export async function encryptedItems(r, file, row, env, origin, areaOverride, enc) {
  r.report({ severity: 'warning', code: 'unsupportedObject', fileId: file.id, offset: file.index.offset[row],
    params: { file: file.path, reason: 'encrypted object (decryption is not supported)' } });
  // A Metadata Object is not presented: its alternate text is never shown (MO:DCA X'EA').
  if (!enc.alternate || (file.index.id[row] === 0xd3a892 && decodeBeginName(await logicalData(file, row), 8).oid === OID_METADATA)) return [];
  const area = await readObjectArea(file, row, env, areaOverride);
  const rect = { x: origin.x + (area?.x ?? 0), y: origin.y + (area?.y ?? 0), width: area?.width ?? 1440, height: area?.height ?? 1440 };
  const a = enc.alternate;
  // No indication requested: the device chooses; neoAFP shows outline and icon.
  const none = !a.outline && !a.shade && !a.icon && !a.text;
  return [{ type: 'encrypted', rect, outline: a.outline || none, shade: a.shade, icon: a.icon || none, text: a.text || null,
    sourceField: row, fileId: file.id, objectRef: `${file.id}:${row}` }];
}

/**
 * Returns the renderer registered for an object type.
 * @param {number} beginId Begin field identifier.
 * @returns {Function|null} Renderer, or null.
 */
export function objectRendererFor(beginId) {
  return objectRenderers.get(beginId) ?? null;
}

/**
 * @typedef {object} Environment
 * @property {number} width Presentation space width in page units.
 * @property {number} height Presentation space height in page units.
 * @property {number} kx Page units per X measurement unit of this page/overlay.
 * @property {number} ky Page units per Y measurement unit.
 * @property {Map<number, object>} fonts Local font id → font spec.
 * @property {object|null} ptd Text descriptor (for presentation text).
 * @property {{fileId: string, rows: Set<number>}|null} [hidden] Fields pending changes leave out.
 */

/**
 * Reads the active environment group of a page or overlay.
 * @param {object} file File record.
 * @param {number} groupRow Row of Begin Page or Begin Overlay.
 * @param {Environment|null} inherit Environment to start from (for page segments).
 * @returns {Promise<Environment>} Environment.
 */
export async function readEnvironment(file, groupRow, inherit = null) {
  const env = inherit ? { ...inherit, fonts: new Map(inherit.fonts) }
    : { width: 12240, height: 15840, kx: 1, ky: 1, fonts: new Map(), ptd: null, missingDescriptor: true };
  const { index } = file;
  const bag = childRows(index, groupRow).find((r) => index.id[r] === ID.BAG);
  if (bag === undefined) return env;
  const textArea = { x: 0, y: 0, width: null, height: null, rotation: 0, contentX: 0, contentY: 0 };
  for (const row of childRows(index, bag)) {
    const id = index.id[row];
    if (![ID.PGD, ID.PTD1, ID.PTD2, ID.MCF1, ID.MCF2, ID.MDR, ID.OBD, ID.OBP].includes(id)) continue;
    const d = await fieldData(file, row);
    if (id === ID.PGD) {
      const pgd = decodePGD(d);
      env.kx = toPageUnits(pgd.xBase, pgd.xUnits);
      env.ky = toPageUnits(pgd.yBase, pgd.yUnits);
      env.width = pgd.width * env.kx;
      env.height = pgd.height * env.ky;
      env.missingDescriptor = !(pgd.width && pgd.height);
      // X'4E' / X'70' after the fixed part (byte 15): the page or overlay is colored first.
      env.fill = areaFill(d, 15);
    } else if (id === ID.PTD1 || id === ID.PTD2) {
      env.ptd = decodePTD(d, id === ID.PTD1 ? 1 : 2);
    } else if (id === ID.MCF1 || id === ID.MCF2) {
      for (const m of id === ID.MCF1 ? decodeMCF1(d) : decodeMCF2(d)) {
        env.fonts.set(m.localId, { codedFont: m.codedFont, characterSet: m.characterSet, codePage: m.codePage,
          rotation: m.rotation, height: m.height ?? null, ...(m.width ? { width: m.width } : {}) });
      }
    } else if (id === ID.MDR) {
      for (const m of decodeMDR(d)) {
        if (m.font && m.localId !== null) env.fonts.set(m.localId, dataObjectFontSpec(m));
      }
    } else if (id === ID.OBD) {
      // OBD and OBP in the AEG apply to the text objects without an OEG (MO:DCA "Text Objects").
      const o = decodeOBD(d);
      textArea.width = o.areaSize ? o.areaSize.width * (o.units ? toPageUnits(o.units.xBase, o.units.xUnits) : env.kx) : null;
      textArea.height = o.areaSize ? o.areaSize.height * (o.units ? toPageUnits(o.units.yBase, o.units.yUnits) : env.ky) : null;
      env.textArea = textArea;
    } else if (id === ID.OBP) {
      const o = decodeOBP(d);
      Object.assign(textArea, { x: o.x * env.kx, y: o.y * env.ky, rotation: o.rotation, contentX: o.contentX * env.kx, contentY: o.contentY * env.ky });
      env.textArea = textArea;
    }
  }
  return env;
}

/**
 * Font spec of a data-object font mapped by a Map Data Resource repeating group.
 * @param {{name: string, font: object, encoding?: object}} m Decoded MDR repeating group.
 * @returns {object} Font spec.
 */
function dataObjectFontSpec(m) {
  return { dataObject: { name: m.name, height: m.font.height || null, encoding: m.encoding ?? null }, rotation: m.font.rotation };
}

/**
 * Font mapping of an object (T300): the including environment's fonts, overridden by Map Coded
 * Font and Map Data Resource fields in the object's environment group (graphics, bar code and
 * text objects with an OEG).
 * @param {object} file File record.
 * @param {number} objectRow Row of the object's Begin field.
 * @param {Environment} env Environment of the including page.
 * @returns {Promise<Map<number, object>>} Local font id → font spec.
 */
export async function readObjectFonts(file, objectRow, env) {
  const fonts = new Map(env.fonts);
  const { index } = file;
  const oeg = childRows(index, objectRow).find((r) => index.id[r] === ID.BOG);
  if (oeg === undefined) return fonts;
  for (const row of childRows(index, oeg)) {
    const id = index.id[row];
    if (id === ID.MDR) {
      for (const m of decodeMDR(await fieldData(file, row))) {
        if (m.font && m.localId !== null) fonts.set(m.localId, dataObjectFontSpec(m));
      }
      continue;
    }
    if (id !== ID.MCF1 && id !== ID.MCF2) continue;
    const d = await fieldData(file, row);
    for (const m of id === ID.MCF1 ? decodeMCF1(d) : decodeMCF2(d)) {
      fonts.set(m.localId, { codedFont: m.codedFont, characterSet: m.characterSet, codePage: m.codePage, rotation: m.rotation, height: m.height ?? null,
        ...(m.width ? { width: m.width } : {}) });
    }
  }
  return fonts;
}

/**
 * Reads the object area (Object Area Descriptor/Position in the object environment group).
 * @param {object} file File record.
 * @param {number} objectRow Row of the object's Begin field.
 * @param {Environment} env Environment of the including page.
 * @param {object|null} [override] Area given by an Include Object field, which replaces the
 *   object's own area.
 * @returns {Promise<{x: number, y: number, width: number|null, height: number|null, rotation: number,
 *   contentX: number, contentY: number, mappingOption: number|null, unitX?: number, unitY?: number}|null>}
 *   Area in page units (unitX/unitY: page units per area unit), or null.
 */
export async function readObjectArea(file, objectRow, env, override = null) {
  if (override) return override;
  const { index } = file;
  const oeg = childRows(index, objectRow).find((r) => index.id[r] === ID.BOG);
  if (oeg === undefined) return null;
  // mappingOption stays null when no Map … Object field gives one; each object type then uses
  // its architected default (MO:DCA MIO, MGO, MCD: scale to fit; MBC: position).
  const area = { x: 0, y: 0, width: null, height: null, rotation: 0, contentX: 0, contentY: 0, mappingOption: null, color: null };
  for (const row of childRows(index, oeg)) {
    const id = index.id[row];
    if (id === ID.OBP) {
      const p = decodeOBP(await fieldData(file, row));
      Object.assign(area, { x: p.x * env.kx, y: p.y * env.ky, rotation: p.rotation, contentX: p.contentX * env.kx, contentY: p.contentY * env.ky });
    } else if (id === ID.OBD) {
      const data = await fieldData(file, row);
      const o = decodeOBD(data);
      const found = areaFill(data);
      area.color = found?.color ?? null;
      area.colorSpec = found?.spec ?? null;
      if (o.areaSize) {
        const fx = o.units ? toPageUnits(o.units.xBase, o.units.xUnits) : env.kx;
        const fy = o.units ? toPageUnits(o.units.yBase, o.units.yUnits) : env.ky;
        area.width = o.areaSize.width * fx;
        area.height = o.areaSize.height * fy;
        area.unitX = fx;
        area.unitY = fy;
      }
    } else if (MAP_FIELDS.has(index.id[row])) {
      // Map Image/Graphics/Bar Code Object, Map Container Data: mapping option triplet, in each
      // repeating group (2-byte length, then triplets). Not MCF-2 or MDR, which an environment
      // group may also hold (code review on 2.0.6 finding 10).
      const d = await fieldData(file, row);
      for (let g = 0; g + 2 <= d.length;) {
        const length = (d[g] << 8) | d[g + 1];
        // A group length below 2 cannot be right: the rest is read as one group.
        const end = length < 2 ? d.length : Math.min(d.length, g + length);
        for (let p = g + 2; p + 2 < end;) {
          const len = d[p];
          if (len < 2) break;
          if (d[p + 1] === 0x04) area.mappingOption = d[p + 2];
          p += len;
        }
        g = end;
      }
    }
  }
  return area;
}

/**
 * Color of a Color Specification triplet's data (MO:DCA X'4E', after length and identifier).
 * @param {Uint8Array|null|undefined} body Triplet data.
 * @returns {{color: string, spec: object|null}|null} Color as #rrggbb and as given, or null.
 */
export function specifiedColor(body) {
  if (!body || body.length < 11) return null;
  const color = extendedColor(body);
  return color ? { color, spec: extendedColorSpec(body) } : null;
}

/**
 * Reads how an area is colored before its content (MO:DCA OBD and PGD triplets; IPDS "Area
 * Coloring Triplet Considerations"): a Color Specification X'4E' colors the whole area, a
 * Presentation Space Reset Mixing X'70' with BgMxFlag B'1' resets it to color of medium; the
 * triplets count in their order, so the last one wins (X'70' with B'0' leaves a preceding color).
 * The X'4E' layout after length and identifier matches Set Extended Text Color.
 * @param {Uint8Array} d Field data.
 * @param {number} [start] Offset of the first triplet.
 * @returns {{color: string, spec: object|null}|null} Color as #rrggbb and as given, or null without one.
 */
export function areaFill(d, start = 0) {
  let fill = null;
  for (let p = start; p + 2 <= d.length;) {
    const len = d[p];
    if (len < 2 || p + len > d.length) break;
    if (d[p + 1] === 0x4e && len >= 13) {
      const color = extendedColor(d.subarray(p + 2, p + len));
      if (color) fill = { color, spec: extendedColorSpec(d.subarray(p + 2, p + len)) };
    } else if (d[p + 1] === 0x70 && len >= 3 && (d[p + 2] & 0x80)) {
      fill = { color: COLOR_OF_MEDIUM, spec: { space: 'OCA', value: 'Color of medium' } };
    }
    p += len;
  }
  return fill;
}

/**
 * Fills an object's area with its area color (see areaFill), turned with the area.
 * @param {object} file File record.
 * @param {number} row Begin row of the object.
 * @param {object} env Environment of the including page.
 * @param {{x: number, y: number}} origin Origin in page units.
 * @returns {Promise<object[]>} A filled path, or nothing.
 */
async function areaBackground(file, row, env, origin) {
  const area = await readObjectArea(file, row, env);
  if (!area?.color || !area.width || !area.height) return [];
  const rad = ((area.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad) * 1e12) / 1e12;
  const sin = Math.round(Math.sin(rad) * 1e12) / 1e12;
  const x0 = origin.x + area.x;
  const y0 = origin.y + area.y;
  const [a, b, c, d] = [[0, 0], [area.width, 0], [area.width, area.height], [0, area.height]]
    .map(([x, y]) => [x0 + x * cos - y * sin, y0 + x * sin + y * cos]);
  return [{
    type: 'path', commands: [['M', ...a], ['L', ...b], ['L', ...c], ['L', ...d], ['Z']],
    fill: area.color, ...colorSpecField(area.colorSpec), stroke: null, lineWidth: 0, sourceField: row, fileId: file.id,
  }];
}

/**
 * Maps a text position (inline i, baseline b) to page coordinates.
 * @param {number} i Inline coordinate (page units).
 * @param {number} b Baseline coordinate (page units).
 * @param {number} iDeg Inline direction.
 * @param {number} bDeg Baseline direction.
 * @param {{x: number, y: number, width: number, height: number}} space Text presentation space.
 * @returns {[number, number]} Page x and y.
 */
export function textToPage(i, b, iDeg, bDeg, space) {
  const [x, y] = textToSpace(i, b, iDeg, bDeg, space.width, space.height);
  return [space.x + x, space.y + y];
}

/**
 * Tells whether pending changes leave a field out: it is then not read at all, so what it sets for
 * the text after it (position, color, font) is gone as well, as in the copy (test report, finding 02).
 * @param {Environment} env Environment (with `hidden`, see renderPage).
 * @param {object} file File record.
 * @param {number} row Row.
 * @returns {boolean} True if it is left out.
 */
function isHidden(env, file, row) {
  return env.hidden?.fileId === file.id && env.hidden.rows.has(row);
}

/**
 * Renders a presentation text object.
 * @param {object} r Render context.
 * @param {object} file File record.
 * @param {number} row Row of Begin Presentation Text Object.
 * @param {Environment} env Environment.
 * @param {{x: number, y: number}} origin Origin of the including page/segment in page units.
 * @returns {Promise<object[]>} Glyph runs and rules.
 */
async function renderText(r, file, row, env, origin) {
  const { index } = file;
  // A text object with an OEG brings its own PTD, fonts and object area; the AEG's OBD, OBP and
  // PTD are then ignored. Without an OEG, the AEG's OBD/OBP (if any) and PTD apply (MO:DCA "Text
  // Objects"). The text presentation space is placed by position mapping at the object content
  // origin and turned with the object area.
  const oeg = childRows(index, row).find((c) => index.id[c] === ID.BOG);
  let ptd = env.ptd;
  let fontSpecs = env.fonts;
  let area = env.textArea ?? null;
  if (oeg !== undefined) {
    const own = childRows(index, oeg).find((c) => index.id[c] === ID.PTD2);
    if (own !== undefined) ptd = decodePTD(await fieldData(file, own), 2);
    fontSpecs = await readObjectFonts(file, row, env);
    area = await readObjectArea(file, row, env);
  }
  const kx = ptd ? toPageUnits(ptd.xBase, ptd.xUnits) : env.kx;
  const ky = ptd ? toPageUnits(ptd.yBase, ptd.yUnits) : env.ky;
  const space = {
    x: area?.contentX ?? 0,
    y: area?.contentY ?? 0,
    width: ptd ? ptd.width * kx : (area?.width ?? env.width),
    height: ptd ? ptd.height * ky : (area?.height ?? env.height),
  };
  const place = { dx: origin.x + (area?.x ?? 0), dy: origin.y + (area?.y ?? 0), rotation: area?.rotation ?? 0 };
  const parts = [];
  /** Field row of each part (the Presentation Text Data field; the descriptor for initial text). */
  const partRows = [];
  /** Physical PTX fields of each part with their start in it, if it comes from more than one. */
  const partSegments = [];
  if (ptd?.initialText?.length) { parts.push(ptd.initialText); partRows.push(row); partSegments.push(null); }
  // A PTX split over several fields (segmentation flag X'20', split at any byte) is one parameter
  // string: its parts are joined before the text is read (MO:DCA "Structured Field Segmentation").
  // So are fields whose text goes on in the next one without that flag (PTOCA, see textGoesOn).
  const ptxFields = [];
  for (const child of childRows(index, row)) if (index.id[child] === ID.PTX && !isHidden(env, file, child)) ptxFields.push({ row: child, id: ID.PTX, data: await fieldData(file, child) });
  const firstText = parts.length;
  for (const m of mergeSegments(ptxFields, index)) {
    const before = parts.length - 1;
    if (before >= firstText && textGoesOn(parts[before], m.data)) {
      const start = parts[before].length;
      partSegments[before] = [...(partSegments[before] ?? [{ row: partRows[before], start: 0 }]), ...m.segments.map((x) => ({ row: x.row, start: x.start + start }))];
      parts[before] = concat([parts[before], m.data]);
      continue;
    }
    parts.push(m.data);
    partRows.push(m.row);
    partSegments.push(m.segments.length > 1 ? m.segments : null);
  }
  /**
   * The PTX fields a run of a part comes from: the field of its first character and, for a
   * segmented PTX, all fields with their starts (byte positions `at` count in the joined data).
   * @param {number} part Part number.
   * @param {(number|null)[]} at Byte positions of the characters.
   * @returns {{textField: number, textSegments?: [number, number][]}} Fields.
   */
  const fieldsOf = (part, at) => {
    const segs = partSegments[part];
    if (!segs) return { textField: partRows[part] ?? row };
    const first = at.find((a) => a !== null && a >= 0) ?? 0;
    const own = segs.findLast((x) => x.start <= first) ?? segs[0];
    return { textField: own.row, textSegments: segs.map((x) => [x.row, x.start]) };
  };
  const fonts = new Map();
  for (const [lid, spec] of fontSpecs) fonts.set(lid, await r.fonts.resolve(spec));
  if (fonts.size === 0) fonts.set(0, await r.fonts.resolve({ codedFont: '' }));
  const defaultFont = fonts.values().next().value;
  const { segments, rules } = runPtoca(parts, {
    k: kx,
    ky,
    space,
    // Initial color given by an including Include Object (MO:DCA IOB X'4E', e.g. on a page segment).
    defaultColor: env.defaultColor ?? null,
    suppressed: env.suppressed ?? null,
    font: (lid) => fonts.get(lid) ?? defaultFont,
    report: (code, params) => r.report({ severity: 'warning', code, fileId: file.id, offset: index.offset[row], params: { file: file.path, ...params } }),
  });
  const items = [];
  for (const seg of segments) {
    const font = fonts.get(seg.lid) ?? defaultFont;
    if (seg.type === 'glyphRun') {
      // Glyph run (PTOCA GLC chain, T395): glyph IDs of the TrueType/OpenType font, placed by
      // their advances and baseline offsets; the UCT's code points are the run's text.
      const gf = await r.fonts.glyphFont(font, seg.glyphRun.name);
      if (!gf) {
        r.report({ severity: 'warning', code: 'unsupportedObject', fileId: file.id, offset: index.offset[row],
          params: { file: file.path, reason: 'PTOCA glyph run (GLC) without a TrueType/OpenType font' } });
        continue;
      }
      const [x, y] = textToPage(seg.i, seg.b, seg.iDeg, seg.bDeg, space);
      const chars = seg.glyphs.map((g) => gf.charOf(g.id));
      const lineHeight = font.baselineIncrement || 240;
      const lastDi = seg.glyphs.reduce((m, g) => Math.max(m, g.di), 0);
      items.push({
        type: 'glyphRun', glc: true, x, y, rotation: seg.iDeg, color: seg.color, ...colorSpecField(seg.colorSpec), font: gf.descriptor,
        extent: { inline: lastDi + (font.descriptor.size ?? 240) * 0.6, ascent: lineHeight * 0.7, descent: lineHeight * 0.2 },
        ids: seg.glyphs.map((g) => g.id), dx: seg.glyphs.map((g) => g.di),
        ...(seg.glyphs.some((g) => g.db) ? { dy: seg.glyphs.map((g) => g.db) } : {}),
        // Character rotation: glyphs are turned and centered like rotated TrueType characters.
        ...(gf.descriptor.charRotation ? { widths: seg.glyphs.map((g) => gf.widthOf(g.id)) } : {}),
        chars, text: seg.text ?? chars.join(''), codes: seg.glyphs.map((g) => g.id), at: seg.glyphs.map((g) => g.at ?? -1),
        sourceField: row, ...fieldsOf(seg.part, seg.glyphs.map((g) => g.at)), fileId: file.id,
      });
      continue;
    }
    // A coded font's Metric Adjustment moves its characters along the baseline axis (FOCA X'79').
    const [x, y] = textToPage(seg.i, seg.b + (font.baselineShift ?? 0), seg.iDeg, seg.bDeg, space);
    // Extent of the run (for the "content outside the page" check, content-bounds.js): length
    // along the inline direction to the end of the last glyph, and an estimate of ascent and
    // descent from the font's baseline increment.
    const last = seg.glyphs[seg.glyphs.length - 1];
    const lineHeight = font.baselineIncrement || 240;
    const extent = { inline: last ? last.di + (font.glyph(last.code)?.advance ?? 0) : 0, ascent: lineHeight * 0.7, descent: lineHeight * 0.2 };
    items.push({
      type: 'glyphRun', x, y, rotation: seg.iDeg, color: seg.color, ...colorSpecField(seg.colorSpec), font: font.descriptor, extent,
      ids: seg.glyphs.map((g) => g.id), dx: seg.glyphs.map((g) => g.di),
      chars: seg.glyphs.map((g) => g.unicode), text: seg.glyphs.map((g) => g.unicode).join(''), codes: seg.glyphs.map((g) => g.code),
      // Byte position of each character in its PTX field's data (−1: not from it), for AFP Tagging.
      at: seg.glyphs.map((g) => g.at ?? -1),
      // Rotated TrueType characters: their horizontal escapement, to center them on the baseline.
      ...(font.kind === 'truetype' && font.descriptor.charRotation ? { widths: seg.glyphs.map((g) => font.glyph(g.code)?.width ?? font.glyph(g.code)?.advance ?? 0) } : {}),
      sourceField: row, ...fieldsOf(seg.part, seg.glyphs.map((g) => g.at)), fileId: file.id,
    });
  }
  for (const rule of rules) {
    const half = rule.width / 2;
    const [ia, ib, ja, jb] = rule.axis === 'I'
      ? [rule.i, rule.b + half, rule.i + rule.length, rule.b + half]
      : [rule.i + half, rule.b, rule.i + half, rule.b + rule.length];
    const [x1, y1] = textToPage(ia, ib, rule.iDeg, rule.bDeg, space);
    const [x2, y2] = textToPage(ja, jb, rule.iDeg, rule.bDeg, space);
    // Like glyph runs, rules (underscores, DIR/DBR lines) know the PTX field that drew them.
    items.push({ type: 'rule', x1, y1, x2, y2, thickness: Math.abs(rule.width), color: rule.color, ...colorSpecField(rule.colorSpec), sourceField: row,
      ...fieldsOf(rule.part, []), ...(rule.at >= 0 ? { controlAt: rule.at } : {}), fileId: file.id });
  }
  return placeItems(items, place);
}

/**
 * Marks items that an Include field brought in with that field: `via` lists the Include fields
 * from the outermost file inward (with the kind and name of the overlay or page segment), so the
 * viewer can say where an element comes from and a click on an element from a resource file can
 * lead to a field of the shown document. Objects with included data (Include Object) are marked
 * only when their items come from another file.
 * @param {object[]} items Render items.
 * @param {object} file File holding the Include field.
 * @param {number} row Include field row (or the row of an object with an included resource).
 * @param {{type: string, name: string}} [included] Kind and name of the included resource.
 * @returns {object[]} The same items.
 */
function throughInclude(items, file, row, included = null) {
  for (const item of items) {
    if (included || (item.fileId !== undefined && item.fileId !== file.id)) item.via = [{ fileId: file.id, row, ...included }, ...(item.via ?? [])];
  }
  return items;
}

/**
 * Renders the objects inside a page, overlay or page segment.
 * @param {object} r Render context.
 * @param {object} file File record.
 * @param {number} groupRow Row of Begin Page, Begin Overlay or Begin Page Segment.
 * @param {Environment} env Environment to use.
 * @param {{x: number, y: number}} origin Offset in page units.
 * @param {number} depth Include depth (stops runaway recursion).
 * @returns {Promise<object[]>} Render items.
 */
export async function renderContent(r, file, groupRow, env, origin, depth = 0) {
  const { index } = file;
  const items = [];
  if (env.fill && (index.id[groupRow] === ID.BPG || index.id[groupRow] === ID.BMO)) {
    // A page or overlay colored by its Page Descriptor: the whole presentation space becomes
    // foreground in that color before its data (MO:DCA PGD).
    const { x, y } = origin;
    items.push({ type: 'path', commands: [['M', x, y], ['L', x + env.width, y], ['L', x + env.width, y + env.height], ['L', x, y + env.height], ['Z']],
      fill: env.fill.color, ...colorSpecField(env.fill.spec), stroke: null, lineWidth: 0, sourceField: groupRow, fileId: file.id });
  }
  for (const row of childRows(index, groupRow)) {
    const id = index.id[row];
    // A later segment of a segmented include is part of the field before it (code review on
    // 2.0.6 finding 07).
    if ((id === ID.IPS || id === ID.IPO || id === ID.IPG) && isContinuation(index, row)) continue;
    if (isHidden(env, file, row)) continue;
    try {
      if (id === ID.BPT) {
        items.push(...await renderText(r, file, row, env, origin));
      } else if (id === ID.IPS || id === ID.IPO) {
        if (depth > 4) continue;
        const inc = decodeInclude(await segmentedData(file, row), id === ID.IPS ? 14 : 16);
        const type = id === ID.IPS ? 'pageSegment' : 'overlay';
        const entry = await r.catalog.lookup(type, inc.name, r.lookupContext, inc.fullName);
        const at = { x: origin.x + inc.x * env.kx, y: origin.y + inc.y * env.ky };
        if (!entry) {
          r.missing(type, inc.name, file);
          items.push({ type: 'placeholder', rect: { x: at.x, y: at.y, width: 1440, height: 720 }, reason: 'missingResource', resourceName: inc.name, resourceType: type, sourceField: row, fileId: file.id });
          continue;
        }
        const rf = r.getFile(entry.fileId);
        const subEnv = type === 'overlay' ? { ...await readEnvironment(rf, entry.beginRow), suppressed: env.suppressed, hidden: env.hidden } : env;
        // A page overlay may be turned about its origin (IPO OvlyOrent, T278): draw it at the
        // origin, then turn and move it. Page segments are never turned.
        const turn = id === ID.IPO ? (inc.rotation ?? 0) : 0;
        const drawn = turn
          ? placeItems(await renderContent(r, rf, entry.beginRow, subEnv, { x: 0, y: 0 }, depth + 1), { dx: at.x, dy: at.y, rotation: turn })
          : await renderContent(r, rf, entry.beginRow, subEnv, at, depth + 1);
        items.push(...throughInclude(drawn, file, row, { type, name: inc.name }));
      } else if (id === ID.IPG) {
        // Include Page in page state (T280): the included page becomes part of this page.
        if (depth > 4) continue;
        const ipg = decodeIncludePage(await segmentedData(file, row));
        const pageRow = await findIncludedPage(file, ipg, row);
        if (pageRow === null) {
          r.missing('page', ipg.document ? `${ipg.document}/${ipg.name}` : ipg.name, file);
          items.push({ type: 'placeholder', rect: { x: origin.x, y: origin.y, width: 1440, height: 720 }, reason: 'missingResource', resourceName: ipg.name, resourceType: 'page', sourceField: row, fileId: file.id });
          continue;
        }
        const pageEnv = { ...await readEnvironment(file, pageRow), suppressed: env.suppressed, hidden: env.hidden };
        items.push(...throughInclude(await renderContent(r, file, pageRow, pageEnv, origin, depth + 1), file, row, { type: 'page', name: ipg.name }));
      } else if (objectRenderers.has(id)) {
        const background = await areaBackground(file, row, env, origin);
        items.push(...throughInclude([...background, ...await objectRenderers.get(id)(r, file, row, env, origin)], file, row));
      } else if ([ID.BII, ID.BIM, ID.BGR, ID.BBC, ID.BOC, ID.IOB].includes(id)) {
        // Object types without a renderer yet (registered by later tasks).
        items.push(await placeholderFor(r, file, row, env, origin, 'notYetSupported'));
      }
    } catch (error) {
      r.report({ severity: 'error', code: 'decodeFailed', fileId: file.id, offset: index.offset[row], params: { file: file.path, reason: String(error?.message ?? error) } });
      items.push(await placeholderFor(r, file, row, env, origin, 'decodeFailed').catch(() => ({ type: 'placeholder', rect: { x: origin.x, y: origin.y, width: 720, height: 720 }, reason: 'decodeFailed', sourceField: row, fileId: file.id })));
    }
  }
  return items;
}

/**
 * Builds a placeholder for an object that is not (yet) shown, sized by its object area.
 * @param {object} r Render context.
 * @param {object} file File record.
 * @param {number} row Begin row of the object.
 * @param {Environment} env Environment.
 * @param {{x: number, y: number}} origin Offset in page units.
 * @param {string} reason Why the object is replaced.
 * @returns {Promise<object>} Placeholder item.
 */
export async function placeholderFor(r, file, row, env, origin, reason) {
  const area = await readObjectArea(file, row, env);
  const rect = { x: origin.x + (area?.x ?? 0), y: origin.y + (area?.y ?? 0), width: area?.width ?? 1440, height: area?.height ?? 1440 };
  return { type: 'placeholder', rect, reason, sourceField: row, fileId: file.id, objectId: file.index.id[row] };
}

/**
 * Renders one page.
 * @param {object} r Render context (fonts, catalog, report, getFile, lookupContext, missing).
 * @param {object} file Document file record.
 * @param {number} pageRow Row of Begin Page.
 * @param {{suppressed?: Set<number>|null, textOnly?: boolean, hidden?: {fileId: string, rows: Set<number>}|null}} [options]
 *   Active text suppression local IDs; `textOnly`: only the text matters (search index), so 2D bar
 *   codes, which have no text, are left out (env.textOnly); `hidden`: fields to leave out.
 * @returns {Promise<{widthUnits: number, heightUnits: number, items: object[], unitsPerInch: {x: number, y: number}}>}
 *   Render model; `unitsPerInch`: the page's own measurement units (Page Descriptor).
 */
export async function renderPage(r, file, pageRow, { suppressed = null, textOnly = false, hidden = null } = {}) {
  const env = await readEnvironment(file, pageRow);
  // Active text suppressions of the sheet-side the page is printed on (MMC X'F3', T284).
  env.suppressed = suppressed;
  env.textOnly = textOnly;
  env.hidden = hidden;
  if (env.missingDescriptor) {
    r.report({ severity: 'warning', code: 'decodeFailed', fileId: file.id, offset: file.index.offset[pageRow], params: { file: file.path, reason: 'page descriptor missing; using 8.5 × 11 in' } });
  }
  const items = await renderContent(r, file, pageRow, env, { x: 0, y: 0 });
  return { widthUnits: env.width, heightUnits: env.height, items, unitsPerInch: { x: 1440 / env.kx, y: 1440 / env.ky } };
}
