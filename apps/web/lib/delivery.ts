import type { WatchEvent } from '@streampulse/shared';

const MAX_WAITING = 500;
const BATCH = 50;

export interface DeliveryState {
  waiting: number;
  sent: number;
  /** True after a failed attempt, until one succeeds. */
  failing: boolean;
}

/**
 * Sends events in batches and keeps them until the server has them. Waits longer after each
 * failure. Every event has an id, so sending one twice is harmless.
 */
export class EventDelivery {
  private queue: WatchEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private sending = false;
  sent = 0;

  constructor(
    private url: string,
    private onChange: (s: DeliveryState) => void = () => {},
    private post: typeof fetch = (...a) => fetch(...a),
  ) {}

  add(e: WatchEvent): void {
    this.queue.push(e);
    if (this.queue.length > MAX_WAITING) this.queue.splice(0, this.queue.length - MAX_WAITING);
    this.changed();
    if (this.failures === 0) this.schedule(300);
  }

  private schedule(ms: number): void {
    if (this.timer || !this.url) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  async flush(): Promise<void> {
    if (this.sending || this.queue.length === 0 || !this.url) return;
    this.sending = true;
    const batch = this.queue.slice(0, BATCH);
    try {
      const res = await this.post(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(8_000),
      });
      // 4xx other than 429 means these events will never be accepted. Do not retry them for ever.
      if (!res.ok && (res.status >= 500 || res.status === 429)) throw new Error(`${res.status}`);
      this.queue = this.queue.filter((e) => !batch.includes(e));
      if (res.ok) this.sent += batch.length;
      this.failures = 0;
      if (this.queue.length > 0) this.schedule(0);
    } catch {
      this.failures += 1;
      const wait = Math.min(30_000, 1_000 * 2 ** (this.failures - 1));
      this.schedule(wait * (0.5 + Math.random() / 2));
    } finally {
      this.sending = false;
      this.changed();
    }
  }

  /** For when the page closes: hands what is left to the browser to send. */
  last(): void {
    if (!this.url || this.queue.length === 0 || typeof navigator === 'undefined') return;
    const body = new Blob([JSON.stringify(this.queue.slice(-BATCH))], { type: 'application/json' });
    if (navigator.sendBeacon(this.url, body)) this.queue = [];
  }

  private changed(): void {
    this.onChange({ waiting: this.queue.length, sent: this.sent, failing: this.failures > 0 });
  }
}
