import type { RequestHandler, Request, Response, NextFunction } from 'express';
import { store } from '../store/store.js';

/**
 * Sets ETag on all responses based on store version.
 * For POST /selected/:id/move, checks If-Match header.
 */
export const etagMiddleware: RequestHandler = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const origJson = res.json.bind(res);
  res.json = function withEtag(body: unknown) {
    res.setHeader('ETag', `"${store.version}"`);
    return origJson(body);
  } as Response['json'];
  next();
};

/**
 * Requires If-Match header and checks against current version.
 * Returns 412 Precondition Failed on mismatch.
 */
export const requireIfMatch: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const ifMatch = req.header('If-Match');
  if (!ifMatch) {
    res.status(428).json({
      error: { code: 'MISSING_IF_MATCH', message: 'If-Match header is required' },
    });
    return;
  }

  const expected = ifMatch.replace(/"/g, '');
  if (expected !== String(store.version)) {
    res.status(412).json({
      error: {
        code: 'ETAG_MISMATCH',
        message: `Server version is ${store.version}, expected ${expected}`,
        details: { serverVersion: store.version, clientVersion: Number(expected) },
      },
    });
    return;
  }

  next();
};
