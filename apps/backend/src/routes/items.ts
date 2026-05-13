import { Router } from 'express';
import {
  ItemsListQuerySchema,
  ItemsBatchRequestSchema,
} from '@tt-tmc/contracts';
import { store } from '../store/store.js';
import { validateQuery, validateBody } from '../middleware/validation.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';

export const itemsRouter = Router();

itemsRouter.get(
  '/',
  validateQuery(ItemsListQuerySchema),
  (req, res) => {
    const q = (req as typeof req & { validatedQuery: { cursor?: number; limit: number; filter?: string } }).validatedQuery;
    const result = store.iterateAvailable(q.cursor, q.limit, q.filter);
    res.json({
      items: result.items,
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
      version: store.version,
    });
  },
);

itemsRouter.post(
  '/batch',
  idempotencyMiddleware,
  validateBody(ItemsBatchRequestSchema),
  (req, res) => {
    const { ids } = req.body as { ids: number[] };
    if (ids.length > 500) {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Maximum 500 IDs per batch' },
      });
      return;
    }
    const result = store.addItems(ids);
    res.json({
      added: result.added,
      rejected: result.rejected,
      duplicates: result.duplicates,
      version: store.version,
    });
  },
);
