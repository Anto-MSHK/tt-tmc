import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';

import { httpLogger, logger, etagMiddleware, startIdempotencyGC, stopIdempotencyGC } from './middleware/index.js';
import {
  stateRouter,
  itemsRouter,
  selectedRouter,
  actionsRouter,
  eventsRouter,
  healthRouter,
  metricsRouter,
  openapiRouter,
} from './routes/index.js';
import { store, loadSnapshot, saveSnapshot, startSnapshotLoop, stopSnapshotLoop } from './store/index.js';
import { initBroadcaster } from './sse/broadcaster.js';

export function createApp(): express.Express {
  const app = express();

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors({ origin: process.env.CORS_ORIGIN ?? '*' }));
  app.use(httpLogger);
  app.use(express.json({ limit: '256kb' }));

  app.use(etagMiddleware);

  const readLimiter = rateLimit({
    windowMs: 60_000,
    max: 1000,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { ip: false },
  });

  const mutateLimiter = rateLimit({
    windowMs: 60_000,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { ip: false },
  });

  const api = express.Router();

  api.use('/state', readLimiter, stateRouter);
  api.use('/items', readLimiter, itemsRouter);
  api.use('/selected', readLimiter, selectedRouter);
  api.use('/actions', mutateLimiter, actionsRouter);
  api.use('/events', eventsRouter);
  api.use('/health', healthRouter);
  api.use('/metrics', readLimiter, metricsRouter);
  api.use('/openapi.json', readLimiter, openapiRouter);

  app.use('/api/v1', api);

  return app;
}

export async function startServer(): Promise<void> {
  const PORT = Number(process.env.PORT ?? 3001);
  const app = createApp();

  await loadSnapshot(store);
  initBroadcaster();
  startSnapshotLoop(store);
  startIdempotencyGC();

  const server = app.listen(PORT, '0.0.0.0', () => {
    logger.info({ port: PORT }, 'backend listening');
  });

  async function shutdown(): Promise<void> {
    logger.info('shutting down…');
    stopSnapshotLoop();
    stopIdempotencyGC();
    await saveSnapshot(store);
    server.close();
    process.exit(0);
  }

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}
