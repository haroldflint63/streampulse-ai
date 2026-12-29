import { simulateAudience } from '@streampulse/analytics';
import type { WatchEvent } from '@streampulse/shared';
import { fetchMovies } from '../services/tmdb.js';
import { log } from '../util/logger.js';

/**
 * Invented viewers for demonstrations. Every event is marked `origin: 'simulation'`, and the API
 * keeps those in separate totals, so they never appear as real activity.
 *
 * It writes a few minutes of viewing at a time, then releases each event when its moment comes.
 */
const WINDOW_S = 120;

export class Simulator {
  private timer: NodeJS.Timeout | null = null;
  private queue: WatchEvent[] = [];
  private next = 0;
  private round = 0;
  private videos: Array<{ id: string; duration: number }> = [];

  constructor(
    private opts: { users: number },
    private emit: (events: WatchEvent[]) => void,
  ) {}

  async start(): Promise<void> {
    this.videos = (await fetchMovies())
      .filter((m) => m.streamUrl)
      .map((m) => ({ id: m.id, duration: m.runtimeMinutes * 60 }));
    if (this.videos.length === 0) return;
    this.next = Date.now();
    this.timer = setInterval(() => this.release(), 250);
    log.info('[sim] started', { users: this.opts.users });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.queue = [];
  }

  private fill(): void {
    const startAt = this.next;
    this.next += WINDOW_S * 1000;
    this.round += 1;
    this.videos.forEach((v, i) => {
      // Enough arrivals that about `users` are watching at once.
      const sessions = Math.ceil((this.opts.users / this.videos.length) * (WINDOW_S / 90));
      this.queue.push(
        ...simulateAudience({
          videoId: v.id,
          duration: v.duration,
          sessions,
          seed: startAt / 1000 + this.round * 101 + i,
          startAt,
          arrivalSeconds: WINDOW_S,
          leaving: 0.011,
        }),
      );
    });
    this.queue.sort((a, b) => a.timestamp - b.timestamp);
  }

  private release(): void {
    const now = Date.now();
    if (now >= this.next) this.fill();
    let n = 0;
    while (n < this.queue.length && this.queue[n]!.timestamp <= now) n += 1;
    if (n > 0) this.emit(this.queue.splice(0, n));
  }
}
