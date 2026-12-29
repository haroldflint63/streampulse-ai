import type { WatchEvent } from '@streampulse/shared';
import { describe, expect, it } from 'vitest';
import {
  findDrops,
  findSpikes,
  parseEvent,
  pickHighlight,
  rankScenes,
  type Scene,
  simulateAudience,
  VideoStats,
} from '../src/index.js';

const T0 = 1_700_000_000_000;
let n = 0;
const event = (e: Partial<WatchEvent>): WatchEvent => ({
  userId: 'u',
  sessionId: 's',
  movieId: 'v',
  event: 'progress',
  timestamp: T0,
  watchSeconds: 0,
  eventId: `e${n++}`,
  ...e,
});
const load = (events: WatchEvent[]) => {
  const v = new VideoStats('v');
  for (const e of events) v.apply(e);
  return v;
};

describe('watch time', () => {
  it('counts what played, not where the playhead is', () => {
    const v = load([
      event({ event: 'play', duration: 100, position: 0 }),
      event({ timestamp: T0 + 5_000, played: [0, 5], position: 5 }),
      event({ event: 'seek', timestamp: T0 + 5_100, from: 5, position: 95 }),
      event({ event: 'complete', timestamp: T0 + 10_100, played: [95, 100], position: 100 }),
    ]);
    const a = v.analytics();
    expect(a.watchSeconds).toBe(10);
    expect(a.averageViewed).toBeCloseTo(0.1);
    expect(a.retention[50]).toBe(0);
    expect(a.retention[97]).toBe(1);
  });

  it('counts each second once when stretches touch or arrive out of order', () => {
    const spans: Array<[number, number]> = [
      [0, 4.8],
      [9.7, 15],
      [4.8, 9.7],
    ];
    const v = load([
      event({ event: 'play', duration: 15 }),
      ...spans.map((played) => event({ timestamp: T0 + played[1] * 1000, played })),
    ]);
    expect(v.analytics().plays).toEqual(new Array(15).fill(1));
  });

  it('refuses more watching than there was time for', () => {
    const v = load([
      event({ event: 'play', duration: 600 }),
      event({ timestamp: T0 + 5_000, played: [0, 59] }),
    ]);
    expect(v.analytics().watchSeconds).toBe(0);
    expect(v.refused).toBe(1);
  });

  it('stops counting a viewer who went quiet, paused or finished', () => {
    const v = load([event({ event: 'play', duration: 60 })]);
    expect(v.watching(T0 + 5_000)).toBe(1);
    expect(v.watching(T0 + 16_000)).toBe(0);
    v.apply(event({ event: 'pause', timestamp: T0 + 6_000 }));
    expect(v.watching(T0 + 7_000)).toBe(0);
    v.apply(event({ event: 'play', timestamp: T0 + 8_000 }));
    v.apply(event({ event: 'progress', timestamp: T0 + 5_000 })); // late, must not matter
    expect(v.watching(T0 + 9_000)).toBe(1);
  });

  it('measures startup and stalls', () => {
    const a = load([
      event({ event: 'play', duration: 60, startupMs: 300 }),
      event({ timestamp: T0 + 9_000, played: [0, 9] }),
      event({ event: 'buffer', timestamp: T0 + 10_000, bufferMs: 1_000 }),
    ]).analytics();
    expect(a.startupMs).toEqual({ p50: 300, p95: 300, samples: 1 });
    expect(a.rebufferRatio).toBeCloseTo(0.1);
  });
});

describe('finding moments', () => {
  const audience = (extra: object, sessions = 800) =>
    load(
      simulateAudience({
        videoId: 'v',
        duration: 52,
        sessions,
        seed: 7,
        startAt: T0,
        ...extra,
      }),
    ).analytics();

  it('finds a replayed moment it was never told about', () => {
    const [first, ...rest] = findSpikes(
      audience({ replayed: [{ start: 24, end: 30, chance: 0.4 }] }),
    );
    expect(first).toBeDefined();
    expect(first!.peak).toBeGreaterThanOrEqual(24);
    expect(first!.peak).toBeLessThan(30);
    expect(first!.size).toBeGreaterThan(1.2);
    expect(rest).toHaveLength(0);
  });

  it('stays quiet on ordinary audiences', () => {
    let false_ = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const a = audience({ seed }, 400);
      false_ += findSpikes(a).length + findDrops(a).length;
    }
    expect(false_).toBeLessThanOrEqual(3);
  });

  it('finds where viewers leave', () => {
    const [drop] = findDrops(audience({ dull: [{ at: 18, chance: 0.35 }] }));
    expect(Math.abs(drop!.peak - 18)).toBeLessThanOrEqual(2);
    expect(drop!.size).toBeGreaterThan(0.25);
  });

  it('repeats exactly for the same seed, and only makes valid simulated events', () => {
    const o = { videoId: 'v', duration: 30, sessions: 20, seed: 3, startAt: Date.now() - 60_000 };
    const events = simulateAudience(o);
    expect(simulateAudience(o)).toEqual(events);
    expect(events.every((e) => e.origin === 'simulation')).toBe(true);
    const bad = events.map((e) => parseEvent(e)).filter((e) => typeof e === 'string');
    expect(bad).toEqual([]);
    const v = load(events);
    expect(v.refused).toBe(0);
  });

  it('ranks scenes and cuts a highlight on shot changes around the peak', () => {
    const a = audience({ replayed: [{ start: 24, end: 30, chance: 0.4 }] });
    const scenes: Scene[] = [0, 9.5, 23.4, 31.2, 44].map((start, index, all) => ({
      index,
      start,
      end: all[index + 1] ?? 52,
    }));
    const best = rankScenes(a, scenes).find((s) => s.rank === 1);
    expect(best!.index).toBe(2);
    const spike = findSpikes(a)[0]!;
    const h = pickHighlight(a, spike, scenes, { target: 8 });
    expect(h.start).toBe(23.4);
    expect(h.end).toBe(31.2);
    expect(h.scenes).toEqual([2]);
    const short = pickHighlight(a, spike, scenes, { target: 3 });
    expect(short.start).toBeLessThanOrEqual(spike.peak);
    expect(short.end).toBeGreaterThan(spike.peak);
  });
});

describe('checking events', () => {
  const good = { userId: 'u1', movieId: 'm1', event: 'play' };
  it('accepts the smallest event and never trusts its origin', () => {
    const e = parseEvent({ ...good, origin: 'simulation' });
    expect(e).toMatchObject({ ...good, origin: 'live' });
  });
  it.each([
    [null, 'object'],
    [[], 'object'],
    [{ ...good, userId: '<script>' }, 'userId'],
    [{ ...good, event: 'hack' }, 'event must'],
    [{ ...good, timestamp: 5 }, 'timestamp'],
    [{ ...good, played: [5, 3] }, 'played'],
    [{ ...good, played: [0, 500] }, 'played'],
    [{ ...good, position: Number.NaN }, 'position'],
    [{ ...good, bufferMs: -1 }, 'bufferMs'],
  ])('refuses %j', (body, why) => {
    expect(parseEvent(body)).toContain(why);
  });
});
