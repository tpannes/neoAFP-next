/**
 * Marker segments of a JPEG (ITU-T T.81 Annex B): one reader for the image header, the frame
 * size and the ICC/XMP segments (code review on 2.0.6 finding 08).
 *
 * - Any marker may be preceded by fill bytes X'FF' (B.1.1.2).
 * - TEM (X'01'), RST0–RST7 (X'D0'–X'D7') and SOI (X'D8') have no length.
 * - Reading stops at the start of scan (SOS, X'DA') or the end of image (EOI, X'D9').
 */

/**
 * Lists the marker segments of a JPEG before the image data.
 * @param {Uint8Array} d JPEG (starting with SOI).
 * @returns {{marker: number, data: Uint8Array}[]} Segments (data without the length).
 */
export function jpegSegments(d) {
  const out = [];
  if (d[0] !== 0xff || d[1] !== 0xd8) return out;
  let pos = 2;
  while (pos < d.length) {
    if (d[pos] !== 0xff) break;
    while (pos < d.length && d[pos] === 0xff) pos++;
    if (pos >= d.length) break;
    const marker = d[pos++];
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0x00 || marker === 0xda || marker === 0xd9) break;
    if (pos + 2 > d.length) break;
    const len = (d[pos] << 8) | d[pos + 1];
    if (len < 2) break;
    // A segment cut off by the end of the data (only the first data field read) is given as far
    // as it goes, and is the last one.
    out.push({ marker, data: d.subarray(pos + 2, Math.min(pos + len, d.length)) });
    pos += len;
  }
  return out;
}

/**
 * Tells whether a marker starts a frame (SOF0–SOF15 without DHT X'C4', JPG X'C8', DAC X'CC').
 * @param {number} marker Marker code.
 * @returns {boolean} True for a frame header.
 */
export function isFrameMarker(marker) {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}
