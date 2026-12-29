import type { WatchEvent, WatchEventKind } from '@streampulse/shared';

export const EVENT_KINDS: ReadonlySet<WatchEventKind> = new Set([
  'play',
  'pause',
  'seek',
  'replay',
  'progress',
  'buffer',
  'stop',
  'complete',
]);

const MAX_DURATION_S = 24 * 3600;
const MAX_CLOCK_SKEW_MS = 5 * 60_000;
/** Longest stretch one event may claim. Players report every 5 seconds, at up to twice speed. */
const MAX_SPAN_S = 60;

const number = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const id = (v: unknown): v is string => typeof v === 'string' && /^[\w.:-]{1,128}$/.test(v);

/** Checks one event from the outside world. Returns the clean event, or why it was refused. */
export function parseEvent(body: unknown, now = Date.now()): WatchEvent | string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return 'event must be an object';
  }
  const b = body as Record<string, unknown>;
  if (!id(b.userId)) return 'userId must be 1 to 128 letters, digits, or . : _ -';
  if (!id(b.movieId)) return 'movieId must be 1 to 128 letters, digits, or . : _ -';
  if (typeof b.event !== 'string' || !EVENT_KINDS.has(b.event as WatchEventKind)) {
    return `event must be one of ${[...EVENT_KINDS].join(', ')}`;
  }
  const timestamp = b.timestamp ?? now;
  if (!number(timestamp, now - 24 * 3600_000, now + MAX_CLOCK_SKEW_MS)) {
    return 'timestamp must be within the last day';
  }
  const out: WatchEvent = {
    userId: b.userId,
    movieId: b.movieId,
    event: b.event as WatchEventKind,
    timestamp,
    watchSeconds: number(b.watchSeconds, 0, MAX_DURATION_S) ? b.watchSeconds : 0,
    // Only this server's own simulator may say anything else, and it does not come through here.
    origin: 'live',
  };
  for (const key of ['eventId', 'sessionId'] as const) {
    if (b[key] === undefined) continue;
    if (!id(b[key])) return `${key} must be 1 to 128 letters, digits, or . : _ -`;
    out[key] = b[key] as string;
  }
  for (const key of ['position', 'from', 'duration'] as const) {
    if (b[key] === undefined) continue;
    if (!number(b[key], 0, MAX_DURATION_S)) return `${key} must be seconds, 0 or more`;
    out[key] = b[key] as number;
  }
  for (const key of ['startupMs', 'bufferMs'] as const) {
    if (b[key] === undefined) continue;
    if (!number(b[key], 0, 10 * 60_000)) return `${key} must be milliseconds, 0 or more`;
    out[key] = b[key] as number;
  }
  if (b.played !== undefined) {
    const p = b.played;
    if (
      !Array.isArray(p) ||
      p.length !== 2 ||
      !number(p[0], 0, MAX_DURATION_S) ||
      !number(p[1], p[0], p[0] + MAX_SPAN_S)
    ) {
      return `played must be [start, end], at most ${MAX_SPAN_S} seconds apart`;
    }
    out.played = [p[0], p[1]];
  }
  return out;
}
