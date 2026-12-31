/**
 * Copies the operators of a page, form, pattern or character of a PDF file (ISO 32000-1, 7.8.2, annex A).
 * They are written anew, so that the copy has exactly what was understood. What is not known is refused
 * (after afpkit, crates/afpkit-afp/src/objcontainer/present/content.rs).
 */

import { END, PdfReader, PdfString, PdfWord, isSpace, latin1, nameText, valueText } from '../../pdf/syntax.js';
import { SHORT_FILTERS, verified } from '../../pdf/filters.js';
import { checkOperator } from './page-archive.js';

/**
 * Operators by their operands: `n` number, `N` name, `s` string, `a` array, `p` properties, `*` one or
 * more numbers, `+` like `*`, or a name that may have numbers before it.
 */
const OPERATORS = new Map(Object.entries({
  '-': 'q Q h S s f F f* B B* b b* n W W* BT ET T* EMC BX EX', n: 'w J j M i G g Tc Tw Tz TL Tr Ts', N: 'ri gs CS cs sh Do MP BMC',
  nn: 'm l Td TD d0', nnn: 'RG rg', nnnn: 'v y re K k', nnnnnn: 'cm c Tm d1', an: 'd', Nn: 'Tf', s: 'Tj \'', a: 'TJ', nns: '"', Np: 'DP BDC', '*': 'SC sc', '+': 'SCN scn',
}).flatMap(([operands, names]) => names.split(' ').map((name) => [name, operands === '-' ? '' : operands])));

/** Kinds of operands. */
const FITS = {
  n: (v) => typeof v === 'number', N: (v) => typeof v === 'string', s: (v) => v instanceof PdfString, a: (v) => Array.isArray(v),
  p: (v) => typeof v === 'string' || v instanceof Map,
};

/**
 * Properties of marked content that help to read the text (14.9). Others belong to the structure of the
 * document, which is not copied.
 */
const PROPERTIES = ['ActualText', 'Alt', 'E', 'Lang'];

/** Entries of images between operators (table 93), short and long. */
const INLINE = new Map(Object.entries({ BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask',
  I: 'Interpolate', W: 'Width', Intent: 'Intent' }).flatMap(([short, long]) => [[short, long], [long, long]]));
/** Short names of color spaces in such images. */
const SHORT_SPACES = new Map([['/G', '/DeviceGray'], ['/RGB', '/DeviceRGB'], ['/CMYK', '/DeviceCMYK'], ['/I', '/Indexed']]);
/** Color spaces that are no resources → colors. */
const DEVICE = new Map([['/DeviceGray', 1], ['/DeviceRGB', 3], ['/DeviceCMYK', 4]]);
/** Most bytes of an unpacked image between operators. */
const MAX_INLINE = 1e8;
/** Text mode in which nothing is drawn (9.3.6). */
const INVISIBLE = 3;

/**
 * Names that operators use, by the kind of resource; `shown`: fonts with visible text.
 * @typedef {Record<'Font'|'XObject'|'ExtGState'|'ColorSpace'|'Pattern'|'Shading'|'shown', Set<string>>} UsedNames
 */

/**
 * What the check for PDF/A needs to know of operators.
 * @typedef {object} Scene
 * @property {{font: string, visible: boolean, text: string}[]} texts Texts with the name of their font.
 * @property {Map<string, any>[]} images Entries of the images between the operators.
 * @property {number} levels Most states that are saved at the same time.
 */

/**
 * Begins a list of names.
 * @returns {UsedNames} Empty sets.
 */
export function noNames() {
  return Object.fromEntries(['Font', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'shown'].map((kind) => [kind, new Set()]));
}

/**
 * Finds the end of the data of an image between operators (8.9.7).
 * @param {Uint8Array} d Content.
 * @param {number} from Start of the data.
 * @param {Map<string, any>} dict Entries with long names.
 * @returns {Promise<{data: Uint8Array, end: number}>} Data and the place behind "EI".
 */
async function inlineData(d, from, dict) {
  const filter = [dict.get('Filter') ?? []].flat()[0];
  const ends = (at) => d[at] === 0x45 && d[at + 1] === 0x49 && (at + 2 >= d.length || isSpace(d[at + 2]));
  if (!filter) {
    const space = dict.get('ColorSpace');
    const colors = dict.get('ImageMask') === true || (Array.isArray(space) && space[0] === '/Indexed') ? 1 : DEVICE.get(space);
    const bits = dict.get('ImageMask') === true ? 1 : dict.get('BitsPerComponent');
    const size = dict.get('Height') * Math.ceil((dict.get('Width') * colors * bits) / 8);
    let at = from + size;
    while (isSpace(d[at])) at++;
    if (size > 0 && ends(at)) return { data: d.subarray(from, from + size), end: at + 2 };
    throw new RangeError('it has an inline image that cannot be read');
  }
  // These filters tell where their data ends; what follows is not looked through again and again.
  if (filter === '/FlateDecode' || filter === '/RunLengthDecode' || filter.startsWith('/ASCII')) {
    const rest = d.subarray(from);
    let data;
    if (filter.startsWith('/ASCII')) {
      let end = rest.indexOf(0x3e);
      while (filter === '/ASCII85Decode' && end > 0 && rest[end - 1] !== 0x7e) end = rest.indexOf(0x3e, end + 1);
      data = rest.subarray(0, end + 1);
    } else data = await verified(filter, rest, MAX_INLINE);
    let at = from + data.length;
    while (isSpace(d[at])) at++;
    if (data.length && ends(at)) return { data, end: at + 2 };
    throw new RangeError('it has an inline image that cannot be read');
  }
  for (let at = from + 1; at + 1 < d.length; at++) {
    if (!ends(at)) continue;
    let to = at;
    if (isSpace(d[to - 1])) to--;
    if (d[to - 1] === 13 && d[to] === 10) to--;
    const data = d.subarray(from, to);
    // JPEG data has a mark at its end. Fax data has none: text has to follow, and no "EI" by chance.
    const fits = filter === '/DCTDecode' ? latin1(data.subarray(-2)) === '\xff\xd9'
      : isSpace(d[at - 1]) && /^[\t\n\r -~]*$/.test(latin1(d.subarray(at, at + 16)));
    if (fits) return { data, end: at + 2 };
  }
  throw new RangeError('it has an inline image that cannot be read');
}

/**
 * Copies an image that is between the operators, with the long names of its entries.
 * @param {PdfReader} reader Reader behind "BI"; stands behind "EI" afterwards.
 * @param {UsedNames} used Gets the name of its color space.
 * @param {Scene} scene Gets its entries.
 * @returns {Promise<string>} Operators, one character for each byte.
 */
async function inlineImage(reader, used, scene) {
  const dict = new Map();
  for (;;) {
    const key = reader.value();
    if (key instanceof PdfWord && key.word === 'ID') break;
    const value = reader.value();
    const name = typeof key === 'string' ? INLINE.get(key.slice(1)) : null;
    // Programs differ in which one of two entries counts.
    if (!name || dict.has(name) || value === END || value instanceof PdfWord) throw new RangeError('it has an inline image that cannot be read');
    dict.set(name, value);
  }
  if (dict.has('Filter')) {
    const names = [dict.get('Filter')].flat().map((name) => SHORT_FILTERS.get(name) ?? name);
    // Table 94 has no names for these two.
    if (names.some((n) => n === '/LZWDecode' || n === '/JBIG2Decode' || n === '/JPXDecode')) throw new RangeError('it has an inline image with this filter');
    dict.set('Filter', Array.isArray(dict.get('Filter')) ? names : names[0]);
  }
  const long = (name) => SHORT_SPACES.get(name) ?? name;
  if (dict.has('ColorSpace')) {
    let space = dict.get('ColorSpace');
    space = Array.isArray(space) ? [long(space[0]), long(space[1]), ...space.slice(2)] : long(space);
    dict.set('ColorSpace', space);
    const base = Array.isArray(space) ? space[1] : space;
    if (typeof base !== 'string' || (Array.isArray(space) && space[0] !== '/Indexed')) throw new RangeError('it has an inline image with this color space');
    if (!DEVICE.has(base)) used.ColorSpace.add(base);
  }
  // One white space is behind "ID".
  const { data, end } = await inlineData(reader.bytes, reader.pos + 1, dict);
  reader.pos = end;
  scene.images.push(dict);
  return `BI ${[...dict].map(([key, value]) => `/${key} ${valueText(value)}`).join(' ')} ID ${latin1(data)}\nEI`;
}

/**
 * Copies operators.
 * @param {Uint8Array} data Content stream.
 * @param {(name: string) => Map<string, any>|null} properties Gives the properties that marked content names.
 * @param {boolean} archive The copy is for PDF/A.
 * @returns {Promise<{content: string, used: UsedNames, scene: Scene}>} The copy, one character for each byte, what it names, and
 *   what is to be checked for PDF/A.
 * @throws {RangeError} With the reason why it cannot be copied.
 */
export async function copyContent(data, properties, archive) {
  const reader = new PdfReader(data, 0, false);
  const used = noNames();
  /** @type {Scene} */
  const scene = { texts: [], images: [], levels: 0 };
  const out = [];
  /** Font and text mode, now and in the saved states. */
  const states = [{ font: null, mode: 0 }];
  let marks = 0;
  let inText = false;
  let operands = [];
  for (;;) {
    const value = reader.value();
    if (value === END) break;
    if (!(value instanceof PdfWord)) {
      operands.push(value);
      continue;
    }
    const { word } = value;
    if (word === 'BI' && !operands.length) {
      out.push(await inlineImage(reader, used, scene));
      continue;
    }
    const kinds = OPERATORS.get(word);
    if (kinds === undefined) throw new RangeError(`it has an unknown operator ${word}`);
    const last = operands.at(-1);
    const named = kinds === '+' && FITS.N(last);
    const fits = kinds === '*' || kinds === '+' ? operands.length > 0 && (named ? operands.slice(0, -1) : operands).every(FITS.n)
      : operands.length === kinds.length && operands.every((v, i) => FITS[kinds[i]](v));
    if (!fits) throw new RangeError(`it has an operator ${word} with wrong operands`);
    if (archive) checkOperator(word, operands);
    const state = states.at(-1);
    let text = null;
    if (word === 'q') {
      states.push({ ...state });
      scene.levels = Math.max(scene.levels, states.length - 1);
    } else if (word === 'Q') {
      // Programs go over a "Q" without "q".
      if (states.length > 1) states.pop();
      else text = '';
    } else if (word === 'gs') used.ExtGState.add(last);
    else if (word === 'Do') used.XObject.add(last);
    else if (word === 'sh') used.Shading.add(last);
    else if (named) used.Pattern.add(last);
    else if ((word === 'CS' || word === 'cs') && !DEVICE.has(last) && last !== '/Pattern') used.ColorSpace.add(last);
    else if (word === 'Tf') {
      state.font = operands[0];
      used.Font.add(state.font);
    } else if (word === 'Tr') state.mode = last;
    else if (word === 'BT' || word === 'ET') inText = word === 'BT';
    else if (word === 'BX' || word === 'EX') text = '';
    else if (word === 'EMC') {
      if (marks) marks--;
      else text = '';
    } else if (word === 'BMC') marks++;
    else if (word === 'BDC' || word === 'DP') {
      if (operands[0] === '/OC') throw new RangeError('it has layers');
      const from = typeof last === 'string' ? properties(last) : last;
      const kept = new Map(PROPERTIES.filter((key) => from?.get(key) instanceof PdfString).map((key) => [key, from.get(key)]));
      const begins = word === 'BDC';
      if (begins) marks++;
      text = kept.size ? `${nameText(operands[0])} ${valueText(kept)} ${word}` : `${nameText(operands[0])} ${begins ? 'BMC' : 'MP'}`;
    } else if (last instanceof PdfString || word === 'TJ') {
      const shown = [last].flat().filter((v) => v instanceof PdfString && v.bytes);
      const visible = state.mode !== INVISIBLE;
      if (shown.length && !state.font) throw new RangeError('it has a text without a font');
      if (shown.length && visible) used.shown.add(state.font);
      if (archive) for (const v of shown) scene.texts.push({ font: state.font, visible, text: v.bytes });
    }
    text ??= [...operands.map((v) => valueText(v)), word === 'F' ? 'f' : word].join(' ');
    if (text) out.push(text);
    operands = [];
  }
  if (operands.length) throw new RangeError('it has operands without an operator');
  // What the page leaves open ends with it.
  if (inText) out.push('ET');
  for (; marks; marks--) out.push('EMC');
  for (let i = states.length; i > 1; i--) out.push('Q');
  return { content: out.join('\n'), used, scene };
}

/**
 * Turns a text with one character for each byte into bytes.
 * @param {string} text Text.
 * @returns {Uint8Array} Bytes.
 */
export function bytesOf(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}
