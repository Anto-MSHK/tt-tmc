import { Router } from 'express';
import {
  SelectedListQuerySchema,
  SelectedMoveRequestSchema,
} from '@tt-tmc/contracts';
import { store } from '../store/store.js';
import { validateQuery, validateBody } from '../middleware/validation.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { requireIfMatch } from '../middleware/etag.js';

export const selectedRouter = Router();

selectedRouter.get(
  '/',
  validateQuery(SelectedListQuerySchema),
  (req, res) => {
    const q = (req as typeof req & { validatedQuery: { cursor?: string; limit: number; filter?: string } }).validatedQuery;
    const result = store.iterateSelected(q.cursor, q.limit, q.filter);
    res.json({
      items: result.items,
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
      version: store.version,
    });
  },
);

selectedRouter.post(
  '/:id/move',
  idempotencyMiddleware,
  requireIfMatch,
  validateBody(SelectedMoveRequestSchema),
  (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      res.status(400).json({
        error: { code: 'INVALID_ID', message: 'ID must be a positive integer' },
      });
      return;
    }

    const { beforeId, afterId } = req.body as { beforeId?: number; afterId?: number };
    const result = store.move(id, beforeId, afterId);

    if (!result.ok) {
      res.status(400).json({
        error: { code: result.reason!, message: `Cannot move item ${id}: ${result.reason}` },
      });
      return;
    }

    res.json({
      id,
      newRank: result.newRank,
      version: store.version,
    });
  },
);
