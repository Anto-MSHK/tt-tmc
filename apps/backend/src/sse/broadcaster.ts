import type { Response, Request } from 'express';
import type { SSEEvent } from '../store/store.js';
import { store } from '../store/store.js';
import { logger } from '../middleware/logger.js';

interface SSEClient {
  res: Response;
  lastVersion: number;
}

const clients = new Set<SSEClient>();

const EVENT_LOG_MAX = 1000;
const eventLog: SSEEvent[] = [];

function formatSSE(event: SSEEvent): string {
  const id = String(event.version);
  const data = JSON.stringify({ ...event.data, version: event.version });
  return `id: ${id}\nevent: ${event.type}\ndata: ${data}\n\n`;
}

export function setupSSE(req: Request, res: Response): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  // Send hello
  res.write(
    `id: ${store.version}\nevent: hello\ndata: ${JSON.stringify({ version: store.version })}\n\n`,
  );

  // Replay missed events
  const lastEventId = Number(req.headers['last-event-id'] ?? -1);
  if (lastEventId >= 0 && eventLog.length > 0) {
    const oldestVersion = eventLog[0]!.version;
    if (lastEventId < oldestVersion) {
      res.write(
        `event: snapshot-stale\ndata: ${JSON.stringify({ version: store.version })}\n\n`,
      );
    } else {
      const missed = eventLog.filter((e) => e.version > lastEventId);
      for (const e of missed) {
        res.write(formatSSE(e));
      }
    }
  }

  const client: SSEClient = { res, lastVersion: store.version };
  clients.add(client);

  const heartbeat = setInterval(() => {
    res.write(`event: heartbeat\ndata: ${JSON.stringify({ version: store.version })}\n\n`);
  }, 15_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(client);
  });
}

function broadcastToClients(event: SSEEvent): void {
  eventLog.push(event);
  if (eventLog.length > EVENT_LOG_MAX) eventLog.shift();

  const payload = formatSSE(event);
  for (const c of clients) {
    try {
      c.res.write(payload);
      c.lastVersion = event.version;
    } catch {
      clients.delete(c);
    }
  }
}

export function initBroadcaster(): void {
  store.subscribe((event) => {
    broadcastToClients(event);
  });
  logger.info('SSE broadcaster initialized');
}

export function getSSEClientCount(): number {
  return clients.size;
}
