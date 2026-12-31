/**
 * Sheet model (FR-014, FR-018, FR-019, task T080, data-model "Sheet"): which pages are printed
 * on which side of which sheet of paper, with the print settings of each sheet.
 *
 * Rules: the active medium map changes at every Invoke Medium Map (IMM) in the document and
 * always starts a new sheet. Without a form definition, a default medium map is used (simplex,
 * one page per side). In duplex mode, pages alternate front/back; an odd final page leaves the
 * back side empty. N-up places several pages on one side at the page positions of the map
 * (partition = position number on the side). The back side of a tumble duplex sheet is turned
 * upside down (orientation 180) relative to the front; normal duplex keeps it upright.
 *
 * Forced duplex (the viewer's "Duplex" choice, FR-018): pages of simplex medium maps are paired
 * front/back in page order as if printed normal duplex, also across Invoke Medium Map, as long as
 * the number of pages per side stays the same. Sheets of duplex medium maps are built as above.
 * Such sheets keep their real duplex mode ('simplex') and are marked `forced`.
 */

import { DEFAULT_MEDIUM_MAP } from './formdef.js';

/**
 * @typedef {object} Sheet
 * @property {number} number Sheet number (1-based).
 * @property {{placements: {pageNumber: number, x: number, y: number, rotation: number, partition: number}[],
 *   orientation: 0|180}} front Front side.
 * @property {{placements: {pageNumber: number, x: number, y: number, rotation: number, partition: number}[],
 *   orientation: 0|180}|null} back Back side (duplex only; orientation 180 for tumble).
 * @property {string|null} mediumMap Name of the medium map.
 * @property {'simplex'|'normal'|'tumble'} duplex Duplex mode.
 * @property {number|null} inputBin Paper tray.
 * @property {number|null} outputBin Output bin.
 * @property {string|null} mediaType Media type.
 * @property {string[]} mediumOverlays Overlays on the front side (and on the back unless the back
 *   side names its own, `back.mediumOverlays`: the second MMC of a duplex copy subgroup pair).
 * @property {string|null} mediumPfo Medium preprinted form overlay of the front side (back:
 *   `back.mediumPfo`); applied last with formblend, it replaces the pages' PMC preprinted forms.
 * @property {{front: boolean, back: boolean}} constantForms Sides that show only medium overlays
 *   (MMC X'F9').
 * @property {{front: number[], back: number[]}} suppressions Active text suppression local IDs
 *   per side (MMC X'F3').
 * @property {object} controls Further MMC controls (jog, quality, cuts, constant forms, set-up ID).
 * @property {number} copies Copies printed of the sheet (medium map copy groups).
 * @property {{operation: string, edge: string|null, count: number}[]} finishing Finishing operations.
 * @property {number} nUp Pages per side.
 * @property {{x: number, y: number, rotation: 0|90|270}} mediumFrame Origin and turn of the medium
 *   presentation space on each side; the medium overlays lie in it (see mediumFrame).
 * @property {boolean} forced True when a simplex sheet was given a back side by forced duplex; its
 *   back side then carries the medium overlays of its own page's map (`back.mediumOverlays`).
 */

/**
 * The sheets of a document in compact form (T230): mass output has hundreds of thousands of
 * sheets, so the model keeps a few numbers per sheet and per page and builds a Sheet object only
 * when one is asked for (`sheet(number)`). The pages of a sheet are consecutive: sheet n holds
 * pages `firstPage[n − 1]` up to `firstPage[n] − 1`.
 */
export class SheetModel {
  /**
   * @param {number} pageCount Number of pages.
   * @param {object[]} maps Medium maps used (by index).
   */
  constructor(pageCount, maps) {
    this.pageCount = pageCount;
    this.maps = maps;
    this.count = 0;
    /** Sheet number of each page (index 0 unused). */
    this.sheetOfPage = new Int32Array(pageCount + 1);
    /** Medium map (index into `maps`) of each page. */
    this.mapOfPage = new Uint16Array(pageCount + 1);
    /** First page of each sheet, plus pageCount + 1 at the end. */
    this.firstPage = new Int32Array(pageCount + 1);
    /** Per sheet: 1 for forced duplex. */
    this.forced = new Uint8Array(pageCount);
  }

  /**
   * Builds one sheet.
   * @param {number} number Sheet number (1-based).
   * @returns {Sheet|null} Sheet, or null outside the document.
   */
  sheet(number) {
    if (!(number >= 1 && number <= this.count)) return null;
    const first = this.firstPage[number - 1];
    const last = this.firstPage[number] - 1;
    const map = this.maps[this.mapOfPage[first]];
    const forced = this.forced[number - 1] === 1;
    const perSide = Math.max(1, map.nUp);
    const sides = map.duplex === 'simplex' && !forced ? 1 : 2;
    const sheet = {
      number,
      front: { placements: [], orientation: 0 },
      back: sides === 2 ? {
        placements: [], orientation: map.duplex === 'tumble' ? 180 : 0,
        ...(forced ? {} : { mediumOverlays: [...(map.backMediumOverlays ?? map.mediumOverlays)], mediumPfo: map.backMediumPfo ?? map.mediumPfo ?? null }),
      } : null,
      mediumMap: map.name, duplex: map.duplex, inputBin: map.inputBin, outputBin: map.outputBin, mediaType: map.mediaType,
      mediumOverlays: [...map.mediumOverlays], mediumPfo: map.mediumPfo ?? null, mediumSize: map.mediumSize, forced,
      copies: map.copies ?? 1, finishing: [...(map.finishing ?? [])], nUp: perSide, mediumFrame: mediumFrame(map, perSide),
      constantForms: { ...(map.constantForms ?? { front: false, back: false }) },
      suppressions: { front: [...(map.suppressions?.front ?? [])], back: [...(map.suppressions?.back ?? [])] },
      controls: { ...(map.controls ?? {}) },
    };
    for (let page = first; page <= last; page++) {
      const slot = page - first;
      const pageMap = this.maps[this.mapOfPage[page]];
      const groups = pageMap.pagePositions.length ? pageMap.pagePositions : [{ x: 0, y: 0, rotation: 0, side: 'front' }];
      let group;
      let back;
      let partition;
      if (perSide > 1 && isExplicit(pageMap)) {
        // Explicit N-up placement: consecutive pages use consecutive repeating groups, each
        // naming its partition and sheet side (MO:DCA PGP SHside X'10'–X'41').
        group = groups[slot % groups.length];
        back = group.side === 'back';
        partition = Math.min(perSide, Math.max(1, group.partition));
      } else if (perSide > 1) {
        // Default N-up placement: consecutive partitions; one repeating group per side gives the
        // offset and orientation of every page on that side.
        back = Math.floor(slot / perSide) === 1;
        const front = groups.find((g) => g.side !== 'back') ?? groups[0];
        group = back ? (groups.find((g) => g.side === 'back') ?? front) : front;
        partition = (slot % perSide) + 1;
      } else {
        // 1-up: one repeating group for the front side, for duplex one more for the back side, in
        // either order (MO:DCA PGP semantics; code review on 2.0.6 finding 03).
        back = slot === 1;
        const front = groups.find((g) => g.side !== 'back') ?? groups[0];
        group = back ? (groups.find((g) => g.side === 'back') ?? front) : front;
        partition = 1;
      }
      const side = back && sheet.back ? sheet.back : sheet.front;
      if (forced && side === sheet.back) side.mediumOverlays ??= [...pageMap.mediumOverlays];
      const place = partitionPlacement(pageMap, perSide, partition, group);
      side.placements.push({ pageNumber: page, x: place.x, y: place.y, rotation: place.rotation, partition,
        partitionOrigin: place.partitionOrigin, groupOffset: { x: group.x, y: group.y },
        flags: group.flags ?? 0, pmcId: group.pmcId ?? null });
    }
    return sheet;
  }

  /**
   * Sheets that come out of the printer: each sheet times the copies of its medium map.
   * @returns {number} Printed sheets.
   */
  printedSheets() {
    let n = 0;
    for (let s = 0; s < this.count; s++) n += this.maps[this.mapOfPage[this.firstPage[s]]].copies ?? 1;
    return n;
  }

  /**
   * Medium maps in use with their page and sheet counts.
   * @returns {{name: string|null, pages: number, sheets: number}[]} In order of first use.
   */
  mapUsage() {
    const pages = new Array(this.maps.length).fill(0);
    const sheets = new Array(this.maps.length).fill(0);
    for (let p = 1; p <= this.pageCount; p++) pages[this.mapOfPage[p]]++;
    for (let s = 0; s < this.count; s++) sheets[this.mapOfPage[this.firstPage[s]]]++;
    return this.maps.map((m, i) => ({ name: m.name, pages: pages[i], sheets: sheets[i] }));
  }

  /**
   * The layout the page viewer needs, as typed arrays (sent to the viewer instead of all sheets).
   * @returns {{count: number, firstPage: Int32Array, hasBack: Uint8Array}} Sheets: first page of
   *   each (plus pageCount + 1 at the end) and whether a page is on its back side.
   */
  layout() {
    const hasBack = new Uint8Array(this.count);
    for (let n = 1; n <= this.count; n++) {
      const first = this.firstPage[n - 1];
      const map = this.maps[this.mapOfPage[first]];
      const sides = map.duplex === 'simplex' && !this.forced[n - 1] ? 1 : 2;
      const pages = this.firstPage[n] - first;
      if (sides === 2 && map.nUp > 1 && isExplicit(map)) {
        // Explicit N-up: a page is on the back when its repeating group says so (test report 8
        // finding 18, code review F-18); the groups are used in order, as in sheet().
        const groups = map.pagePositions;
        let back = false;
        for (let k = 0; k < pages && !back; k++) back = groups[k % groups.length].side === 'back';
        hasBack[n - 1] = back ? 1 : 0;
      } else {
        hasBack[n - 1] = sides === 2 && pages > Math.max(1, map.nUp) ? 1 : 0;
      }
    }
    return { count: this.count, firstPage: this.firstPage.slice(0, this.count + 1), hasBack };
  }
}

/**
 * Tells whether a medium map uses explicit N-up page placement (PGP SHside with a partition).
 * @param {{pagePositions: {partition?: number}[]}} map Medium map.
 * @returns {boolean} True for explicit placement.
 */
function isExplicit(map) {
  return map.pagePositions.some((g) => (g.partition ?? 0) > 0);
}

/**
 * Where the medium presentation space lies on a sheet side: its origin and the direction of its Xm
 * axis. With 2-up and 3-up it is turned by 90° (MO:DCA Figures 62 and 63: counterclockwise for
 * Portrait, Reverse Portrait and Portrait 90, clockwise for Landscape, Reverse Landscape and
 * Landscape 90), else it is the side as it is. Medium overlays start at this origin and are
 * parallel to its axes (IPDS "Overlay Command-Set Commands").
 * @param {{mediumSize: {width: number, height: number}|null, mediumOrientation?: number}} map Medium map.
 * @param {number} n Partitions per side.
 * @returns {{x: number, y: number, rotation: 0|90|270}} Origin and clockwise turn on the sheet side.
 */
export function mediumFrame(map, n) {
  const { width = 0, height = 0 } = map.mediumSize ?? {};
  if ((n !== 2 && n !== 3) || !width || !height) return { x: 0, y: 0, rotation: 0 };
  return [0x00, 0x02, 0x04].includes(map.mediumOrientation ?? 0) ? { x: 0, y: height, rotation: 270 } : { x: width, y: 0, rotation: 90 };
}

/**
 * Places a page in its N-up partition (MO:DCA "N-up Presentation", Figure 21, Figures 61–64).
 * The medium is divided into N equal partitions. With 1-up and 4-up the partitions use the
 * medium presentation space as it is (4-up: two by two, numbered along Xm first); with 2-up and
 * 3-up the medium presentation space is turned by 90° (see mediumFrame) and its longer axis is
 * divided, numbered from the origin. The PGP offset is measured from the partition
 * origin, the page orientation from the (turned) Xm axis. Cut-sheet media; continuous forms are
 * partitioned the same way here.
 * @param {{mediumSize: {width: number, height: number}|null, mediumOrientation?: number}} map Medium map.
 * @param {number} n Partitions per side.
 * @param {number} partition Partition number (1-based).
 * @param {{x: number, y: number, rotation?: number}} group PGP repeating group.
 * @returns {{x: number, y: number, rotation: number, partitionOrigin: {x: number, y: number}}}
 *   Page origin and rotation on the sheet side, and the partition origin there.
 */
export function partitionPlacement(map, n, partition, group) {
  const W = map.mediumSize?.width ?? 0;
  const H = map.mediumSize?.height ?? 0;
  if (n <= 1 || !W || !H) {
    return { x: group.x, y: group.y, rotation: group.rotation ?? 0, partitionOrigin: { x: 0, y: 0 } };
  }
  const frame = mediumFrame(map, n);
  const turned = frame.rotation !== 0;
  // Frame of the partitions: the medium presentation space, or for 2-up and 3-up the space
  // turned by 90° (its Xm extent is then the medium's height).
  const fw = turned ? H : W;
  const fh = turned ? W : H;
  let px = 0;
  let py = 0;
  if (n === 4) {
    px = ((partition - 1) % 2) * (fw / 2);
    py = Math.floor((partition - 1) / 2) * (fh / 2);
  } else if (fw >= fh) {
    px = (partition - 1) * (fw / n);
  } else {
    py = (partition - 1) * (fh / n);
  }
  const toSheet = (xm, ym) => (!turned ? [xm, ym] : frame.rotation === 270 ? [ym, H - xm] : [W - ym, xm]);
  const [x, y] = toSheet(px + group.x, py + group.y);
  const [ox, oy] = toSheet(px, py);
  return { x, y, rotation: (frame.rotation + (group.rotation ?? 0)) % 360, partitionOrigin: { x: ox, y: oy } };
}

/**
 * Builds the sheet model of a document.
 * @param {number} pageCount Number of pages.
 * @param {(string|null)[]} mapNameByPage Medium map name invoked before each page (index 0 = page 1),
 *   null where no IMM precedes the page.
 * @param {Set<number>} newSheetBefore Page numbers that an IMM directly precedes (start a new sheet).
 * @param {{mediumMaps: Map<string, object>, first: object|null}|null} formdef Form definition, or null.
 * @param {{forceDuplex?: boolean}} [options] forceDuplex: pair the pages of simplex medium maps
 *   front/back (see above).
 * @returns {SheetModel} Sheets.
 */
export function buildSheetModel(pageCount, mapNameByPage, newSheetBefore, formdef, { forceDuplex = false } = {}) {
  const maps = [];
  const mapIndex = new Map();
  const model = new SheetModel(pageCount, maps);
  let current = null;
  let slot = 0;
  const mapFor = (name) => (name && formdef?.mediumMaps.get(name)) || formdef?.first || DEFAULT_MEDIUM_MAP;
  for (let page = 1; page <= pageCount; page++) {
    const map = mapFor(mapNameByPage[page - 1]);
    if (!mapIndex.has(map)) {
      mapIndex.set(map, maps.length);
      maps.push(map);
    }
    const perSide = Math.max(1, map.nUp);
    const forced = forceDuplex && map.duplex === 'simplex';
    const sides = map.duplex === 'simplex' && !forced ? 1 : 2;
    // With explicit N-up placement a sheet takes one page per repeating group.
    const capacity = perSide > 1 && isExplicit(map) ? map.pagePositions.length : perSide * sides;
    const continues = current && slot < capacity && (forced
      ? current.forced && current.perSide === perSide
      : !newSheetBefore.has(page) && current.map === map);
    if (!continues) {
      model.firstPage[model.count] = page;
      model.forced[model.count] = forced ? 1 : 0;
      model.count++;
      current = { map, forced, perSide };
      slot = 0;
    }
    model.mapOfPage[page] = mapIndex.get(map);
    model.sheetOfPage[page] = model.count;
    slot++;
  }
  model.firstPage[model.count] = pageCount + 1;
  return model;
}

/**
 * Builds the sheets of a document as objects (all at once; for small documents and tests, see
 * buildSheetModel).
 * @param {number} pageCount Number of pages.
 * @param {(string|null)[]} mapNameByPage Medium map name invoked before each page.
 * @param {Set<number>} newSheetBefore Page numbers that an IMM directly precedes.
 * @param {{mediumMaps: Map<string, object>, first: object|null}|null} formdef Form definition, or null.
 * @param {{forceDuplex?: boolean}} [options] forceDuplex.
 * @returns {{sheets: Sheet[], sheetOfPage: number[]}} Sheets and the sheet number of each page.
 */
export function buildSheets(pageCount, mapNameByPage, newSheetBefore, formdef, options = {}) {
  const model = buildSheetModel(pageCount, mapNameByPage, newSheetBefore, formdef, options);
  const sheets = [];
  for (let n = 1; n <= model.count; n++) sheets.push(model.sheet(n));
  return { sheets, sheetOfPage: [...model.sheetOfPage] };
}

/**
 * Returns the print information of a sheet (FR-019); null means "not specified".
 * @param {Sheet} sheet Sheet.
 * @returns {{duplex: string, inputBin: number|null, outputBin: number|null, mediaType: string|null,
 *   mediumMap: string|null}} Print information.
 */
export function printInfoOf(sheet) {
  return { duplex: sheet.duplex, inputBin: sheet.inputBin, outputBin: sheet.outputBin, mediaType: sheet.mediaType, mediumMap: sheet.mediumMap };
}
