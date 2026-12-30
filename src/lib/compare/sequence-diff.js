/**
 * Compares two lists and finds the stretches that differ (AFP compare, specs/003-afp-compare).
 *
 * Like the "diff" of two text files: entries that both lists have in the same order stay, all
 * others are reported as removed, added or replaced. Memory is bounded: equal starts and ends are
 * skipped first; short middles use a table, long ones the method of Myers (time and memory grow
 * with the number of differences); beyond its limit the rest is reported as one replaced stretch.
 */

/** Table cells at most (two bytes each). */
const MAX_CELLS = 4e6;
/** Differences at most for long lists. */
const MAX_DIFFERENCES = 2000;

/**
 * @typedef {{a0: number, a1: number, b0: number, b1: number}} Change
 *   Entries a0 up to (not including) a1 of the left list are replaced by b0 up to b1 of the right one.
 */

/**
 * Finds the differing stretches of two lists.
 * @param {number} n Length of the left list.
 * @param {number} m Length of the right list.
 * @param {(i: number, j: number) => boolean} equal Whether entry i on the left equals entry j on the right.
 * @returns {Change[]} Changes in order.
 */
export function diffSequences(n, m, equal) {
  let start = 0;
  while (start < n && start < m && equal(start, start)) start++;
  let endA = n;
  let endB = m;
  while (endA > start && endB > start && equal(endA - 1, endB - 1)) {
    endA--;
    endB--;
  }
  const rows = endA - start;
  const cols = endB - start;
  if (!rows && !cols) return [];
  if (!rows || !cols) return [{ a0: start, a1: endA, b0: start, b1: endB }];
  const same = (i, j) => equal(start + i, start + j);
  const matches = rows * cols <= MAX_CELLS ? tableMatches(rows, cols, same) : myersMatches(rows, cols, same);
  const changes = [];
  let i = 0;
  let j = 0;
  for (const [p, q] of [...matches, [rows, cols]]) {
    if (p > i || q > j) changes.push({ a0: start + i, a1: start + p, b0: start + j, b1: start + q });
    i = p + 1;
    j = q + 1;
  }
  return changes;
}

/**
 * Longest common subsequence with a table. The shorter list has at most 2,000 entries here
 * (MAX_CELLS), so lengths fit in 16 bits.
 * @param {number} n Left length.
 * @param {number} m Right length.
 * @param {(i: number, j: number) => boolean} same Equality.
 * @returns {[number, number][]} Matching positions in order.
 */
function tableMatches(n, m, same) {
  const w = m + 1;
  const len = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i * w + j] = same(i, j) ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    }
  }
  const out = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (same(i, j)) out.push([i++, j++]);
    else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * Longest common subsequence after E. W. Myers, "An O(ND) Difference Algorithm and Its
 * Variations" (1986): the furthest point reached on every diagonal, for 0, 1, 2 … differences.
 * @param {number} n Left length.
 * @param {number} m Right length.
 * @param {(i: number, j: number) => boolean} same Equality.
 * @returns {[number, number][]} Matching positions in order; none if there are more differences
 *   than MAX_DIFFERENCES.
 */
function myersMatches(n, m, same) {
  const steps = [];
  let v = new Int32Array(3);
  for (let d = 0; d <= Math.min(n + m, MAX_DIFFERENCES); d++) {
    // Diagonals −d … d are stored from index 1; one spare entry at each side.
    const next = new Int32Array(2 * d + 3).fill(-1);
    for (let k = -d; k <= d; k += 2) {
      let x = 0;
      if (d) {
        const down = k + 1 <= d - 1 ? v[k + 1 + d] : -1;
        const right = k - 1 >= 1 - d ? v[k - 1 + d] : -1;
        x = right < 0 || (down >= 0 && right < down) ? down : right + 1;
        if (k === -d) x = down;
        if (k === d) x = right + 1;
      }
      let y = x - k;
      while (x < n && y < m && x >= 0 && y >= 0 && same(x, y)) {
        x++;
        y++;
      }
      next[k + d + 1] = x;
      if (x >= n && y >= m && x - y === n - m) {
        steps.push(next);
        return trace(steps, n, m);
      }
    }
    steps.push(next);
    v = next;
  }
  return [];
}

/**
 * Walks back through the points reached (myersMatches) and collects the matches.
 * @param {Int32Array[]} steps Furthest points per number of differences.
 * @param {number} n Left length.
 * @param {number} m Right length.
 * @returns {[number, number][]} Matching positions in order.
 */
function trace(steps, n, m) {
  const out = [];
  let x = n;
  let y = m;
  for (let d = steps.length - 1; d >= 0; d--) {
    const k = x - y;
    let px = 0;
    let py = 0;
    let startX = 0;
    if (d) {
      const v = steps[d - 1];
      const down = k + 1 <= d - 1 ? v[k + 1 + d] : -1;
      const right = k - 1 >= 1 - d ? v[k - 1 + d] : -1;
      const goDown = k === -d || (k !== d && (right < 0 || (down >= 0 && right < down)));
      px = goDown ? down : right;
      py = px - (goDown ? k + 1 : k - 1);
      startX = goDown ? px : px + 1;
    }
    while (x > startX) out.push([--x, --y]);
    x = px;
    y = py;
  }
  return out.reverse();
}
