import { parseEvent } from '@streampulse/analytics';
import type { WatchEvent } from '@streampulse/shared';
import type { FastifyInstance } from 'fastify';

const MAX_BATCH = 100;

/** `/watch-event` takes one event. `/watch-events/batch` takes up to 100, and is what the app uses. */
export function registerWatchEventsRoute(
  app: FastifyInstance,
  publish: (events: WatchEvent[]) => Promise<void>,
): void {
  app.post('/watch-event', async (req, reply) => {
    const event = parseEvent(req.body);
    if (typeof event === 'string') return reply.code(400).send({ error: event });
    await publish([event]);
    return { accepted: true };
  });

  app.post('/watch-events/batch', async (req, reply) => {
    const body = req.body;
    if (!Array.isArray(body) || body.length > MAX_BATCH) {
      return reply.code(400).send({ error: `expected an array of at most ${MAX_BATCH} events` });
    }
    const good: WatchEvent[] = [];
    const rejected: Array<{ index: number; error: string }> = [];
    body.forEach((item, index) => {
      const event = parseEvent(item);
      if (typeof event === 'string') rejected.push({ index, error: event });
      else good.push(event);
    });
    await publish(good);
    return { accepted: good.length, rejected };
  });
}
