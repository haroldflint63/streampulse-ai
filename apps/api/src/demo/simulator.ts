import { AudienceStream } from '@streampulse/analytics';
import type { WatchEvent } from '@streampulse/shared';
import { fetchMovies } from '../services/tmdb.js';
import { log } from '../util/logger.js';

/**
 * Invented viewers for demonstrations. Every event is marked `origin: 'simulation'`, and the API
 * keeps those in separate totals, so they never appear as real activity.
 */
export class Simulator {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private opts: { users: number },
    private emit: (events: WatchEvent[]) => void,
  ) {}

  async start(): Promise<void> {
    const videos = (await fetchMovies())
      .filter((m) => m.streamUrl)
      .map((m) => ({ id: m.id, duration: m.runtimeMinutes * 60 }));
    if (videos.length === 0) return;
    const audience = new AudienceStream(videos, this.opts.users, Date.now());
    this.timer = setInterval(() => {
      const events = audience.take(Date.now());
      if (events.length > 0) this.emit(events);
    }, 250);
    log.info('[sim] started', { users: this.opts.users });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
