/**
 * Compares two structured fields of the same type part by part (AFP compare, FR-042): parameters
 * and triplets with both values as the structure view shows them, or the differing bytes of fields
 * neoAFP does not decode.
 */

import { diffSequences } from './sequence-diff.js';

/** Characters of a value at most. */
const MAX_TEXT = 300;
/** Differing bytes shown at most. */
const MAX_BYTES = 32;

/**
 * @typedef {object} Part
 * @property {string} [name] What differs, as named by the specification ("X'36' Attribute Value · AttVal").
 * @property {string} [key] What differs, for the viewer to name: 'bytes', 'length', 'text', 'content'.
 * @property {number} [at] Position of the first differing byte in the data ('bytes').
 * @property {string|true|null} left Value on the left; null: not there, true: there, without a value.
 * @property {string|true|null} right Value on the right.
 * @property {boolean} [isName] Whether it is only the name of an object.
 */

/**
 * Shortens a value.
 * @param {string} text Text.
 * @returns {string} Text of at most 300 characters.
 */
export function shorten(text) {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

/**
 * Bytes as spaced hex pairs.
 * @param {Uint8Array} bytes Bytes.
 * @returns {string} E.g. "5A 00 18", shortened after 32 bytes.
 */
export function hexPairs(bytes) {
  const text = Array.from(bytes.subarray(0, MAX_BYTES), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  return bytes.length > MAX_BYTES ? `${text} …` : text;
}

/**
 * Compares bytes.
 * @param {Uint8Array} a Left data.
 * @param {Uint8Array} b Right data.
 * @returns {Part[]} The length if it differs, and the bytes from the first to the last difference.
 */
export function compareBytes(a, b) {
  const parts = [];
  if (a.length !== b.length) parts.push({ key: 'length', left: String(a.length), right: String(b.length) });
  const shorter = Math.min(a.length, b.length);
  let at = 0;
  while (at < shorter && a[at] === b[at]) at++;
  let tail = 0;
  while (tail < shorter - at && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const left = a.subarray(at, a.length - tail);
  const right = b.subarray(at, b.length - tail);
  if (left.length || right.length) parts.push({ key: 'bytes', at, left: left.length ? hexPairs(left) : null, right: right.length ? hexPairs(right) : null });
  return parts;
}

/**
 * A decoded value as text.
 * @param {any} v Value.
 * @returns {string} Text.
 */
function valueText(v) {
  return shorten(Array.isArray(v) ? v.join(', ') : String(v));
}

/**
 * Compares two lists of named values; values of the same name are paired in order.
 * @param {[string, string][]} a Left names and values.
 * @param {[string, string][]} b Right names and values.
 * @returns {{name: string, left: string|null, right: string|null}[]} The differing ones.
 */
function compareValues(a, b) {
  const rest = new Map();
  for (const [name, value] of b) {
    if (!rest.has(name)) rest.set(name, []);
    rest.get(name).push(value);
  }
  const out = [];
  for (const [name, left] of a) {
    const right = rest.get(name)?.shift() ?? null;
    if (left !== right) out.push({ name, left, right });
  }
  for (const [name, values] of rest) for (const right of values) out.push({ name, left: null, right });
  return out;
}

/**
 * Compares two triplets of the same type.
 * @param {object} a Left triplet (getField).
 * @param {object} b Right triplet.
 * @param {string} title Name of the triplet.
 * @returns {Part[]} Differing values.
 */
function compareTriplet(a, b, title) {
  const read = (t) => t.decoded && !t.rawOnly;
  const values = read(a) && read(b)
    ? compareValues(...[a, b].map((t) => Object.entries(t.decoded).map(([k, v]) => [k, valueText(v)]))) : [];
  if (values.length) return values.map((v) => ({ ...v, name: `${title} · ${v.name}` }));
  // Not decoded, or the difference lies in bytes no value shows; long ones from the first differing byte on.
  if (Math.max(a.raw.length, b.raw.length) > MAX_BYTES) return compareBytes(a.raw, b.raw).map((p) => ({ ...p, name: title }));
  return [{ name: title, left: hexPairs(a.raw), right: hexPairs(b.raw) }];
}

/**
 * Compares two fields of the same type.
 * @param {object} left Field as getField returns it.
 * @param {object} right Field.
 * @param {{isBegin?: boolean, skipTriplets?: Set<number>}} [o] Whether they are Begin fields (then
 *   the name is told apart); triplet types that do not count.
 * @returns {Part[]} Differing parts; at least one if the bytes that count differ.
 */
export function compareFields(left, right, { isBegin = false, skipTriplets = new Set() } = {}) {
  if (!left.decoded || !right.decoded) return compareBytes(left.rawBytes, right.rawBytes);
  const listed = (f) => f.parameters.map((p) => [p.name, valueText(p.value)]);
  const nameOf = left.parameters[0]?.name;
  const parts = compareValues(listed(left), listed(right)).map((p) => (isBegin && p.name === nameOf ? { ...p, isName: true } : p));
  const [a, b] = [left, right].map((f) => f.triplets.filter((t) => !skipTriplets.has(t.id)));
  const same = (p, q) => p.raw.length === q.raw.length && p.raw.every((v, i) => v === q.raw[i]);
  // Fully Qualified Names of different kinds are different things.
  const kind = (t) => (t.id === 0x02 ? 0x200 + t.raw[2] : t.id);
  const title = (t) => `X'${t.id.toString(16).toUpperCase().padStart(2, '0')}'${t.name ? ` ${t.name}` : ''}`;
  const add = (list, t) => list.forEach((p) => parts.push(isBegin && t.id === 0x02 && t.raw[2] === 0x01 ? { ...p, isName: true } : p));
  for (const c of diffSequences(a.length, b.length, (i, j) => same(a[i], b[j]))) {
    const [p, q] = [a.slice(c.a0, c.a1), b.slice(c.b0, c.b1)];
    for (const t of p) {
      const k = q.findIndex((x) => kind(x) === kind(t));
      if (k >= 0) add(compareTriplet(t, q.splice(k, 1)[0], title(t)), t);
      else add([{ name: title(t), left: hexPairs(t.raw), right: null }], t);
    }
    for (const t of q) add([{ name: title(t), left: null, right: hexPairs(t.raw) }], t);
  }
  // The bytes would show the triplets that do not count.
  return parts.length || skipTriplets.size ? parts : compareBytes(left.rawBytes, right.rawBytes);
}
