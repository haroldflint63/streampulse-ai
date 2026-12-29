import type { VideoAnalytics } from './session.js';

export interface Comparison {
  /** Share of the film seen at 25, 50, 75 and 100% of its length. */
  marks: Array<{ at: number; a: number; b: number }>;
  averageViewed: { a: number; b: number };
  completed: { a: number; b: number };
  /** Differences of more than about 2.6 cannot easily be chance (1 in 100). */
  z: number;
  clear: boolean;
}

/** Compares two audiences. Films of different lengths are compared by share of their length. */
export function compareVideos(a: VideoAnalytics, b: VideoAnalytics): Comparison {
  const at = (v: VideoAnalytics, share: number) =>
    v.retention[Math.min(v.retention.length - 1, Math.floor(share * v.retention.length))] ?? 0;
  const pa = a.sessions ? a.completed / a.sessions : 0;
  const pb = b.sessions ? b.completed / b.sessions : 0;
  const both = (a.completed + b.completed) / Math.max(1, a.sessions + b.sessions);
  const spread = Math.sqrt(
    both * (1 - both) * (1 / Math.max(1, a.sessions) + 1 / Math.max(1, b.sessions)),
  );
  const z = spread > 0 ? (pa - pb) / spread : 0;
  return {
    marks: [0.25, 0.5, 0.75, 1].map((m) => ({ at: m, a: at(a, m), b: at(b, m) })),
    averageViewed: { a: a.averageViewed, b: b.averageViewed },
    completed: { a: pa, b: pb },
    z,
    clear: Math.abs(z) > 2.58,
  };
}

export interface PlaybackProblem {
  id: 'startup' | 'buffering';
  text: string;
  value: number;
  limit: number;
}

/** Our own limits for a good start and steady playback, kept in one place. */
export const PLAYBACK_LIMITS = { startupP95Ms: 3000, rebufferRatio: 0.01 };

export function playbackProblems(v: VideoAnalytics): PlaybackProblem[] {
  const out: PlaybackProblem[] = [];
  if (v.startupMs.samples >= 20 && v.startupMs.p95 > PLAYBACK_LIMITS.startupP95Ms)
    out.push({
      id: 'startup',
      text: 'One viewer in twenty waits too long for the film to start.',
      value: v.startupMs.p95,
      limit: PLAYBACK_LIMITS.startupP95Ms,
    });
  if (v.sessions >= 20 && v.rebufferRatio > PLAYBACK_LIMITS.rebufferRatio)
    out.push({
      id: 'buffering',
      text: 'Playback stops to load too often.',
      value: v.rebufferRatio,
      limit: PLAYBACK_LIMITS.rebufferRatio,
    });
  return out;
}
