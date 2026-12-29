'use client';
import {
  findSpikes,
  SAMPLE_DURATION,
  SAMPLE_VIDEO,
  sampleEvents,
  sampleReport,
  sceneAt,
  VideoStats,
} from '@streampulse/analytics';
import { ArrowRight, CircleCheck, Download } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { TimeChart } from '../../components/charts/TimeChart';
import { Bar, JobProgress } from '../../components/media/JobProgress';
import { buttonClass, clock, Failed, Stat, Tag } from '../../components/ui';
import { FILM } from '../../lib/demo';
import { follow, type Job, jobFile, submit } from '../../lib/media';
import { SAMPLES, sendUrl } from '../../lib/studio/library';
import { Player } from '../../lib/studio/player';
import { addClip, emptyProject, newClip } from '../../lib/studio/project';
import { toTimecode } from '../../lib/studio/timecode';
import type { Data } from './Demo';

const FPS = { num: 24, den: 1 };
const START = 21.75;

function Clip({
  src,
  from = 0,
  className = '',
}: {
  src: string;
  from?: number;
  className?: string;
}) {
  return (
    <video
      src={src}
      muted
      autoPlay
      loop
      playsInline
      aria-label="Clip without sound"
      className={`bg-black ${className}`}
      onLoadedMetadata={(e) => {
        if (from) e.currentTarget.currentTime = from;
      }}
    />
  );
}

export function Film({ data }: { data: Data; share: number }) {
  const i = data.damaged.info;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Clip src={FILM} from={22} className="aspect-video w-full rounded-xl" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-1">
        <Stat
          label="Length"
          value={`${i.duration.toFixed(1)} s`}
          note={`${i.frames.toLocaleString()} frames`}
        />
        <Stat label="Frame rate" value={`${i.fps_num / i.fps_den} fps`} note="Evenly spaced" />
        <Stat label="Picture" value={`${i.width} × ${i.height}`} note={i.video_codec} />
        <Stat label="Sound" value={i.audio_codec?.toUpperCase()} note="48 kHz" />
      </div>
    </div>
  );
}

/** Counts the invented viewers a few at a time, exactly as they would arrive at the server. */
export function Traffic({ share }: { share: number }) {
  const [state] = useState(() => {
    const events = sampleEvents().sort((a, b) => a.timestamp - b.timestamp);
    return { events, stats: new VideoStats(SAMPLE_VIDEO), done: 0 };
  });
  const want = Math.floor(Math.min(1, share * 1.12) * state.events.length);
  while (state.done < want) state.stats.apply(state.events[state.done++]!);
  const a = state.stats.analytics();
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Viewers" value={a.sessions.toLocaleString()} />
        <Stat label="Events counted" value={state.done.toLocaleString()} />
        <Stat label="Watch time" value={`${(a.watchSeconds / 3600).toFixed(1)} h`} />
      </div>
      <div className="rounded-xl border border-line bg-panel p-5">
        <TimeChart
          title="Plays of each second"
          series={[
            { label: 'All plays', values: a.plays.length ? a.plays : [0], color: '#8b7cff' },
            { label: 'Repeat plays', values: a.replays.length ? a.replays : [0], color: '#d98a1f' },
          ]}
          max={700}
          height={260}
        />
      </div>
    </div>
  );
}

export function Find({ data, share }: { data: Data; share: number }) {
  const [report] = useState(sampleReport);
  const spike = findSpikes(report)[0]!;
  const seen = Math.min(SAMPLE_DURATION, (share / 0.55) * SAMPLE_DURATION);
  const found = seen > spike.end;
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-line bg-panel p-5">
        <TimeChart
          title="Plays of each second"
          series={[{ label: 'All plays', values: report.plays, color: '#8b7cff' }]}
          bands={
            found ? [{ start: spike.start, end: spike.end, color: '#4aa8ff', label: 'Spike' }] : []
          }
          cuts={data.analysis.shots.map((s) => s.start)}
          at={share < 0.55 ? seen : undefined}
          height={260}
        />
      </div>
      <div
        className={`grid gap-3 transition-opacity duration-500 sm:grid-cols-3 ${found ? '' : 'opacity-0'}`}
      >
        <Stat label="Where" value={`${clock(spike.start)}–${clock(spike.end)}`} />
        <Stat label="Against the seconds around it" value={`${spike.size.toFixed(1)}×`} />
        <Stat
          label="Against normal variation"
          value={`${spike.strength.toFixed(1)}×`}
          note="It must be above 4 to count"
        />
      </div>
    </div>
  );
}

export function Scene({ data }: { data: Data }) {
  const spike = sampleReport().spikes[0]!;
  const { shots } = data.analysis;
  const scene = shots[sceneAt(shots, spike.peak + 0.5)!.index]!;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <ol className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {shots.map((s) => {
          const here = s.index === scene.index;
          return (
            <li
              key={s.index}
              className={`overflow-hidden rounded-lg border transition ${here ? 'border-accent ring-2 ring-accent' : 'border-line opacity-45'}`}
            >
              <img
                src={`/demo/shot-${s.index}.jpg`}
                alt=""
                className="aspect-video w-full object-cover"
              />
              <div className="flex justify-between gap-1 px-2 py-1 text-xs">
                <span className={here ? 'font-semibold' : 'text-ink2'}>Scene {s.index + 1}</span>
                <span className="font-mono text-ink2">{clock(s.start)}</span>
              </div>
            </li>
          );
        })}
      </ol>
      <div>
        <img
          src={`/demo/shot-${scene.index}.jpg`}
          alt={`Scene ${scene.index + 1}`}
          className="w-full rounded-xl"
        />
        <p className="mt-3 text-[15px] leading-relaxed">
          Second {spike.peak} was played most. It is in scene {scene.index + 1}, frames{' '}
          {scene.start_frame.toLocaleString()} to {(scene.end_frame - 1).toLocaleString()}.
        </p>
      </div>
    </div>
  );
}

export function StudioStep() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const [error, setError] = useState('');
  const [card, setCard] = useState('');
  useEffect(() => {
    let player: Player;
    try {
      player = new Player(canvas.current!, getComputedStyle(document.body).fontFamily);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The picture cannot be drawn here.');
      return;
    }
    let p = emptyProject({ fps: FPS, width: 854, height: 480 });
    p = addClip(
      p,
      'v1',
      newClip({
        asset: 'sample',
        start: 0,
        length: 198,
        source_in: Math.round(START * 24),
        volume: 0,
        effects: {
          temperature: 0.35,
          contrast: 1.12,
          saturation: 1.12,
          vignette: 0.25,
          bloom: 0.4,
        },
      }),
    );
    p = addClip(
      p,
      'v2',
      newClip({
        kind: 'text',
        start: 12,
        length: 60,
        text: {
          style: 'lower_third',
          text: 'Sintel',
          sub: 'The most replayed moment',
          color: '#ffffff',
          accent: '#8b7cff',
          size: 1,
          y: null,
          animate: 'slide',
        },
      }),
    );
    player.quality = 1;
    player.setMedia(SAMPLES);
    player.onFrame = (f) => {
      // The end sweeps from the original to the finished look.
      player.wipe = f > 90 ? Math.max(0, 1 - (f - 90) / 70) : null;
      if (time.current)
        time.current.textContent = `${toTimecode(f + Math.round(START * 24), FPS)}  frame ${f + Math.round(START * 24)}`;
    };
    player.setProject(p);
    player.loop = { start: 0, end: 198 };
    setCard(player.gl.renderer);
    void player.play();
    return () => player.close();
  }, []);
  if (error) return <Failed>{error}</Failed>;
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-black">
      <canvas
        ref={canvas}
        role="img"
        aria-label="The scene with a title and color effects"
        className="mx-auto block max-h-[60vh] w-full object-contain"
      />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-panel px-4 py-2.5 text-[13px] text-ink2">
        <span ref={time} className="whitespace-pre font-mono tabular-nums text-ink" />
        <span className="truncate">{card}</span>
      </div>
    </div>
  );
}

export function Issue({ data, share }: { data: Data; share: number }) {
  const { faults } = data.summary;
  const { duration } = data.damaged.info;
  const issues = data.damaged.issues;
  const scan = Math.min(1, share / 0.7) * duration;
  const video = useRef<HTMLVideoElement>(null);
  const shown = faults.filter((f) => f.end <= scan).length;
  const now = faults[Math.max(0, shown - 1)]!;
  useEffect(() => {
    if (video.current) video.current.currentTime = (now.start + now.end) / 2;
  }, [now]);
  const share100 = (t: number) => `${(t / duration) * 100}%`;
  return (
    <div className="space-y-5">
      <div className="relative">
        <img
          src="/demo/strip.jpg"
          alt=""
          className="h-16 w-full rounded-lg object-fill opacity-60"
        />
        {faults.map((f, i) => (
          <span
            key={f.check}
            aria-hidden="true"
            className={`absolute inset-y-0 border-x-2 border-bad bg-bad/35 transition-opacity duration-300 ${i < shown ? '' : 'opacity-0'}`}
            style={{ left: share100(f.start), width: share100(f.end - f.start) }}
          />
        ))}
        {scan < duration && (
          <span
            aria-hidden="true"
            className="absolute -inset-y-1 w-0.5 bg-ink"
            style={{ left: share100(scan) }}
          />
        )}
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <video
          ref={video}
          src="/demo/damaged.mp4"
          muted
          playsInline
          preload="auto"
          aria-label="The frame with the fault"
          className="aspect-video w-full rounded-xl border border-line bg-black"
        />
        <ul className="space-y-2">
          {faults.map((f, i) => {
            const hit = issues.find(
              (x) =>
                x.check === f.check &&
                x.start !== null &&
                x.end !== null &&
                x.start < f.end &&
                x.end > f.start,
            );
            return (
              <li
                key={f.check}
                className={`rounded-lg border border-line bg-panel px-4 py-3 transition-opacity duration-300 ${i < shown ? '' : 'opacity-25'}`}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className="font-semibold">{f.label}</span>
                  {i < shown && (hit ? <Tag tone="good">Found</Tag> : <Tag tone="bad">Missed</Tag>)}
                </div>
                <p className="mt-0.5 font-mono text-[13px] text-ink2">
                  {i < shown && hit ? `${hit.timecode}, frame ${hit.frame}` : 'Checking'}
                </p>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

export function Fix({ data, share }: { data: Data; share: number }) {
  const black = data.summary.faults.find((f) => f.check === 'black')!;
  const at = (black.start + black.end) / 2;
  const { scores } = data.summary;
  const done = Math.min(1, Math.max(0, (share - 0.15) / 0.55));
  const eased = 1 - (1 - done) ** 3;
  const seek = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    e.currentTarget.currentTime = at;
  };
  const common = {
    muted: true,
    playsInline: true,
    preload: 'auto',
    'aria-label': 'One frame, before and after the repair',
    onLoadedMetadata: seek,
  } as const;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="relative overflow-hidden rounded-xl border border-line">
        <video src="/demo/repaired.mp4" {...common} className="aspect-video w-full bg-black" />
        <video
          src="/demo/damaged.mp4"
          {...common}
          className="absolute inset-0 aspect-video w-full bg-black"
          style={{ clipPath: `inset(0 0 0 ${eased * 100}%)` }}
        />
        {done < 1 && (
          <div
            aria-hidden="true"
            className="absolute inset-y-0 w-0.5 bg-ink"
            style={{ left: `${eased * 100}%` }}
          />
        )}
        <span
          className="absolute bottom-3 left-3 rounded bg-black/70 px-2 py-1 text-xs font-semibold"
          style={{ opacity: eased > 0.2 ? 1 : 0 }}
        >
          Repaired
        </span>
        <span
          className="absolute bottom-3 right-3 rounded bg-black/70 px-2 py-1 text-xs font-semibold"
          style={{ opacity: eased < 0.8 ? 1 : 0 }}
        >
          Damaged
        </span>
      </div>
      <div className="grid gap-3">
        <Stat
          label="Quality score"
          value={`${Math.round(scores.damaged + (scores.repaired - scores.damaged) * eased)} / 100`}
          note={`${scores.damaged} before, ${scores.repaired} after`}
        />
        <Stat
          label="Likeness to the original"
          value={`${data.summary.compare.psnr.toFixed(1)} dB`}
          note={`PSNR over ${data.summary.compare.frames.toLocaleString()} frames`}
        />
        <Stat
          label="Render time"
          value={`${data.summary.repair.seconds.toFixed(1)} s`}
          note={data.summary.machine.split(',')[0]}
        />
      </div>
    </div>
  );
}

export function Highlight() {
  return (
    <div className="flex flex-wrap items-end justify-center gap-5 lg:flex-nowrap rounded-xl border border-line bg-panel p-5">
      {(
        [
          ['16x9', 'Wide', 'aspect-video w-[420px]'],
          ['1x1', 'Square', 'aspect-square w-[230px]'],
          ['9x16', 'Tall', 'aspect-[9/16] w-[210px]'],
        ] as const
      ).map(([file, label, size]) => (
        <figure key={file}>
          <Clip src={`/demo/highlight/${file}.mp4`} className={`${size} max-w-full rounded-lg`} />
          <figcaption className="mt-2 text-center text-[13px] text-ink2">
            {label}, {file.replace('x', ':')}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

export function Render({ data, share, live }: { data: Data; share: number; live: boolean }) {
  return live ? <LiveRender /> : <Recorded data={data} share={share} />;
}

function LiveRender() {
  const [job, setJob] = useState<Job | null>(null);
  const [note, setNote] = useState('Sending the film');
  const [error, setError] = useState('');
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        const film = await sendUrl(FILM, 'sintel-trailer.mp4', (_, n) => setNote(n));
        // The start differs a little each time, or the service would return the finished file at once.
        const start = Number((START + (Date.now() % 1000) / 10_000).toFixed(4));
        const made = await submit(
          'highlight',
          { asset: film.id, start, end: 30, shapes: ['9:16'] },
          'high',
        );
        await follow(made.id, setJob, stop.signal);
      } catch (e) {
        if (!stop.signal.aborted) setError(e instanceof Error ? e.message : 'The job failed.');
      }
    })();
    return () => stop.abort();
  }, []);
  if (error) return <Failed>{error}</Failed>;
  return (
    <div className="grid items-start gap-5 rounded-xl border border-line bg-panel p-5 sm:grid-cols-2">
      {job ? <JobProgress job={job} /> : <p className="animate-pulse text-sm text-ink2">{note}</p>}
      {job?.state === 'done' && (
        <Clip src={jobFile(job, '9x16.mp4')} className="mx-auto h-[380px] rounded-lg" />
      )}
    </div>
  );
}

function Recorded({ data, share }: { data: Data; share: number }) {
  const { frames, killedAt } = data.farm;
  const t = Math.min(1, share / 0.95) * frames.at(-1)!.t;
  const f = frames.findLast((x) => x.t <= t) ?? frames[0]!;
  const first = frames[0]!.recovered;
  const lost = t >= killedAt;
  const back = f.recovered > first;
  // The job the dead worker held, followed through the recording.
  const held = frames
    .findLast((x) => x.t <= killedAt)!
    .workers.find((w) => w.id === 'render-1')!.job;
  const job = f.jobs.find((j) => j.id === held);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-panel px-5 py-4">
        <p className="text-[15px] font-semibold" aria-live="polite">
          {!lost
            ? 'Two workers are busy'
            : !back
              ? 'render-1 is gone, and nobody told the queue'
              : job?.state === 'done'
                ? 'The lost job is finished'
                : `Its job runs again on ${job?.worker || 'another worker'}`}
        </p>
        <span className="font-mono text-sm tabular-nums text-ink2">{t.toFixed(1)} s</span>
      </div>
      <ul className="grid gap-3 sm:grid-cols-3">
        {['render-1', 'render-2', 'render-3'].map((id) => {
          const w = f.workers.find((x) => x.id === id);
          const dead = id === 'render-1' && lost;
          const doing = f.jobs.find((j) => j.id === w?.job && j.state === 'running');
          return (
            <li
              key={id}
              className={`rounded-xl border bg-panel p-4 ${dead ? 'border-bad/50' : 'border-line'} ${w ? '' : 'opacity-40'}`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-sm font-semibold">{id}</span>
                <Tag tone={!w ? 'plain' : dead ? 'bad' : 'good'}>
                  {!w ? 'Not started' : dead ? 'Killed' : 'Running'}
                </Tag>
              </div>
              <p className="mt-2 text-[13px] text-ink2">
                {dead
                  ? 'Its job is waiting for the lease to end'
                  : (doing?.title ?? 'Waiting for work')}
              </p>
              <div className="mt-3">
                <Bar share={dead ? 0 : (doing?.progress ?? 0)} label={`${id} progress`} />
              </div>
            </li>
          );
        })}
      </ul>
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Waiting" value={f.queue.ready + f.queue.delayed} />
        <Stat label="Finished" value={(f.totals.done ?? 0) - (frames[0]!.totals.done ?? 0)} />
        <Stat label="Taken over" value={f.recovered - first} />
      </div>
    </div>
  );
}

const NEXT = [
  { href: '/studio', label: 'Edit it yourself in the Studio' },
  { href: '/quality-control', label: 'Go through the quality report' },
  { href: '/copilot', label: 'Ask the Copilot about this film' },
  { href: '/architecture', label: 'See how it is built' },
];

export function Done({ data }: { data: Data }) {
  return (
    <div className="grid items-start gap-6 md:grid-cols-[auto_minmax(0,1fr)]">
      <Clip src="/demo/highlight/9x16.mp4" className="mx-auto h-[440px] rounded-xl" />
      <div>
        <ul className="space-y-2.5 text-[15px]">
          {[
            `Highlight of ${(data.summary.highlight.end - data.summary.highlight.start).toFixed(1)} seconds in three shapes`,
            `Repaired film: ${data.summary.scores.repaired} of 100, from ${data.summary.scores.damaged}`,
            'All four planted faults found',
            'No job lost when a worker was killed',
          ].map((x) => (
            <li key={x} className="flex gap-3">
              <CircleCheck size={19} className="mt-0.5 shrink-0 text-good" aria-hidden="true" /> {x}
            </li>
          ))}
        </ul>
        <div className="mt-6 flex flex-wrap gap-2">
          <a href="/demo/highlight/9x16.mp4" download className={buttonClass('main')}>
            <Download size={16} aria-hidden="true" /> Highlight
          </a>
          <a href="/demo/qc-damaged/report.pdf" download className={buttonClass()}>
            <Download size={16} aria-hidden="true" /> Report on the damaged file
          </a>
          <a href="/demo/repair.otio" download className={buttonClass()}>
            <Download size={16} aria-hidden="true" /> Repair timeline
          </a>
        </div>
        <ul className="mt-8 divide-y divide-line border-y border-line">
          {NEXT.map((n) => (
            <li key={n.href}>
              <Link
                href={n.href}
                className="flex min-h-12 items-center justify-between gap-3 text-[15px] font-semibold hover:text-accent2"
              >
                {n.label} <ArrowRight size={17} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
