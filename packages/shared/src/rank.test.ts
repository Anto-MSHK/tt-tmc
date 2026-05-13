import { describe, expect, it } from 'vitest';

import { generateKeyBetween } from './rank.js';

describe('generateKeyBetween', () => {
  it('orders keys between null bounds', () => {
    const a = generateKeyBetween(null, null);
    const b = generateKeyBetween(a, null);
    const c = generateKeyBetween(a, b);
    expect(a < b).toBe(true);
    expect(a < c && c < b).toBe(true);
  });
});
