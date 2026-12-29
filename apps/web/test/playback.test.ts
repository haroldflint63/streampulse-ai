import { parseEvent, VideoStats } from '@streampulse/analytics';
import type { WatchEvent } from '@streampulse/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventDelivery } from '../lib/delivery';
import { PlaybackTracker } from '../lib/playback';

/** A <video> that plays in steps of a quarter second, like timeupdate does. */
class FakeVideo extends EventTarget {
  currentTime = 0;
  duration = 60;
  paused = true;
  seeking = false;
  fire(name: string) {
    this.dispatchEvent(new Event(name));
  }
  start() {
    this.paused = false;
    this.fire('play');
    vi.advanceTimersByTime(200);
    this.fire('playing');
  }
  play(seconds: number) {
    for (let i = 0; i < seconds * 4; i++) {
      this.currentTime = Math.min(this.duration, this.currentTime + 0.25);
      vi.advanceTimersByTime(250);
      this.fire('timeupdate');
    }
  }
  jump(t: number) {
    this.seeking = true;
    this.currentTime = t;
    this.fire('seeking');
    this.seeking = false;
    this.fire('seeked');
  }
}

describe('PlaybackTracker', () => {
  let video: FakeVideo;
  let events: WatchEvent[];
  let tracker: PlaybackTracker;
  const analytics = () => {
    const v = new VideoStats('m');
    for (const e of events) {
      const parsed = parseEvent(e);
      if (typeof parsed === 'string') throw new Error(parsed);
      v.apply(parsed);
    }
    return v.analytics();
  };
  beforeEach(() => {
    vi.useFakeTimers();
    video = new FakeVideo();
    events = [];
    tracker = new PlaybackTracker(video as never, 'm', 'u', (e) => events.push(e));
  });
  afterEach(() => vi.useRealTimers());

  it('reports a full viewing exactly once per second', () => {
    video.start();
    video.play(60);
    video.fire('pause');
    video.fire('ended');
    tracker.stop();
    const a = analytics();
    expect(a.plays).toEqual(new Array(60).fill(1));
    expect(a.completed).toBe(1);
    expect(a.startupMs.p50).toBe(200);
    expect(events.at(-1)!.event).toBe('complete');
    expect(events.filter((e) => e.event === 'pause')).toEqual([]);
  });

  it('does not count a skip, and tells a replay from a skip', () => {
    video.start();
    video.play(10);
    video.jump(50);
    video.play(5);
    video.jump(2);
    video.play(4);
    tracker.stop();
    const a = analytics();
    expect(a.watchSeconds).toBeCloseTo(19);
    expect(a.retention[30]).toBe(0);
    expect(a.plays[3]).toBe(2);
    expect(a.replays[3]).toBe(1);
    expect(events.map((e) => e.event)).toEqual(
      expect.arrayContaining(['play', 'seek', 'replay', 'stop']),
    );
  });

  it('measures a stall without counting it as watching', () => {
    video.start();
    video.play(3);
    video.fire('waiting');
    vi.advanceTimersByTime(1_500);
    video.fire('playing');
    video.play(2);
    tracker.stop();
    expect(events.find((e) => e.event === 'buffer')!.bufferMs).toBe(1_500);
    expect(analytics().watchSeconds).toBeCloseTo(5);
  });

  it('says nothing about a video that never started', () => {
    vi.advanceTimersByTime(20_000);
    tracker.stop();
    expect(events).toEqual([]);
  });
});

describe('EventDelivery', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const event = (i: number) => ({ eventId: `e${i}` }) as WatchEvent;

  it('keeps events through an outage and sends them once', async () => {
    let up = false;
    const got: string[] = [];
    let calls = 0;
    const d = new EventDelivery('/x', undefined, (async (_: string, init: RequestInit) => {
      calls += 1;
      if (!up) throw new TypeError('offline');
      got.push(...(JSON.parse(String(init.body)) as WatchEvent[]).map((e) => e.eventId!));
      return new Response('{}');
    }) as never);
    for (let i = 0; i < 120; i++) d.add(event(i));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBeLessThan(12);
    up = true;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(got).toEqual(Array.from({ length: 120 }, (_, i) => `e${i}`));
    expect(d.sent).toBe(120);
  });

  it('gives up on events the server refuses, but not when it is only busy', async () => {
    const codes = [429, 400, 200];
    const d = new EventDelivery(
      '/x',
      undefined,
      (async () => new Response('{}', { status: codes.shift() ?? 200 })) as never,
    );
    d.add(event(1));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(codes).toEqual([200]);
    expect(d.sent).toBe(0);
    d.add(event(2));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(d.sent).toBe(1);
  });
});
