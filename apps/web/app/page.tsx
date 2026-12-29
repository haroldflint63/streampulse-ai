'use client';
import { CATALOG } from '@streampulse/shared';
import { ArrowRight, Play } from 'lucide-react';
import Link from 'next/link';
import { MovieGrid } from '../components/MovieRow';
import { ModeNote } from '../components/shell/ModeBadge';
import { buttonClass, minutes, Skeleton, Stat } from '../components/ui';
import { useLive } from '../lib/live';

const STEPS = [
  {
    href: '/intelligence',
    title: 'Find the moment',
    text: 'See which seconds people replay and where they leave.',
  },
  {
    href: '/highlights',
    title: 'Cut it out',
    text: 'Turn that moment into clips for wide, tall and square screens.',
  },
  {
    href: '/quality-control',
    title: 'Check the result',
    text: 'Catch frozen pictures, silence, clipping and more, to the frame.',
  },
  {
    href: '/render-farm',
    title: 'Render it',
    text: 'Watch a queue finish the work, even when a worker dies.',
  },
];

export default function Discover() {
  const { metrics } = useLive();
  const film = CATALOG.find((m) => m.id === 'sintel')!;
  return (
    <>
      <section className="relative overflow-hidden border-b border-line">
        <img
          src={film.backdropUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div className="hero-fade absolute inset-0" />
        <div className="hero-fade-side absolute inset-0" />
        <div className="relative mx-auto flex min-h-[480px] max-w-[1280px] flex-col justify-end px-4 pb-10 pt-28 sm:px-6 lg:px-8">
          <h1 className="max-w-2xl text-4xl font-semibold leading-[1.08] tracking-tight sm:text-5xl">
            From the moment people replay to the clip you publish
          </h1>
          <p className="mt-4 max-w-xl text-base leading-relaxed text-ink sm:text-lg">
            StreamPulse counts what viewers really watch, finds the scenes they go back to, then
            cuts, checks and renders them.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/demo" className={buttonClass('main')}>
              <Play size={16} fill="currentColor" aria-hidden="true" /> Run engineering demo
            </Link>
            <Link href={`/watch/${film.id}`} className={buttonClass('plain')}>
              Watch {film.title}, {minutes(film.runtimeMinutes)}
            </Link>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-[1280px] space-y-10 px-4 py-8 sm:px-6 lg:px-8">
        <section aria-label="Right now">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {metrics ? (
              <>
                <Stat label="Watching now" value={metrics.activeUsers.toLocaleString()} />
                <Stat
                  label="Watched so far"
                  value={`${(metrics.totalWatchSeconds / 3600).toFixed(1)} h`}
                />
                <Stat label="Events per second" value={metrics.eventsPerSecond.toFixed(1)} />
                <Stat
                  label="Time to first frame"
                  value={
                    metrics.startupMs?.samples
                      ? `${Math.round(metrics.startupMs.p50)} ms`
                      : 'No data'
                  }
                  note={
                    metrics.startupMs?.samples
                      ? `95% under ${Math.round(metrics.startupMs.p95)} ms`
                      : undefined
                  }
                />
              </>
            ) : (
              ['a', 'b', 'c', 'd'].map((k) => <Skeleton key={k} />)
            )}
          </div>
          <ModeNote className="mt-3" />
        </section>

        <section>
          <h2 className="mb-4 text-lg font-semibold">What it does</h2>
          <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((s) => (
              <li key={s.href}>
                <Link
                  href={s.href}
                  className="group flex h-full flex-col rounded-xl border border-line bg-panel p-4 transition hover:border-ink3"
                >
                  <span className="flex items-center justify-between font-semibold">
                    {s.title}
                    <ArrowRight
                      size={16}
                      aria-hidden="true"
                      className="text-ink3 transition group-hover:translate-x-0.5 group-hover:text-ink"
                    />
                  </span>
                  <span className="mt-1.5 text-sm leading-relaxed text-ink2">{s.text}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>

        <section id="catalog">
          <h2 className="mb-4 text-lg font-semibold">Films</h2>
          <MovieGrid movies={CATALOG} topMovies={metrics?.topMovies} />
        </section>
      </div>
    </>
  );
}
