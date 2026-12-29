import type { Moment, Scene } from './engagement.js';
import type { VideoAnalytics } from './session.js';

export interface HighlightOptions {
  /** Wanted length, in seconds. */
  target: number;
  /** How far a cut may move to land on a shot change, in seconds. */
  snap?: number;
}

export interface Highlight {
  start: number;
  end: number;
  scenes: number[];
  /** Why each edge is where it is, for the person checking it. */
  reasons: string[];
}

/**
 * Chooses where to cut around an engagement spike.
 *
 * It slides a window of the wanted length over the spike, keeps the one that was played most,
 * then moves each edge to a shot change nearby, because a clip that starts mid-shot looks like a
 * mistake. The peak always stays inside.
 */
export function pickHighlight(
  a: VideoAnalytics,
  spike: Moment,
  scenes: Scene[],
  { target, snap = 2 }: HighlightOptions,
): Highlight {
  const duration = a.duration;
  const length = Math.min(target, duration);
  const peak = spike.peak + 0.5;
  const lo = Math.max(0, Math.ceil(peak - length + 1));
  const hi = Math.max(lo, Math.min(Math.floor(duration - length), Math.floor(peak - 1)));
  let best = lo;
  let most = -1;
  for (let s = lo; s <= hi; s++) {
    let sum = 0;
    for (let t = s; t < s + length; t++) sum += a.plays[t] ?? 0;
    if (sum > most) {
      most = sum;
      best = s;
    }
  }
  let start = best;
  let end = Math.min(duration, best + length);
  const reasons: string[] = [];
  const cuts = [...new Set(scenes.flatMap((s) => [s.start, s.end]))];
  const nearest = (t: number) =>
    cuts.reduce<number | null>(
      (n, c) =>
        Math.abs(c - t) <= snap && (n === null || Math.abs(c - t) < Math.abs(n - t)) ? c : n,
      null,
    );
  const from = nearest(start);
  if (from !== null && from < peak - 0.5) {
    start = from;
    reasons.push('Starts on a shot change');
  } else reasons.push('Starts inside a shot: no shot change was close enough');
  const to = nearest(end);
  if (to !== null && to > peak + 0.5 && to - start >= 1) {
    end = to;
    reasons.push('Ends on a shot change');
  } else reasons.push('Ends inside a shot: no shot change was close enough');
  return {
    start,
    end,
    scenes: scenes.filter((s) => s.start < end && s.end > start).map((s) => s.index),
    reasons,
  };
}
