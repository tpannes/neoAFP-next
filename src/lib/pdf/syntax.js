/**
 * Reads the syntax of PDF files (ISO 32000-1, 7.2, 7.3): objects of a file and operands of content
 * streams. It is strict on purpose: whoever uses it has another way for damaged files (the PDF export
 * draws such pages as images), so nothing is guessed.
 *
 * Objects become these values:
 * - null, booleans and numbers: themselves;
 * - names: a text with the slash, e.g. "/Type"; each byte is one character (Latin-1);
 * - strings: PdfString; arrays: Array; dictionaries: Map with the names without slash as keys;
 * - references: PdfRef; streams: PdfStream; operators and other words: PdfWord.
 */

/** Deepest nesting of arrays and dictionaries. */
const MAX_DEPTH = 64;
/** Largest number that is read. */
const MAX_NUMBER = 1e15;

/** A string (7.3.4). */
export class PdfString {
  /**
   * Keeps the bytes.
   * @param {string} bytes Bytes, one character each.
   */
  constructor(bytes) {
    this.bytes = bytes;
  }
}

/** A reference to an object (7.3.10). */
export class PdfRef {
  /**
   * Keeps the numbers.
   * @param {number} number Object number.
   * @param {number} generation Generation.
   */
  constructor(number, generation) {
    this.number = number;
    this.generation = generation;
  }
}

/** A stream (7.3.8) with its data as it is in the file. */
export class PdfStream {
  /**
   * Keeps dictionary and data.
   * @param {Map<string, any>} dict Dictionary.
   * @param {Uint8Array} data Data, still packed.
   */
  constructor(dict, data) {
    this.dict = dict;
    this.data = data;
  }
}

/** An operator, or a word of the file structure such as "obj". */
export class PdfWord {
  /**
   * Keeps the word.
   * @param {string} word Word.
   */
  constructor(word) {
    this.word = word;
  }
}

/** What the reader gives behind the last value. */
export const END = Symbol('end');
/** Value of an entry that a dictionary has twice: programs differ in which one counts, so it cannot be used. */
export const TWICE = Symbol('twice');

/** Kind of each byte (7.2.2): 1 white space, 2 delimiter, 0 other. */
const KINDS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) KINDS[c] = 1;
for (const c of '()<>[]{}/%') KINDS[c.charCodeAt(0)] = 2;

/** Value of each hexadecimal digit; −1 for other bytes. */
const DIGITS = new Int8Array(256).fill(-1);
for (let i = 0; i < 16; i++) for (const c of [i.toString(16), i.toString(16).toUpperCase()]) DIGITS[c.charCodeAt(0)] = i;

/** Characters behind a backslash in strings (table 3). */
const ESCAPES = new Map([...'nrtbf()\\'].map((c, i) => [c.charCodeAt(0), '\n\r\t\b\f()\\'[i]]));

/**
 * Tells whether a byte is white space.
 * @param {number|undefined} c Byte.
 * @returns {boolean} True for white space.
 */
export const isSpace = (c) => KINDS[c] === 1;

/**
 * Turns bytes into a text with one character for each.
 * @param {Uint8Array} d Bytes.
 * @returns {string} Text.
 */
export function latin1(d) {
  const out = [];
  for (let i = 0; i < d.length; i += 8192) out.push(String.fromCharCode(...d.subarray(i, i + 8192)));
  return out.join('');
}

/**
 * Reads values one after the other.
 */
export class PdfReader {
  /**
   * Begins at a place.
   * @param {Uint8Array} bytes Data.
   * @param {number} [pos] First byte.
   * @param {boolean} [references] False in content streams, which have no references.
   */
  constructor(bytes, pos = 0, references = true) {
    this.bytes = bytes;
    this.pos = pos;
    this.references = references;
  }

  /** Goes over white space and comments (7.2.3). */
  skip() {
    const d = this.bytes;
    for (; this.pos < d.length; this.pos++) {
      const c = d[this.pos];
      if (c === 0x25) while (this.pos + 1 < d.length && d[this.pos + 1] !== 10 && d[this.pos + 1] !== 13) this.pos++;
      else if (KINDS[c] !== 1) return;
    }
  }

  /**
   * Reads the next value.
   * @param {number} [depth] Nesting so far.
   * @returns {any} Value (see above), PdfWord, or END.
   */
  value(depth = 0) {
    this.skip();
    const d = this.bytes;
    if (this.pos >= d.length) return END;
    if (depth > MAX_DEPTH) throw new RangeError('it is nested too deeply');
    const c = d[this.pos];
    if (c === 0x2f) return this.#name();
    if (c === 0x28) return this.#text();
    if (c === 0x5b) {
      this.pos++;
      return this.#list(']', depth);
    }
    if (c === 0x3c) {
      if (d[this.pos + 1] !== 0x3c) return this.#digits();
      this.pos += 2;
      const items = this.#list('>>', depth);
      const dict = new Map();
      for (let i = 0; i < items.length; i += 2) {
        const key = items[i];
        if (typeof key !== 'string' || i + 1 === items.length) throw new RangeError('it has a damaged dictionary');
        dict.set(key.slice(1), dict.has(key.slice(1)) ? TWICE : items[i + 1]);
      }
      return dict;
    }
    if (c === 0x5d || c === 0x3e) {
      const word = c === 0x5d ? ']' : '>>';
      if (c === 0x3e && d[this.pos + 1] !== 0x3e) throw new RangeError('it has a damaged object');
      this.pos += word.length;
      return new PdfWord(word);
    }
    if (KINDS[c] === 2) throw new RangeError('it has a damaged object');
    const word = this.#word();
    if (c >= 0x30 && c <= 0x39 || c === 0x2b || c === 0x2d || c === 0x2e) return this.#number(word);
    return word === 'true' ? true : word === 'false' ? false : word === 'null' ? null : new PdfWord(word);
  }

  /**
   * Reads bytes up to the next space or delimiter.
   * @returns {string} Text.
   */
  #word() {
    const d = this.bytes;
    const from = this.pos;
    while (this.pos < d.length && !KINDS[d[this.pos]]) this.pos++;
    return latin1(d.subarray(from, this.pos));
  }

  /**
   * Makes a number (7.3.3), or a reference if two more words follow.
   * @param {string} word Digits.
   * @returns {number|PdfRef} Value.
   */
  #number(word) {
    if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) throw new RangeError('it has a damaged number');
    const value = Number(word);
    if (Math.abs(value) > MAX_NUMBER) throw new RangeError('it has a number that is too large');
    if (!this.references || !/^\d+$/.test(word)) return value;
    const behind = this.pos;
    this.skip();
    const generation = this.#word();
    this.skip();
    if (/^\d{1,5}$/.test(generation) && this.#word() === 'R') return new PdfRef(value, Number(generation));
    this.pos = behind;
    return value;
  }

  /**
   * Reads a name (7.3.5).
   * @returns {string} Name with its slash.
   */
  #name() {
    this.pos++;
    const word = this.#word();
    if (!word.includes('#')) return `/${word}`;
    return `/${word.replace(/#([0-9a-f]{2})/gi, (_, digits) => String.fromCharCode(parseInt(digits, 16)))}`;
  }

  /**
   * Reads a string in parentheses (7.3.4.2).
   * @returns {PdfString} String.
   */
  #text() {
    const d = this.bytes;
    const out = [];
    let open = 1;
    for (this.pos++; ; this.pos++) {
      if (this.pos >= d.length) throw new RangeError('it has a string without end');
      const c = d[this.pos];
      if (c === 0x29 && !--open) break;
      if (c === 0x28) open++;
      if (c === 13) {
        // Every end of a line counts as line feed.
        out.push('\n');
        if (d[this.pos + 1] === 10) this.pos++;
      } else if (c === 0x5c) {
        const next = d[++this.pos];
        if (next >= 0x30 && next <= 0x37) {
          let code = next - 0x30;
          for (let i = 0; i < 2 && d[this.pos + 1] >= 0x30 && d[this.pos + 1] <= 0x37; i++) code = code * 8 + d[++this.pos] - 0x30;
          out.push(String.fromCharCode(code & 255));
        } else if (next === 13 || next === 10) {
          if (next === 13 && d[this.pos + 1] === 10) this.pos++;
        } else if (next !== undefined) out.push(ESCAPES.get(next) ?? String.fromCharCode(next));
      } else out.push(String.fromCharCode(c));
    }
    this.pos++;
    return new PdfString(out.join(''));
  }

  /**
   * Reads a string of hexadecimal digits (7.3.4.3).
   * @returns {PdfString} String.
   */
  #digits() {
    const d = this.bytes;
    const out = [];
    let high = -1;
    for (this.pos++; d[this.pos] !== 0x3e; this.pos++) {
      if (this.pos >= d.length) throw new RangeError('it has a string without end');
      const digit = DIGITS[d[this.pos]];
      if (digit < 0) {
        if (!isSpace(d[this.pos])) throw new RangeError('it has a damaged string');
      } else if (high < 0) high = digit;
      else {
        out.push(String.fromCharCode(high * 16 + digit));
        high = -1;
      }
    }
    if (high >= 0) out.push(String.fromCharCode(high * 16));
    this.pos++;
    return new PdfString(out.join(''));
  }

  /**
   * Reads values up to a bracket.
   * @param {string} end Bracket.
   * @param {number} depth Nesting.
   * @returns {any[]} Values.
   */
  #list(end, depth) {
    const out = [];
    for (;;) {
      const value = this.value(depth + 1);
      if (value === END) throw new RangeError('it has a damaged object');
      if (value instanceof PdfWord) {
        if (value.word === end) return out;
        throw new RangeError('it has a damaged object');
      }
      out.push(value);
    }
  }
}

/**
 * Writes a number without exponent, as short as it can be to stay the same.
 * @param {number} value Number.
 * @returns {string} E.g. "-0.25".
 */
export function numberText(value) {
  const text = String(value);
  if (!text.includes('e')) return text;
  // Smaller ones cannot be seen.
  return Math.abs(value) < 1e-12 ? '0' : value.toFixed(18).replace(/0+$/, '');
}

/**
 * Writes a name (7.3.5).
 * @param {string} name Name with its slash.
 * @returns {string} Name, special bytes as "#" with two digits.
 */
export function nameText(name) {
  return `/${name.slice(1).replace(/[^!-~]|[()<>[\]{}/%#]/g, (c) => `#${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)}`;
}

/**
 * Writes a string in ASCII.
 * @param {string} bytes Bytes, one character each.
 * @returns {string} String in parentheses, or with hexadecimal digits.
 */
export function stringText(bytes) {
  if (/^[ -~]*$/.test(bytes)) return `(${bytes.replace(/[()\\]/g, '\\$&')})`;
  let out = '<';
  for (let i = 0; i < bytes.length; i++) out += bytes.charCodeAt(i).toString(16).toUpperCase().padStart(2, '0');
  return `${out}>`;
}

/**
 * Writes a value.
 * @param {any} value Value without streams.
 * @param {(other: any) => string} [reference] Writes what this function does not know, e.g. references.
 * @returns {string} PDF syntax in ASCII.
 */
export function valueText(value, reference = () => { throw new RangeError('it has a reference in a wrong place'); }) {
  if (value === null || typeof value === 'boolean') return String(value);
  if (typeof value === 'number') return numberText(value);
  if (typeof value === 'string') return nameText(value);
  if (value instanceof PdfString) return stringText(value.bytes);
  if (Array.isArray(value)) return `[${value.map((item) => valueText(item, reference)).join(' ')}]`;
  if (value instanceof Map) return `<<${entriesText(value, reference)}>>`;
  return reference(value);
}

/**
 * Writes the entries of a dictionary.
 * @param {Map<string, any>} dict Dictionary.
 * @param {(other: any) => string} [reference] See valueText.
 * @returns {string} Entries without the brackets.
 */
export function entriesText(dict, reference) {
  return [...dict].map(([key, value]) => `${nameText(`/${key}`)} ${valueText(value, reference)}`).join('');
}
