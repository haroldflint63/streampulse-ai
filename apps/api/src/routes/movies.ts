import type { FastifyInstance } from 'fastify';
import { cosine, embedAll } from '../services/cohere.js';
import { fetchMovies } from '../services/tmdb.js';

export function registerMoviesRoute(app: FastifyInstance): void {
  app.get('/movies', async () => {
    const movies = await fetchMovies();
    return { movies };
  });

  app.get<{ Params: { id: string } }>('/movies/:id', async (req, reply) => {
    const movies = await fetchMovies();
    const movie = movies.find((m) => m.id === req.params.id);
    if (!movie) {
      reply.code(404);
      return { error: 'not found' };
    }
    return { movie };
  });

  /**
   * "Because you watched X" — Cohere-powered similarity ranking, with a
   * deterministic pseudo-embedding fallback so this endpoint always returns
   * something useful.
   */
  app.get<{ Params: { id: string } }>('/movies/:id/similar', async (req, reply) => {
    const movies = await fetchMovies();
    const seed = movies.find((m) => m.id === req.params.id);
    if (!seed) {
      reply.code(404);
      return { error: 'not found' };
    }
    const others = movies.filter((m) => m.id !== seed.id);
    const [seedVec, ...vectors] = await embedAll(
      [seed, ...others].map((m) => `${m.title}. ${m.description}. tags: ${m.tags.join(', ')}`),
    );
    const scored = others.map((movie, i) => ({ movie, score: cosine(seedVec!, vectors[i]!) }));
    scored.sort((a, b) => b.score - a.score);
    return { similar: scored.slice(0, 6).map((s) => ({ ...s.movie, _score: s.score })) };
  });
}
