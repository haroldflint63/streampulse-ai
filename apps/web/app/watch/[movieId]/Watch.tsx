'use client';
import { VideoStats } from '@streampulse/analytics';
import { CATALOG, type Movie } from '@streampulse/shared';
import { Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MovieGrid } from '../../../components/MovieRow';
import { Button, clock, Failed, minutes, Panel } from '../../../components/ui';
import { useLive } from '../../../lib/live';
import { PlaybackTracker } from '../../../lib/playback';
import { viewerId } from '../../../lib/viewing';

export function Watch({ film }: { film: Movie }) {
  const { metrics, record, server } = useLive();
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [muted, setMuted] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [mine, setMine] = useState<{ watched: number; replays: number; plays: number[] } | null>(
    null,
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: a second attempt is a new viewing
  useEffect(() => {
    if (!video.current) return;
    const stats = new VideoStats(film.id);
    const tracker = new PlaybackTracker(video.current, film.id, viewerId(), (e) => {
      record(e);
      stats.apply(e);
      const a = stats.analytics();
      const s = [...stats.sessions.values()][0];
      setMine({ watched: a.watchSeconds, replays: s?.replays ?? 0, plays: a.plays });
    });
    const leave = () => tracker.stop();
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      tracker.stop();
    };
  }, [film.id, record, attempt]);

  const bins = 80;
  const parts = mine?.plays.length
    ? Array.from({ length: bins }, (_, i) => {
        const a = Math.floor((i / bins) * mine.plays.length);
        const b = Math.max(a + 1, Math.floor(((i + 1) / bins) * mine.plays.length));
        return Math.max(...mine.plays.slice(a, b));
      })
    : null;

  return (
    <>
      <div className="bg-black">
        <div className="relative mx-auto aspect-video max-h-[76vh] w-full">
          {failed ? (
            <div className="flex h-full items-center justify-center p-6">
              <Failed
                retry={() => {
                  setFailed(false);
                  setAttempt((n) => n + 1);
                }}
              >
                This film could not be loaded from its host. Another one may work.
              </Failed>
            </div>
          ) : (
            <video
              key={attempt}
              ref={video}
              src={film.streamUrl}
              poster={film.backdropUrl}
              controls
              playsInline
              autoPlay
              muted
              className="h-full w-full"
              onVolumeChange={(e) =>
                setMuted(e.currentTarget.muted || e.currentTarget.volume === 0)
              }
              onError={() => setFailed(true)}
            />
          )}
          {muted && !failed && (
            <Button
              className="absolute right-4 top-4"
              onClick={() => {
                if (!video.current) return;
                video.current.muted = false;
                video.current.volume = 1;
                void video.current.play().catch(() => {});
              }}
            >
              <Volume2 size={16} aria-hidden="true" /> Turn on sound
            </Button>
          )}
        </div>
      </div>
      <div className="mx-auto max-w-[1280px] space-y-10 px-4 py-8 sm:px-6 lg:px-8">
        <div className="grid gap-8 lg:grid-cols-[3fr_2fr]">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">{film.title}</h1>
            <p className="mt-2 text-sm text-ink2">
              {film.year} · {minutes(film.runtimeMinutes)} · {film.tags.join(', ')}
              {(metrics?.topMovies.find((t) => t.movieId === film.id)?.activeViewers ?? 0) > 0 &&
                metrics?.mode === 'LIVE' &&
                ` · ${metrics.topMovies.find((t) => t.movieId === film.id)?.activeViewers} watching`}
            </p>
            <p className="mt-4 max-w-2xl leading-relaxed">{film.description}</p>
            {film.credit && (
              <p className="mt-4 text-[13px] text-ink2">{film.credit.replace('(c)', '©')}</p>
            )}
          </div>
          <Panel
            title="What was counted"
            note={
              server.configured ? 'Sent to the server with a random id' : 'Kept in this browser'
            }
          >
            {mine && parts ? (
              <>
                <p className="text-sm">
                  You watched <strong className="tabular-nums">{clock(mine.watched)}</strong>
                  {mine.replays > 0 &&
                    `, and went back ${mine.replays} ${mine.replays === 1 ? 'time' : 'times'}`}
                  .
                </p>
                <div
                  className="mt-3 flex h-6 gap-px"
                  role="img"
                  aria-label="The parts of the film you watched"
                >
                  {parts.map((n, i) => (
                    <span
                      // biome-ignore lint/suspicious/noArrayIndexKey: the place is the identity
                      key={i}
                      className="flex-1 rounded-[1px]"
                      style={{
                        background: n === 0 ? '#1b1e27' : '#8b7cff',
                        opacity: n === 0 ? 1 : Math.min(1, 0.45 + n * 0.25),
                      }}
                    />
                  ))}
                </div>
                <p className="mt-2 text-[13px] text-ink2">
                  Filled parts have played. Brighter parts played more than once.
                </p>
              </>
            ) : (
              <p className="text-sm text-ink2">Starts when the film does.</p>
            )}
          </Panel>
        </div>
        <section>
          <h2 className="mb-4 text-lg font-semibold">More films</h2>
          <MovieGrid
            movies={CATALOG.filter((m) => m.id !== film.id)}
            topMovies={metrics?.topMovies}
          />
        </section>
      </div>
    </>
  );
}
