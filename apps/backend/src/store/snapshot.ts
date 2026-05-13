import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { bitmapSet } from '@tt-tmc/shared/bitmap';
import { MAX_POOL_ID } from '@tt-tmc/shared/prefix';
import { BTree, type BTreeInstance } from '../cjs-compat.js';
import type { Store } from './store.js';
import { logger } from '../middleware/logger.js';

const BITMAP_BYTES = Math.ceil(MAX_POOL_ID / 8);

interface SnapshotData {
  version: number;
  removedIds: number[];
  extra: number[];
  selected: Array<{ id: number; rank: string }>;
}

export function serializeStore(store: Store): string {
  const removedIds: number[] = [];
  for (let id = 1; id <= MAX_POOL_ID; id++) {
    const byte = (id - 1) >>> 3;
    const mask = 1 << ((id - 1) & 7);
    if (store.universeRemoved[byte]! & mask) {
      removedIds.push(id);
    }
  }

  const extra: number[] = [];
  store.extra.forEachPair((k: number) => {
    extra.push(k);
  });

  const selected: Array<{ id: number; rank: string }> = [];
  store.selectedByRank.forEachPair((rank: string, id: number) => {
    selected.push({ id, rank });
  });

  const data: SnapshotData = {
    version: store.version,
    removedIds,
    extra,
    selected,
  };

  return JSON.stringify(data);
}

export function deserializeStore(store: Store, json: string): void {
  const data: SnapshotData = JSON.parse(json) as SnapshotData;

  store.universeRemoved = new Uint8Array(BITMAP_BYTES);
  for (const id of data.removedIds) {
    bitmapSet(store.universeRemoved, id);
  }

  store.extra = new BTree<number, true>();
  for (const id of data.extra) {
    store.extra.set(id, true);
  }

  store.selectedByRank = new BTree<string, number>();
  store.rankById = new Map<number, string>();
  for (const { id, rank } of data.selected) {
    store.selectedByRank.set(rank, id);
    store.rankById.set(id, rank);
  }

  store.version = data.version;
  store.dirty = false;
}

const SNAPSHOT_DIR = process.env.SNAPSHOT_PATH
  ? path.dirname(process.env.SNAPSHOT_PATH)
  : './data';
const SNAPSHOT_FILE = process.env.SNAPSHOT_PATH || './data/snapshot.json';

export async function loadSnapshot(store: Store): Promise<void> {
  try {
    const json = await fs.readFile(SNAPSHOT_FILE, 'utf-8');
    deserializeStore(store, json);
    logger.info({ version: store.version, selected: store.totalSelected }, 'snapshot loaded');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      logger.info('no snapshot found, starting fresh');
    } else {
      logger.error({ err }, 'failed to load snapshot, starting fresh');
    }
  }
  store.snapshotLoaded = true;
}

export async function saveSnapshot(store: Store): Promise<void> {
  if (!store.dirty) return;

  await fs.mkdir(SNAPSHOT_DIR, { recursive: true });
  const tmp = SNAPSHOT_FILE + '.tmp';
  await fs.writeFile(tmp, serializeStore(store), 'utf-8');
  await fs.rename(tmp, SNAPSHOT_FILE);
  store.dirty = false;
  logger.info({ version: store.version }, 'snapshot saved');
}

let snapshotTimer: ReturnType<typeof setInterval> | undefined;

export function startSnapshotLoop(store: Store, intervalMs = 5_000): void {
  snapshotTimer = setInterval(() => {
    saveSnapshot(store).catch((err) => {
      logger.error({ err }, 'snapshot save failed');
    });
  }, intervalMs);
}

export function stopSnapshotLoop(): void {
  if (snapshotTimer) {
    clearInterval(snapshotTimer);
    snapshotTimer = undefined;
  }
}
