import type {
  AggregateMetrics,
  DropOffAlert,
  EventOrigin,
  Movie,
  WatchEvent,
} from '@streampulse/shared';
import { findDrops, findSpikes, type Moment } from './engagement.js';
import { percentile, type VideoAnalytics, VideoStats } from './session.js';

const EPS_WINDOW_MS = 5_000;
const KEEP_IDS_MS = 10 * 60_000;
const KEEP_SESSIONS_MS = 2 * 3600_000;
/** Leaving before this share of the video counts as dropping off. */
const DROP_OFF_BEFORE = 0.3;
const DROP_OFF_MIN_SAMPLES = 4;
const DROP_OFF_ALERT_RATE = 0.5;

/**
 * Live totals for one origin. Real and simulated viewers each get their own Aggregator, so their
 * numbers cannot mix.
 */
export class Aggregator {
  private videos = new Map<string, VideoStats>();
  private recent: number[] = [];
  private seen = new Map<string, number>();
  private total = 0;
  duplicates = 0;

  constructor(
    readonly origin: EventOrigin,
    private catalog: () => Movie[],
    private now: () => number = Date.now,
  ) {}

  /** Returns false for an event that was already counted. */
  ingest(e: WatchEvent): boolean {
    const now = this.now();
    if (e.eventId) {
      if (this.seen.has(e.eventId)) {
        this.duplicates += 1;
        return false;
      }
      this.seen.set(e.eventId, now);
    }
    this.recent.push(now);
    this.total += 1;
    let v = this.videos.get(e.movieId);
    if (!v) {
      v = new VideoStats(e.movieId);
      this.videos.set(e.movieId, v);
    }
    v.apply(e);
    return true;
  }

  private title(id: string): string {
    return this.catalog().find((m) => m.id === id)?.title ?? id;
  }

  snapshot(): AggregateMetrics {
    const now = this.now();
    this.tidy(now);
    const startup: number[] = [];
    let watched = 0;
    let waited = 0;
    const rows = [...this.videos.values()].map((v) => {
      let seconds = 0;
      for (const s of v.sessions.values()) {
        seconds += s.watched;
        waited += s.bufferMs / 1000;
        if (s.startupMs !== null) startup.push(s.startupMs);
      }
      watched += seconds;
      return {
        movieId: v.videoId,
        title: this.title(v.videoId),
        activeViewers: v.watching(now),
        watchSeconds: Math.round(seconds),
      };
    });
    return {
      activeUsers: rows.reduce((n, r) => n + r.activeViewers, 0),
      eventsPerSecond: this.recent.length / (EPS_WINDOW_MS / 1000),
      totalEvents: this.total,
      totalWatchSeconds: watched,
      topMovies: rows
        .filter((r) => r.activeViewers > 0 || r.watchSeconds > 0)
        .sort((a, b) => b.activeViewers - a.activeViewers || b.watchSeconds - a.watchSeconds)
        .slice(0, 8),
      dropOffAlerts: this.dropOffs(now),
      serverTime: now,
      mode: this.origin === 'live' ? 'LIVE' : 'SIMULATION',
      startupMs: {
        p50: percentile(startup, 0.5),
        p95: percentile(startup, 0.95),
        samples: startup.length,
      },
      rebufferRatio: waited + watched > 0 ? waited / (waited + watched) : 0,
    };
  }

  private dropOffs(now: number): DropOffAlert[] {
    const alerts: DropOffAlert[] = [];
    for (const v of this.videos.values()) {
      const over = [...v.sessions.values()].filter(
        (s) => (s.ended || now - s.lastSeen > 60_000) && now - s.lastSeen < 10 * 60_000,
      );
      if (over.length < DROP_OFF_MIN_SAMPLES || v.duration <= 0) continue;
      const left = over.filter((s) => s.plays.size < v.duration * DROP_OFF_BEFORE).length;
      const rate = left / over.length;
      if (rate >= DROP_OFF_ALERT_RATE) {
        alerts.push({
          movieId: v.videoId,
          title: this.title(v.videoId),
          dropOffRate: rate,
          sampleSize: over.length,
          timestamp: now,
        });
      }
    }
    return alerts.sort((a, b) => b.dropOffRate - a.dropOffRate).slice(0, 5);
  }

  private tidy(now: number): void {
    const cutoff = now - EPS_WINDOW_MS;
    let n = 0;
    while (n < this.recent.length && this.recent[n]! < cutoff) n += 1;
    this.recent.splice(0, n);
    // Entries are in the order they arrived, so the old ones come first.
    for (const [id, at] of this.seen) {
      if (at >= now - KEEP_IDS_MS) break;
      this.seen.delete(id);
    }
    for (const v of this.videos.values()) v.prune(now - KEEP_SESSIONS_MS);
  }
}

export interface VideoReport extends VideoAnalytics {
  spikes: Moment[];
  drops: Moment[];
}

/** Retention and key moments, from stored events. */
export function report(videoId: string, events: WatchEvent[]): VideoReport {
  const v = new VideoStats(videoId);
  for (const e of events) v.apply(e);
  const a = v.analytics();
  return { ...a, spikes: findSpikes(a), drops: findDrops(a) };
}
