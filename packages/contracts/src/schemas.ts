import { z } from './zod.js';

/** Positive integer ID allowed by the product (1 .. 2^53-1). */
export const ItemIdSchema = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER)
  .openapi({ example: 42 });

export const ItemSchema = z
  .object({
    id: ItemIdSchema,
    label: z.string().openapi({ example: 'Item 42' }),
  })
  .openapi({ title: 'Item' });

export const SelectedItemSchema = z
  .object({
    id: ItemIdSchema,
    rank: z.string().openapi({ example: 'a0' }),
    label: z.string(),
  })
  .openapi({ title: 'SelectedItem' });

export const ApiErrorBodySchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      details: z.record(z.unknown()).optional(),
    }),
  })
  .openapi({ title: 'ApiError' });

export const StateResponseSchema = z
  .object({
    totalItems: z.number().int().nonnegative(),
    totalSelected: z.number().int().nonnegative(),
    version: z.number().int().nonnegative(),
    serverTime: z.string().openapi({ description: 'ISO-8601 timestamp' }),
  })
  .openapi({ title: 'StateResponse' });

export const ItemsListQuerySchema = z.object({
  cursor: z.coerce.number().int().min(0).optional().openapi({ description: 'Last seen id' }),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  filter: z.string().optional().openapi({ description: 'Decimal prefix filter' }),
});

export const ItemsListResponseSchema = z
  .object({
    items: z.array(ItemSchema),
    nextCursor: z.number().int().nullable(),
    hasMore: z.boolean(),
    version: z.number().int().nonnegative(),
  })
  .openapi({ title: 'ItemsListResponse' });

export const SelectedListQuerySchema = z.object({
  cursor: z.string().optional().openapi({ description: 'Last seen rank key' }),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  filter: z.string().optional(),
});

export const SelectedListResponseSchema = z
  .object({
    items: z.array(SelectedItemSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
    version: z.number().int().nonnegative(),
  })
  .openapi({ title: 'SelectedListResponse' });

export const ItemsBatchRequestSchema = z
  .object({
    ids: z.array(z.number().int()),
  })
  .openapi({ title: 'ItemsBatchRequest' });

export const RejectedIdSchema = z.object({
  id: z.number().int(),
  reason: z.string(),
});

export const ItemsBatchResponseSchema = z
  .object({
    added: z.array(z.number().int()),
    rejected: z.array(RejectedIdSchema),
    duplicates: z.array(z.number().int()),
    version: z.number().int().nonnegative(),
  })
  .openapi({ title: 'ItemsBatchResponse' });

export const BatchActionSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('select'),
    id: ItemIdSchema,
  }),
  z.object({
    op: z.literal('unselect'),
    id: ItemIdSchema,
  }),
  z.object({
    op: z.literal('move'),
    id: ItemIdSchema,
    beforeId: ItemIdSchema.optional(),
    afterId: ItemIdSchema.optional(),
  }),
]);

export const ActionsBatchRequestSchema = z
  .object({
    actions: z.array(BatchActionSchema).max(500),
  })
  .openapi({ title: 'ActionsBatchRequest' });

export const ActionResultSchema = z.object({
  op: z.enum(['select', 'unselect', 'move']),
  id: z.number().int(),
  ok: z.boolean(),
  rank: z.string().optional(),
  newRank: z.string().optional(),
  reason: z.string().optional(),
});

export const ActionsBatchResponseSchema = z
  .object({
    results: z.array(ActionResultSchema),
    version: z.number().int().nonnegative(),
  })
  .openapi({ title: 'ActionsBatchResponse' });

export const SelectedMoveRequestSchema = z
  .object({
    beforeId: ItemIdSchema.optional(),
    afterId: ItemIdSchema.optional(),
  })
  .openapi({ title: 'SelectedMoveRequest' });

export const SelectedMoveResponseSchema = z
  .object({
    id: ItemIdSchema,
    newRank: z.string(),
    version: z.number().int().nonnegative(),
  })
  .openapi({ title: 'SelectedMoveResponse' });

export const LivenessResponseSchema = z
  .object({ status: z.literal('ok') })
  .openapi({ title: 'LivenessResponse' });

export const ReadinessResponseSchema = z
  .object({
    status: z.enum(['ok', 'degraded']),
    snapshotLoaded: z.boolean(),
  })
  .openapi({ title: 'ReadinessResponse' });
