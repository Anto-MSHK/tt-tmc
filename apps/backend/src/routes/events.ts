import { Router } from 'express';
import { setupSSE } from '../sse/broadcaster.js';

export const eventsRouter = Router();

eventsRouter.get('/', (req, res) => {
  setupSSE(req, res);
});
