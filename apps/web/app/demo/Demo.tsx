'use client';
import { useReducedMotion } from 'framer-motion';
import { Check, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Failed, Skeleton, Tag } from '../../components/ui';
import {
  type Analysis,
  type QcReport,
  type Recording,
  type Summary,
  useDemo,
} from '../../lib/demo';
import { useMedia } from '../../lib/media';
import {
  Done,
  Film,
  Find,
  Fix,
  Highlight,
  Issue,
  Render,
  Scene,
  StudioStep,
  Traffic,
} from './steps';

/** Where a step's result comes from. Shown on every step. */
type Origin = 'browser' | 'simulated' | 'recorded' | 'service';
const ORIGIN: Record<Origin, { label: string; tone: 'good' | 'warn' | 'info' }> = {
  browser: { label: 'Computed now, in your browser', tone: 'good' },
  simulated: { label: 'Simulated viewers', tone: 'warn' },
  recorded: { label: 'Recorded result of a real run', tone: 'info' },
  service: { label: 'Running now on the media service', tone: 'good' },
};
export interface Data {
  summary: Summary;
  analysis: Analysis;
  damaged: QcReport;
  farm: Recording;
}
interface Step {
  title: string;
  text: string;
  origin: Origin;
  seconds: number;
  view: (share: number) => ReactNode;
}

export function Demo() {
  const summary = useDemo<Summary>('summary.json');
  const analysis = useDemo<Analysis>('analysis.json');
  const damaged = useDemo<QcReport>('qc-damaged.json');
  const farm = useDemo<Recording>('farm.json');
  const failed = [summary, analysis, damaged, farm].some((x) => x.failed);
  if (failed)
    return (
      <div className="p-6">
        <Failed>The demonstration files could not be loaded.</Failed>
      </div>
    );
  if (!summary.data || !analysis.data || !damaged.data || !farm.data)
    return (
      <div className="p-6">
        <Skeleton className="h-[70vh]" />
      </div>
    );
  return (
    <Tour
      data={{
        summary: summary.data,
        analysis: analysis.data,
        damaged: damaged.data,
        farm: farm.data,
      }}
    />
  );
}

function Tour({ data }: { data: Data }) {
  const service = useMedia();
  const still = useReducedMotion();
  const [at, setAt] = useState(0);
  const [share, setShare] = useState(0);
  const [running, setRunning] = useState(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const steps = useMemo(() => plan(data, service.ready), [data, service.ready]);
  const step = steps[at]!;
  const last = at === steps.length - 1;
  const total = steps.reduce((s, x) => s + x.seconds, 0);

  useEffect(() => {
    if (still) setRunning(false);
  }, [still]);
  useEffect(() => {
    if (!running) return;
    let before = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      // A hidden tab stops here, and then goes on from the same place.
      const passed = Math.min(250, now - before) / 1000;
      before = now;
      setShare((s) => Math.min(1, s + passed / step.seconds));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running, step.seconds]);
  useEffect(() => {
    if (share < 1 || !running) return;
    if (last) setRunning(false);
    else {
      setAt((a) => a + 1);
      setShare(0);
    }
  }, [share, running, last]);

  const go = (n: number) => {
    moved.current = true;
    setAt(Math.min(steps.length - 1, Math.max(0, n)));
    setShare(still ? 1 : 0);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: moves the focus only when a person changed the step
  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = false;
  }, [at]);

  const o = ORIGIN[step.origin];
  const control =
    'grid h-11 w-11 place-items-center rounded-lg border border-line text-ink2 hover:border-ink3 hover:text-ink disabled:opacity-35';
  return (
    <div className="mx-auto grid max-w-[1500px] gap-x-8 px-4 py-6 sm:px-6 lg:grid-cols-[280px_minmax(0,1fr)] lg:px-8">
      <nav aria-label="Steps" className="hidden lg:block">
        <h1 className="text-xl font-semibold tracking-tight">Engineering demo</h1>
        <p className="mt-1 text-[13px] leading-snug text-ink2">
          Ten steps, {total} seconds. The same every time.
        </p>
        <ol className="mt-5 space-y-0.5">
          {steps.map((s, i) => (
            <li key={s.title}>
              <button
                type="button"
                aria-current={i === at ? 'step' : undefined}
                onClick={() => go(i)}
                className={`relative flex min-h-11 w-full items-center gap-3 overflow-hidden rounded-lg px-3 text-left text-sm ${i === at ? 'bg-panel2 font-semibold' : 'text-ink2 hover:bg-panel hover:text-ink'}`}
              >
                {i === at && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 h-0.5 bg-accent"
                    style={{ width: `${share * 100}%` }}
                  />
                )}
                <span
                  className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs tabular-nums ${i < at ? 'bg-good/15 text-good' : i === at ? 'bg-accent text-bg' : 'bg-panel2'}`}
                >
                  {i < at ? <Check size={13} aria-label="Done" /> : i + 1}
                </span>
                {s.title}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <section className="min-w-0" aria-label={`Step ${at + 1} of ${steps.length}`}>
        <div className="mb-4 flex items-start justify-between gap-4 max-sm:flex-wrap">
          <div className="max-w-2xl">
            <div className="flex flex-wrap items-center gap-2.5 text-[13px] text-ink2">
              <span className="lg:hidden">
                Step {at + 1} of {steps.length}
              </span>
              <Tag tone={o.tone}>{o.label}</Tag>
            </div>
            <h2
              ref={heading}
              tabIndex={-1}
              className="mt-2.5 text-2xl font-semibold tracking-tight outline-none sm:text-[28px]"
            >
              {step.title}
            </h2>
            <p className="mt-1.5 min-h-[3em] text-[15px] leading-relaxed text-ink2">{step.text}</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              className={control}
              aria-label="Previous step"
              disabled={at === 0}
              onClick={() => go(at - 1)}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              className={control}
              aria-label={running ? 'Pause' : last && share >= 1 ? 'Start again' : 'Play'}
              onClick={() => {
                if (!running && last && share >= 1) go(0);
                setRunning(!running);
              }}
            >
              {running ? (
                <Pause size={18} />
              ) : last && share >= 1 ? (
                <RotateCcw size={18} />
              ) : (
                <Play size={18} />
              )}
            </button>
            <button
              type="button"
              className={control}
              aria-label="Next step"
              disabled={last}
              onClick={() => go(at + 1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </div>
        <div
          className="mb-4 h-1 overflow-hidden rounded-full bg-panel2 lg:hidden"
          aria-hidden="true"
        >
          <div
            className="h-full bg-accent"
            style={{ width: `${((at + share) / steps.length) * 100}%` }}
          />
        </div>
        <div key={at} className="min-h-[420px]">
          {step.view(share)}
        </div>
      </section>
    </div>
  );
}

function plan(d: Data, live: boolean): Step[] {
  const { summary: s } = d;
  return [
    {
      title: 'Load a film',
      text: 'The Sintel trailer, which the Blender Foundation shares under Creative Commons. FFprobe read these facts from the file.',
      origin: 'recorded',
      seconds: 5,
      view: (x) => <Film data={d} share={x} />,
    },
    {
      title: 'Send in viewers',
      text: 'We invent 600 viewers. Each sends the events a real player sends, through the same counting code.',
      origin: 'simulated',
      seconds: 9,
      view: (x) => <Traffic share={x} />,
    },
    {
      title: 'Find the spike',
      text: 'The detector compares every second with the ones around it. Nobody told it where viewers would go back.',
      origin: 'browser',
      seconds: 7,
      view: (x) => <Find data={d} share={x} />,
    },
    {
      title: 'Find the scene',
      text: 'PySceneDetect found the shot changes. The most replayed second falls inside one of them.',
      origin: 'browser',
      seconds: 6,
      view: () => <Scene data={d} />,
    },
    {
      title: 'Open it in the Studio',
      text: 'This is the Studio’s own player, drawing with WebGL on your graphics card. The title and the color are effects, and the file is unchanged.',
      origin: 'browser',
      seconds: 9,
      view: () => <StudioStep />,
    },
    {
      title: 'Check the file',
      text: 'We damaged a copy in four places. The checker was not told where, and found all four.',
      origin: 'recorded',
      seconds: 9,
      view: (x) => <Issue data={d} share={x} />,
    },
    {
      title: 'Repair it',
      text: `A timeline takes the bad parts from the original. The score rises from ${s.scores.damaged} to ${s.scores.repaired} of 100. The rest is the trailer’s own fades and title cards.`,
      origin: 'recorded',
      seconds: 8,
      view: (x) => <Fix data={d} share={x} />,
    },
    {
      title: 'Cut the highlight',
      text: `One moment in three shapes, made in ${s.highlight.seconds.toFixed(1)} seconds. In the tall one, the crop follows the subject.`,
      origin: 'recorded',
      seconds: 8,
      view: () => <Highlight />,
    },
    {
      title: live ? 'Render it now' : 'Lose a worker',
      text: live
        ? 'The highlight goes into the queue, and a worker renders it from the original film.'
        : 'Two workers share a queue, and the system kills one in the middle of a job. Another finishes it. Shown three times as fast.',
      origin: live ? 'service' : 'recorded',
      seconds: live ? 12 : 11,
      view: (x) => <Render data={d} share={x} live={live} />,
    },
    {
      title: 'The result',
      text: 'The finished highlight and the report on the repaired file.',
      origin: 'recorded',
      seconds: 5,
      view: () => <Done data={d} />,
    },
  ];
}
