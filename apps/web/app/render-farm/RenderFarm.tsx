'use client';
import { Pause, Play, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Bar, STATE } from '../../components/media/JobProgress';
import { ServiceNote } from '../../components/media/ServiceNote';
import { UploadButton } from '../../components/media/UploadButton';
import { Provenance } from '../../components/Provenance';
import {
  Button,
  Empty,
  Failed,
  Page,
  Panel,
  Segments,
  Skeleton,
  Stat,
  Tag,
} from '../../components/ui';
import { type FarmFrame, type Recording, type Summary, useDemo } from '../../lib/demo';
import { call, submit, useMedia } from '../../lib/media';

export function RenderFarm() {
  const service = useMedia();
  const [view, setView] = useState<'recorded' | 'live'>('recorded');
  useEffect(() => {
    if (service.ready) setView('live');
  }, [service.ready]);
  return (
    <Page
      title="Render farm"
      lead="Workers take jobs from a shared queue. If one dies, its job goes to another, and the finished file is never made twice."
      actions={
        service.state !== 'none' ? (
          <Segments
            label="Source"
            value={view}
            onChange={setView}
            options={[
              { id: 'live', label: 'Live' },
              { id: 'recorded', label: 'Recorded failure' },
            ]}
          />
        ) : undefined
      }
    >
      {view === 'live' ? <Live service={service} /> : <Recorded />}
      {service.state === 'none' && (
        <div className="mt-6">
          <ServiceNote service={service} need="Running your own jobs" />
        </div>
      )}
    </Page>
  );
}

function Recorded() {
  const { data, failed } = useDemo<Recording>('farm.json');
  const { data: summary } = useDemo<Summary>('summary.json');
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(true);
  const end = data?.frames.at(-1)?.t ?? 0;
  useEffect(() => {
    if (!playing || !end) return;
    const timer = setInterval(() => setT((x) => Math.min(end, x + 0.25)), 250);
    return () => clearInterval(timer);
  }, [playing, end]);
  useEffect(() => {
    if (end && t >= end) setPlaying(false);
  }, [t, end]);
  if (failed) return <Failed>The recording could not be loaded.</Failed>;
  if (!data) return <Skeleton className="h-[560px]" />;
  const frame = data.frames.findLast((f) => f.t <= t) ?? data.frames[0]!;
  // Found in the recording: the first moment the dead worker's job runs somewhere else.
  const noticed = data.frames.find((f) => f.recovered > data.frames[0]!.recovered)?.t ?? null;
  const story =
    t < data.killedAt
      ? 'Two workers share the queue.'
      : noticed === null || t < noticed
        ? 'render-1 was just killed, in the middle of converting a video. Nothing told the queue.'
        : t < end
          ? 'The job was not renewed in time, so another worker started it again.'
          : 'Every job finished, including the one that lost its worker.';
  return (
    <div className="space-y-4">
      <Provenance>
        <strong className="font-semibold text-ink">Recording of a real run</strong>
        {summary && ` on one ${summary.machine.split(',')[0]}, ${summary.madeAt}`}. The operating
        system killed render-1 without warning at {data.killedAt.toFixed(1)} s.
      </Provenance>
      <Panel>
        <div className="flex items-center gap-4">
          <Button
            look="main"
            aria-label={playing ? 'Pause' : t >= end ? 'Play again' : 'Play'}
            onClick={() => {
              if (t >= end) setT(0);
              setPlaying(!playing);
            }}
          >
            {playing ? (
              <Pause size={16} />
            ) : t >= end ? (
              <RotateCcw size={16} />
            ) : (
              <Play size={16} />
            )}
          </Button>
          <div className="relative grow">
            <input
              type="range"
              aria-label="Time in the recording"
              min={0}
              max={end}
              step={0.1}
              value={t}
              onChange={(e) => {
                setPlaying(false);
                setT(Number(e.target.value));
              }}
              className="w-full accent-accent"
            />
            <div className="relative h-4 text-xs">
              <Mark at={data.killedAt / end} tone="text-bad" text="Killed" />
              {noticed !== null && <Mark at={noticed / end} tone="text-good" text="Picked up" />}
            </div>
          </div>
          <span className="w-14 text-right font-mono text-sm tabular-nums">{t.toFixed(1)} s</span>
        </div>
        <p className="mt-3 text-[15px]" aria-live="polite">
          {story}
        </p>
      </Panel>
      <Farm frame={frame} />
    </div>
  );
}

const Mark = ({ at, tone, text }: { at: number; tone: string; text: string }) => (
  <span
    className={`absolute -translate-x-1/2 whitespace-nowrap font-semibold ${tone}`}
    style={{ left: `${Math.min(94, Math.max(6, at * 100))}%` }}
  >
    {text}
  </span>
);

const WORK = [
  { id: 'qc', label: 'Quality control' },
  { id: 'transcode', label: 'Convert to 1080p' },
  { id: 'hls', label: 'Package for streaming' },
  { id: 'contact_sheet', label: 'Contact sheet' },
  { id: 'timecode', label: 'Burn in timecode' },
  { id: 'captions', label: 'Write captions' },
] as const;

function Live({ service }: { service: ReturnType<typeof useMedia> }) {
  const [frame, setFrame] = useState<FarmFrame | null>(null);
  const [error, setError] = useState('');
  const [asset, setAsset] = useState('');
  const [op, setOp] = useState<(typeof WORK)[number]['id']>('qc');
  const [priority, setPriority] = useState('normal');
  const load = useCallback(async () => {
    try {
      const f = await call<
        Omit<FarmFrame, 'logs'> & {
          now: number;
          logs: Array<{ at: number; worker: string; text: string }>;
        }
      >('/farm');
      setFrame({ ...f, t: 0, logs: f.logs.map((l) => ({ ...l, t: l.at - f.now })) });
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The queue is not answering.');
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 1000);
    return () => clearInterval(timer);
  }, [load]);
  const act = async (work: Promise<unknown>) => {
    try {
      await work;
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
    }
  };
  const chosen = asset || service.assets[0]?.id || '';
  const select = 'min-h-10 max-w-full rounded-lg border border-line bg-bg px-3 text-sm';
  return (
    <div className="space-y-4">
      <ServiceNote service={service} need="Running a job" />
      {error && <Failed>{error}</Failed>}
      <Panel title="Add a job">
        <div className="flex flex-wrap items-start gap-3">
          {service.assets.length > 0 && (
            <>
              <select
                aria-label="Video"
                value={chosen}
                onChange={(e) => setAsset(e.target.value)}
                className={select}
              >
                {service.assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Work"
                value={op}
                onChange={(e) => setOp(e.target.value as typeof op)}
                className={select}
              >
                {WORK.filter((w) => w.id !== 'captions' || service.can?.speech).map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className={select}
              >
                <option value="high">High priority</option>
                <option value="normal">Normal priority</option>
                <option value="low">Low priority</option>
              </select>
              <Button look="main" onClick={() => void act(submit(op, { asset: chosen }, priority))}>
                Add to the queue
              </Button>
            </>
          )}
          <UploadButton
            limitMb={service.can?.limits.upload_mb ?? 200}
            onReady={() => void service.refresh()}
          />
        </div>
      </Panel>
      {frame ? (
        <Farm
          frame={frame}
          onCancel={(id) => void act(call(`/jobs/${id}/cancel`, { method: 'POST' }))}
          onRetry={(id) => void act(call(`/jobs/${id}/retry`, { method: 'POST' }))}
        />
      ) : (
        !error && <Skeleton className="h-96" />
      )}
    </div>
  );
}

function Farm({
  frame,
  onCancel,
  onRetry,
}: {
  frame: FarmFrame;
  onCancel?: (id: string) => void;
  onRetry?: (id: string) => void;
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Waiting" value={frame.queue.ready + frame.queue.delayed} />
        <Stat label="Running" value={frame.queue.running} />
        <Stat label="Finished" value={frame.totals.done ?? 0} />
        <Stat label="Gave up" value={frame.queue.dead} note="After every attempt failed" />
        <Stat label="Recovered" value={frame.recovered} note="Taken over from a lost worker" />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-4">
          <Panel title="Workers" flush>
            {frame.workers.length === 0 ? (
              <Empty title="No workers are running">
                Start one with python -m streampulse_media.worker.
              </Empty>
            ) : (
              <ul>
                {[...frame.workers]
                  .sort((a, b) => a.id.localeCompare(b.id))
                  .map((w) => {
                    const job = frame.jobs.find((j) => j.id === w.job);
                    return (
                      <li
                        key={w.id}
                        className="border-b border-line px-4 py-3 last:border-0 sm:px-5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-sm font-semibold">{w.id}</span>
                          <Tag tone={w.alive ? 'good' : 'bad'}>{w.alive ? 'Running' : 'Lost'}</Tag>
                        </div>
                        <p className="mt-1 text-[13px] text-ink2">
                          {!w.alive
                            ? 'Stopped answering'
                            : (job?.title ?? (w.op || 'Waiting for work'))}
                        </p>
                        <p className="mt-1 text-xs tabular-nums text-ink3">
                          {w.done} done · {Math.round(w.cpu)}% CPU · {Math.round(w.memory_mb)} MB
                          {w.gpu && ` · ${w.gpu}`}
                        </p>
                      </li>
                    );
                  })}
              </ul>
            )}
          </Panel>
          <Panel title="Log" flush>
            <ul
              // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard must reach it
              tabIndex={0}
              aria-label="Log lines"
              className="max-h-72 overflow-y-auto py-2 font-mono text-xs leading-relaxed"
            >
              {frame.logs.slice(0, 60).map((l) => (
                <li key={`${l.t}${l.worker}${l.text}`} className="flex gap-3 px-4 py-0.5 sm:px-5">
                  <span className="w-14 shrink-0 text-right tabular-nums text-ink3">
                    {l.t.toFixed(1)}
                  </span>
                  <span className="min-w-0 break-words text-ink2">
                    <span className="text-ink">{l.worker}</span> {l.text}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
        <Panel title="Jobs" flush>
          {frame.jobs.length === 0 ? (
            <Empty title="The queue is empty">Jobs you add appear here.</Empty>
          ) : (
            <ul>
              {frame.jobs.map((j) => {
                const s = STATE[j.state] ?? STATE.queued!;
                return (
                  <li key={j.id} className="border-b border-line px-4 py-3 last:border-0 sm:px-5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <span className="text-sm font-semibold">{j.title}</span>
                        <span className="ml-2 text-[13px] text-ink2">
                          {[
                            j.worker && `on ${j.worker}`,
                            j.attempts > 1 && `attempt ${j.attempts}`,
                            j.state === 'queued' && `${j.priority} priority`,
                            j.took && `${j.took.toFixed(1)} s`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {onCancel && (j.state === 'queued' || j.state === 'running') && (
                          <Button
                            small
                            look="quiet"
                            aria-label={`Cancel ${j.title}`}
                            onClick={() => onCancel(j.id)}
                          >
                            <X size={15} />
                          </Button>
                        )}
                        {onRetry && (j.state === 'failed' || j.state === 'cancelled') && (
                          <Button small onClick={() => onRetry(j.id)}>
                            Retry
                          </Button>
                        )}
                        <Tag tone={s.tone}>{s.label}</Tag>
                      </div>
                    </div>
                    {j.state === 'running' && (
                      <div className="mt-2">
                        <Bar share={j.progress} label={j.title} />
                      </div>
                    )}
                    {j.error && <p className="mt-1.5 text-[13px] text-bad">{j.error}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
