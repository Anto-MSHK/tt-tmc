import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from '@asteasolutions/zod-to-openapi';
import type { OpenAPIObject } from 'openapi3-ts/oas31';

import { z } from './zod.js';
import {
  ActionsBatchRequestSchema,
  ActionsBatchResponseSchema,
  ApiErrorBodySchema,
  ItemsBatchRequestSchema,
  ItemsBatchResponseSchema,
  ItemsListQuerySchema,
  ItemsListResponseSchema,
  LivenessResponseSchema,
  ReadinessResponseSchema,
  SelectedListQuerySchema,
  SelectedListResponseSchema,
  SelectedMoveRequestSchema,
  SelectedMoveResponseSchema,
  StateResponseSchema,
} from './schemas.js';

export function buildRegistry(): OpenAPIRegistry {
  const registry = new OpenAPIRegistry();

  registry.register('ApiError', ApiErrorBodySchema.shape.error);

  registry.registerPath({
    method: 'get',
    path: '/api/v1/state',
    summary: 'Bootstrap counts and version',
    tags: ['State'],
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: StateResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/items',
    summary: 'Available pool (cursor by id)',
    tags: ['Items'],
    request: { query: ItemsListQuerySchema },
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: ItemsListResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/selected',
    summary: 'Selected items (cursor by rank)',
    tags: ['Selected'],
    request: { query: SelectedListQuerySchema },
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: SelectedListResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/items/batch',
    summary: 'Add custom IDs (idempotent)',
    tags: ['Items'],
    request: {
      body: {
        content: { 'application/json': { schema: ItemsBatchRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: ItemsBatchResponseSchema } },
      },
      400: {
        description: 'Validation',
        content: { 'application/json': { schema: ApiErrorBodySchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/actions/batch',
    summary: 'Batch select / unselect / move',
    tags: ['Actions'],
    request: {
      body: {
        content: { 'application/json': { schema: ActionsBatchRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: ActionsBatchResponseSchema } },
      },
      400: {
        description: 'Validation',
        content: { 'application/json': { schema: ApiErrorBodySchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/selected/{id}/move',
    summary: 'Move one selected item (If-Match on version)',
    tags: ['Selected'],
    request: {
      params: z.object({ id: z.coerce.number().int() }),
      body: {
        content: { 'application/json': { schema: SelectedMoveRequestSchema } },
      },
    },
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: SelectedMoveResponseSchema } },
      },
      400: {
        description: 'Validation',
        content: { 'application/json': { schema: ApiErrorBodySchema } },
      },
      412: {
        description: 'ETag mismatch',
        content: { 'application/json': { schema: ApiErrorBodySchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/health/liveness',
    summary: 'Liveness',
    tags: ['Health'],
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: LivenessResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/health/readiness',
    summary: 'Readiness',
    tags: ['Health'],
    responses: {
      200: {
        description: 'OK',
        content: { 'application/json': { schema: ReadinessResponseSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/events',
    summary: 'SSE event stream',
    tags: ['Realtime'],
    responses: {
      200: {
        description: 'text/event-stream',
        content: {
          'text/event-stream': {
            schema: z.string().openapi({ description: 'SSE stream' }),
          },
        },
      },
    },
  });

  return registry;
}

export function generateOpenApiDocument(): OpenAPIObject {
  const registry = buildRegistry();
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: '1M Items Manager API',
      version: '1.0.0',
      description:
        'Contracts for the fullstack challenge. Mutations require `Idempotency-Key`; reads use ETag where noted in PRD.',
    },
    servers: [{ url: 'http://localhost:3001' }],
  });
}
