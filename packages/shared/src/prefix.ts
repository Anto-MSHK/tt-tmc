/** Inclusive upper bound of the built-in pool (PRD §1). */
export const MAX_POOL_ID = 1_000_000;

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Array<[number, number]> = [];
  let [curLo, curHi] = sorted[0]!;
  for (let i = 1; i < sorted.length; i++) {
    const [lo, hi] = sorted[i]!;
    if (lo <= curHi + 1) {
      curHi = Math.max(curHi, hi);
    } else {
      out.push([curLo, curHi]);
      curLo = lo;
      curHi = hi;
    }
  }
  out.push([curLo, curHi]);
  return out;
}

/**
 * Prefix match on canonical decimal strings, intersected with [1, MAX_POOL_ID].
 * Empty prefix → full pool range. Leading "0" (except unused edge cases) → no matches.
 */
export function expandPrefixFilter(prefix: string): Array<[number, number]> {
  const p = prefix.trim();
  if (p === '') return [[1, MAX_POOL_ID]];
  if (!/^\d+$/.test(p)) return [];
  if (p[0] === '0') return [];

  const ranges: Array<[number, number]> = [];
  const maxLen = String(MAX_POOL_ID).length;

  for (let len = p.length; len <= maxLen; len++) {
    const lowStr = p + '0'.repeat(len - p.length);
    const highStr = p + '9'.repeat(len - p.length);
    let low = Number(lowStr);
    let high = Number(highStr);
    low = Math.max(low, 1);
    high = Math.min(high, MAX_POOL_ID);
    if (low <= high) ranges.push([low, high]);
  }

  return mergeRanges(ranges);
}
