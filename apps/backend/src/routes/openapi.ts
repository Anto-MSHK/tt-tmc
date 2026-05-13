import { Router } from 'express';
import { generateOpenApiDocument } from '@tt-tmc/contracts';

export const openapiRouter = Router();

let cachedDoc: unknown;

openapiRouter.get('/', (_req, res) => {
  if (!cachedDoc) cachedDoc = generateOpenApiDocument();
  res.json(cachedDoc);
});
