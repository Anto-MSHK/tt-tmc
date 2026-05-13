import { describe, it, expect, beforeEach } from 'vitest';
import { Store } from '../src/store/store.js';
import { serializeStore, deserializeStore } from '../src/store/snapshot.js';

describe('Store', () => {
  let store: Store;

  beforeEach(() => {
    store = new Store();
    store.snapshotLoaded = true;
  });

  describe('iterateAvailable', () => {
    it('returns first N items from universe', () => {
      const result = store.iterateAvailable(undefined, 5);
      expect(result.items).toHaveLength(5);
      expect(result.items[0]!.id).toBe(1);
      expect(result.items[4]!.id).toBe(5);
      expect(result.hasMore).toBe(true);
      expect(result.nextCursor).toBe(5);
    });

    it('respects cursor for pagination', () => {
      const page1 = store.iterateAvailable(undefined, 3);
      const page2 = store.iterateAvailable(page1.nextCursor!, 3);
      expect(page2.items[0]!.id).toBe(4);
      expect(page2.items[2]!.id).toBe(6);
    });

    it('skips selected items', () => {
      store.select(2);
      store.select(4);
      const result = store.iterateAvailable(undefined, 5);
      expect(result.items.map((i) => i.id)).toEqual([1, 3, 5, 6, 7]);
    });

    it('applies prefix filter', () => {
      const result = store.iterateAvailable(undefined, 5, '12');
      expect(result.items.every((i) => String(i.id).startsWith('12'))).toBe(true);
      expect(result.items[0]!.id).toBe(12);
    });

    it('includes extra items after universe', () => {
      store.addItems([2_000_000, 3_000_000]);
      const result = store.iterateAvailable(999_999, 5);
      expect(result.items.map((i) => i.id)).toEqual([1_000_000, 2_000_000, 3_000_000]);
      expect(result.hasMore).toBe(false);
    });

    it('returns empty for empty filter match', () => {
      const result = store.iterateAvailable(undefined, 5, '0');
      expect(result.items).toHaveLength(0);
    });
  });

  describe('iterateSelected', () => {
    it('returns empty when nothing selected', () => {
      const result = store.iterateSelected(undefined, 10);
      expect(result.items).toHaveLength(0);
      expect(result.hasMore).toBe(false);
    });

    it('returns selected items in rank order', () => {
      store.select(10);
      store.select(5);
      store.select(20);
      const result = store.iterateSelected(undefined, 10);
      expect(result.items.map((i) => i.id)).toEqual([10, 5, 20]);
    });

    it('supports cursor pagination', () => {
      for (let i = 1; i <= 10; i++) store.select(i);
      const page1 = store.iterateSelected(undefined, 3);
      expect(page1.items).toHaveLength(3);
      expect(page1.hasMore).toBe(true);

      const page2 = store.iterateSelected(page1.nextCursor!, 3);
      expect(page2.items).toHaveLength(3);
      expect(page2.items[0]!.id).toBe(4);
    });

    it('applies prefix filter', () => {
      store.select(12);
      store.select(120);
      store.select(23);
      const result = store.iterateSelected(undefined, 10, '12');
      expect(result.items.map((i) => i.id)).toEqual([12, 120]);
    });
  });

  describe('select', () => {
    it('selects an available item', () => {
      const r = store.select(42);
      expect(r.ok).toBe(true);
      expect(r.rank).toBeDefined();
      expect(store.totalSelected).toBe(1);
    });

    it('rejects already selected item', () => {
      store.select(42);
      const r = store.select(42);
      expect(r.ok).toBe(false);
      expect(r.reason).toBe('ALREADY_SELECTED');
    });

    it('removes item from available pool', () => {
      store.select(1);
      expect(store.isAvailable(1)).toBe(false);
      const result = store.iterateAvailable(undefined, 3);
      expect(result.items[0]!.id).toBe(2);
    });

    it('increments version', () => {
      const v0 = store.version;
      store.select(1);
      expect(store.version).toBe(v0 + 1);
    });

    it('selects after a specific item', () => {
      store.select(10);
      store.select(20);
      store.select(30, 10);
      const result = store.iterateSelected(undefined, 10);
      expect(result.items.map((i) => i.id)).toEqual([10, 30, 20]);
    });
  });

  describe('unselect', () => {
    it('unselects a selected item', () => {
      store.select(42);
      const r = store.unselect(42);
      expect(r.ok).toBe(true);
      expect(store.totalSelected).toBe(0);
    });

    it('returns item to available pool', () => {
      store.select(1);
      store.unselect(1);
      expect(store.isAvailable(1)).toBe(true);
    });

    it('rejects non-selected item', () => {
      const r = store.unselect(42);
      expect(r.ok).toBe(false);
      expect(r.reason).toBe('NOT_SELECTED');
    });
  });

  describe('move', () => {
    it('reorders a selected item', () => {
      store.select(1);
      store.select(2);
      store.select(3);
      const r = store.move(3, 2, 1);
      expect(r.ok).toBe(true);
      expect(r.newRank).toBeDefined();

      const result = store.iterateSelected(undefined, 10);
      expect(result.items.map((i) => i.id)).toEqual([1, 3, 2]);
    });

    it('rejects move of non-selected item', () => {
      const r = store.move(999);
      expect(r.ok).toBe(false);
      expect(r.reason).toBe('NOT_SELECTED');
    });

    it('moves to beginning (no afterId)', () => {
      store.select(1);
      store.select(2);
      store.select(3);
      const firstRank = store.iterateSelected(undefined, 1).items[0]!.rank;
      store.move(3, firstRank ? 1 : undefined);

      const result = store.iterateSelected(undefined, 10);
      const ids = result.items.map((i) => i.id);
      expect(ids.indexOf(3)).toBeLessThan(ids.indexOf(2));
    });
  });

  describe('addItems', () => {
    it('adds extra IDs', () => {
      const r = store.addItems([5_000_001, 5_000_002]);
      expect(r.added).toEqual([5_000_001, 5_000_002]);
      expect(r.rejected).toHaveLength(0);
      expect(r.duplicates).toHaveLength(0);
    });

    it('rejects invalid IDs', () => {
      const r = store.addItems([-7, 0, 1.5]);
      expect(r.added).toHaveLength(0);
      expect(r.rejected).toHaveLength(3);
      expect(r.rejected[0]!.reason).toBe('INVALID_ID');
    });

    it('reports duplicates for existing IDs', () => {
      const r = store.addItems([42, 100]);
      expect(r.duplicates).toEqual([42, 100]);
    });

    it('reports duplicates for extra IDs added twice', () => {
      store.addItems([5_000_001]);
      const r = store.addItems([5_000_001]);
      expect(r.duplicates).toEqual([5_000_001]);
    });

    it('mixed results', () => {
      const r = store.addItems([5_000_001, -7, 42]);
      expect(r.added).toEqual([5_000_001]);
      expect(r.rejected).toEqual([{ id: -7, reason: 'INVALID_ID' }]);
      expect(r.duplicates).toEqual([42]);
    });
  });

  describe('executeBatchActions', () => {
    it('executes multiple actions atomically', () => {
      const results = store.executeBatchActions([
        { op: 'select', id: 42 },
        { op: 'select', id: 43 },
        { op: 'move', id: 43, afterId: undefined, beforeId: 42 },
      ]);
      expect(results).toHaveLength(3);
      expect(results[0]!.ok).toBe(true);
      expect(results[1]!.ok).toBe(true);
      expect(results[2]!.ok).toBe(true);
    });

    it('continues after individual failures', () => {
      const results = store.executeBatchActions([
        { op: 'unselect', id: 999 },
        { op: 'select', id: 42 },
      ]);
      expect(results[0]!.ok).toBe(false);
      expect(results[1]!.ok).toBe(true);
    });
  });

  describe('totalItems', () => {
    it('starts at 1M', () => {
      expect(store.totalItems).toBe(1_000_000);
    });

    it('decreases when items are selected', () => {
      store.select(1);
      store.select(2);
      expect(store.totalItems).toBe(999_998);
    });

    it('increases when extra items are added', () => {
      store.addItems([5_000_001]);
      expect(store.totalItems).toBe(1_000_001);
    });

    it('does not double-count extra selected items', () => {
      store.addItems([5_000_001]);
      store.select(5_000_001);
      expect(store.totalItems).toBe(1_000_000);
    });
  });

  describe('SSE events', () => {
    it('broadcasts select events', () => {
      const events: unknown[] = [];
      store.subscribe((e) => events.push(e));
      store.select(42);
      expect(events).toHaveLength(1);
      expect((events[0] as { type: string }).type).toBe('selected-changed');
    });

    it('broadcasts items-added events', () => {
      const events: unknown[] = [];
      store.subscribe((e) => events.push(e));
      store.addItems([5_000_001]);
      expect(events).toHaveLength(1);
      expect((events[0] as { type: string }).type).toBe('items-added');
    });

    it('does not broadcast on empty addItems', () => {
      const events: unknown[] = [];
      store.subscribe((e) => events.push(e));
      store.addItems([42]);
      expect(events).toHaveLength(0);
    });
  });
});

describe('Snapshot serialization', () => {
  it('round-trips store state', () => {
    const original = new Store();
    original.snapshotLoaded = true;
    original.addItems([5_000_001, 5_000_002]);
    original.select(42);
    original.select(100);
    original.move(100, 42);

    const json = serializeStore(original);
    const restored = new Store();
    deserializeStore(restored, json);

    expect(restored.version).toBe(original.version);
    expect(restored.totalSelected).toBe(original.totalSelected);
    expect(restored.isAvailable(42)).toBe(false);
    expect(restored.isAvailable(5_000_001)).toBe(true);

    const origSelected = original.iterateSelected(undefined, 10);
    const restoredSelected = restored.iterateSelected(undefined, 10);
    expect(restoredSelected.items.map((i) => i.id)).toEqual(
      origSelected.items.map((i) => i.id),
    );
  });
});
