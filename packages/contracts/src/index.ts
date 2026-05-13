export { z } from './zod.js';
export * from './schemas.js';
export { buildRegistry, generateOpenApiDocument } from './openapi-registry.js';

import type { z } from 'zod';
import {
  ActionResultSchema,
  ActionsBatchRequestSchema,
  ActionsBatchResponseSchema,
  ApiErrorBodySchema,
  BatchActionSchema,
  ItemSchema,
  ItemsBatchRequestSchema,
  ItemsBatchResponseSchema,
  ItemsListQuerySchema,
  ItemsListResponseSchema,
  LivenessResponseSchema,
  ReadinessResponseSchema,
  RejectedIdSchema,
  SelectedItemSchema,
  SelectedListQuerySchema,
  SelectedListResponseSchema,
  SelectedMoveRequestSchema,
  SelectedMoveResponseSchema,
  StateResponseSchema,
} from './schemas.js';

export type Item = z.infer<typeof ItemSchema>;
export type SelectedItem = z.infer<typeof SelectedItemSchema>;
export type StateResponse = z.infer<typeof StateResponseSchema>;
export type ItemsListQuery = z.infer<typeof ItemsListQuerySchema>;
export type ItemsListResponse = z.infer<typeof ItemsListResponseSchema>;
export type SelectedListQuery = z.infer<typeof SelectedListQuerySchema>;
export type SelectedListResponse = z.infer<typeof SelectedListResponseSchema>;
export type ItemsBatchRequest = z.infer<typeof ItemsBatchRequestSchema>;
export type ItemsBatchResponse = z.infer<typeof ItemsBatchResponseSchema>;
export type BatchAction = z.infer<typeof BatchActionSchema>;
export type ActionsBatchRequest = z.infer<typeof ActionsBatchRequestSchema>;
export type ActionResult = z.infer<typeof ActionResultSchema>;
export type ActionsBatchResponse = z.infer<typeof ActionsBatchResponseSchema>;
export type SelectedMoveRequest = z.infer<typeof SelectedMoveRequestSchema>;
export type SelectedMoveResponse = z.infer<typeof SelectedMoveResponseSchema>;
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;
export type RejectedId = z.infer<typeof RejectedIdSchema>;
export type LivenessResponse = z.infer<typeof LivenessResponseSchema>;
export type ReadinessResponse = z.infer<typeof ReadinessResponseSchema>;
