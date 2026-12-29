import type { WatchEvent, WatchEventKind } from '@streampulse/shared';

const HEARTBEAT_MS = 5_000;
/** Longest stretch the server accepts in one event, less a margin. */
const MAX_SPAN_S = 50;

type Video = Pick<
  HTMLVideoElement,
  'currentTime' | 'duration' | 'paused' | 'seeking' | 'addEventListener' | 'removeEventListener'
>;

/**
 * Watches one <video> and reports what really played.
 *
 * It follows the playhead and closes a stretch whenever playback jumps, stops or stalls, so
 * skipping to the end is never counted as watching. Ids are random and last for one viewing.
 */
export class PlaybackTracker {
  readonly sessionId = crypto.randomUUID();
  private from: number | null = null;
  private last = 0;
  private furthest = 0;
  private watched = 0;
  private count = 0;
  private begun = false;
  private ended = false;
  private stalledAt: number | null = null;
  private asked: number;
  private timer: ReturnType<typeof setInterval>;
  private stopListening: Array<() => void> = [];

  constructor(
    private video: Video,
    private movieId: string,
    private userId: string,
    private emit: (e: WatchEvent) => void,
    private clock: () => number = Date.now,
  ) {
    this.asked = clock();
    const on = (name: string, fn: () => void) => {
      video.addEventListener(name, fn);
      this.stopListening.push(() => video.removeEventListener(name, fn));
    };
    on('play', () => {
      if (!this.begun) this.asked = this.clock();
    });
    on('playing', () => this.playing());
    on('timeupdate', () => this.advance());
    on('waiting', () => {
      if (!this.begun || this.video.seeking) return;
      this.advance();
      this.stalledAt = this.clock();
    });
    on('seeking', () => this.seek());
    on('pause', () => {
      // Browsers pause just before `ended`. That is not somebody pressing pause.
      if (this.begun && !this.atEnd()) this.send('pause');
    });
    on('ended', () => {
      this.last = Math.max(this.last, this.video.duration || this.last);
      this.send('complete');
      this.from = null;
      this.ended = true;
    });
    this.timer = setInterval(() => {
      if (this.begun && !this.video.paused && !this.ended) this.send('progress');
    }, HEARTBEAT_MS);
  }

  private atEnd(): boolean {
    return this.video.duration > 0 && this.video.currentTime >= this.video.duration - 0.25;
  }

  private playing(): void {
    const now = this.clock();
    if (this.stalledAt !== null) {
      this.send('buffer', { bufferMs: now - this.stalledAt });
      this.stalledAt = null;
      return;
    }
    const first = !this.begun;
    this.begun = true;
    if (this.from === null) this.from = this.last = this.video.currentTime;
    if (first) this.send('play', { startupMs: Math.max(0, now - this.asked) });
    else if (this.ended) this.send('replay', { from: this.furthest });
    else this.send('play');
    this.ended = false;
  }

  /** Moves the end of the open stretch to the playhead, if it got there by playing. */
  private advance(): void {
    if (this.video.seeking || this.from === null) return;
    const t = this.video.currentTime;
    if (t >= this.last) this.last = t;
    if (this.last - this.from >= MAX_SPAN_S) this.send('progress');
  }

  private seek(): void {
    if (!this.begun) return;
    const to = this.video.currentTime;
    const was = this.last;
    if (Math.abs(to - was) < 0.3) return;
    const back = to < was - 1 && to < this.furthest;
    const played = this.close();
    this.from = this.last = to;
    this.report(back ? 'replay' : 'seek', { from: was, ...played });
  }

  /** Ends the open stretch and starts the next one where it stopped. */
  private close(): Partial<WatchEvent> {
    if (this.from === null || this.last <= this.from) return {};
    const played: [number, number] = [this.from, this.last];
    this.watched += played[1] - played[0];
    this.furthest = Math.max(this.furthest, this.last);
    this.from = this.last;
    return { played };
  }

  private send(event: WatchEventKind, extra: Partial<WatchEvent> = {}): void {
    if (event !== 'complete') this.advanceQuietly();
    this.report(event, { ...this.close(), ...extra });
  }

  private advanceQuietly(): void {
    const t = this.video.currentTime;
    if (!this.video.seeking && this.from !== null && t > this.last && t - this.last < 2) {
      this.last = t;
    }
  }

  private report(event: WatchEventKind, extra: Partial<WatchEvent>): void {
    this.emit({
      userId: this.userId,
      sessionId: this.sessionId,
      movieId: this.movieId,
      event,
      timestamp: this.clock(),
      watchSeconds: Math.round(this.watched * 1000) / 1000,
      eventId: `${this.sessionId}-${this.count++}`,
      origin: 'live',
      position: this.last,
      ...(this.video.duration > 0 && Number.isFinite(this.video.duration)
        ? { duration: this.video.duration }
        : {}),
      ...extra,
    });
  }

  /** Call when the page is left. Reports the last stretch. */
  stop(): void {
    clearInterval(this.timer);
    for (const off of this.stopListening) off();
    if (this.begun && !this.ended) this.send('stop');
    this.ended = true;
  }
}
