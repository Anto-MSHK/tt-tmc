import pino from 'pino';
import crypto from 'node:crypto';
import { pinoHttp } from '../cjs-compat.js';

const level = process.env.LOG_LEVEL ?? 'info';

export const logger = pino({
  level,
  ...(process.env.NODE_ENV !== 'production' ? { transport: { target: 'pino/file' } } : {}),
});

export const httpLogger = pinoHttp({
  logger,
  genReqId: () => crypto.randomUUID(),
  autoLogging: {
    ignore: (req: { url?: string }) => {
      const url = req.url ?? '';
      return url.startsWith('/api/v1/health') || url.startsWith('/api/v1/events');
    },
  },
});
