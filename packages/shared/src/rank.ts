import { generateKeyBetween as fiGenerateKeyBetween } from 'fractional-indexing';

/**
 * Lexicographic rank between two neighbors (Figma/Linear-style).
 * Wraps `fractional-indexing` for a single import surface in the monorepo.
 */
export function generateKeyBetween(a: string | null, b: string | null): string {
  return fiGenerateKeyBetween(a, b);
}
