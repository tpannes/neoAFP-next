/**
 * What PDF/A-2b (ISO 19005-2:2011) needs beyond PDF 1.7: the metadata that name the standard, a color
 * profile for the colors of the file, and the rules for JPEG 2000 data (after afpkit,
 * crates/afpkit-pdf/src/{profile,metadata}.rs).
 */

/** Name of the program in the document information and the metadata, which must agree. */
export const PRODUCER = 'neoAFP';
/** Name of the color space of the profile. */
export const PROFILE_NAME = 'sRGB IEC61966-2.1';

/** Red, green and blue as chromaticity x and y (IEC 61966-2-1, 4.1). */
const PRIMARIES = [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]];
/** White of the screen, D65, as chromaticity (IEC 61966-2-1, 4.1). */
const SCREEN_WHITE = [0.3127, 0.329];
/** White that all profiles refer to, D50, as XYZ (ICC.1, 6.1.11). */
const PROFILE_WHITE = [0.9642, 1, 0.8249];
/** Turns XYZ into the response of the eye, in which one white is replaced by another (Bradford). */
const RESPONSE = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]];
/** Entries of the tone curve. */
const CURVE_SIZE = 1024;

/**
 * XYZ of a chromaticity with the brightness 1.
 * @param {number[]} chromaticity x and y.
 * @returns {number[]} X, Y and Z.
 */
const xyz = ([x, y]) => [x / y, 1, (1 - x - y) / y];

/**
 * Multiplies a matrix by a column.
 * @param {number[][]} matrix Three rows.
 * @param {number[]} vector Three components.
 * @returns {number[]} Product.
 */
const apply = (matrix, vector) => matrix.map((row) => row.reduce((sum, v, i) => sum + v * vector[i], 0));

/**
 * Inverts a matrix whose determinant is not zero.
 * @param {number[][]} m Three rows.
 * @returns {number[][]} Inverse.
 */
function inverse(m) {
  // The cofactor of a place, with the sign from the order of rows and columns
  const cofactor = (row, column) => {
    const [a, b, c, d] = [(row + 1) % 3, (row + 2) % 3, (column + 1) % 3, (column + 2) % 3];
    return m[a][c] * m[b][d] - m[a][d] * m[b][c];
  };
  const determinant = [0, 1, 2].reduce((sum, i) => sum + m[0][i] * cofactor(0, i), 0);
  return [0, 1, 2].map((row) => [0, 1, 2].map((column) => cofactor(column, row) / determinant));
}

/**
 * XYZ of full red, green and blue of sRGB, seen with the white of profiles.
 * @returns {number[][]} One XYZ per color.
 */
export function colorants() {
  const primaries = PRIMARIES.map(xyz);
  // Red, green and blue together give white.
  const white = xyz(SCREEN_WHITE);
  const amounts = apply(inverse([0, 1, 2].map((row) => primaries.map((p) => p[row]))), white);
  const [from, to] = [white, PROFILE_WHITE].map((w) => apply(RESPONSE, w));
  const back = inverse(RESPONSE);
  return primaries.map((p, color) => apply(back, apply(RESPONSE, p.map((v) => v * amounts[color])).map((v, i) => (v * to[i]) / from[i])));
}

/**
 * Makes the color profile of sRGB from the published values of the color space (ICC.1:2001-04, version 2.4,
 * which all viewers read; IEC 61966-2-1). It is computed, not copied, so no license is involved.
 * @returns {Uint8Array} ICC profile.
 */
export function srgbProfile() {
  const text = (s) => [...s].map((c) => c.charCodeAt(0));
  const long = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  // Numbers with 16 bits behind the point (ICC.1, 6.5.26)
  const point = (value) => [...text('XYZ \0\0\0\0'), ...value.flatMap((v) => long(Math.round(v * 65536)))];
  const curve = [...text('curv\0\0\0\0'), ...long(CURVE_SIZE)];
  for (let i = 0; i < CURVE_SIZE; i++) {
    const v = i / (CURVE_SIZE - 1);
    const light = Math.round((v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * 65535);
    curve.push(light >> 8, light & 255);
  }
  // ICC.1, 6.5.17: length and text, then the empty names in Unicode and in the script of old systems
  const description = [...text('desc\0\0\0\0'), ...long(PROFILE_NAME.length + 1), ...text(PROFILE_NAME), ...Array(1 + 8 + 3 + 67).fill(0)];
  const [red, green, blue] = colorants().map(point);
  const tags = [['desc', description], ['cprt', text('text\0\0\0\0No copyright, use freely\0')], ['wtpt', point(PROFILE_WHITE)],
    ['rXYZ', red], ['gXYZ', green], ['bXYZ', blue], ['rTRC', curve], ['gTRC', curve], ['bTRC', curve]];
  const table = long(tags.length);
  const data = [];
  const places = new Map();
  for (const [name, content] of tags) {
    // The three colors share their curve.
    if (!places.has(content)) {
      places.set(content, 128 + 4 + 12 * tags.length + data.length);
      data.push(...content, ...Array((4 - (content.length % 4)) % 4).fill(0));
    }
    table.push(...text(name), ...long(places.get(content)), ...long(content.length));
  }
  // The header (ICC.1, 6.1) has zeros for what is not known, such as the maker.
  const out = new Uint8Array(128 + table.length + data.length);
  out.set(long(out.length));
  out.set([2, 0x40], 8); // version 2.4
  out.set(text('mntrRGB XYZ '), 12);
  out.set([0x07, 0xea, 0, 12, 0, 29], 24); // A date is required: the day on which this profile was defined.
  out.set(text('acsp'), 36);
  out.set(point(PROFILE_WHITE).slice(8), 68);
  out.set(table, 128);
  out.set(data, 128 + table.length);
  return out;
}

/**
 * The metadata (6.6; ISO 16684-1): part and conformance level of PDF/A, and the producer. Like the document
 * information they name neither time nor input.
 * @returns {string} XMP packet; its identifier and the addresses are fixed by the standards.
 */
export function xmpPacket() {
  return `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
<pdfaid:part>2</pdfaid:part>
<pdfaid:conformance>B</pdfaid:conformance>
<pdf:Producer>${PRODUCER}</pdf:Producer>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="r"?>`;
}

/**
 * Tells whether an ICC profile may describe image samples in a PDF (ISO 32000-1, 8.6.5.5; here 6.2.4.2).
 * @param {Uint8Array} icc Profile.
 * @param {1|3} components Colors of the image.
 * @returns {boolean} True for a complete profile up to version 4 of a suitable class and color space.
 */
export function usableProfile(icc, components) {
  if (icc.length < 132) return false;
  const tag = (at) => String.fromCharCode(...icc.subarray(at, at + 4));
  const size = new DataView(icc.buffer, icc.byteOffset).getUint32(0);
  return size === icc.length && icc[8] >= 2 && icc[8] <= 4 && tag(36) === 'acsp' && ['scnr', 'mntr', 'prtr', 'spac'].includes(tag(12))
    && tag(16) === (components === 1 ? 'GRAY' : 'RGB ');
}

/** Enumerated color spaces of a JP2 file (ISO/IEC 15444-1, I.5.3.3) → channels: sRGB, gray, sYCC. */
const JP2_CHANNELS = new Map([[16, 3], [17, 1], [18, 3]]);

/**
 * Tells whether JPEG 2000 data may be in a PDF/A file as it is (6.2.8.3): a JP2 file with one color
 * description that suits its channels, gray or RGB (also as YCC) without further channels, up to 38 bits
 * without sign. The standard allows somewhat more; such images are decoded instead.
 * @param {Uint8Array} d JPEG 2000 data.
 * @returns {boolean} True if it may.
 */
export function jpxFitsArchive(d) {
  const view = new DataView(d.buffer, d.byteOffset, d.length);
  let header = null;
  /** Color descriptions: which number of channels each suits. */
  const colors = [];
  let fits = true;
  const walk = (from, to) => {
    for (let at = from; at + 8 <= to;) {
      const length = view.getUint32(at) || to - at;
      const type = String.fromCharCode(...d.subarray(at + 4, at + 8));
      if (type === 'jp2c') return;
      if (length < 8 || at + length > to) { fits = false; return; }
      const body = at + 8;
      if (type === 'jp2h') walk(body, at + length);
      else if (type === 'ihdr' && length >= 22) header = { channels: view.getUint16(body + 8), bits: d[body + 10] };
      else if (type === 'colr' && length >= 11) {
        // Method 1: enumerated; 2: a restricted ICC profile
        const profile = d.subarray(body + 3, at + length);
        if (d[body] === 1 && length >= 15) colors.push((channels) => JP2_CHANNELS.get(view.getUint32(body + 3)) === channels);
        else colors.push((channels) => d[body] === 2 && usableProfile(profile, channels));
      } else if (type === 'pclr' || type === 'cdef' || type === 'bpcc') fits = false;
      at += length;
    }
  };
  // A bare codestream says nothing about its colors.
  if (d.length < 12 || view.getUint32(4) !== 0x6a502020) return false;
  walk(0, d.length);
  // The depth is given less 1; bit 7 stands for values with sign (I.5.3.1).
  return fits && colors.length === 1 && (header?.channels === 1 || header?.channels === 3) && header.bits < 38 && colors[0](header.channels);
}
