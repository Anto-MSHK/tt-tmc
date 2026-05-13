import { Router } from 'express';
import { store } from '../store/store.js';
import { getIdempotencyCacheSize } from '../middleware/idempotency.js';
import { getSSEClientCount } from '../sse/broadcaster.js';

export const metricsRouter = Router();

metricsRouter.get('/', (_req, res) => {
  const lines = [
    `# HELP selected_total Number of selected items`,
    `# TYPE selected_total gauge`,
    `selected_total ${store.totalSelected}`,
    '',
    `# HELP items_extra_total Number of user-added items outside 1..1M`,
    `# TYPE items_extra_total gauge`,
    `items_extra_total ${store.extra.size}`,
    '',
    `# HELP store_version Current store version`,
    `# TYPE store_version counter`,
    `store_version ${store.version}`,
    '',
    `# HELP idempotency_cache_size Number of cached idempotency responses`,
    `# TYPE idempotency_cache_size gauge`,
    `idempotency_cache_size ${getIdempotencyCacheSize()}`,
    '',
    `# HELP sse_clients_connected Number of connected SSE clients`,
    `# TYPE sse_clients_connected gauge`,
    `sse_clients_connected ${getSSEClientCount()}`,
    '',
  ];

  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(lines.join('\n'));
});
