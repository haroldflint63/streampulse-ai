import type { WatchEvent } from '@streampulse/shared';
import { type AudienceOptions, simulateAudience } from './simulate.js';

const WINDOW_S = 120;

/**
 * An endless simulated audience, released in real time. It writes two minutes of viewing at a time.
 * The server's demo mode and the browser's simulation both use this. Every event is marked as
 * simulated.
 */
export class AudienceStream {
  private queue: WatchEvent[] = [];
  private next: number;
  private round = 0;

  constructor(
    private videos: Array<{ id: string; duration: number }>,
    private users: number,
    now: number,
    private shape: Record<string, Pick<AudienceOptions, 'replayed' | 'dull'>> = {},
  ) {
    this.next = now;
  }

  private fill(): void {
    const startAt = this.next;
    this.next += WINDOW_S * 1000;
    this.round += 1;
    this.videos.forEach((v, i) => {
      this.queue.push(
        ...simulateAudience({
          videoId: v.id,
          duration: v.duration,
          // Enough arrivals that about `users` are watching at once.
          sessions: Math.ceil((this.users / this.videos.length) * (WINDOW_S / 90)),
          seed: startAt / 1000 + this.round * 101 + i,
          startAt,
          arrivalSeconds: WINDOW_S,
          leaving: 0.011,
          ...this.shape[v.id],
        }),
      );
    });
    this.queue.sort((a, b) => a.timestamp - b.timestamp);
  }

  /** The events that have happened by now. */
  take(now: number): WatchEvent[] {
    while (this.videos.length > 0 && now >= this.next) this.fill();
    let n = 0;
    while (n < this.queue.length && this.queue[n]!.timestamp <= now) n += 1;
    return this.queue.splice(0, n);
  }
}
