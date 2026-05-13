import { Router } from 'express';
import { store } from '../store/store.js';

export const healthRouter = Router();

healthRouter.get('/liveness', (_req, res) => {
  res.json({ status: 'ok' });
});

healthRouter.get('/readiness', (_req, res) => {
  if (store.snapshotLoaded) {
    res.json({ status: 'ok', snapshotLoaded: true });
  } else {
    res.status(503).json({ status: 'degraded', snapshotLoaded: false });
  }
});
