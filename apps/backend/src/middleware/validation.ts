import type { RequestHandler, Request, Response, NextFunction } from 'express';
import type { ZodTypeAny, ZodError, ZodIssue } from 'zod';

function formatZodError(err: ZodError): { code: string; message: string; details: unknown } {
  return {
    code: 'VALIDATION_ERROR',
    message: err.issues.map((i: ZodIssue) => `${i.path.join('.')}: ${i.message}`).join('; '),
    details: err.issues,
  };
}

export function validateBody(schema: ZodTypeAny): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ error: formatZodError(result.error) });
      return;
    }
    req.body = result.data;
    next();
  };
}

export function validateQuery(schema: ZodTypeAny): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      res.status(400).json({ error: formatZodError(result.error) });
      return;
    }
    (req as Request & { validatedQuery: unknown }).validatedQuery = result.data;
    next();
  };
}
