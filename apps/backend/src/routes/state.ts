import { Router } from 'express';
import { store } from '../store/store.js';

export const stateRouter = Router();

stateRouter.get('/', (_req, res) => {
  res.json({
    totalItems: store.totalItems,
    totalSelected: store.totalSelected,
    version: store.version,
    serverTime: new Date().toISOString(),
  });
});
