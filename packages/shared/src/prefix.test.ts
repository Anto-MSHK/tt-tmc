import { describe, expect, it } from 'vitest';

import { bitmapByteLength, bitmapClear, bitmapCount, bitmapGet, bitmapSet } from './bitmap.js';
import { expandPrefixFilter, MAX_POOL_ID } from './prefix.js';

describe('expandPrefixFilter', () => {
  it('returns full pool for empty / whitespace prefix', () => {
    expect(expandPrefixFilter('')).toEqual([[1, MAX_POOL_ID]]);
    expect(expandPrefixFilter('   ')).toEqual([[1, MAX_POOL_ID]]);
  });

  it('returns empty for non-digits and leading zero', () => {
    expect(expandPrefixFilter('abc')).toEqual([]);
    expect(expandPrefixFilter('12a')).toEqual([]);
    expect(expandPrefixFilter('0')).toEqual([]);
    expect(expandPrefixFilter('012')).toEqual([]);
  });

  it('expands "12" into merged ranges', () => {
    expect(expandPrefixFilter('12')).toEqual([
      [12, 12],
      [120, 129],
      [1200, 1299],
      [12000, 12999],
      [120000, 129999],
    ]);
  });

  it('handles "999999"', () => {
    expect(expandPrefixFilter('999999')).toEqual([[999_999, 999_999]]);
  });

  it('handles "1000001" outside pool', () => {
    expect(expandPrefixFilter('1000001')).toEqual([]);
  });

  it('handles "1" from single digit through 1M', () => {
    const r = expandPrefixFilter('1');
    expect(r[0]).toEqual([1, 1]);
    expect(r.at(-1)).toEqual([1_000_000, MAX_POOL_ID]);
    expect(r.length).toBeGreaterThan(1);
  });
});

describe('bitmap', () => {
  it('sets, reads, clears bits for ids 1..', () => {
    const buf = new Uint8Array(bitmapByteLength(16));
    bitmapSet(buf, 1);
    bitmapSet(buf, 16);
    expect(bitmapGet(buf, 1)).toBe(true);
    expect(bitmapGet(buf, 2)).toBe(false);
    expect(bitmapGet(buf, 16)).toBe(true);
    expect(bitmapCount(buf)).toBe(2);
    bitmapClear(buf, 1);
    expect(bitmapGet(buf, 1)).toBe(false);
    expect(bitmapCount(buf)).toBe(1);
  });
});
