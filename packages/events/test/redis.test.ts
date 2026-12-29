import type { WatchEvent } from '@streampulse/shared';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryBus, RedisBus } from '../src/index.js';

const url = process.env.TEST_REDIS_URL;
const event = (i: number): WatchEvent => ({
  userId: 'u',
  movieId: 'm',
  event: 'progress',
  timestamp: 1_700_000_000_000 + i,
  watchSeconds: i,
  eventId: `e${i}`,
});
const ids = (events: WatchEvent[]) => events.map((e) => e.eventId);
async function until(check: () => boolean | Promise<boolean>, ms = 5_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

it('the in-memory bus gives every event to both kinds of reader', async () => {
  const bus = new MemoryBus();
  const got: string[] = [];
  await bus.tail((e) => got.push(`tail ${e.eventId}`));
  bus.consume('a', async (b) => void got.push(...b.map((e) => `store ${e.eventId}`)));
  await bus.publish([event(1), event(2)]);
  expect(got).toEqual(['tail e1', 'tail e2', 'store e1', 'store e2']);
});

describe.skipIf(!url)('Redis Streams', () => {
  const open: RedisBus[] = [];
  const bus = (prefix: string, claimAfterMs = 300) => {
    const b = new RedisBus(url!, { prefix, claimAfterMs, maxDeliveries: 3, onError: () => {} });
    open.push(b);
    return b;
  };
  const name = () => `test-${Math.random().toString(36).slice(2)}`;
  afterEach(async () => {
    await Promise.all(open.splice(0).map((b) => b.close()));
    const r = new Redis(url!);
    const keys = await r.keys('test-*');
    if (keys.length) await r.del(...keys);
    await r.quit();
  });

  it('hands over the events of a worker that died before confirming', async () => {
    const p = name();
    const dying = bus(p);
    await dying.publish([event(1), event(2), event(3)]);
    let held = 0;
    dying.consume('dying', (b) => {
      held += b.length;
      return new Promise(() => {}); // takes the events and never answers again
    });
    await until(() => held === 3);

    const stored: WatchEvent[] = [];
    const healthy = bus(p);
    const began = Date.now();
    healthy.consume('healthy', async (b) => void stored.push(...b));
    await until(() => stored.length === 3);
    expect(ids(stored).sort()).toEqual(['e1', 'e2', 'e3']);
    expect(Date.now() - began).toBeLessThan(2_000);
    await until(async () => (await healthy.stats()).pending === 0);
    expect((await healthy.stats()).recovered).toBe(3);
  });

  it('retries a failed batch, and sets one bad event aside instead of blocking the rest', async () => {
    const p = name();
    const b = bus(p, 100);
    const stored = new Set<string>();
    b.consume('w', async (events) => {
      if (events.some((e) => e.eventId === 'e2')) throw new Error('cannot store e2');
      for (const e of events) stored.add(e.eventId!);
    });
    await b.publish([event(1), event(2), event(3)]);
    await until(async () => (await b.stats()).dead === 1);
    expect([...stored].sort()).toEqual(['e1', 'e3']);
    expect((await b.stats()).pending).toBe(0);
  });

  it('shares storing between workers but shows every instance everything', async () => {
    const p = name();
    const [a, b] = [bus(p), bus(p)];
    await a.publish([event(0)]);
    const seen: Record<string, string[]> = { a: [], b: [] };
    const stored: string[] = [];
    await a.tail((e) => seen.a!.push(e.eventId!), 60_000);
    await b.tail((e) => seen.b!.push(e.eventId!), 60_000);
    a.consume('a', async (x) => void stored.push(...(ids(x) as string[])));
    b.consume('b', async (x) => void stored.push(...(ids(x) as string[])));
    for (let i = 1; i < 50; i++) await a.publish([event(i)]);
    await until(() => stored.length >= 50 && seen.a!.length >= 50 && seen.b!.length >= 50);
    expect(new Set(stored).size).toBe(50);
    expect(stored).toHaveLength(50);
    expect(seen.a).toEqual(seen.b);
  });
});
