/**
 * Object containers and Include Object (FR-013, task T077): non-AFP data (PDF, JPEG, PNG, GIF,
 * TIFF, TrueType/OpenType fonts) carried in Begin/End Object Container with Object Container
 * Data fields, usually stored as resources and placed on a page with Include Object (IOB).
 *
 * The format is recognized from the data itself (PDF "%PDF", JPEG X'FFD8', PNG, GIF, TIFF) and,
 * for fonts, from the object type identifier (OID 1.3.18.0.4.1.1.51/53, see object-types.js). Include Object also
 * places image (IOCA) and graphics (GOCA) resources; its position, area size, measurement units
 * and mapping option replace the object's own (MO:DCA Reference, "Include Object").
 */

import { collectFields, concat, fieldData, childRows } from '../modca/access.js';
import { u, toPageUnits } from '../modca/bytes.js';
import { decodeIOB, decodeBeginName, readCommonTriplets, decodeMDR } from '../modca/structures.js';
import { registerObjectRenderer, readObjectArea, renderContent, objectRendererFor, specifiedColor, encryptionOf, encryptedItems } from '../render/page-renderer.js';
import { placeInArea, deviceResolution } from '../ioca/ioca.js';
import { readTiff } from './tiff.js';
import { isFontOid, OID_METADATA, OID_PDF_TRANSPARENT, OID_PDF_MULTIPAGE_TRANSPARENT, OID_SVG, OID_TIFF_SUBSET, OID_DIB_WINDOWS, OID_DIB_OS2, OID_PCX } from './object-types.js';
import { isDib, isPcx, readDib, readPcx, rasterHeader } from './raster-formats.js';
import { svgText, svgSize, svgFontFamilies, withSvgFonts, withoutSystemLanguage } from './svg.js';
import { readFontNames } from '../foca/opentype.js';
import { isJpeg2000, jpeg2000Header } from './image-pdf.js';
import { PdfDocument } from '../pdf/reader.js';
import { logicalData } from '../meta/owner.js';
import { jpegSegments, isFrameMarker } from './jpeg-markers.js';
import { imagePixelSpace } from '../resources/color-model.js';
import { colorSpecField } from '../render/color-spec.js';

const BOC = 0xd3a892;
const OCD = 0xd3ee92;
const IOB = 0xd3afc3;

/** Include Object object types → resource types. */
const OBJECT_TYPES = { 0x92: 'objectContainer', 0xfb: 'image', 0xbb: 'graphics', 0xeb: 'barcode', 0x5f: 'pageSegment', 0xdf: 'overlay' };

/**
 * Recognizes the format of container data.
 * @param {Uint8Array} d Data.
 * @param {string|null} oid Object type identifier.
 * @returns {'pdf'|'jpeg'|'png'|'gif'|'tiff'|'jpeg2000'|'svg'|'dib'|'pcx'|'truetype'|'other'} Format.
 */
export function containerFormat(d, oid = null) {
  if (isFontOid(oid)) return 'truetype';
  if (oid === OID_SVG) return 'svg'; // also gzip-compressed (SVGZ)
  if ((oid === OID_DIB_WINDOWS || oid === OID_DIB_OS2) && isDib(d)) return 'dib';
  if (oid === OID_PCX && isPcx(d)) return 'pcx';
  const head = String.fromCharCode(...d.subarray(0, 8));
  if (head.startsWith('%PDF')) return 'pdf';
  if (d[0] === 0xff && d[1] === 0xd8) return 'jpeg';
  if (head.startsWith('\x89PNG')) return 'png';
  if (head.startsWith('GIF8')) return 'gif';
  if (head.startsWith('II*\x00') || head.startsWith('MM\x00*')) return 'tiff';
  if (isJpeg2000(d)) return 'jpeg2000';
  // Without their OID only by an unmistakable start: "BM" for a DIB with file header, PCX header.
  if (d[0] === 0x42 && d[1] === 0x4d && isDib(d)) return 'dib';
  if (isPcx(d)) return 'pcx';
  if (/^(\ufeff|\xef\xbb\xbf)?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg|<([\w.-]+:)?svg[\s>])/i.test(String.fromCharCode(...d.subarray(0, 256)))) return 'svg';
  return 'other';
}

/**
 * Reads an object container: format, identifier and data.
 * @param {object} file File record.
 * @param {number} row Row of Begin Object Container.
 * @returns {Promise<{format: string, oid: string|null, bytes: Uint8Array}>} Container content.
 */
export async function readContainer(file, row) {
  const begin = decodeBeginName(await logicalData(file, row), 8);
  // Only the container's own data: Metadata Objects inside it (MO:DCA Figures 54 and 55) are
  // object containers of their own, with their own OCD fields.
  const own = (await collectFields(file, row, new Set([OCD]))).filter((f) => file.index.parent[f.row] === row);
  const bytes = concat(own.map((f) => f.data));
  return { format: containerFormat(bytes, begin.oid), oid: begin.oid, bytes };
}

/**
 * Natural size of an image in pels and its resolution, read from the file header.
 * @param {Uint8Array} d Image bytes.
 * @param {string} format 'jpeg', 'png' or 'gif'.
 * @returns {{width: number, height: number, xRes: number, yRes: number}|null} Size, or null.
 */
export function imageHeader(d, format) {
  if (format === 'dib' || format === 'pcx') {
    const h = rasterHeader(d, format);
    return h ? { width: h.width, height: h.height, xRes: h.xRes ?? 96, yRes: h.yRes ?? 96 } : null;
  }
  if (format === 'png') {
    let xRes = 96;
    let yRes = 96;
    const phys = indexOfAscii(d, 'pHYs');
    if (phys > 0 && d[phys + 12] === 1) {
      xRes = u(d, phys + 4, 4) * 0.0254;
      yRes = u(d, phys + 8, 4) * 0.0254;
    }
    return { width: u(d, 16, 4), height: u(d, 20, 4), xRes, yRes };
  }
  if (format === 'gif') return { width: d[6] | (d[7] << 8), height: d[8] | (d[9] << 8), xRes: 96, yRes: 96 };
  if (format === 'jpeg2000') return jpeg2000Header(d);
  if (format === 'jpeg') {
    let xRes = 96;
    let yRes = 96;
    for (const { marker, data } of jpegSegments(d)) {
      if (marker === 0xe0 && data.length >= 12 && String.fromCharCode(...data.subarray(0, 4)) === 'JFIF') {
        const unit = data[7];
        const xd = u(data, 8, 2);
        const yd = u(data, 10, 2);
        if (unit === 1 && xd) { xRes = xd; yRes = yd; }
        if (unit === 2 && xd) { xRes = xd * 2.54; yRes = yd * 2.54; }
      }
      if (isFrameMarker(marker) && data.length >= 5) return { width: u(data, 3, 2), height: u(data, 1, 2), xRes, yRes };
    }
  }
  return null;
}

/**
 * Finds ASCII text in bytes.
 * @param {Uint8Array} d Bytes.
 * @param {string} text Text.
 * @returns {number} Position or −1.
 */
function indexOfAscii(d, text) {
  outer: for (let i = 0; i < Math.min(d.length - text.length, 1 << 20); i++) {
    for (let j = 0; j < text.length; j++) if (d[i + j] !== text.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}

/** What is shown of the pages of PDFs, by file record and then by container and chosen box. */
const pdfViews = new WeakMap();

/**
 * Finds what is shown of a page of an embedded PDF, and its size (MO:DCA, triplet X'9C'). A document that
 * cannot be read here has the size of the first media box in it.
 * @param {object} file File record containing the container.
 * @param {number} row Row of Begin Object Container.
 * @param {Uint8Array} bytes PDF.
 * @param {number} number Page (1-based).
 * @param {number} [choice] Box that the including field chooses; without it, the container's own choice.
 * @returns {Promise<{width: number, height: number, box?: number[]}|null>} Size in points and the shown box
 *   (left, bottom, right, top), or null.
 */
export async function pdfPageView(file, row, bytes, number, choice = undefined) {
  const wanted = choice ?? (await cddTriplets(file, row))?.presentationSpace?.pdfSize ?? 1;
  const known = pdfViews.get(file) ?? new Map();
  pdfViews.set(file, known);
  const key = `${row}|${wanted}`;
  if (!known.has(key)) known.set(key, readPdfViews(bytes, wanted));
  const views = await known.get(key);
  return views[Math.min(Math.max(1, number), views.length) - 1] ?? firstMediaBox(bytes);
}

/**
 * Finds what is shown of all pages of a PDF.
 * @param {Uint8Array} bytes PDF.
 * @param {number} choice Box (MO:DCA, triplet X'9C').
 * @returns {Promise<({width: number, height: number, box: number[]}|null)[]>} Pages; empty if the document
 *   cannot be read, null for pages without a usable size.
 */
async function readPdfViews(bytes, choice) {
  let doc;
  try {
    doc = await PdfDocument.open(bytes);
  } catch {
    return [];
  }
  return doc.pages.map((_, i) => {
    try {
      const { width, height, box } = doc.view(i + 1, choice);
      return { width, height, box };
    } catch {
      return null;
    }
  });
}

/**
 * Finds the first media box in a PDF as text.
 * @param {Uint8Array} d PDF bytes.
 * @returns {{width: number, height: number}|null} Its size in points, or null.
 */
function firstMediaBox(d) {
  const text = new TextDecoder('latin1').decode(d.subarray(0, Math.min(d.length, 4 << 20)));
  const m = text.match(/\/MediaBox\s*\[\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*\]/);
  if (!m) return null;
  const [x0, y0, x1, y1] = m.slice(1).map(Number);
  return { width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}

/**
 * Renders an object container's content into an area.
 * @param {object} r Render context.
 * @param {object} file File record containing the container.
 * @param {number} row Row of Begin Object Container.
 * @param {{x: number, y: number, width: number|null, height: number|null, contentX: number,
 *   contentY: number, mappingOption: number|null, rotation: number}} area Object area (page units, absolute).
 * @param {{file: object, row: number}} source Field that placed the object (for links and messages).
 * @param {number} pdfPage PDF page or TIFF image to show (1-based).
 * @param {{x: number, y: number}|null} [resolution] Image Resolution (X'9A') of the including IOB, in dpi.
 * @param {{color: string, spec: object|null}|null} [defaultColor] Color Specification (X'4E') of the
 *   including IOB.
 * @param {{presentationSpace?: object|null, pageWidth?: number, pageHeight?: number}} [space]
 *   Presentation space of PDF and SVG: Object Container Presentation Space Size (X'9C') of the IOB, and
 *   for SVG the size of the including page or overlay in page units.
 * @returns {Promise<object[]>} Render items.
 */
async function renderContainerContent(r, file, row, area, source, pdfPage = 1, resolution = null, defaultColor = null, space = {}) {
  const c = await readContainer(file, row);
  // Metadata Objects are not presentation objects (MO:DCA "Metadata Objects in AFP").
  if (c.oid === OID_METADATA) return [];
  const base = { sourceField: source.row, fileId: source.file.id, objectRef: `${file.id}:${row}` };
  const unsupported = (reason) => {
    r.report({ severity: 'warning', code: 'unsupportedObject', fileId: source.file.id, offset: source.file.index.offset[source.row], params: { file: source.file.path, reason } });
    return [{ type: 'placeholder', rect: { x: area.x, y: area.y, width: area.width ?? 1440, height: area.height ?? 1440 }, reason, ...base }];
  };
  if (c.format === 'pdf') {
    const size = await pdfPageView(file, row, c.bytes, pdfPage, space.presentationSpace?.pdfSize);
    const w = size ? size.width * 20 : (area.width ?? 12240);
    const h = size ? size.height * 20 : (area.height ?? 15840);
    const place = placeInArea(area, w, h);
    // "PDF with Transparency" types: only what the page draws is foreground, the page itself is
    // transparent (MO:DCA registry); other PDF objects are drawn on an opaque white page.
    const transparent = c.oid === OID_PDF_TRANSPARENT || c.oid === OID_PDF_MULTIPAGE_TRANSPARENT;
    return [{ type: 'pdf', rect: place.rect, clip: place.clip, rotation: area.rotation ?? 0, pageNumber: pdfPage, ...(size?.box ? { box: size.box } : {}), ...(transparent ? { transparent } : {}), ...base }];
  }
  if (c.format === 'jpeg' || c.format === 'png' || c.format === 'gif' || c.format === 'tiff' || c.format === 'dib' || c.format === 'pcx') {
    // Multi-page TIFF: the Object Offset triplet X'5A' on the IOB selects the image (as for PDF).
    // Only the AFPC TIFF Subset uses an alpha sample as transparency (MO:DCA registry; "TIFF" and
    // "TIFF without Transparency" do not).
    const hdr = c.format === 'tiff' ? readTiff(c.bytes, pdfPage, { alpha: c.oid === OID_TIFF_SUBSET })
      : c.format === 'dib' ? readDib(c.bytes) : c.format === 'pcx' ? readPcx(c.bytes) : imageHeader(c.bytes, c.format);
    if (!hdr || !hdr.width) return unsupported(`${c.format.toUpperCase()} image could not be read`);
    if (hdr.error && !hdr.bilevel && !hdr.rgba && !hdr.tiles) return unsupported(hdr.error);
    // Image resolution: the Image Resolution triplet X'9A' on the IOB, else on the container's
    // CDD; else TIFF's own tags; JPEG, PNG and GIF resolutions inside the object are unreliable or
    // ignored (MO:DCA registry, AFPC JPEG Subset "Other Issues"): the device resolution is used.
    const given = resolution ?? await containerResolution(file, row);
    // TIFF, DIB and PCX carry their own resolution (DIB in pels per meter, PCX in dpi), if given.
    const own = c.format === 'tiff' || c.format === 'dib' || c.format === 'pcx';
    const xRes = given?.x ?? (own && hdr.xRes ? hdr.xRes : deviceResolution(r));
    const yRes = given?.y ?? (own && hdr.yRes ? hdr.yRes : deviceResolution(r));
    const place = placeInArea(area, hdr.width * 1440 / (xRes || 96), hdr.height * 1440 / (yRes || 96));
    // Default color (IOB X'4E', else the CDD's): bilevel images draw their points in it,
    // grayscale images are "grayscaled" in it (MO:DCA IOB, CDD); other images ignore it.
    const pixelSpace = imagePixelSpace(c.bytes, c.format);
    const color = defaultColor ?? await containerColor(file, row);
    const tint = color && (hdr.bilevel ? { imageColor: color.color } : pixelSpace === 'gray' ? { grayTint: color.color } : null);
    return [{ type: 'image', rect: place.rect, clip: place.clip, rotation: area.rotation ?? 0, imageRef: `${file.id}:${row}${c.format === 'tiff' && pdfPage > 1 ? `:${pdfPage}` : ''}`, colorSpace: c.format, pixelSpace,
      ...(tint ? { ...tint, ...colorSpecField(color.spec) } : {}), ...base }];
  }
  if (c.format === 'jpeg2000') {
    // JPEG 2000 (T311): drawn by pdf.js from a one-page image PDF (workspace getEmbeddedObjectBytes).
    const hdr = jpeg2000Header(c.bytes);
    if (!hdr || !hdr.width) return unsupported('JPEG 2000 image could not be read');
    const place = placeInArea(area, hdr.width * 1440 / hdr.xRes, hdr.height * 1440 / hdr.yRes);
    return [{ type: 'pdf', rect: place.rect, clip: place.clip, rotation: area.rotation ?? 0, pageNumber: 1, ...base }];
  }
  if (c.format === 'svg') {
    // AFPC SVG Subset (T360): presentation space from X'9C' on the IOB, else the SVG's absolute
    // width and height (1 px = 1/96 inch), else the including page or overlay (MO:DCA registry).
    const text = await svgText(c.bytes);
    if (text === null) return unsupported('SVG could not be read');
    const ps = space.presentationSpace;
    const given = ps?.width && ps?.height && ps.xUnits && ps.yUnits
      ? { width: ps.width * toPageUnits(ps.xBase, ps.xUnits), height: ps.height * toPageUnits(ps.yBase, ps.yUnits) } : null;
    const size = given ?? svgSize(text) ?? { width: space.pageWidth ?? area.width ?? 12240, height: space.pageHeight ?? area.height ?? 15840 };
    const place = placeInArea(area, size.width, size.height);
    return [{ type: 'image', rect: place.rect, clip: place.clip, rotation: area.rotation ?? 0, imageRef: `${file.id}:${row}`, colorSpace: 'svg',
      svgSize: { width: size.width / 15, height: size.height / 15 }, ...base }];
  }
  if (c.format === 'truetype') return []; // font resource, not drawn by itself
  return unsupported(`object container format not supported${c.oid ? ` (${c.oid})` : ''}`);
}

/**
 * The TrueType/OpenType fonts an SVG object uses: those mapped as secondary resources by Map Data
 * Resource fields in the container's object environment group (FQN X'DE', full font name), under
 * their family names, and those its font-family names name directly (as full font names).
 * @param {object} file File record.
 * @param {number} row Row of Begin Object Container.
 * @param {string} text SVG text.
 * @param {(name: string) => Promise<Uint8Array|null>} fontBytes Font bytes by full name.
 * @returns {Promise<{family: string, bytes: Uint8Array, weight: string, style: string}[]>} Fonts.
 */
async function svgFonts(file, row, text, fontBytes) {
  const out = [];
  const seen = new Set();
  const add = (family, bytes, names) => {
    const key = `${family}|${names?.subfamily ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    const sub = (names?.subfamily ?? '').toLowerCase();
    out.push({ family, bytes, weight: /bold|black|heavy/.test(sub) ? 'bold' : 'normal', style: /italic|oblique/.test(sub) ? 'italic' : 'normal' });
  };
  const oeg = childRows(file.index, row).find((c) => file.index.id[c] === 0xd3a8c7);
  const mapped = [];
  if (oeg !== undefined) {
    for (const c of childRows(file.index, oeg)) {
      if (file.index.id[c] !== 0xd3abc3) continue;
      for (const m of decodeMDR(await fieldData(file, c))) if (m.name) mapped.push(m.name);
    }
  }
  for (const name of mapped) {
    const bytes = await fontBytes(name);
    if (!bytes) continue;
    const names = readFontNames(bytes)[0];
    add(names?.family || name, bytes, names);
    if (names?.fullName && names.fullName !== names.family) add(names.fullName, bytes, null);
  }
  for (const family of svgFontFamilies(text)) {
    if (out.some((f) => f.family === family)) continue;
    const bytes = await fontBytes(family);
    if (bytes) add(family, bytes, null);
  }
  return out;
}

/**
 * Image Resolution triplet X'9A' on the Container Data Descriptor in the container's object
 * environment group, if any.
 * @param {object} file File record.
 * @param {number} row Row of Begin Object Container.
 * @returns {Promise<{x: number, y: number}|null>} Resolution in dpi.
 */
async function containerResolution(file, row) {
  return (await cddTriplets(file, row))?.imageResolution ?? null;
}

/**
 * Color Specification triplet X'4E' on the container's CDD: the default color of a bilevel or
 * grayscale image (MO:DCA CDD).
 * @param {object} file File record.
 * @param {number} row Row of Begin Object Container.
 * @returns {Promise<{color: string, spec: object|null}|null>} Color, or null.
 */
async function containerColor(file, row) {
  return specifiedColor((await cddTriplets(file, row))?.colorSpecification);
}

/**
 * Triplets of the Container Data Descriptor in the container's object environment group.
 * @param {object} file File record.
 * @param {number} row Row of Begin Object Container.
 * @returns {Promise<object|null>} Common triplet values, or null without a CDD.
 */
async function cddTriplets(file, row) {
  const oeg = childRows(file.index, row).find((c) => file.index.id[c] === 0xd3a8c7);
  if (oeg === undefined) return null;
  const cdd = childRows(file.index, oeg).find((c) => file.index.id[c] === 0xd3a692);
  if (cdd === undefined) return null;
  return readCommonTriplets((await fieldData(file, cdd)).subarray(12));
}

/**
 * Renders an object container placed directly on a page (with its own object area), or into a
 * given area (an image of a QR Code with Image bar code).
 * @param {object} r Render context.
 * @param {object} file File record.
 * @param {number} row Row of Begin Object Container.
 * @param {object} env Environment.
 * @param {{x: number, y: number}} origin Origin in page units.
 * @param {object|null} [areaOverride] Object area to use instead of the container's own.
 * @returns {Promise<object[]>} Render items.
 */
async function renderContainer(r, file, row, env, origin, areaOverride = null) {
  const area = (await readObjectArea(file, row, env, areaOverride)) ?? { x: 0, y: 0, width: null, height: null, contentX: 0, contentY: 0, mappingOption: null, rotation: 0 };
  return renderContainerContent(r, file, row, { ...area, x: origin.x + area.x, y: origin.y + area.y }, { file, row }, 1, null, null,
    { pageWidth: env.width, pageHeight: env.height });
}

/**
 * Renders an Include Object field: finds the named resource and places it.
 * @param {object} r Render context.
 * @param {object} file File record.
 * @param {number} row Row of Include Object.
 * @param {object} env Environment.
 * @param {{x: number, y: number}} origin Origin in page units.
 * @returns {Promise<object[]>} Render items.
 */
async function renderIncludeObject(r, file, row, env, origin) {
  const iob = decodeIOB(await fieldData(file, row));
  const type = OBJECT_TYPES[iob.objectType] ?? 'objectContainer';
  const fullName = iob.names?.[0x01] ?? null; // FQN X'01': the full name replaces the 8-character one
  const entry = await r.catalog.lookup(type, iob.name, r.lookupContext, fullName)
    ?? (type !== 'objectContainer' ? null : await r.catalog.lookup('truetypeFont', iob.name, r.lookupContext));
  const fx = iob.units ? toPageUnits(iob.units.xBase, iob.units.xUnits) : env.kx;
  const fy = iob.units ? toPageUnits(iob.units.yBase, iob.units.yUnits) : env.ky;
  const area = {
    x: iob.x * env.kx, y: iob.y * env.ky,
    width: iob.areaSize ? iob.areaSize.width * fx : null,
    height: iob.areaSize ? iob.areaSize.height * fy : null,
    contentX: iob.contentX === -1 ? 0 : iob.contentX * env.kx,
    contentY: iob.contentY === -1 ? 0 : iob.contentY * env.ky,
    rotation: iob.xRotation, mappingOption: iob.mappingOption ?? null,
  };
  if (!entry) {
    r.missing(type, iob.name, file);
    return [{ type: 'placeholder', rect: { x: origin.x + area.x, y: origin.y + area.y, width: area.width ?? 1440, height: area.height ?? 1440 }, reason: 'missingResource', resourceName: iob.name, resourceType: type, sourceField: row, fileId: file.id }];
  }
  const target = r.getFile(entry.fileId);
  // Color Specification X'4E' on the IOB: the initial color of the included page segment, text,
  // graphics or bar code, and the color of bilevel (and grayscale container) images (MO:DCA IOB).
  area.defaultColor = specifiedColor(iob.colorSpecification);
  // Without a Mapping Option triplet on the IOB, the object's own mapping applies (MO:DCA IOB semantics).
  area.mappingOption ??= (await readObjectArea(target, entry.beginRow, env))?.mappingOption ?? null;
  if (type === 'objectContainer') {
    const enc = encryptionOf(await fieldData(target, entry.beginRow));
    if (enc) return encryptedItems(r, target, entry.beginRow, env, origin, area, enc);
    return renderContainerContent(r, target, entry.beginRow, { ...area, x: origin.x + area.x, y: origin.y + area.y }, { file, row }, iob.pdfPage ?? 1,
      iob.imageResolution ?? null, area.defaultColor, { presentationSpace: iob.presentationSpace ?? null, pageWidth: env.width, pageHeight: env.height });
  }
  if (type === 'pageSegment' || type === 'overlay') {
    const segEnv = area.defaultColor && type === 'pageSegment' ? { ...env, defaultColor: area.defaultColor } : env;
    return renderContent(r, target, entry.beginRow, segEnv, { x: origin.x + area.x, y: origin.y + area.y }, 1);
  }
  const renderer = objectRendererFor(target.index.id[entry.beginRow]);
  if (!renderer) return [];
  return renderer(r, target, entry.beginRow, env, origin, area);
}

registerObjectRenderer(BOC, renderContainer);
registerObjectRenderer(IOB, renderIncludeObject);

/**
 * Returns the pixels or encoded bytes of an image in an object container for the viewer.
 * @param {object} file File record.
 * @param {number} row Row of Begin Object Container.
 * @param {number} [page] TIFF image (multi-page TIFF), starting at 1.
 * @param {((name: string) => Promise<Uint8Array|null>)|null} [fontBytes] Bytes of a TrueType/
 *   OpenType font resource by full name (SVG objects get the fonts they use embedded).
 * @returns {Promise<object>} `{ encodedBytes, mimeType }` (JPEG/PNG/GIF) or decoded TIFF pixels.
 */
export async function containerPixels(file, row, page = 1, fontBytes = null) {
  const c = await readContainer(file, row);
  if (c.format === 'tiff') {
    const t = readTiff(c.bytes, page, { alpha: c.oid === OID_TIFF_SUBSET });
    return { width: t.width, height: t.height, bilevel: t.bilevel, rgba: t.rgba, tiles: t.tiles, orientation: t.orientation };
  }
  if (c.format === 'svg') {
    let text = withoutSystemLanguage((await svgText(c.bytes)) ?? '');
    if (fontBytes) text = withSvgFonts(text, await svgFonts(file, row, text, fontBytes));
    return { encodedBytes: new TextEncoder().encode(text), mimeType: 'image/svg+xml' };
  }
  if (c.format === 'dib' || c.format === 'pcx') {
    const t = c.format === 'dib' ? readDib(c.bytes) : readPcx(c.bytes);
    return { width: t.width, height: t.height, bilevel: t.bilevel, rgba: t.rgba };
  }
  return { encodedBytes: c.bytes, mimeType: `image/${c.format}` };
}

export { BOC as BEGIN_OBJECT_CONTAINER };
