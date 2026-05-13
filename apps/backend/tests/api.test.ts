import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/server.js';
import { store } from '../src/store/store.js';
import { Store } from '../src/store/store.js';
import { initBroadcaster } from '../src/sse/broadcaster.js';
import { clearIdempotencyCache } from '../src/middleware/idempotency.js';
import type { Express } from 'express';

describe('API', () => {
  let app: Express;

  beforeAll(() => {
    app = createApp();
    store.snapshotLoaded = true;
    initBroadcaster();
  });

  beforeEach(() => {
    // Reset store state
    Object.assign(store, new Store());
    store.snapshotLoaded = true;
    clearIdempotencyCache();
  });

  describe('GET /api/v1/health/liveness', () => {
    it('returns ok', async () => {
      const res = await request(app).get('/api/v1/health/liveness');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    });
  });

  describe('GET /api/v1/health/readiness', () => {
    it('returns ok when snapshot loaded', async () => {
      const res = await request(app).get('/api/v1/health/readiness');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok', snapshotLoaded: true });
    });
  });

  describe('GET /api/v1/state', () => {
    it('returns counts and version', async () => {
      const res = await request(app).get('/api/v1/state');
      expect(res.status).toBe(200);
      expect(res.body.totalItems).toBe(1_000_000);
      expect(res.body.totalSelected).toBe(0);
      expect(res.body.version).toBe(0);
      expect(res.body.serverTime).toBeDefined();
    });
  });

  describe('GET /api/v1/items', () => {
    it('returns paginated items', async () => {
      const res = await request(app).get('/api/v1/items?limit=5');
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(5);
      expect(res.body.hasMore).toBe(true);
      expect(res.body.nextCursor).toBe(5);
    });

    it('supports cursor pagination', async () => {
      const page1 = await request(app).get('/api/v1/items?limit=3');
      const page2 = await request(app).get(`/api/v1/items?limit=3&cursor=${page1.body.nextCursor}`);
      expect(page2.body.items[0].id).toBe(4);
    });

    it('supports prefix filter', async () => {
      const res = await request(app).get('/api/v1/items?limit=5&filter=12');
      expect(res.body.items.every((i: { id: number }) => String(i.id).startsWith('12'))).toBe(true);
    });

    it('sets ETag header', async () => {
      const res = await request(app).get('/api/v1/items?limit=1');
      expect(res.headers.etag).toBe('"0"');
    });
  });

  describe('POST /api/v1/items/batch', () => {
    it('adds custom IDs', async () => {
      const res = await request(app)
        .post('/api/v1/items/batch')
        .set('Idempotency-Key', 'add-1')
        .send({ ids: [5_000_001, 5_000_002] });

      expect(res.status).toBe(200);
      expect(res.body.added).toEqual([5_000_001, 5_000_002]);
      expect(res.body.duplicates).toEqual([]);
      expect(res.body.rejected).toEqual([]);
    });

    it('rejects invalid IDs', async () => {
      const res = await request(app)
        .post('/api/v1/items/batch')
        .set('Idempotency-Key', 'add-2')
        .send({ ids: [-7, 0] });

      expect(res.body.added).toEqual([]);
      expect(res.body.rejected).toHaveLength(2);
    });

    it('reports duplicates', async () => {
      const res = await request(app)
        .post('/api/v1/items/batch')
        .set('Idempotency-Key', 'add-3')
        .send({ ids: [42] });

      expect(res.body.duplicates).toEqual([42]);
    });

    it('requires Idempotency-Key', async () => {
      const res = await request(app)
        .post('/api/v1/items/batch')
        .send({ ids: [5_000_001] });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('MISSING_IDEMPOTENCY_KEY');
    });

    it('returns cached response for same key', async () => {
      const key = 'idem-repeat';
      const res1 = await request(app)
        .post('/api/v1/items/batch')
        .set('Idempotency-Key', key)
        .send({ ids: [5_000_001] });

      const res2 = await request(app)
        .post('/api/v1/items/batch')
        .set('Idempotency-Key', key)
        .send({ ids: [5_000_001] });

      expect(res1.body).toEqual(res2.body);
      expect(store.version).toBe(1);
    });
  });

  describe('POST /api/v1/actions/batch', () => {
    it('selects items', async () => {
      const res = await request(app)
        .post('/api/v1/actions/batch')
        .set('Idempotency-Key', 'act-1')
        .send({ actions: [{ op: 'select', id: 42 }] });

      expect(res.status).toBe(200);
      expect(res.body.results[0].ok).toBe(true);
      expect(res.body.results[0].rank).toBeDefined();
    });

    it('unselects items', async () => {
      store.select(42);
      const res = await request(app)
        .post('/api/v1/actions/batch')
        .set('Idempotency-Key', 'act-2')
        .send({ actions: [{ op: 'unselect', id: 42 }] });

      expect(res.body.results[0].ok).toBe(true);
    });

    it('moves items', async () => {
      store.select(1);
      store.select(2);
      store.select(3);
      const res = await request(app)
        .post('/api/v1/actions/batch')
        .set('Idempotency-Key', 'act-3')
        .send({ actions: [{ op: 'move', id: 3, afterId: 1 }] });

      expect(res.body.results[0].ok).toBe(true);
      expect(res.body.results[0].newRank).toBeDefined();
    });

    it('handles mixed success/failure', async () => {
      const res = await request(app)
        .post('/api/v1/actions/batch')
        .set('Idempotency-Key', 'act-4')
        .send({
          actions: [
            { op: 'unselect', id: 999 },
            { op: 'select', id: 42 },
          ],
        });

      expect(res.body.results[0].ok).toBe(false);
      expect(res.body.results[1].ok).toBe(true);
    });
  });

  describe('GET /api/v1/selected', () => {
    it('returns empty when nothing selected', async () => {
      const res = await request(app).get('/api/v1/selected?limit=5');
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(0);
    });

    it('returns selected items after select', async () => {
      store.select(42);
      store.select(100);
      const res = await request(app).get('/api/v1/selected?limit=5');
      expect(res.body.items).toHaveLength(2);
    });

    it('supports cursor pagination', async () => {
      for (let i = 1; i <= 5; i++) store.select(i);
      const page1 = await request(app).get('/api/v1/selected?limit=2');
      expect(page1.body.items).toHaveLength(2);
      expect(page1.body.hasMore).toBe(true);

      const page2 = await request(app).get(`/api/v1/selected?limit=2&cursor=${page1.body.nextCursor}`);
      expect(page2.body.items).toHaveLength(2);
    });
  });

  describe('POST /api/v1/selected/:id/move', () => {
    it('moves a selected item', async () => {
      store.select(1);
      store.select(2);
      store.select(3);

      const res = await request(app)
        .post('/api/v1/selected/3/move')
        .set('Idempotency-Key', 'move-1')
        .set('If-Match', `"${store.version}"`)
        .send({ afterId: 1, beforeId: 2 });

      expect(res.status).toBe(200);
      expect(res.body.id).toBe(3);
      expect(res.body.newRank).toBeDefined();
    });

    it('returns 412 on version mismatch', async () => {
      store.select(1);
      const res = await request(app)
        .post('/api/v1/selected/1/move')
        .set('Idempotency-Key', 'move-2')
        .set('If-Match', '"0"')
        .send({});

      expect(res.status).toBe(412);
    });

    it('returns 428 without If-Match', async () => {
      store.select(1);
      const res = await request(app)
        .post('/api/v1/selected/1/move')
        .set('Idempotency-Key', 'move-3')
        .send({});

      expect(res.status).toBe(428);
    });
  });

  describe('GET /api/v1/metrics', () => {
    it('returns prometheus text format', async () => {
      const res = await request(app).get('/api/v1/metrics');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.text).toContain('selected_total');
      expect(res.text).toContain('store_version');
    });
  });

  describe('GET /api/v1/openapi.json', () => {
    it('returns OpenAPI spec', async () => {
      const res = await request(app).get('/api/v1/openapi.json');
      expect(res.status).toBe(200);
      expect(res.body.openapi).toBe('3.1.0');
      expect(res.body.info.title).toBeDefined();
    });
  });
});
