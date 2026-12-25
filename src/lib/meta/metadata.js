/**
 * File-level metadata (FR-038, FR-039): XMP packets and color management of one file.
 *
 * XMP comes from Metadata Objects (object containers with object type OID 1.3.18.0.4.1.1.67,
 * MO:DCA "Metadata Objects in AFP") and from XMP embedded in data objects: JPEG APP1
 * "http://ns.adobe.com/xap/1.0/" segments, PNG iTXt "XML:com.adobe.xmp" chunks, the TIFF tag 700
 * (XMP Specification Part 3) and uncompressed XMP packets in PDF files.
 *
 * Color management: Color Management Resources (object type OID 1.3.18.0.4.1.1.57) with the
 * pages, objects or documents that map them (Map Data Resource with a CMR Descriptor X'91'), and
 * ICC profiles inside CMRs and inside JPEG, PNG and TIFF data objects.
 */

import { fieldData, childRows } from '../modca/access.js';
import { decodeBeginName, encryptionOf } from '../modca/structures.js';
import { parseTriplets } from '../modca/registry/triplets.js';
import { readContainer, containerFormat } from '../objcontainer/object-container.js';
import { loadCodePage, decode } from '../codepages/index.js';
import { parseXmp, readMetadataObject, decodeXmlBytes, inflate } from './xmp.js';
import { parseTagging, resolveTagging } from './afp-tagging.js';
import { parseIccProfile, embeddedProfile, jpegSegments, pngChunks, tiffTag } from './icc.js';
import { parseCmr, PROCESSING_MODES, SCOPES } from './cmr.js';
import { OID_CMR, OID_METADATA } from '../objcontainer/object-types.js';
import { enclosingPage, beginName, inheritedCodePage, codePageOf, logicalData, isContinuation, BRS, BDT, BMO } from './owner.js';

const BOC = 0xd3a892;
const OCD = 0xd3ee92;
const MDR = 0xd3abc3;
const PPO = 0xd3adc3;
const BOG = 0xd3a8c7;
const BRG = 0xd3a8c6;

/**
 * What a Metadata Object belongs to, by the Begin field it directly follows or lies in (MO:DCA
 * "Metadata Objects in AFP": print file, document, page group, page, overlay, form map, medium
 * map and the data objects).
 */
const MO_OWNERS = new Map([
  [0xd3a8a5, 'printFile'], [BRG, 'printFile'], [BDT, 'document'], [0xd3a8ad, 'pageGroup'], [0xd3a8af, 'page'],
  [BMO, 'overlay'], [0xd3a8cd, 'formMap'], [0xd3a8cc, 'mediumMap'], [0xd3a8eb, 'barCode'],
  [0xd3a8bb, 'graphics'], [0xd3a8fb, 'image'], [0xd3a89b, 'text'], [BOC, 'objectContainer'], [BRS, 'resource'],
]);

/**
 * Names the owner of a Metadata Object. A Metadata Object in a Begin Resource directly in the
 * print file's resource group belongs to the print file (MO:DCA: in AFP environments each object
 * of that group is wrapped in BRS/ERS).
 * @param {object} file File record.
 * @param {number} row Row of the Metadata Object's Begin Object Container.
 * @returns {Promise<{ownerType: string, ownerRef: number|null, ownerName: string|null, pageNumber: number|null}>}
 *   Owner.
 */
async function metadataOwner(file, row) {
  const { index } = file;
  let parent = index.parent[row];
  if (parent >= 0 && index.id[parent] === BRS && index.parent[parent] >= 0 && index.id[index.parent[parent]] === BRG) parent = index.parent[parent];
  if (parent < 0) return { ownerType: 'file', ownerRef: null, ownerName: null, pageNumber: null };
  return {
    ownerType: MO_OWNERS.get(index.id[parent]) ?? 'object',
    ownerRef: parent,
    ownerName: (await beginName(file, parent)).trim() || null,
    pageNumber: enclosingPage(file, row)?.pageNumber ?? null,
  };
}
const IMAGE_FORMATS = new Set(['jpeg', 'png', 'tiff']);

/**
 * Describes one object container: name, resource name, OID and data format.
 * @param {object} file File record.
 * @param {number} row Row of its Begin Object Container.
 * @returns {Promise<{row: number, name: string, resourceName: string, oid: string|null, format: string,
 *   encryption: object|null}>} The container (the format is recognized from the first data field;
 *   encryption from the Encrypted Object triplet, see encryptionOf).
 */
async function containerAt(file, row) {
  const { index } = file;
  // All segments of a segmented Begin field (code review on 2.0.6 finding 01).
  const data = await logicalData(file, row);
  const begin = decodeBeginName(data, 8);
  const parent = index.parent[row];
  const resourceName = parent >= 0 && index.id[parent] === BRS ? await beginName(file, parent) : begin.name;
  const first = childRows(index, row).find((r) => index.id[r] === OCD);
  const head = first === undefined ? new Uint8Array(0) : await fieldData(file, first);
  return { row, name: begin.name, resourceName, oid: begin.oid, format: containerFormat(head, begin.oid), encryption: encryptionOf(data) };
}

/**
 * Lists the object containers of a file.
 * @param {object} file File record.
 * @returns {Promise<object[]>} Containers in file order (see containerAt).
 */
async function containers(file) {
  const out = [];
  for (let row = 0; row < file.index.count; row++) {
    // Later segments of a segmented Begin are part of the first one.
    if (file.index.id[row] === BOC && !isContinuation(file.index, row)) out.push(await containerAt(file, row));
  }
  return out;
}

/**
 * Finds the first occurrence of a byte pattern.
 * @param {Uint8Array} d Data.
 * @param {string} text ASCII pattern.
 * @param {number} [from] Start position.
 * @returns {number} Position, or −1.
 */
function indexOfText(d, text, from = 0) {
  const p = Array.from(text, (c) => c.charCodeAt(0));
  outer: for (let i = d.indexOf(p[0], from); i >= 0 && i + p.length <= d.length; i = d.indexOf(p[0], i + 1)) {
    for (let k = 1; k < p.length; k++) if (d[i + k] !== p[k]) continue outer;
    return i;
  }
  return -1;
}

/**
 * Extracts the XMP packet of a data object.
 * @param {Uint8Array} d Object data.
 * @param {string} format Data format.
 * @returns {Promise<string|null>} XMP text, or null.
 */
async function embeddedXmp(d, format) {
  if (format === 'jpeg') {
    const ns = 'http://ns.adobe.com/xap/1.0/\0';
    const seg = jpegSegments(d).find((s) => s.marker === 0xe1 && String.fromCharCode(...s.data.subarray(0, ns.length)) === ns);
    return seg ? decodeXmlBytes(seg.data.subarray(ns.length)) : null;
  }
  if (format === 'png') {
    for (const c of pngChunks(d)) {
      if (c.type !== 'iTXt' || String.fromCharCode(...c.data.subarray(0, 18)) !== 'XML:com.adobe.xmp\0') continue;
      let pos = 18;
      const compressed = c.data[pos] === 1;
      pos += 2;
      pos = c.data.indexOf(0, pos) + 1; // language tag
      pos = c.data.indexOf(0, pos) + 1; // translated keyword
      const text = c.data.subarray(pos);
      return new TextDecoder('utf-8').decode(compressed ? await inflate(text, 'deflate') : text);
    }
    return null;
  }
  if (format === 'tiff') {
    const tag = tiffTag(d, 700);
    return tag ? decodeXmlBytes(tag) : null;
  }
  if (format === 'pdf') {
    const start = indexOfText(d, '<x:xmpmeta');
    if (start < 0) return null;
    const end = indexOfText(d, '</x:xmpmeta>', start);
    return end < 0 ? null : decodeXmlBytes(d.subarray(start, end + 12));
  }
  return null;
}

/**
 * Reads the XMP packet of one object container: a Metadata Object, or XMP embedded in a JPEG,
 * PNG, TIFF or PDF object.
 * @param {object} file File record.
 * @param {object} c Container (containerAt).
 * @param {(d: object) => void} report Records a diagnostic.
 * @returns {Promise<object|null>} Data-model XmpPacket, or null when the container has none.
 */
async function containerXmp(file, c, report) {
  const fail = (reason) => report({ severity: 'warning', code: 'decodeFailed', fileId: file.id, offset: file.index.offset[c.row], params: { file: file.path, reason } });
  let entry = null;
  if (c.oid === OID_METADATA && c.encryption) {
    // Encrypted Metadata Object: not decrypted; its alternate text (X'EA') is shown instead.
    const owner = await metadataOwner(file, c.row);
    entry = { ...owner, name: c.name, source: 'metadataObject', format: null, compression: null, rawText: '', properties: [],
      encrypted: true, alternateText: c.encryption.alternate?.text || null };
  } else if (c.oid === OID_METADATA) {
    const owner = await metadataOwner(file, c.row);
    try {
      const mo = await readMetadataObject((await readContainer(file, c.row)).bytes);
      const parsed = mo.format === 'XMP' ? parseXmp(mo.rawText, (d) => fail(d.params.reason)) : { rawText: mo.rawText, properties: [] };
      entry = { ...owner, name: mo.name, source: 'metadataObject', format: mo.format, compression: mo.compression, ...parsed };
      if (mo.format === 'AFPT') {
        // AFP Tagging (AFPC-0018): the logical structure with its pointers resolved to the pages.
        try {
          const tagging = parseTagging(mo.rawText);
          await resolveTagging(file, c.row, tagging, (r) => enclosingPage(file, r)?.pageNumber ?? null);
          entry.tagging = { ...tagging, fileId: file.id };
        } catch (e) {
          entry.error = `AFP tagging: ${e.message}`;
          fail(entry.error);
        }
      }
    } catch (e) {
      const error = `metadata object: ${e.message}`;
      fail(error);
      // A readable header (e.g. schema-informed EXI or damaged data) still names the object;
      // its name may be empty (MONameLength 0), which stays empty (M3). Only without a readable
      // header does the container name stand in.
      const h = e.header;
      entry = { ...owner, name: h ? h.name : c.name, source: 'metadataObject', format: h?.format ?? null, compression: h?.compression ?? null, rawText: '', properties: [], error };
    }
  } else if (!c.encryption && (IMAGE_FORMATS.has(c.format) || c.format === 'pdf')) {
    const text = await embeddedXmp((await readContainer(file, c.row)).bytes, c.format);
    if (text !== null) {
      entry = {
        ownerType: 'object', ownerRef: c.row, ownerName: c.resourceName, pageNumber: enclosingPage(file, c.row)?.pageNumber ?? null,
        name: c.resourceName, source: c.format, format: 'XMP', compression: 'NONE', ...parseXmp(text, (d) => fail(d.params.reason)),
      };
    }
  }
  return entry ? { index: c.row, ...entry } : null;
}

/**
 * Reads all XMP packets of a file.
 * @param {object} file File record.
 * @param {(d: object) => void} report Records a diagnostic.
 * @returns {Promise<object[]>} Data-model XmpPacket objects with owner, name, source, format,
 *   compression, rawText and properties.
 */
export async function readXmpPackets(file, report) {
  const out = [];
  for (const c of await containers(file)) {
    const packet = await containerXmp(file, c, report);
    if (packet) out.push(packet);
  }
  return out;
}

/**
 * Reads the XMP packets that belong to a structured field:
 * - the field is an object container's Begin field or lies in it (a Metadata Object, or XMP
 *   embedded in a JPEG, PNG, TIFF or PDF object);
 * - the Metadata Objects of the object the field begins (MO:DCA: they directly follow its Begin
 *   field, Active Environment Group, Object Environment Group or TLEs), also those wrapped in
 *   Begin Resource in a resource group;
 * - for a Begin Resource, those of the object container it wraps.
 * @param {object} file File record.
 * @param {number} row Row of the field.
 * @param {(d: object) => void} report Records a diagnostic.
 * @returns {Promise<object[]>} Data-model XmpPacket objects, in file order.
 */
export async function readFieldXmp(file, row, report) {
  const { index } = file;
  if (row < 0 || row >= index.count) return [];
  const isMo = async (r) => index.id[r] === BOC && !isContinuation(index, r) && decodeBeginName(await logicalData(file, r), 8).oid === OID_METADATA;
  const rows = new Set();
  const addMos = async (owner) => {
    for (const r of childRows(index, owner)) {
      if (await isMo(r)) rows.add(r);
      // Print file level: Metadata Objects wrapped in Begin Resource in the resource group.
      else if (index.id[owner] === BRG && index.id[r] === BRS) for (const inner of childRows(index, r)) if (await isMo(inner)) rows.add(inner);
    }
  };
  if (index.id[row] === BOC) rows.add(row);
  else if (index.parent[row] >= 0 && index.id[index.parent[row]] === BOC) rows.add(index.parent[row]);
  await addMos(row);
  if (index.id[row] === BRS) {
    for (const r of childRows(index, row)) {
      if (index.id[r] !== BOC) continue;
      rows.add(r);
      await addMos(r);
    }
  }
  const out = [];
  for (const r of [...rows].sort((x, y) => x - y)) {
    const packet = await containerXmp(file, await containerAt(file, r), report);
    if (packet) out.push(packet);
  }
  return out;
}

/**
 * Reads the CMR mappings of the Map Data Resource and Preprocess Presentation Object fields of a file.
 * @param {object} file File record.
 * @returns {Promise<{row: number, name: string, processingMode: string, scope: {level: string, ref: (number|string|null)}}[]>}
 *   Mappings in file order.
 */
async function cmrMappings(file) {
  const { index } = file;
  const out = [];
  for (let row = 0; row < index.count; row++) {
    // Map Data Resource (triplets after the group length), and Preprocess Presentation Object
    // (triplets after the 12-byte fixed part; a CMR is an FQN X'DE' directly followed by its
    // X'91' descriptor, other FQNs name the object; ACMA "Color Management Resources", T426).
    const isPpo = index.id[row] === PPO;
    if (index.id[row] !== MDR && !isPpo) continue;
    const d = await fieldData(file, row);
    const inherited = await inheritedCodePage(file, row);
    for (let pos = 0; pos + 2 <= d.length;) {
      const len = (d[pos] << 8) | d[pos + 1];
      if (len < 2) break;
      let cp = inherited;
      let name = null;
      let descriptor = null;
      const found = [];
      for (const t of parseTriplets(d.subarray(pos + (isPpo ? 12 : 2), pos + len))) {
        const body = t.raw.subarray(2);
        if (t.id === 0x01 && t.decoded) cp = codePageOf(t.decoded);
        else if (t.id === 0x02 && (body[0] === 0xde || body[0] === 0xee) && body[1] === 0x00) { name = { bytes: body.subarray(2), cp: cp?.id ?? 'ebcdic-500' }; continue; }
        else if (t.id === 0x91 && body.length >= 3) {
          if (name) found.push({ name, mode: body[1], scope: body[2] });
          else if (!isPpo) descriptor = { mode: body[1], scope: body[2] };
        }
        if (isPpo) name = null;
      }
      // In an MDR group the descriptor may also come before the name.
      if (!isPpo && !found.length && name && descriptor) found.push({ name, ...descriptor });
      for (const m of found) {
        await loadCodePage(m.name.cp);
        out.push({
          row, name: decode(m.name.cp, m.name.bytes),
          processingMode: PROCESSING_MODES[m.mode] ?? null,
          scope: { level: SCOPES[m.scope] ?? null, ref: await scopeRef(file, row, SCOPES[m.scope]) },
        });
      }
      pos += len;
    }
  }
  return out;
}

/**
 * Names what a CMR mapped by a Map Data Resource applies to: the page number for pages, else the
 * name of the overlay, object or document whose environment group holds the field.
 * @param {object} file File record.
 * @param {number} row Map Data Resource row.
 * @param {string|undefined} level Scope level.
 * @returns {Promise<number|string|null>} Reference.
 */
async function scopeRef(file, row, level) {
  const { index } = file;
  if (level === 'page') {
    const page = enclosingPage(file, row);
    if (page) return page.pageNumber;
    for (let r = index.parent[row]; r >= 0; r = index.parent[r]) if (index.id[r] === BMO) return beginName(file, r);
    return null;
  }
  const wanted = level === 'object' ? BOG : level === 'document' ? BDT : null;
  for (let r = index.parent[row]; r >= 0; r = index.parent[r]) {
    if (index.id[r] === wanted) return beginName(file, level === 'object' ? index.parent[r] : r);
  }
  return null;
}

/**
 * Reads the color management resources and ICC profiles of a file.
 * @param {object} file File record.
 * @param {(d: object) => void} report Records a diagnostic.
 * @returns {Promise<{cmrs: object[], profiles: object[]}>} Data-model ColorManagementResource
 *   and IccProfile objects.
 */
export async function readColorManagement(file, report) {
  const cmrs = [];
  const profiles = [];
  const imageProfiles = [];
  for (const c of await containers(file)) {
    if (c.oid === OID_CMR) {
      const parsed = parseCmr((await readContainer(file, c.row)).bytes);
      if (!parsed) {
        report({ severity: 'warning', code: 'decodeFailed', fileId: file.id, offset: file.index.offset[c.row], params: { file: file.path, reason: 'color management resource without CMR header' } });
        continue;
      }
      cmrs.push({ index: c.row, resourceName: c.resourceName, available: true, ...parsed, processingMode: null, scope: null, scopes: [] });
    } else if (IMAGE_FORMATS.has(c.format)) {
      const icc = parseIccProfile(await embeddedProfile((await readContainer(file, c.row)).bytes, c.format));
      if (icc) imageProfiles.push({ name: c.resourceName, ...icc, source: { kind: 'object', resourceName: c.resourceName, index: c.row } });
    }
  }
  const strip = (s) => s.replace(/[@ ]+$/, '');
  for (const m of await cmrMappings(file)) {
    let cmr = cmrs.find((x) => x.name === m.name) ?? cmrs.find((x) => strip(x.name) === strip(m.name));
    if (!cmr) {
      // Mapped but not in this file (resident or in another resource library).
      cmr = { index: null, resourceName: null, available: false, name: m.name, alias: strip(m.name.slice(0, 8)), cmrType: m.name.slice(8, 10), version: strip(m.name.slice(10, 17)), fields: [], tags: [], comment: null, profileFilename: null, iccSubset: null, iccProfile: null, processingMode: null, scope: null, scopes: [] };
      cmrs.push(cmr);
    }
    cmr.scopes.push({ ...m.scope, processingMode: m.processingMode, mapRef: m.row });
    if (!cmr.scope) Object.assign(cmr, { scope: m.scope, processingMode: m.processingMode });
  }
  for (const cmr of cmrs) {
    if (cmr.iccProfile) profiles.push({ name: cmr.profileFilename ?? cmr.alias, ...cmr.iccProfile, source: { kind: 'cmr', resourceName: cmr.resourceName, index: cmr.index } });
  }
  profiles.push(...imageProfiles);
  return { cmrs, profiles };
}

