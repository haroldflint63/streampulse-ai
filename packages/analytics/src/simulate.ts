import type { WatchEvent } from '@streampulse/shared';

/** A small seeded generator, so a run can be repeated exactly. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface AudienceOptions {
  videoId: string;
  duration: number;
  sessions: number;
  seed: number;
  /** Unix ms when the first viewer may arrive. */
  startAt: number;
  /** Viewers arrive over this long, in seconds. */
  arrivalSeconds?: number;
  /** Places some viewers go back to, and how likely that is. */
  replayed?: Array<{ start: number; end: number; chance: number }>;
  /** Places many viewers leave at, and how likely that is. */
  dull?: Array<{ at: number; chance: number }>;
  /** Chance per second that a viewer leaves anyway. */
  leaving?: number;
}

const HEARTBEAT_S = 5;

/**
 * Invented viewers, sending exactly the events a real player sends. Always marked as simulated.
 * What the analytics find must come from these events; nothing tells them where the moments are.
 */
export function simulateAudience(o: AudienceOptions): WatchEvent[] {
  const rand = mulberry32(o.seed);
  const events: WatchEvent[] = [];
  const leaving = o.leaving ?? 0.006;
  for (let i = 0; i < o.sessions; i++) {
    const sessionId = `sim-${o.seed}-${i}`;
    let clock = o.startAt + rand() * (o.arrivalSeconds ?? 60) * 1000;
    let t = 0;
    let from = 0;
    let watched = 0;
    let n = 0;
    const emit = (event: WatchEvent['event'], extra: Partial<WatchEvent> = {}) => {
      events.push({
        userId: `sim-viewer-${i}`,
        sessionId,
        movieId: o.videoId,
        event,
        timestamp: Math.round(clock),
        watchSeconds: Math.round(watched * 1000) / 1000,
        eventId: `${sessionId}-${n++}`,
        origin: 'simulation',
        position: t,
        duration: o.duration,
        ...extra,
      });
    };
    const flush = (): Partial<WatchEvent> => {
      const span: [number, number] = [from, t];
      from = t;
      return span[1] > span[0] ? { played: span } : {};
    };
    const startupMs = Math.round(120 + 900 * rand() ** 3);
    clock += startupMs;
    emit('play', { startupMs });
    const patience = leaving * (0.4 + 1.2 * rand());
    const replayed = new Set<number>();
    let left = false;
    while (t < o.duration) {
      const step = Math.min(1, o.duration - t);
      t += step;
      watched += step;
      clock += step * 1000;
      if (rand() < 0.002) {
        const bufferMs = Math.round(200 + rand() * 1800);
        clock += bufferMs;
        emit('buffer', { bufferMs, ...flush() });
      }
      const dull = o.dull?.find((d) => t >= d.at && t - step < d.at);
      if (rand() < (dull ? dull.chance : patience)) {
        emit('stop', flush());
        left = true;
        break;
      }
      const k = o.replayed?.findIndex((r) => t >= r.end && t - step < r.end) ?? -1;
      if (k >= 0 && !replayed.has(k) && rand() < o.replayed![k]!.chance) {
        replayed.add(k);
        const played = flush();
        const back = Math.max(0, o.replayed![k]!.start - rand() * 1.5);
        const was = t;
        t = from = back;
        emit('replay', { from: was, ...played });
        continue;
      }
      if (t - from >= HEARTBEAT_S) emit('progress', flush());
    }
    if (!left) emit('complete', flush());
  }
  return events.sort((x, y) => x.timestamp - y.timestamp);
}
