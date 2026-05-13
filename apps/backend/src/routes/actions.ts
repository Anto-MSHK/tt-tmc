import { Router } from 'express';
import { ActionsBatchRequestSchema } from '@tt-tmc/contracts';
import { store } from '../store/store.js';
import { validateBody } from '../middleware/validation.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';

export const actionsRouter = Router();

actionsRouter.post(
  '/batch',
  idempotencyMiddleware,
  validateBody(ActionsBatchRequestSchema),
  (req, res) => {
    const { actions } = req.body as {
      actions: Array<{
        op: 'select' | 'unselect' | 'move';
        id: number;
        beforeId?: number;
        afterId?: number;
      }>;
    };

    if (actions.length > 500) {
      res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Maximum 500 actions per batch' },
      });
      return;
    }

    const results = store.executeBatchActions(actions);
    res.json({ results, version: store.version });
  },
);
