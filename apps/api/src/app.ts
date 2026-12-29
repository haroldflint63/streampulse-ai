import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { createEventBus, type EventBus } from '@streampulse/events';
import type { EventOrigin } from '@streampulse/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.js';
import { type EventStore, openStore } from './db/store.js';
import { Simulator } from './demo/simulator.js';
import { registerInsightsRoute } from './routes/insights.js';
import { registerMoviesRoute } from './routes/movies.js';
import { registerWatchEventsRoute } from './routes/watchEvents.js';
import { Aggregator } from './services/aggregator.js';
import { generateInsight } from './services/groq.js';
import { fetchMovies } from './services/tmdb.js';
import { log } from './util/logger.js';
import { WsGateway } from './ws/gateway.js';

const SNAPSHOT_MS = 1_500;
const INSIGHT_MS = 15_000;
/** On start, live totals are rebuilt from this much of the event log. */
const CATCH_UP_MS = 30 * 60_000;

export interface Service {
  app: FastifyInstance;
  ws: WsGateway;
  bus: EventBus;
  store: EventStore;
  totals: Record<EventOrigin, Aggregator>;
}

export async function build(
  config: Config,
  deps: { bus?: EventBus; store?: EventStore } = {},
): Promise<Service> {
  const store = deps.store ?? (await openStore(config.env));
  const bus = deps.bus ?? createEventBus(config.redisUrl);
  const catalog = await fetchMovies();
  const totals: Record<EventOrigin, Aggregator> = {
    live: new Aggregator('live', () => catalog),
    simulation: new Aggregator('simulation', () => catalog),
  };

  const app = Fastify({ logger: false, trustProxy: config.trustProxy, bodyLimit: 256 * 1024 });
  await app.register(helmet, { crossOriginResourcePolicy: { policy: 'cross-origin' } });
  await app.register(cors, { origin: config.origins ?? true });
  await app.register(rateLimit, { max: config.rateLimit, timeWindow: '1 minute' });
  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) log.error('request failed', { path: req.url, err: String(err) });
    void reply
      .code(status)
      .send({ error: status >= 500 ? 'Something went wrong. Try again.' : err.message });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not found' }));

  // Every instance counts every event, so each can answer for the whole platform.
  await bus.tail((e) => totals[e.origin ?? 'live'].ingest(e), CATCH_UP_MS);
  // Each event is stored once, by whichever instance gets it.
  bus.consume(`${process.pid}-${Math.random().toString(36).slice(2, 8)}`, async (events) => {
    // Simulated viewers are not worth keeping.
    await store.save(events.filter((e) => e.origin !== 'simulation'));
  });

  registerWatchEventsRoute(app, (events) =>
    bus.publish(events.map((e) => ({ ...e, eventId: e.eventId ?? `srv-${crypto.randomUUID()}` }))),
  );
  registerMoviesRoute(app);
  registerInsightsRoute(app, totals, store);

  const snapshots = () => [
    totals.live.snapshot(),
    ...(config.demo ? [totals.simulation.snapshot()] : []),
  ];
  const ws = new WsGateway(app.server, {
    path: '/ws',
    demoMode: config.demo,
    greet: () => snapshots().map((data) => ({ type: 'metrics', data })),
  });

  app.get('/health', async () => ({
    ok: true,
    ts: Date.now(),
    uptimeSeconds: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / 1048576),
    storage: store.kind,
    bus: await bus.stats().catch(() => ({ kind: bus.kind, error: 'not answering' })),
    clients: ws.clientCount,
    demo: config.demo,
  }));

  const timers: NodeJS.Timeout[] = [];
  timers.push(
    setInterval(() => {
      for (const data of snapshots()) ws.broadcast({ type: 'metrics', data });
    }, SNAPSHOT_MS),
    setInterval(async () => {
      // Nobody listening, or nothing to say: do not spend the AI quota.
      const live = totals.live.snapshot();
      if (ws.clientCount === 0 || live.totalEvents === 0) return;
      ws.broadcast({ type: 'insight', data: await generateInsight(live) });
    }, INSIGHT_MS),
  );

  const simulator = config.demo
    ? new Simulator({ users: config.demoUsers }, (events) => {
        void bus.publish(events).catch((err) => log.warn('[sim] publish', { err: String(err) }));
      })
    : null;
  await simulator?.start();

  app.addHook('onClose', async () => {
    simulator?.stop();
    timers.forEach(clearInterval);
    await bus.close();
    await store.close();
  });
  // Before Fastify waits for open connections, tell the browsers to go.
  app.addHook('preClose', () => ws.close());
  return { app, ws, bus, store, totals };
}
