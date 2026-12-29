import type { VideoReport } from '@streampulse/analytics';
import type { Movie } from '@streampulse/shared';

export const API_BASE = (process.env.NEXT_PUBLIC_API_BASE ?? '').trim().replace(/\/$/, '');
export const WS_URL =
  (process.env.NEXT_PUBLIC_WS_URL ?? '').trim() ||
  (API_BASE ? `${API_BASE.replace(/^http/, 'ws')}/ws` : '');

export async function getMovies(): Promise<Movie[]> {
  if (!API_BASE) return [];
  const res = await fetch(`${API_BASE}/movies`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`/movies ${res.status}`);
  const json = (await res.json()) as { movies: Movie[] };
  return json.movies;
}

export async function getMovie(id: string): Promise<Movie | null> {
  if (!API_BASE) return null;
  const res = await fetch(`${API_BASE}/movies/${encodeURIComponent(id)}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const json = (await res.json()) as { movie: Movie };
  return json.movie;
}

export async function getSimilar(id: string): Promise<Movie[]> {
  if (!API_BASE) return [];
  const res = await fetch(`${API_BASE}/movies/${encodeURIComponent(id)}/similar`, {
    cache: 'no-store',
  });
  if (!res.ok) return [];
  const json = (await res.json()) as { similar: Movie[] };
  return json.similar;
}

/** Retention, replays and key moments of one video, from real players. */
export async function getVideoReport(id: string, hours = 24 * 7): Promise<VideoReport | null> {
  if (!API_BASE) return null;
  const url = `${API_BASE}/videos/${encodeURIComponent(id)}/analytics?hours=${hours}`;
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8_000) });
  return res.ok ? ((await res.json()) as VideoReport) : null;
}
