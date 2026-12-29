import type { WatchEvent } from '@streampulse/shared';
import pg from 'pg';
import { log } from '../util/logger.js';
import { supabaseStore } from './supabase.js';

/** Where playback events are kept. */
export interface EventStore {
  readonly kind: 'postgres' | 'supabase' | 'memory';
  /** Saves a batch. Saving the same event twice has no effect. Throws if nothing was saved. */
  save(events: WatchEvent[]): Promise<void>;
  /** Events for one video, oldest first. */
  load(movieId: string, sinceMs: number, limit?: number): Promise<WatchEvent[]>;
  close(): Promise<void>;
}

export const SCHEMA = `
create table if not exists playback_events (
  event_id      text primary key,
  session_id    text not null,
  user_id       text not null,
  movie_id      text not null,
  event         text not null,
  origin        text not null check (origin in ('live', 'simulation')),
  ts            timestamptz not null,
  played_from   double precision,
  played_to     double precision,
  details       jsonb not null default '{}'
);
create index if not exists playback_events_movie on playback_events (movie_id, ts);
`;

/** The one method used, so tests can run against an embedded PostgreSQL. */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

interface Row {
  event_id: string;
  session_id: string;
  user_id: string;
  movie_id: string;
  event: WatchEvent['event'];
  origin: 'live' | 'simulation';
  ts: Date | string;
  played_from: number | null;
  played_to: number | null;
  details: Partial<WatchEvent>;
}

export class PostgresStore implements EventStore {
  readonly kind = 'postgres' as const;

  constructor(
    private db: Queryable,
    private end: () => Promise<void> = async () => {},
  ) {}

  static async connect(url: string): Promise<PostgresStore> {
    const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 5_000 });
    pool.on('error', (err) => log.warn('[postgres] idle connection failed', { err: String(err) }));
    const store = new PostgresStore(pool, () => pool.end());
    await store.migrate();
    return store;
  }

  async migrate(): Promise<void> {
    for (const statement of SCHEMA.split(';')) {
      if (statement.trim()) await this.db.query(statement);
    }
  }

  async save(events: WatchEvent[]): Promise<void> {
    if (events.length === 0) return;
    const rows = events.map((e) => ({
      event_id: e.eventId,
      session_id: e.sessionId ?? e.userId,
      user_id: e.userId,
      movie_id: e.movieId,
      event: e.event,
      origin: e.origin ?? 'live',
      ts: new Date(e.timestamp).toISOString(),
      played_from: e.played?.[0] ?? null,
      played_to: e.played?.[1] ?? null,
      details: {
        watchSeconds: e.watchSeconds,
        position: e.position,
        from: e.from,
        duration: e.duration,
        startupMs: e.startupMs,
        bufferMs: e.bufferMs,
      },
    }));
    await this.db.query(
      `insert into playback_events
       select event_id, session_id, user_id, movie_id, event, origin, ts, played_from, played_to,
              details
       from jsonb_to_recordset($1::jsonb) as r(
         event_id text, session_id text, user_id text, movie_id text, event text, origin text,
         ts timestamptz, played_from double precision, played_to double precision, details jsonb)
       on conflict (event_id) do nothing`,
      [JSON.stringify(rows)],
    );
  }

  async load(movieId: string, sinceMs: number, limit = 200_000): Promise<WatchEvent[]> {
    const { rows } = await this.db.query(
      `select * from (
         select * from playback_events where movie_id = $1 and ts >= $2 order by ts desc limit $3
       ) recent order by ts`,
      [movieId, new Date(sinceMs).toISOString(), limit],
    );
    return (rows as Row[]).map((r) => ({
      ...r.details,
      eventId: r.event_id,
      sessionId: r.session_id,
      userId: r.user_id,
      movieId: r.movie_id,
      event: r.event,
      origin: r.origin,
      timestamp: new Date(r.ts).getTime(),
      watchSeconds: r.details.watchSeconds ?? 0,
      ...(r.played_from !== null && r.played_to !== null
        ? { played: [r.played_from, r.played_to] as [number, number] }
        : {}),
    }));
  }

  close(): Promise<void> {
    return this.end();
  }
}

/** Keeps the latest events in memory. History is lost on restart, and /health says so. */
export class MemoryStore implements EventStore {
  readonly kind = 'memory' as const;
  private events = new Map<string, WatchEvent>();

  constructor(private limit = 50_000) {}

  async save(events: WatchEvent[]): Promise<void> {
    for (const e of events) if (e.eventId) this.events.set(e.eventId, e);
    for (const id of this.events.keys()) {
      if (this.events.size <= this.limit) break;
      this.events.delete(id);
    }
  }

  async load(movieId: string, sinceMs: number): Promise<WatchEvent[]> {
    return [...this.events.values()]
      .filter((e) => e.movieId === movieId && e.timestamp >= sinceMs)
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  async close(): Promise<void> {}
}

export async function openStore(env: NodeJS.ProcessEnv): Promise<EventStore> {
  if (env.DATABASE_URL?.trim()) return PostgresStore.connect(env.DATABASE_URL.trim());
  return supabaseStore(env) ?? new MemoryStore();
}
