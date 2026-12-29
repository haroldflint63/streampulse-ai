'use client';
import type { Movie, TopMovie } from '@streampulse/shared';
import { Eye } from 'lucide-react';
import Link from 'next/link';
import { minutes } from './ui';

export function MovieGrid({ movies, topMovies }: { movies: Movie[]; topMovies?: TopMovie[] }) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {movies.map((m) => {
        const viewers = topMovies?.find((t) => t.movieId === m.id)?.activeViewers ?? 0;
        return (
          <li key={m.id}>
            <Link
              href={`/watch/${m.id}`}
              className="group block overflow-hidden rounded-xl border border-line bg-panel transition hover:border-ink3"
            >
              <div className="relative aspect-video overflow-hidden bg-panel2">
                <img
                  src={m.backdropUrl ?? m.posterUrl}
                  alt=""
                  loading="lazy"
                  className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]"
                />
                {viewers > 0 && (
                  <span className="absolute right-2 top-2 inline-flex items-center gap-1.5 rounded-md bg-black/80 px-2 py-1 text-xs font-semibold tabular-nums">
                    <Eye size={13} aria-hidden="true" /> {viewers}
                    <span className="sr-only">viewers</span>
                  </span>
                )}
              </div>
              <div className="p-4">
                <h3 className="font-semibold">{m.title}</h3>
                <p className="mt-0.5 text-[13px] text-ink2">
                  {m.year} · {minutes(m.runtimeMinutes)} · {m.tags[0]}
                </p>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
