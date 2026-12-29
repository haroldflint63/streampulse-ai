import type { WatchEvent } from '@streampulse/shared';

/** Without news for this long, a viewer is gone. Players report every 5 seconds. */
export const SESSION_TIMEOUT_MS = 15_000;
/** Fastest playback that is believed, plus a little for clocks and batching. */
const MAX_RATE = 2;
const RATE_SLACK_S = 6;

export interface Session {
  id: string;
  userId: string;
  startedAt: number;
  lastSeen: number;
  playing: boolean;
  ended: boolean;
  completed: boolean;
  /** Media seconds that really played, counting repeats. */
  watched: number;
  position: number;
  /** How many times each second of the video played. */
  plays: Map<number, number>;
  replays: number;
  stalls: number;
  bufferMs: number;
  startupMs: number | null;
}

export interface VideoAnalytics {
  videoId: string;
  duration: number;
  sessions: number;
  completed: number;
  watchSeconds: number;
  /** Mean share of the video that a session saw, 0 to 1. */
  averageViewed: number;
  /** For each second: sessions that saw it, over all sessions. */
  retention: number[];
  /** For each second: total plays, including repeats. */
  plays: number[];
  /** For each second: plays beyond the first in the same session. */
  replays: number[];
  startupMs: { p50: number; p95: number; samples: number };
  rebufferRatio: number;
  stalls: number;
}

export function percentile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] ?? 0;
}

/** Everything known about one video, built only from what players reported as played. */
export class VideoStats {
  readonly sessions = new Map<string, Session>();
  duration = 0;
  refused = 0;

  constructor(readonly videoId: string) {}

  apply(e: WatchEvent): void {
    const id = e.sessionId ?? e.userId;
    let s = this.sessions.get(id);
    if (!s) {
      s = {
        id,
        userId: e.userId,
        startedAt: e.timestamp,
        lastSeen: e.timestamp,
        playing: false,
        ended: false,
        completed: false,
        watched: 0,
        position: 0,
        plays: new Map(),
        replays: 0,
        stalls: 0,
        bufferMs: 0,
        startupMs: null,
      };
      this.sessions.set(id, s);
    }
    if (e.duration) this.duration = Math.max(this.duration, e.duration);
    s.startedAt = Math.min(s.startedAt, e.timestamp);
    const late = e.timestamp < s.lastSeen;
    s.lastSeen = Math.max(s.lastSeen, e.timestamp);
    if (e.played) this.credit(s, e.played);
    if (e.startupMs !== undefined && s.startupMs === null) s.startupMs = e.startupMs;
    if (e.event === 'replay') s.replays += 1;
    if (e.event === 'buffer') {
      s.stalls += 1;
      s.bufferMs += e.bufferMs ?? 0;
    }
    if (e.event === 'complete') s.completed = true;
    if (late) return; // an old event may add watching, but not change what is happening now
    if (e.position !== undefined) s.position = e.position;
    s.ended = e.event === 'stop' || e.event === 'complete';
    if (e.event === 'play' || e.event === 'progress' || e.event === 'replay') s.playing = true;
    if (e.event === 'pause' || s.ended) s.playing = false;
  }

  /** Adds a played stretch, unless more was claimed than could have played since the start. */
  private credit(s: Session, [start, end]: [number, number]): void {
    const length = end - start;
    if (length <= 0) return;
    const possible = ((s.lastSeen - s.startedAt) / 1000) * MAX_RATE + RATE_SLACK_S;
    if (s.watched + length > possible) {
      this.refused += 1;
      return;
    }
    s.watched += length;
    // A second counts when its middle played, so touching stretches never count one twice.
    for (let t = Math.ceil(start - 0.5); t + 0.5 < end; t++) {
      s.plays.set(t, (s.plays.get(t) ?? 0) + 1);
    }
  }

  watching(now: number): number {
    let n = 0;
    for (const s of this.sessions.values()) {
      if (!s.ended && s.playing && now - s.lastSeen < SESSION_TIMEOUT_MS) n += 1;
    }
    return n;
  }

  analytics(): VideoAnalytics {
    // Fewer people see a last bit of a second than see the ones before it, which looks like a drop.
    const seconds = Math.max(1, Math.round(this.duration));
    const seen = new Array<number>(seconds).fill(0);
    const plays = new Array<number>(seconds).fill(0);
    const replays = new Array<number>(seconds).fill(0);
    const startup: number[] = [];
    let watched = 0;
    let viewed = 0;
    let completed = 0;
    let bufferMs = 0;
    let stalls = 0;
    for (const s of this.sessions.values()) {
      for (const [t, n] of s.plays) {
        if (t >= seconds) continue;
        seen[t]! += 1;
        plays[t]! += n;
        replays[t]! += n - 1;
        viewed += 1;
      }
      watched += s.watched;
      if (s.completed) completed += 1;
      if (s.startupMs !== null) startup.push(s.startupMs);
      bufferMs += s.bufferMs;
      stalls += s.stalls;
    }
    const n = this.sessions.size;
    const waited = bufferMs / 1000;
    return {
      videoId: this.videoId,
      duration: this.duration,
      sessions: n,
      completed,
      watchSeconds: watched,
      averageViewed: n && seconds ? viewed / (n * seconds) : 0,
      retention: seen.map((v) => (n ? v / n : 0)),
      plays,
      replays,
      startupMs: {
        p50: percentile(startup, 0.5),
        p95: percentile(startup, 0.95),
        samples: startup.length,
      },
      rebufferRatio: waited + watched > 0 ? waited / (waited + watched) : 0,
      stalls,
    };
  }

  /** Forgets sessions that ended long ago. Returns how many were dropped. */
  prune(before: number): number {
    let n = 0;
    for (const [id, s] of this.sessions) {
      if (s.lastSeen < before) {
        this.sessions.delete(id);
        n += 1;
      }
    }
    return n;
  }
}
