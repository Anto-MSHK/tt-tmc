import type { RequestHandler, Request, Response, NextFunction } from 'express';

interface CachedResponse {
  status: number;
  body: unknown;
  expiresAt: number;
}

const TTL_MS = 24 * 60 * 60 * 1000;
const cache = new Map<string, CachedResponse>();

let gcTimer: ReturnType<typeof setInterval> | undefined;

export function startIdempotencyGC(): void {
  gcTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(key);
    }
  }, 60 * 60 * 1000);
}

export function stopIdempotencyGC(): void {
  if (gcTimer) {
    clearInterval(gcTimer);
    gcTimer = undefined;
  }
}

export function getIdempotencyCacheSize(): number {
  return cache.size;
}

export function clearIdempotencyCache(): void {
  cache.clear();
}

export const idempotencyMiddleware: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const key = req.header('Idempotency-Key');
  if (!key) {
    res.status(400).json({
      error: { code: 'MISSING_IDEMPOTENCY_KEY', message: 'Idempotency-Key header is required' },
    });
    return;
  }

  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    res.status(cached.status).json(cached.body);
    return;
  }

  const origJson = res.json.bind(res);
  res.json = function cacheJson(body: unknown) {
    cache.set(key, {
      status: res.statusCode,
      body,
      expiresAt: Date.now() + TTL_MS,
    });
    return origJson(body);
  } as Response['json'];

  next();
};
