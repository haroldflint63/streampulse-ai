import type { WatchEvent } from '@streampulse/shared';
import { createClient } from '@supabase/supabase-js';
import type { EventStore } from './store.js';

/**
 * Keeps events in Supabase through its REST API, for projects that have a service key but no
 * direct database connection. Run the SCHEMA from store.ts once in the Supabase SQL editor.
 */
export function supabaseStore(env: NodeJS.ProcessEnv): EventStore | null {
  const url = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  const db = createClient(url, key, { auth: { persistSession: false } });
  return {
    kind: 'supabase',
    async save(events) {
      const { error } = await db.from('playback_events').upsert(
        events.map((e) => ({
          event_id: e.eventId,
          session_id: e.sessionId ?? e.userId,
          user_id: e.userId,
          movie_id: e.movieId,
          event: e.event,
          origin: e.origin ?? 'live',
          ts: new Date(e.timestamp).toISOString(),
          played_from: e.played?.[0] ?? null,
          played_to: e.played?.[1] ?? null,
          details: e,
        })),
        { onConflict: 'event_id', ignoreDuplicates: true },
      );
      if (error) throw new Error(`supabase: ${error.message}`);
    },
    async load(movieId, sinceMs, limit = 1_000) {
      const { data, error } = await db
        .from('playback_events')
        .select('details')
        .eq('movie_id', movieId)
        .gte('ts', new Date(sinceMs).toISOString())
        .order('ts', { ascending: false })
        .limit(limit);
      if (error) throw new Error(`supabase: ${error.message}`);
      return (data as Array<{ details: WatchEvent }>).map((r) => r.details).reverse();
    },
    async close() {},
  };
}
