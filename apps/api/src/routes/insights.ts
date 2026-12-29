import type { EventOrigin } from '@streampulse/shared';
import type { FastifyInstance } from 'fastify';
import type { EventStore } from '../db/store.js';
import { type Aggregator, report } from '../services/aggregator.js';
import { generateInsight } from '../services/groq.js';

export function registerInsightsRoute(
  app: FastifyInstance,
  totals: Record<EventOrigin, Aggregator>,
  store: EventStore,
): void {
  const originOf = (q: unknown): EventOrigin =>
    (q as { origin?: string }).origin === 'simulation' ? 'simulation' : 'live';

  app.get('/metrics', async (req) => totals[originOf(req.query)].snapshot());

  app.get('/insights', async (req) => {
    const metrics = totals[originOf(req.query)].snapshot();
    return { insight: await generateInsight(metrics), metrics };
  });

  /** Retention, replays, spikes and drops for one video, from stored events. */
  app.get<{ Params: { id: string }; Querystring: { origin?: string; hours?: string } }>(
    '/videos/:id/analytics',
    async (req, reply) => {
      const hours = Number(req.query.hours ?? 24);
      if (!(hours > 0 && hours <= 24 * 90)) {
        return reply.code(400).send({ error: 'hours must be between 0 and 2160' });
      }
      const origin = originOf(req.query);
      const since = Date.now() - hours * 3600_000;
      const events = (await store.load(req.params.id, since)).filter((e) => e.origin === origin);
      return {
        mode: origin === 'live' ? 'LIVE' : 'SIMULATION',
        hours,
        ...report(req.params.id, events),
      };
    },
  );
}
