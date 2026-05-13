const BITS = 8;

function assertValidId(id: number): void {
  if (!Number.isInteger(id) || id < 1) {
    throw new RangeError(`bitmap id must be a positive integer, got ${id}`);
  }
}

/** Zero-based bit index for id (id 1 → bit 0). */
export function idToBitIndex(id: number): number {
  assertValidId(id);
  return id - 1;
}

export function bitmapByteLength(bitCount: number): number {
  return Math.ceil(bitCount / BITS);
}

/** Set bit for 1-based id. */
export function bitmapSet(buf: Uint8Array, id: number): void {
  const bit = idToBitIndex(id);
  const byte = bit >>> 3;
  const mask = 1 << (bit & 7);
  buf[byte] = buf[byte]! | mask;
}

export function bitmapGet(buf: Uint8Array, id: number): boolean {
  const bit = idToBitIndex(id);
  const byte = bit >>> 3;
  const mask = 1 << (bit & 7);
  return (buf[byte]! & mask) !== 0;
}

export function bitmapClear(buf: Uint8Array, id: number): void {
  const bit = idToBitIndex(id);
  const byte = bit >>> 3;
  const mask = 1 << (bit & 7);
  buf[byte] = buf[byte]! & ~mask;
}

/** Count set bits in the whole buffer (up to buf.length * 8). */
export function bitmapCount(buf: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    let v = buf[i]!;
    while (v) {
      n += v & 1;
      v >>>= 1;
    }
  }
  return n;
}
