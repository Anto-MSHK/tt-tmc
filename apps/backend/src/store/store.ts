import {
  bitmapSet,
  bitmapGet,
  bitmapClear,
  bitmapCount,
} from '@tt-tmc/shared/bitmap';
import { generateKeyBetween } from '@tt-tmc/shared/rank';
import { expandPrefixFilter, MAX_POOL_ID } from '@tt-tmc/shared/prefix';
import type { Item, SelectedItem, ActionResult } from '@tt-tmc/contracts';
import { BTree, type BTreeInstance } from '../cjs-compat.js';

const BITMAP_BYTES = Math.ceil(MAX_POOL_ID / 8);

export interface SSEEvent {
  type: string;
  data: Record<string, unknown>;
  version: number;
}

export type SSESubscriber = (event: SSEEvent) => void;

export class Store {
  /**
   * Bitmap of removed IDs in [1..MAX_POOL_ID].
   * Bit set = ID NOT available (selected or removed).
   */
  universeRemoved = new Uint8Array(BITMAP_BYTES);

  /** User-added IDs outside [1..MAX_POOL_ID] (or re-added after removal). */
  extra: BTreeInstance<number, true> = new BTree<number, true>();

  /** Selected items: rank (lexicographic string) -> id. */
  selectedByRank: BTreeInstance<string, number> = new BTree<string, number>();

  /** Reverse index: id -> rank. */
  rankById = new Map<number, string>();

  /** Monotonic version counter for ETag / SSE. */
  version = 0;

  /** True when state changed since last snapshot. */
  dirty = false;

  /** Whether snapshot has been loaded (for readiness check). */
  snapshotLoaded = false;

  private subscribers = new Set<SSESubscriber>();

  subscribe(fn: SSESubscriber): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  broadcast(event: SSEEvent): void {
    for (const fn of this.subscribers) fn(event);
  }

  private markDirty(): void {
    this.dirty = true;
  }

  // ─── Queries ────────────────────────────────────────────

  get totalItems(): number {
    const universeAvailable = MAX_POOL_ID - bitmapCount(this.universeRemoved);
    const extraAvailable = this.extra.size - this.countExtraSelected();
    return universeAvailable + extraAvailable;
  }

  private countExtraSelected(): number {
    let count = 0;
    for (const [id] of this.rankById) {
      if (id > MAX_POOL_ID && this.extra.has(id)) count++;
    }
    return count;
  }

  get totalSelected(): number {
    return this.selectedByRank.size;
  }

  /** Check if id exists in the available pool (universe minus removed + extra minus selected). */
  isAvailable(id: number): boolean {
    if (this.rankById.has(id)) return false;
    if (id >= 1 && id <= MAX_POOL_ID) return !bitmapGet(this.universeRemoved, id);
    return this.extra.has(id);
  }

  /** Check if id exists anywhere in the system (pool + extra + selected). */
  exists(id: number): boolean {
    if (this.rankById.has(id)) return true;
    if (id >= 1 && id <= MAX_POOL_ID) return true;
    return this.extra.has(id);
  }

  private matchesPrefix(id: number, filter: string): boolean {
    return String(id).startsWith(filter);
  }

  /**
   * Cursor-paginate available items.
   * afterId = last seen ID (exclusive), 0 or undefined = from start.
   */
  iterateAvailable(
    afterId: number | undefined,
    limit: number,
    filter?: string,
  ): { items: Item[]; nextCursor: number | null; hasMore: boolean } {
    const items: Item[] = [];
    const startId = afterId != null ? afterId + 1 : 1;

    if (filter && filter.trim() !== '') {
      const ranges = expandPrefixFilter(filter);
      for (const [lo, hi] of ranges) {
        const effectiveLo = Math.max(lo, startId);
        if (effectiveLo > hi) continue;
        for (let id = effectiveLo; id <= hi && items.length < limit + 1; id++) {
          if (bitmapGet(this.universeRemoved, id)) continue;
          if (this.rankById.has(id)) continue;
          items.push({ id, label: `Item ${id}` });
        }
        if (items.length > limit) break;
      }

      if (items.length <= limit) {
        this.extra.forRange(
          Math.max(startId, MAX_POOL_ID + 1),
          Number.MAX_SAFE_INTEGER,
          true,
          (id: number) => {
            if (items.length > limit) return { break: 0 } as { break: number };
            if (this.rankById.has(id)) return;
            if (!this.matchesPrefix(id, filter)) return;
            items.push({ id, label: `Item ${id}` });
            return;
          },
        );
      }
    } else {
      for (let id = Math.max(startId, 1); id <= MAX_POOL_ID && items.length < limit + 1; id++) {
        if (bitmapGet(this.universeRemoved, id)) continue;
        if (this.rankById.has(id)) continue;
        items.push({ id, label: `Item ${id}` });
      }

      if (items.length <= limit) {
        this.extra.forRange(
          Math.max(startId, MAX_POOL_ID + 1),
          Number.MAX_SAFE_INTEGER,
          true,
          (id: number) => {
            if (items.length > limit) return { break: 0 } as { break: number };
            if (this.rankById.has(id)) return;
            items.push({ id, label: `Item ${id}` });
            return;
          },
        );
      }
    }

    const hasMore = items.length > limit;
    if (hasMore) items.pop();
    const nextCursor = items.length > 0 ? items[items.length - 1]!.id : null;
    return { items, nextCursor, hasMore };
  }

  /**
   * Cursor-paginate selected items.
   * afterRank = last seen rank (exclusive), undefined = from start.
   */
  iterateSelected(
    afterRank: string | undefined,
    limit: number,
    filter?: string,
  ): { items: SelectedItem[]; nextCursor: string | null; hasMore: boolean } {
    const items: SelectedItem[] = [];
    let started = afterRank == null;

    this.selectedByRank.forEachPair((rank: string, id: number) => {
      if (items.length > limit) return { break: 0 } as { break: number };
      if (!started) {
        if (rank === afterRank) started = true;
        return;
      }
      if (filter && !this.matchesPrefix(id, filter)) return;
      items.push({ id, rank, label: `Item ${id}` });
      return;
    });

    const hasMore = items.length > limit;
    if (hasMore) items.pop();
    const nextCursor = items.length > 0 ? items[items.length - 1]!.rank : null;
    return { items, nextCursor, hasMore };
  }

  // ─── Mutations ──────────────────────────────────────────

  select(id: number, afterId?: number): { ok: boolean; rank?: string; reason?: string } {
    if (!this.isAvailable(id)) {
      if (this.rankById.has(id)) return { ok: false, reason: 'ALREADY_SELECTED' };
      return { ok: false, reason: 'ID_NOT_FOUND' };
    }

    let afterRank: string | null = null;
    if (afterId != null) {
      afterRank = this.rankById.get(afterId) ?? null;
    }

    let beforeRank: string | null = null;
    if (afterRank != null) {
      let found = false;
      this.selectedByRank.forEachPair((rank: string) => {
        if (found) {
          beforeRank = rank;
          return { break: 0 } as { break: number };
        }
        if (rank === afterRank) found = true;
        return;
      });
    } else {
      const lastEntry = this.selectedByRank.maxKey();
      afterRank = lastEntry ?? null;
    }

    const newRank = generateKeyBetween(afterRank, beforeRank);
    this.selectedByRank.set(newRank, id);
    this.rankById.set(id, newRank);

    if (id >= 1 && id <= MAX_POOL_ID) {
      bitmapSet(this.universeRemoved, id);
    }

    this.version++;
    this.markDirty();
    this.broadcast({
      type: 'selected-changed',
      data: { added: [id], removed: [], ranks: { [id]: newRank } },
      version: this.version,
    });

    return { ok: true, rank: newRank };
  }

  unselect(id: number): { ok: boolean; reason?: string } {
    const rank = this.rankById.get(id);
    if (rank == null) return { ok: false, reason: 'NOT_SELECTED' };

    this.selectedByRank.delete(rank);
    this.rankById.delete(id);

    if (id >= 1 && id <= MAX_POOL_ID) {
      bitmapClear(this.universeRemoved, id);
    }

    this.version++;
    this.markDirty();
    this.broadcast({
      type: 'selected-changed',
      data: { added: [], removed: [id] },
      version: this.version,
    });

    return { ok: true };
  }

  move(
    id: number,
    beforeId?: number,
    afterId?: number,
  ): { ok: boolean; newRank?: string; reason?: string } {
    const oldRank = this.rankById.get(id);
    if (oldRank == null) return { ok: false, reason: 'NOT_SELECTED' };

    const bRank = beforeId != null ? (this.rankById.get(beforeId) ?? null) : null;
    const aRank = afterId != null ? (this.rankById.get(afterId) ?? null) : null;

    const newRank = generateKeyBetween(aRank, bRank);

    this.selectedByRank.delete(oldRank);
    this.selectedByRank.set(newRank, id);
    this.rankById.set(id, newRank);

    this.version++;
    this.markDirty();
    this.broadcast({
      type: 'selected-reordered',
      data: { id, newRank },
      version: this.version,
    });

    return { ok: true, newRank };
  }

  addItems(ids: number[]): {
    added: number[];
    rejected: Array<{ id: number; reason: string }>;
    duplicates: number[];
  } {
    const added: number[] = [];
    const rejected: Array<{ id: number; reason: string }> = [];
    const duplicates: number[] = [];

    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id < 1) {
        rejected.push({ id, reason: 'INVALID_ID' });
        continue;
      }
      if (this.exists(id)) {
        duplicates.push(id);
        continue;
      }
      this.extra.set(id, true);
      added.push(id);
    }

    if (added.length > 0) {
      this.version++;
      this.markDirty();
      this.broadcast({
        type: 'items-added',
        data: { ids: added },
        version: this.version,
      });
    }

    return { added, rejected, duplicates };
  }

  // ─── Batch actions ──────────────────────────────────────

  executeBatchActions(
    actions: Array<{
      op: 'select' | 'unselect' | 'move';
      id: number;
      beforeId?: number;
      afterId?: number;
    }>,
  ): ActionResult[] {
    const results: ActionResult[] = [];
    for (const action of actions) {
      switch (action.op) {
        case 'select': {
          const r = this.select(action.id, action.afterId);
          results.push({ op: 'select', id: action.id, ok: r.ok, rank: r.rank, reason: r.reason });
          break;
        }
        case 'unselect': {
          const r = this.unselect(action.id);
          results.push({ op: 'unselect', id: action.id, ok: r.ok, reason: r.reason });
          break;
        }
        case 'move': {
          const r = this.move(action.id, action.beforeId, action.afterId);
          results.push({
            op: 'move',
            id: action.id,
            ok: r.ok,
            newRank: r.newRank,
            reason: r.reason,
          });
          break;
        }
      }
    }
    return results;
  }
}

export const store = new Store();
