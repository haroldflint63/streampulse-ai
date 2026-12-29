import type { VideoAnalytics } from './session.js';

export interface Scene {
  index: number;
  start: number;
  end: number;
}

export interface Moment {
  kind: 'spike' | 'drop';
  start: number;
  end: number;
  /** The second where it is strongest. */
  peak: number;
  /** How far from the usual level nearby, in standard deviations. */
  strength: number;
  /** Spike: plays against the usual level. Drop: share of remaining viewers who left. */
  size: number;
}

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length === 0 ? 0 : s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const smooth = (v: number[], r = 1): number[] =>
  v.map((_, i) => {
    const w = v.slice(Math.max(0, i - r), i + r + 1);
    return w.reduce((a, b) => a + b, 0) / w.length;
  });

/**
 * The usual level at one second, from the seconds around it.
 *
 * Each value before is averaged with the one the same distance after. A steady slope cancels out,
 * and audiences always slope down. The median of those pairs ignores a short spike.
 */
function usual(v: number[], i: number, reach: number): { level: number; noise: number } {
  const pairs: number[] = [];
  for (let k = 1; k <= reach; k++) {
    const before = v[i - k];
    const after = v[i + k];
    if (before === undefined && after === undefined) break;
    pairs.push(((before ?? after!) + (after ?? before!)) / 2);
  }
  const level = median(pairs);
  return { level, noise: 1.4826 * median(pairs.map((x) => Math.abs(x - level))) };
}

/**
 * Seconds played clearly more often than the ones around them.
 *
 * The spread is the larger of the local noise and the square root of the level, because counts vary
 * at least that much by chance. So ten viewers cannot produce a spike that needs a thousand.
 */
export function findSpikes(a: VideoAnalytics, threshold = 4): Moment[] {
  const v = smooth(a.plays);
  const reach = Math.max(8, Math.round(v.length * 0.25));
  const z = v.map((x, i) => {
    const { level, noise } = usual(v, i, reach);
    return { score: (x - level) / Math.max(noise, Math.sqrt(level), 1), level };
  });
  const out: Moment[] = [];
  for (let i = 0; i < z.length; i++) {
    if (z[i]!.score < threshold) continue;
    // Follow the slope down on both sides, so the moment is not only its tip.
    let start = i;
    let end = i;
    while (start > 0 && z[start - 1]!.score > threshold / 2) start -= 1;
    while (end < z.length - 1 && z[end + 1]!.score > threshold / 2) end += 1;
    let peak = start;
    for (let t = start; t <= end; t++) if (z[t]!.score > z[peak]!.score) peak = t;
    out.push({
      kind: 'spike',
      start,
      end: end + 1,
      peak,
      strength: z[peak]!.score,
      size: v[peak]! / Math.max(1, z[peak]!.level),
    });
    i = end;
  }
  return out.sort((x, y) => y.strength - x.strength);
}

/** Places where viewers left much faster than usual for this video. The final seconds are skipped. */
export function findDrops(a: VideoAnalytics, threshold = 4): Moment[] {
  const seen = a.retention.map((r) => r * a.sessions);
  const step = 2;
  const lost = seen.map((x, i) => Math.max(0, (seen[i - step] ?? x) - x));
  const level = median(lost);
  // For small counts, the square root of a count varies by about the same amount at any level.
  const score = (x: number) => 2 * (Math.sqrt(x + 0.375) - Math.sqrt(level + 0.375));
  const out: Moment[] = [];
  for (let i = step; i < seen.length - 3; i++) {
    if (score(lost[i]!) < threshold) continue;
    let peak = i;
    let end = i;
    while (end + 1 < seen.length - 3 && score(lost[end + 1]!) >= threshold) {
      end += 1;
      if (lost[end]! > lost[peak]!) peak = end;
    }
    const start = i - step;
    out.push({
      kind: 'drop',
      start,
      end: end + 1,
      peak,
      strength: score(lost[peak]!),
      size: seen[start]! > 0 ? 1 - seen[end]! / seen[start]! : 0,
    });
    i = end;
  }
  return out.sort((x, y) => y.strength - x.strength);
}

export interface SceneEngagement extends Scene {
  /** Mean plays of each second, per session. 1 means everybody saw it once. */
  playsPerSession: number;
  retention: number;
  replays: number;
  /** Share of the viewers at its start who were gone by its end. */
  lost: number;
  rank: number;
}

export function rankScenes(a: VideoAnalytics, scenes: Scene[]): SceneEngagement[] {
  const n = Math.max(1, a.sessions);
  const rows = scenes.map((s) => {
    const from = Math.min(a.plays.length - 1, Math.floor(s.start));
    const to = Math.max(from + 1, Math.min(a.plays.length, Math.round(s.end)));
    const mean = (v: number[]) =>
      v.slice(from, to).reduce((x, y) => x + y, 0) / Math.max(1, to - from);
    const first = a.retention[from] ?? 0;
    const last = a.retention[to - 1] ?? 0;
    return {
      ...s,
      playsPerSession: mean(a.plays) / n,
      retention: mean(a.retention),
      replays: Math.round(mean(a.replays)),
      lost: first > 0 ? Math.max(0, 1 - last / first) : 0,
      rank: 0,
    };
  });
  [...rows]
    .sort((x, y) => y.playsPerSession - x.playsPerSession)
    .forEach((r, i) => {
      r.rank = i + 1;
    });
  return rows;
}

export const sceneAt = (scenes: Scene[], t: number): Scene | undefined =>
  scenes.find((s) => t >= s.start && t < s.end) ?? scenes.at(-1);
