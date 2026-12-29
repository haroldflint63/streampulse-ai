import { PGlite } from '@electric-sql/pglite';
import { simulateAudience } from '@streampulse/analytics';
import { MemoryBus } from '@streampulse/events';
import type { AggregateMetrics, WsMessage } from '@streampulse/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { build, type Service } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { MemoryStore, PostgresStore } from '../src/db/store.js';
import { Aggregator } from '../src/services/aggregator.js';
import { CircuitBreaker } from '../src/util/circuitBreaker.js';

const config = readConfig({ DEMO_MODE: 'false', PORT: '0', HOST: '127.0.0.1' });
let service: Service;
let base = '';

const post = (path: string, body: unknown) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const now = Date.now();
const event = (i: number, extra: object = {}) => ({
  userId: 'viewer',
  sessionId: 'session',
  movieId: 'sintel-trailer',
  event: 'progress',
  timestamp: now - 60_000 + i * 5_000,
  eventId: `a-${i}`,
  duration: 52,
  played: [i * 5, i * 5 + 5],
  ...extra,
});

beforeAll(async () => {
  service = await build(config, { bus: new MemoryBus(), store: new MemoryStore() });
  base = await service.app.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(() => service.app.close());

describe('events', () => {
  it('counts an event once, however often it is sent', async () => {
    const batch = [event(0, { event: 'play' }), event(1), event(2)];
    for (let i = 0; i < 3; i++) {
      expect(await (await post('/watch-events/batch', batch)).json()).toEqual({
        accepted: 3,
        rejected: [],
      });
    }
    const m = (await (await fetch(`${base}/metrics`)).json()) as AggregateMetrics;
    expect(m).toMatchObject({ mode: 'LIVE', totalEvents: 3, totalWatchSeconds: 15 });
    const a = await (await fetch(`${base}/videos/sintel-trailer/analytics`)).json();
    expect(a).toMatchObject({ mode: 'LIVE', sessions: 1, watchSeconds: 15 });
    expect(a.retention.slice(0, 16)).toEqual([...new Array(15).fill(1), 0]);
  });

  it('keeps the good events of a mixed batch and names the bad ones', async () => {
    const r = await post('/watch-events/batch', [
      event(9, { movieId: 'other' }),
      { event: 'play' },
    ]);
    expect(await r.json()).toMatchObject({ accepted: 1, rejected: [{ index: 1 }] });
  });

  it('refuses nonsense without giving anything away', async () => {
    expect((await post('/watch-event', { event: 'play' })).status).toBe(400);
    expect((await post('/watch-events/batch', new Array(101).fill(event(1)))).status).toBe(400);
    expect((await post('/watch-events/batch', 'x'.repeat(300_000))).status).toBe(413);
    expect((await fetch(`${base}/videos/x/analytics?hours=-1`)).status).toBe(400);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it('never counts simulated viewers as real', async () => {
    const before = service.totals.live.snapshot().totalEvents;
    await service.bus.publish(
      simulateAudience({
        videoId: 'sintel-trailer',
        duration: 52,
        sessions: 5,
        seed: 1,
        startAt: now - 100_000,
      }),
    );
    expect(service.totals.live.snapshot().totalEvents).toBe(before);
    const sim = await (await fetch(`${base}/metrics?origin=simulation`)).json();
    expect(sim.mode).toBe('SIMULATION');
    expect(sim.totalEvents).toBeGreaterThan(10);
    const stored = await service.store.load('sintel-trailer', 0);
    expect(stored.every((e) => e.origin === 'live')).toBe(true);
  });
});

it('sends the current totals over the WebSocket at once, and answers pings', async () => {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  const got: WsMessage[] = [];
  ws.on('message', (m) => got.push(JSON.parse(String(m)) as WsMessage));
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ type: 'ping', sentAt: 42 }));
  await expect.poll(() => got.map((m) => m.type)).toContain('pong');
  expect(got[0]!.type).toBe('hello');
  expect(got[1]).toMatchObject({ type: 'metrics', data: { mode: 'LIVE' } });
  const closed = new Promise<number>((r) => ws.once('close', r));
  ws.send('not json');
  expect(await closed).toBe(1007);
});

it('limits how fast one address may call', async () => {
  const s = await build(readConfig({ DEMO_MODE: 'false', RATE_LIMIT_PER_MINUTE: '3' }), {
    bus: new MemoryBus(),
    store: new MemoryStore(),
  });
  const codes = [];
  for (let i = 0; i < 5; i++) {
    codes.push((await s.app.inject({ url: '/metrics' })).statusCode);
  }
  expect(codes).toEqual([200, 200, 200, 429, 429]);
  await s.app.close();
});

it('stores events in PostgreSQL once and reads them back the same', async () => {
  const db = new PGlite();
  const store = new PostgresStore(db as never);
  await store.migrate();
  await store.migrate(); // starting twice is fine
  const events = simulateAudience({
    videoId: 'v',
    duration: 40,
    sessions: 30,
    seed: 2,
    startAt: now - 200_000,
  });
  await store.save(events);
  await store.save(events);
  const back = await store.load('v', 0);
  expect(back).toHaveLength(events.length);
  const total = (list: typeof events) =>
    list.reduce((s, e) => s + (e.played ? e.played[1] - e.played[0] : 0), 0);
  expect(total(back)).toBeCloseTo(total(events), 6);
  expect(await store.load('v', now + 1)).toEqual([]);
  await db.close();
});

it('warns when most viewers leave early, but only with enough of them', () => {
  let t = now;
  const a = new Aggregator(
    'live',
    () => [],
    () => t,
  );
  const leave = (i: number) => {
    for (const [event, at] of [
      ['play', 0],
      ['stop', 5_000],
    ] as const) {
      a.ingest({
        userId: `u${i}`,
        movieId: 'v',
        event,
        timestamp: now + at,
        watchSeconds: 0,
        eventId: `${i}-${event}`,
        duration: 100,
        ...(at ? { played: [0, 5] as [number, number] } : {}),
      });
    }
  };
  t += 6_000;
  for (let i = 0; i < 3; i++) leave(i);
  expect(a.snapshot().dropOffAlerts).toEqual([]);
  leave(3);
  expect(a.snapshot().dropOffAlerts).toMatchObject([{ dropOffRate: 1, sampleSize: 4 }]);
});

it('stops calling a service that keeps failing', async () => {
  const b = new CircuitBreaker('test', { failureThreshold: 2, maxRetries: 0, cooldownMs: 50 });
  let calls = 0;
  const fail = () => {
    calls += 1;
    return Promise.reject(new Error('down'));
  };
  for (let i = 0; i < 4; i++) await b.run(fail).catch(() => {});
  expect(calls).toBe(2);
  await new Promise((r) => setTimeout(r, 60));
  expect(await b.run(async () => 'up')).toBe('up');
  expect(b.status.state).toBe('closed');
});

it('explains a wrong setting instead of starting with it', () => {
  expect(() => readConfig({ REDIS_URL: 'localhost' })).toThrow(/REDIS_URL.*redis:\/\//);
  expect(() => readConfig({ PORT: 'abc' })).toThrow(/PORT/);
});
