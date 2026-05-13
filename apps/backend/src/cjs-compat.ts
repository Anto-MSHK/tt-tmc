import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment */

// sorted-btree exports `export default class BTree` in its .d.ts, but the
// CJS output is `module.exports = { default: BTree, ... }`.  Under NodeNext
// `import X from 'sorted-btree'` gives the *namespace*, not the class.
// We require() to get the actual object and pull `.default`.
const _sorted: any = require('sorted-btree');
export const BTree: BTreeConstructor = _sorted.default ?? _sorted;

// pino-http has the same CJS-vs-ESM shape issue.
const _pinoHttp: any = require('pino-http');
export const pinoHttp: typeof import('pino-http').default = _pinoHttp.default ?? _pinoHttp;

/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment */

// Re-export a usable constructor type for BTree
export interface BTreeConstructor {
  new <K = any, V = any>(entries?: [K, V][]): BTreeInstance<K, V>;
}

export interface BTreeInstance<K, V> {
  readonly size: number;
  set(key: K, value: V): boolean;
  get(key: K): V | undefined;
  has(key: K): boolean;
  delete(key: K): boolean;
  maxKey(): K | undefined;
  minKey(): K | undefined;
  forEachPair(
    callback: (key: K, value: V) => { break: number } | void,
    lowestKey?: K,
    highestKey?: K,
  ): number;
  forRange(
    low: K,
    high: K,
    includeHigh: boolean,
    callback: (key: K, value: V) => { break: number } | void,
  ): number;
}
