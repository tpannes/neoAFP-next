/**
 * Checks whether a copied page keeps PDF/A-2b (ISO 19005-2, 6.1 and 6.2; section numbers are those of it;
 * after afpkit, crates/afpkit-afp/src/objcontainer/present/archive.rs). What is not known to be allowed is
 * refused. Rules that every copy keeps by the way it is made and written are not checked here.
 */

import { PdfString, entriesText, valueText } from '../../pdf/syntax.js';
import { contentKey } from './file.js';
import { ArchiveFont } from './page-archive-fonts.js';

/** Longest string and name in bytes, and largest number (6.1.13). */
const MAX_TEXT = 32767;
const MAX_NAME = 127;
const MAX_NUMBER = 2147483647;
/** Most levels of saved graphics states in a page: 28 (6.1.13) without those that the export has around it. */
const MAX_LEVELS = 24;
/** Most colorants of a color space (6.1.13). */
const MAX_COLORANTS = 32;
/** Rendering intents (6.2.6). */
const INTENTS = new Set(['/RelativeColorimetric', '/AbsoluteColorimetric', '/Perceptual', '/Saturation']);
/** Ways to mix colors (6.2.10). */
const BLEND_MODES = new Set(('Normal Compatible Multiply Screen Overlay Darken Lighten ColorDodge ColorBurn HardLight SoftLight Difference Exclusion '
  + 'Hue Saturation Color Luminosity').split(' ').map((name) => `/${name}`));
/** Bits that a component of an image can have. */
const DEPTHS = new Set([1, 2, 4, 8, 16]);
/** Colors in the header of a profile → components (ISO 15076-1, 7.2.6). */
const PROFILE_COLORS = new Map([['GRAY', 1], ['RGB ', 3], ['Lab ', 3], ['CMYK', 4]]);
/** Kinds of profiles that are allowed (6.2.4.2). */
const PROFILE_KINDS = new Set(['prtr', 'mntr', 'scnr', 'spac']);

/**
 * Makes the error for something that is not allowed.
 * @param {string} what What.
 * @returns {RangeError} Error.
 */
export const notAllowed = (what) => new RangeError(`PDF/A does not allow ${what}`);
/**
 * Makes the error for colors that depend on the printer.
 * @returns {RangeError} Error.
 */
const cmyk = () => notAllowed('CMYK colors without a color profile');

/**
 * Checks the limits of numbers, strings and names (6.1.8, 6.1.13).
 * @param {any} value Value; copied parts in it are left out.
 * @returns {void}
 */
export function checkLimits(value) {
  if (typeof value === 'number' && Math.abs(value) > MAX_NUMBER) throw notAllowed('so large numbers');
  if (value instanceof PdfString && value.bytes.length > MAX_TEXT) throw notAllowed('so long strings');
  if (typeof value === 'string') {
    let text = null;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(value, (c) => c.charCodeAt(0)));
    } catch { /* not UTF-8 */ }
    if (value.length - 1 > MAX_NAME || text === null || text.includes('\0')) throw notAllowed('names that are too long or not in UTF-8');
  }
  if (Array.isArray(value)) value.forEach(checkLimits);
  if (value instanceof Map) for (const [key, item] of value) { checkLimits(`/${key}`); checkLimits(item); }
}

/**
 * Checks a rendering intent.
 * @param {any} intent Name; undefined for none.
 * @returns {void}
 */
function checkIntent(intent) {
  if (intent !== undefined && !INTENTS.has(intent)) throw notAllowed('this rendering intent');
}

/**
 * Checks an operator by itself.
 * @param {string} word Operator.
 * @param {any[]} operands Operands.
 * @returns {void}
 */
export function checkOperator(word, operands) {
  operands.forEach(checkLimits);
  if (word === 'K' || word === 'k' || (/^cs$/i.test(word) && operands[0] === '/DeviceCMYK')) throw cmyk();
  if (word === 'ri') checkIntent(operands[0]);
}

/**
 * Checks the number of the last color in a list of them (ISO 32000-1, 8.6.6.3).
 * @param {any} last Number.
 * @returns {boolean} True for a right one.
 */
const isLastColor = (last) => Number.isInteger(last) && last >= 0 && last <= 255;

/**
 * Checks a color profile (6.2.4.2; ISO 15076-1, 7.2).
 * @param {Uint8Array} data Profile.
 * @param {number} components Components that the document names.
 * @returns {void}
 */
function checkProfile(data, components) {
  const field = (at) => String.fromCharCode(...data.subarray(at, at + 4));
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  let right = data.length > 132 && field(36) === 'acsp' && PROFILE_COLORS.get(field(16)) === components && PROFILE_KINDS.has(field(12)) && data[8] >= 1 && data[8] < 5;
  // Table of the tags: name, position and length of each
  const count = right ? view.getUint32(128) : 0;
  right &&= 132 + count * 12 <= data.length;
  for (let i = 0; right && i < count; i++) right = view.getUint32(140 + 12 * i) >= 8 && view.getUint32(136 + 12 * i) + view.getUint32(140 + 12 * i) <= data.length;
  if (!right) throw notAllowed('this color profile');
}

/**
 * The dictionary of a copied part or value.
 * @param {any} value Value.
 * @returns {Map<string, any>|null} Dictionary; null for other values.
 */
const dictOf = (value) => (value instanceof Map ? value : value?.dict instanceof Map ? value.dict : null);

/**
 * The family of a color space.
 * @param {any} space Name or list.
 * @returns {any} Name.
 */
const familyOf = (space) => (Array.isArray(space) ? space[0] : space);

/**
 * A text that stands for a value with all that it contains.
 * @param {any} value Value.
 * @returns {string} Equal texts for equal values.
 */
function identity(value) {
  return valueText(value, (part) => (part.identity ??= contentKey(entriesText(part.dict, identity), part.data ?? new Uint8Array(0))));
}

/**
 * Checks the pages of an exported file. Fonts are read once, and spot colors must be the same in all pages.
 */
export class ArchiveCheck {
  /** Begins without fonts and colors. */
  constructor() {
    /** @type {WeakMap<object, ArchiveFont>} Fonts by their copy. */
    this.fonts = new WeakMap();
    /** @type {Map<string, string>} Names of the spot colors in the file → definition. */
    this.separations = new Map();
  }

  /**
   * Checks a page. Its spot colors belong to the file afterwards.
   * @param {import('./page-copy.js').PageCopy} page Copied page.
   * @returns {void}
   * @throws {RangeError} With the first thing that is not allowed.
   */
  check(page) {
    const walk = new PageCheck(this);
    if (page.group) walk.group(page.group);
    if (walk.scene(page.scene, page.resources) > MAX_LEVELS) throw notAllowed('so many levels of saved graphics states');
    if (walk.hasCmyk && walk.hasOverprint) throw notAllowed('this overprint mode with CMYK colors');
    for (const [name, definition] of walk.separations) this.separations.set(name, definition);
  }
}

/**
 * Walks through everything that a page uses.
 */
class PageCheck {
  /**
   * Begins with nothing checked.
   * @param {ArchiveCheck} file What is known of the file.
   */
  constructor(file) {
    this.file = file;
    /** @type {Map<object, number>} Checked parts → levels of saved states in them. */
    this.levels = new Map();
    this.separations = new Map(file.separations);
    this.hasCmyk = false;
    this.hasOverprint = false;
  }

  /**
   * Checks something once.
   * @param {any} value Value; parts are remembered.
   * @param {() => number|void} check Checks it and gives the levels of saved states in it.
   * @returns {number} Levels.
   */
  #once(value, check) {
    if (!this.levels.has(value)) {
      // The limits of the entries; the parts in them are checked by themselves.
      checkLimits(dictOf(value) ?? value);
      const levels = check() ?? 0;
      if (typeof value !== 'object') return levels;
      this.levels.set(value, levels);
    }
    return this.levels.get(value);
  }

  /**
   * Checks operators with what they name.
   * @param {import('./page-content.js').Scene} scene What is to be known of the operators.
   * @param {Map<string, any>} resources What they name.
   * @returns {number} Levels of saved states.
   */
  scene(scene, resources) {
    const checks = { ColorSpace: this.space, ExtGState: this.#state, Shading: this.#shading, Pattern: this.#drawing, XObject: this.#drawing, Font: this.#font };
    let inner = 0;
    for (const [category, list] of resources) {
      for (const [name, value] of list) {
        checkLimits(`/${name}`);
        inner = Math.max(inner, checks[category].call(this, value) ?? 0);
      }
    }
    for (const image of scene.images) this.#inlineImage(image, resources.get('ColorSpace') ?? new Map());
    for (const { font, visible, text } of scene.texts) this.file.fonts.get(resources.get('Font').get(font.slice(1))).show(text, visible);
    return scene.levels + inner;
  }

  /**
   * Checks an image between the operators (6.2.8).
   * @param {Map<string, any>} image Its entries with long names.
   * @param {Map<string, any>} spaces Color spaces by name; they are checked themselves.
   * @returns {void}
   */
  #inlineImage(image, spaces) {
    checkLimits(image);
    checkIntent(image.get('Intent'));
    const [filter, parameters] = [image.get('Filter'), image.get('DecodeParms') ?? null];
    const isParameters = (value) => value === null || value instanceof Map;
    if (Array.isArray(filter) && parameters ? !Array.isArray(parameters) || parameters.length !== filter.length || !parameters.every(isParameters) : !isParameters(parameters)) throw notAllowed('damaged parameters of a filter');
    if ((image.get('Interpolate') ?? false) !== false) throw notAllowed('smoothed images');
    const space = image.get('ColorSpace');
    const bits = image.get('BitsPerComponent');
    if (image.get('ImageMask') === true) {
      if ((bits ?? 1) !== 1 || space !== undefined) throw notAllowed('masks with several bits');
      return;
    }
    if (!DEPTHS.has(bits)) throw notAllowed('images with this number of bits');
    const isList = Array.isArray(space);
    if (isList && !(space.length === 4 && isLastColor(space[2]) && space[3] instanceof PdfString)) throw notAllowed('this color space of an inline image');
    const base = isList ? space[1] : space;
    if (base === '/DeviceCMYK') throw cmyk();
    if (base === '/DeviceGray' || base === '/DeviceRGB') return;
    const family = familyOf(spaces.get(String(base).slice(1)));
    if (!family || family === '/Pattern' || (isList && family === '/Indexed')) throw notAllowed('this color space of an inline image');
  }

  /**
   * Checks a font, and the drawings of its characters.
   * @param {any} font Copied font.
   * @returns {number} Levels of saved states.
   */
  #font(font) {
    return this.#once(font, () => {
      const dict = dictOf(font);
      if (!dict) throw notAllowed('damaged fonts');
      if (!this.file.fonts.has(font)) this.file.fonts.set(font, new ArchiveFont(dict));
      for (const kind of ['FontDescriptor', 'Encoding', 'ToUnicode']) checkLimits(dictOf(dict.get(kind)) ?? null);
      return Math.max(0, ...[...dict.get('CharProcs')?.values() ?? []].map((drawing) => this.scene(drawing.scene, dict.get('Resources'))));
    });
  }

  /**
   * Checks a color space (6.2.4).
   * @param {any} space Name or list.
   * @returns {void}
   */
  space(space) {
    this.#once(space, () => {
      const [name, first, second, third] = Array.isArray(space) ? space : [space];
      const is = (...names) => names.includes(name);
      if (is('/DeviceCMYK')) throw cmyk();
      if (is('/DeviceGray', '/DeviceRGB') || (is('/Pattern') && first === undefined)) return;
      if (!Array.isArray(space)) throw notAllowed('this color space');
      if (is('/Pattern')) this.space(first);
      else if (is('/Indexed')) {
        if (!isLastColor(second) || ['/Pattern', '/Indexed'].includes(familyOf(first))) throw notAllowed('damaged lists of colors');
        this.space(first);
      } else if (is('/ICCBased')) {
        if (!first?.data) throw notAllowed('damaged color profiles');
        const components = first.dict.get('N');
        if (components === 4) this.hasCmyk = true;
        checkProfile(first.data, components);
      } else if (is('/Separation')) {
        const definition = `${identity(second)} ${identity(third)}`;
        if ((this.separations.get(first) ?? definition) !== definition) throw notAllowed('a spot color with several definitions');
        this.separations.set(first, definition);
        this.space(second);
      } else if (is('/DeviceN')) this.#colorants(first, second, dictOf(space[4]));
      else if (!is('/CalGray', '/CalRGB', '/Lab')) throw notAllowed('this color space');
    });
  }

  /**
   * Checks a color space with several colorants (6.2.4.4).
   * @param {any} names Their names.
   * @param {any} alternate Color space for programs without them.
   * @param {Map<string, any>|null} attributes Their definitions.
   * @returns {void}
   */
  #colorants(names, alternate, attributes) {
    const colorants = dictOf(attributes?.get('Colorants')) ?? new Map();
    const process = dictOf(attributes?.get('Process')) ?? new Map();
    const components = process.get('Components') ?? [];
    if (!Array.isArray(names) || names.length > MAX_COLORANTS) throw notAllowed('so many colorants');
    const known = names.every((name) => typeof name === 'string' && (colorants.has(name.slice(1)) || components.includes(name)));
    if (!known || (components.length && !process.has('ColorSpace'))) throw notAllowed('colorants without a definition');
    if (process.has('ColorSpace')) this.space(process.get('ColorSpace'));
    for (const space of colorants.values()) this.space(space);
    this.space(alternate);
  }

  /**
   * Checks a graphics state (6.2.5, 6.2.10). Settings for printers are not in the copy.
   * @param {any} state Copied state.
   * @returns {number} Levels of saved states in its mask.
   */
  #state(state) {
    return this.#once(state, () => {
      const dict = dictOf(state);
      if (!dict) throw notAllowed('damaged graphics states');
      if (dict.get('OPM') === 1) this.hasOverprint = true;
      checkIntent(dict.get('RI'));
      if (dict.has('BM') && !BLEND_MODES.has(dict.get('BM'))) throw notAllowed('this way to mix colors');
      const mask = dict.get('SMask') ?? '/None';
      if (mask === '/None') return 0;
      const form = dictOf(mask)?.get('G');
      // Such masks are transparency groups (ISO 32000-1, 11.6.5.2).
      const right = ['/Alpha', '/Luminosity'].includes(dictOf(mask)?.get('S')) && dictOf(form)?.get('Subtype') === '/Form'
        && dictOf(dictOf(form).get('Group'))?.get('S') === '/Transparency';
      if (!right) throw notAllowed('damaged masks');
      return this.#drawing(form);
    });
  }

  /**
   * Checks a shading.
   * @param {any} shading Copied shading.
   * @returns {void}
   */
  #shading(shading) {
    this.#once(shading, () => {
      const space = dictOf(shading)?.get('ColorSpace');
      if (!space) throw notAllowed('shadings without a color space');
      this.space(space);
    });
  }

  /**
   * Checks a transparency group.
   * @param {any} group Copied group.
   * @returns {void}
   */
  group(group) {
    const space = dictOf(group)?.get('CS');
    if (space) this.space(space);
  }

  /**
   * Checks a form, image or pattern.
   * @param {any} drawing Copied object.
   * @returns {number} Levels of saved states.
   */
  #drawing(drawing) {
    return this.#once(drawing, () => {
      const dict = dictOf(drawing);
      if (!dict) throw notAllowed('damaged objects');
      if (dict.get('Subtype') === '/Image') return this.#image(dict);
      this.group(dict.get('Group'));
      if (drawing.scene) return this.scene(drawing.scene, dict.get('Resources'));
      this.#shading(dict.get('Shading'));
      return dict.has('ExtGState') ? this.#state(dict.get('ExtGState')) : 0;
    });
  }

  /**
   * Checks an image (6.2.8).
   * @param {Map<string, any>} dict Its entries.
   * @returns {void}
   */
  #image(dict) {
    if ([dict.get('Filter')].flat().includes('/JPXDecode')) throw new RangeError('JPEG 2000 images in it are not checked for PDF/A');
    checkIntent(dict.get('Intent'));
    const [bits, space, mask, softMask] = ['BitsPerComponent', 'ColorSpace', 'Mask', 'SMask'].map((key) => dict.get(key));
    if (dict.get('ImageMask') === true) {
      if ((bits ?? 1) !== 1 || space || mask || softMask) throw notAllowed('masks with colors or several bits');
      return;
    }
    if (!DEPTHS.has(bits)) throw notAllowed('images with this number of bits');
    if (!space || familyOf(space) === '/Pattern') throw notAllowed('this color space of an image');
    this.space(space);
    if (mask && !Array.isArray(mask)) {
      if (dictOf(mask)?.get('ImageMask') !== true) throw notAllowed('damaged masks');
      this.#drawing(mask);
    }
    if (!softMask) return;
    // A mask is a gray image without masks of its own (ISO 32000-1, 11.6.5.3).
    const own = dictOf(softMask);
    if (own?.get('Subtype') !== '/Image' || own.get('ImageMask') === true || own.has('Mask') || own.has('SMask') || familyOf(own.get('ColorSpace')) !== '/DeviceGray') throw notAllowed('damaged masks');
    this.#drawing(softMask);
  }
}
