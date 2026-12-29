import type { WatchEvent } from '@streampulse/shared';
import { report, type VideoReport } from './aggregator.js';
import { type AudienceOptions, simulateAudience } from './simulate.js';

export const SAMPLE_VIDEO = 'sintel-trailer';
export const SAMPLE_DURATION = 52.208333;

/** How this invented audience behaves: many replay the dragon, and many leave when titles start. */
export const SAMPLE_SHAPE: Pick<AudienceOptions, 'replayed' | 'dull'> = {
  replayed: [{ start: 26, end: 28.5, chance: 0.35 }],
  dull: [{ at: 34, chance: 0.28 }],
};

/** The same 600 simulated viewers every time, so the demonstration can be repeated exactly. */
export function sampleEvents(seed = 2026, sessions = 600): WatchEvent[] {
  return simulateAudience({
    videoId: SAMPLE_VIDEO,
    duration: SAMPLE_DURATION,
    sessions,
    seed,
    startAt: Date.UTC(2026, 0, 1, 20),
    arrivalSeconds: 1_800,
    ...SAMPLE_SHAPE,
  });
}

let kept: VideoReport | null = null;
export function sampleReport(): VideoReport {
  kept ??= report(SAMPLE_VIDEO, sampleEvents());
  return kept;
}
