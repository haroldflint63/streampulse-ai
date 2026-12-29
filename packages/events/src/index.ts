/**
 * EventBus: Redis Streams, or an in-memory stand-in with the same behaviour for one process.
 *
 * Two kinds of reader, because they need opposite things:
 *  - `consume` shares the work. Each event goes to one worker in the group and is redelivered until
 *    a worker confirms it. This is how events reach the database.
 *  - `tail` copies everything. Every API instance sees every event, so each can compute the same
 *    live totals and a viewer may connect to any of them.
 */
import type { WatchEvent } from '@streampulse/shared';
import { Redis } from 'ioredis';

export type BatchHandler = (events: WatchEvent[]) => Promise<void>;
export type EventHandler = (event: WatchEvent) => void;

export interface BusStats {
  kind: 'redis' | 'memory';
  /** Events handed out but not yet confirmed. */
  pending: number;
  /** Events taken over from a worker that stopped. */
  recovered: number;
  /** Events given up on after repeated failures. They are kept in a separate stream. */
  dead: number;
}

export interface EventBus {
  readonly kind: 'redis' | 'memory';
  publish(events: WatchEvent[]): Promise<void>;
  consume(consumerId: string, handler: BatchHandler): void;
  /** Calls the handler with recent events first, then with each new one. */
  tail(handler: EventHandler, sinceMs?: number): Promise<void>;
  stats(): Promise<BusStats>;
  close(): Promise<void>;
}

export class MemoryBus implements EventBus {
  readonly kind = 'memory' as const;
  private consumers: BatchHandler[] = [];
  private tails: EventHandler[] = [];

  async publish(events: WatchEvent[]): Promise<void> {
    for (const e of events) for (const h of this.tails) h(e);
    for (const h of this.consumers) await h(events);
  }

  consume(_consumerId: string, handler: BatchHandler): void {
    this.consumers.push(handler);
  }

  async tail(handler: EventHandler): Promise<void> {
    this.tails.push(handler);
  }

  async stats(): Promise<BusStats> {
    return { kind: this.kind, pending: 0, recovered: 0, dead: 0 };
  }

  async close(): Promise<void> {
    this.consumers = [];
    this.tails = [];
  }
}

export interface RedisBusOptions {
  /** Prefix for the Redis keys. Tests use it to stay apart. */
  prefix?: string;
  /** After this long without confirmation, another worker takes the event over. */
  claimAfterMs?: number;
  maxDeliveries?: number;
  maxLength?: number;
  onError?: (where: string, err: unknown) => void;
}

type Entry = [id: string, fields: string[] | null];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RedisBus implements EventBus {
  readonly kind = 'redis' as const;
  private readonly main: Redis;
  private readonly readers: Redis[] = [];
  private readonly stream: string;
  private readonly deadStream: string;
  private readonly group = 'store';
  private readonly o: Required<Omit<RedisBusOptions, 'prefix'>>;
  private closed = false;
  private recovered = 0;

  constructor(
    private readonly url: string,
    options: RedisBusOptions = {},
  ) {
    const prefix = options.prefix ?? 'streampulse';
    this.stream = `${prefix}:events`;
    this.deadStream = `${prefix}:events:dead`;
    this.o = {
      claimAfterMs: options.claimAfterMs ?? 30_000,
      maxDeliveries: options.maxDeliveries ?? 5,
      maxLength: options.maxLength ?? 200_000,
      onError: options.onError ?? ((where, err) => console.error(`[redis-bus] ${where}`, err)),
    };
    this.main = this.connect(2);
  }

  private connect(maxRetriesPerRequest: number | null): Redis {
    const r = new Redis(this.url, {
      maxRetriesPerRequest,
      retryStrategy: (n) => Math.min(5_000, 100 * 2 ** Math.min(n, 6)) * (0.5 + Math.random() / 2),
    });
    r.on('error', (err) => this.o.onError('connection', err));
    return r;
  }

  async publish(events: WatchEvent[]): Promise<void> {
    if (events.length === 0) return;
    const p = this.main.pipeline();
    for (const e of events) {
      p.xadd(this.stream, 'MAXLEN', '~', this.o.maxLength, '*', 'data', JSON.stringify(e));
    }
    const results = await p.exec();
    const failed = results?.find(([err]) => err);
    if (failed) throw failed[0];
  }

  consume(consumerId: string, handler: BatchHandler): void {
    const conn = this.connect(null);
    this.readers.push(conn);
    void this.consumeLoop(conn, consumerId, handler);
  }

  private async consumeLoop(conn: Redis, me: string, handler: BatchHandler): Promise<void> {
    let ready = false;
    let nextClaim = 0;
    while (!this.closed) {
      try {
        if (!ready) {
          // From 0, so events published before the first worker started are not skipped.
          await conn.xgroup('CREATE', this.stream, this.group, '0', 'MKSTREAM').catch((e) => {
            if (!String(e).includes('BUSYGROUP')) throw e;
          });
          ready = true;
        }
        if (Date.now() >= nextClaim) {
          nextClaim = Date.now() + this.o.claimAfterMs / 3;
          await this.recover(conn, me, handler);
        }
        const res = (await conn.xreadgroup(
          'GROUP',
          this.group,
          me,
          'COUNT',
          500,
          'BLOCK',
          Math.round(Math.min(2_000, this.o.claimAfterMs / 3)),
          'STREAMS',
          this.stream,
          '>',
        )) as Array<[string, Entry[]]> | null;
        for (const [, entries] of res ?? []) await this.handle(conn, entries, handler);
      } catch (err) {
        if (this.closed) return;
        if (String(err).includes('NOGROUP')) ready = false; // Redis was emptied
        this.o.onError('consume', err);
        await sleep(500);
      }
    }
  }

  /** Confirms a batch only after the handler succeeds. Otherwise it stays pending. */
  private async handle(conn: Redis, entries: Entry[], handler: BatchHandler): Promise<void> {
    if (entries.length === 0) return;
    await handler(decode(entries).map(([, e]) => e));
    await conn.xack(this.stream, this.group, ...entries.map(([id]) => id));
  }

  /** Takes over events that a stopped worker was given and never confirmed. */
  private async recover(conn: Redis, me: string, handler: BatchHandler): Promise<void> {
    const stuck = (await conn.xpending(
      this.stream,
      this.group,
      'IDLE',
      this.o.claimAfterMs,
      '-',
      '+',
      500,
    )) as Array<[id: string, consumer: string, idle: number, deliveries: number]>;
    if (stuck.length === 0) return;
    const worn = new Set(stuck.filter((s) => s[3] >= this.o.maxDeliveries).map((s) => s[0]));
    const claimed = (await conn.xclaim(
      this.stream,
      this.group,
      me,
      this.o.claimAfterMs,
      ...stuck.map((s) => s[0]),
    )) as Entry[];
    const dead = claimed.filter(([id]) => worn.has(id));
    if (dead.length > 0) {
      const p = conn.multi();
      for (const [id, fields] of dead) {
        p.xadd(this.deadStream, 'MAXLEN', '~', 10_000, '*', 'id', id, ...(fields ?? []));
        p.xack(this.stream, this.group, id);
      }
      await p.exec();
    }
    // One at a time: a single bad event must not keep its whole batch from being stored.
    for (const entry of claimed.filter(([id, fields]) => fields && !worn.has(id))) {
      try {
        await this.handle(conn, [entry], handler);
        this.recovered += 1;
      } catch (err) {
        this.o.onError('retry', err);
      }
    }
  }

  async tail(handler: EventHandler, sinceMs = 0): Promise<void> {
    const conn = this.connect(null);
    this.readers.push(conn);
    let last = `${Math.max(0, Date.now() - sinceMs)}-0`;
    const deliver = (entries: Entry[]) => {
      for (const [, e] of decode(entries)) handler(e);
      last = entries.at(-1)?.[0] ?? last;
    };
    for (;;) {
      const batch = (await conn.xrange(this.stream, `(${last}`, '+', 'COUNT', 5_000)) as Entry[];
      deliver(batch);
      if (batch.length < 5_000) break;
    }
    void (async () => {
      while (!this.closed) {
        try {
          const res = (await conn.xread(
            'COUNT',
            1_000,
            'BLOCK',
            2_000,
            'STREAMS',
            this.stream,
            last,
          )) as Array<[string, Entry[]]> | null;
          for (const [, entries] of res ?? []) deliver(entries);
        } catch (err) {
          if (this.closed) return;
          this.o.onError('tail', err);
          await sleep(500);
        }
      }
    })();
  }

  async stats(): Promise<BusStats> {
    const [pending, dead] = await Promise.all([
      this.main.xpending(this.stream, this.group).catch(() => [0]),
      this.main.xlen(this.deadStream),
    ]);
    return {
      kind: this.kind,
      pending: Number((pending as unknown[])[0] ?? 0),
      recovered: this.recovered,
      dead,
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const r of this.readers) r.disconnect();
    await this.main.quit().catch(() => this.main.disconnect());
  }
}

function decode(entries: Entry[]): Array<[string, WatchEvent]> {
  const out: Array<[string, WatchEvent]> = [];
  for (const [id, fields] of entries) {
    const i = fields?.indexOf('data') ?? -1;
    if (!fields || i < 0) continue;
    try {
      out.push([id, JSON.parse(fields[i + 1] ?? '') as WatchEvent]);
    } catch {
      // Not written by this program. Nothing can be done with it, and it must not block the rest.
    }
  }
  return out;
}

export function createEventBus(redisUrl?: string | null, options?: RedisBusOptions): EventBus {
  return redisUrl?.trim() ? new RedisBus(redisUrl.trim(), options) : new MemoryBus();
}
