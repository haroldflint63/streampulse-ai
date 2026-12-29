'use client';
import { pickHighlight, SAMPLE_DURATION, sampleReport } from '@streampulse/analytics';
import {
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Download,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { TimeChart } from '../../components/charts/TimeChart';
import { JobProgress } from '../../components/media/JobProgress';
import { ServiceNote } from '../../components/media/ServiceNote';
import { UploadButton } from '../../components/media/UploadButton';
import {
  Button,
  buttonClass,
  clock,
  Failed,
  Page,
  Panel,
  Segments,
  Skeleton,
} from '../../components/ui';
import { type Analysis, type Cue, FILM, type Shot, type Summary, useDemo } from '../../lib/demo';
import { download, toSrt } from '../../lib/files';
import { call, follow, type Job, jobFile, mediaUrl, submit, useMedia } from '../../lib/media';
import { fromAsset, leaveForStudio, SAMPLES, sendUrl } from '../../lib/studio/library';
import { emptyProject, newClip } from '../../lib/studio/project';
import { perSecond } from '../../lib/studio/timecode';

const SHAPES = [
  { id: '16:9', label: 'Wide', size: [1280, 720] },
  { id: '9:16', label: 'Tall', size: [720, 1280] },
  { id: '1:1', label: 'Square', size: [720, 720] },
] as const;
type Shape = (typeof SHAPES)[number]['id'];
const slug = (s: Shape) => s.replace(':', 'x');

interface Version {
  shape: Shape;
  src: string;
}
interface Result {
  start: number;
  end: number;
  versions: Version[];
  thumbnails: string[];
  otio: string;
  srt?: string;
  recorded?: boolean;
}

export function Highlights() {
  const service = useMedia();
  const [assetId, setAssetId] = useState('');
  const { data: analysis, failed } = useDemo<Analysis>('analysis.json');
  const { data: summary } = useDemo<Summary>('summary.json');
  const [ownShots, setOwnShots] = useState<Shot[]>([]);
  const asset = service.assets.find((a) => a.id === assetId);

  useEffect(() => {
    setOwnShots([]);
    if (asset)
      void call<Analysis>(asset.files['analysis.json'] ?? `/assets/${asset.id}/files/analysis.json`)
        .then((a) => setOwnShots(a.shots))
        .catch(() => {});
  }, [asset]);

  return (
    <Page
      title="Smart highlights"
      lead="Starts from the moment people replayed most, cuts on shot changes, and keeps the subject in frame for every shape."
    >
      <div className="space-y-4">
        {service.ready && (
          <div className="flex flex-wrap items-start gap-4">
            <select
              aria-label="Film"
              value={assetId}
              onChange={(e) => setAssetId(e.target.value)}
              className="min-h-10 rounded-lg border border-line bg-panel px-3 text-sm"
            >
              <option value="">Sintel trailer, with a sample audience</option>
              {service.assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <UploadButton
              limitMb={service.can?.limits.upload_mb ?? 200}
              onReady={(a) => {
                void service.refresh();
                setAssetId(a.id);
              }}
            />
          </div>
        )}
        {failed && <Failed>The analysis could not be loaded.</Failed>}
        {(!analysis || !summary) && !failed && <Skeleton className="h-[560px]" />}
        {analysis && summary && (
          <Editor
            key={assetId}
            service={service}
            asset={asset}
            shots={asset ? ownShots : analysis.shots}
            summary={summary}
          />
        )}
      </div>
    </Page>
  );
}

function Editor({
  service,
  asset,
  shots,
  summary,
}: {
  service: ReturnType<typeof useMedia>;
  asset?: ReturnType<typeof useMedia>['assets'][number];
  shots: Shot[];
  summary: Summary;
}) {
  const router = useRouter();
  const report = useMemo(() => (asset ? null : sampleReport()), [asset]);
  const spike = report?.spikes[0];
  const duration = asset?.info.duration ?? SAMPLE_DURATION;
  const src = asset ? mediaUrl(asset.files['proxy.mp4'] ?? asset.url) : FILM;
  const [target, setTarget] = useState(8);
  const [range, setRange] = useState({ start: 0, end: Math.min(8, duration) });
  const [why, setWhy] = useState<string[]>([]);
  const [cues, setCues] = useState<Cue[]>(() => (asset ? [] : summary.captions));
  const [burn, setBurn] = useState(true);
  const [title, setTitle] = useState('');
  const [about, setAbout] = useState('');
  const [writing, setWriting] = useState(false);
  const [madeBy, setMadeBy] = useState('');
  const [batch, setBatch] = useState<Array<{ start: number; end: number }>>([]);
  const [shapes, setShapes] = useState<Shape[]>(['16:9', '9:16', '1:1']);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  const source = useRef<HTMLVideoElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: shots only change with the film
  useEffect(() => {
    if (!report || !spike) return;
    const h = pickHighlight(report, spike, shots, { target });
    setRange({ start: h.start, end: h.end });
    setWhy(h.reasons);
  }, [target, report, spike]);

  const move = (edge: 'start' | 'end', v: number) => {
    setWhy(['You chose the edges']);
    setRange((r) =>
      edge === 'start'
        ? { ...r, start: Math.min(Math.max(0, v), r.end - 0.5) }
        : { ...r, end: Math.max(Math.min(duration, v), r.start + 0.5) },
    );
  };
  const cuts = shots.map((s) => s.start);
  const toCut = (edge: 'start' | 'end', way: -1 | 1) => {
    const all = [...cuts, duration];
    const next =
      way > 0
        ? all.find((c) => c > range[edge] + 0.02)
        : all.findLast((c) => c < range[edge] - 0.02);
    if (next !== undefined) move(edge, next);
  };

  const inside = cues.filter((c) => c.end > range.start && c.start < range.end);
  const recorded: Result = {
    start: summary.highlight.start,
    end: summary.highlight.end,
    recorded: true,
    versions: SHAPES.map((s) => ({ shape: s.id, src: `/demo/highlight/${slug(s.id)}.mp4` })),
    thumbnails: [0, 1, 2].map((i) => `/demo/highlight/thumbnail-${i}.jpg`),
    otio: '/demo/highlight/timeline.otio',
  };
  const same = (r: Result) =>
    Math.abs(r.start - range.start) < 0.05 && Math.abs(r.end - range.end) < 0.05;
  const result =
    results.find(same) ?? (!asset && same(recorded) && inside.length === 0 ? recorded : undefined);

  const describe = async () => {
    setWriting(true);
    setError('');
    try {
      const res = await fetch('/api/describe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          film: asset?.name ?? 'Sintel trailer',
          start: range.start,
          end: range.end,
          captions: inside.map((c) => c.text),
          scenes: shots.filter((s) => s.start < range.end && s.end > range.start).length,
        }),
      });
      if (!res.ok) throw new Error();
      const out = (await res.json()) as { title: string; description: string; source: string };
      setTitle(out.title);
      setAbout(out.description);
      setMadeBy(out.source);
    } catch {
      setError('No title could be written. Try again.');
    }
    setWriting(false);
  };

  const render = async () => {
    setError('');
    setJobs([]);
    try {
      setBusy('Sending the film');
      const id = asset?.id ?? (await sendUrl(FILM, 'sintel-trailer.mp4', (_, n) => setBusy(n))).id;
      setBusy('Rendering');
      const list = batch.length ? batch : [range];
      await Promise.all(
        list.map(async (r, i) => {
          const local = cues.filter((c) => c.end > r.start && c.start < r.end && c.text.trim());
          const job = await submit('highlight', {
            asset: id,
            start: r.start,
            end: r.end,
            shapes,
            captions: burn && local.length ? 'given' : 'none',
            cues: burn ? local : [],
            name: title || 'Highlight',
          });
          const keep = (j: Job) => setJobs((all) => Object.assign([...all], { [i]: j }));
          const done = await follow(job.id, keep);
          if (done.state !== 'done') throw new Error(done.error || 'The render stopped.');
          const made = done.result.versions as Array<{ shape: Shape; file: string }>;
          setResults((all) => [
            {
              ...r,
              versions: made.map((v) => ({ shape: v.shape, src: jobFile(done, v.file) })),
              thumbnails: [0, 1, 2].map((n) => jobFile(done, `thumbnail-${n}.jpg`)),
              otio: jobFile(done, 'timeline.otio', true),
            },
            ...all.filter((x) => x.start !== r.start || x.end !== r.end),
          ]);
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The render failed.');
    }
    setBusy('');
  };

  const openInStudio = (shape: Shape) => {
    const media = asset ? fromAsset(asset) : SAMPLES[0]!;
    const fps = perSecond(media.fps);
    const first = Math.round(range.start * fps);
    const length = Math.max(1, Math.round(range.end * fps) - first);
    const [width, height] = SHAPES.find((s) => s.id === shape)!.size;
    const p = emptyProject({ name: title || 'Highlight', fps: media.fps, width, height });
    p.tracks[0]!.clips = [
      newClip({
        asset: media.id,
        start: 0,
        length,
        source_in: first,
        placement: { crop: [0, 0, 1, 1], position: [0.5, 0.5], scale: 1, angle: 0, cover: true },
      }),
    ];
    p.tracks[1]!.clips = inside.map((c) => {
      const a = Math.max(0, Math.round(c.start * fps) - first);
      return newClip({
        kind: 'text',
        start: a,
        length: Math.max(1, Math.min(length, Math.round(c.end * fps) - first) - a),
        text: {
          style: 'caption',
          text: c.text,
          sub: '',
          color: '#ffffff',
          accent: '#7c6cff',
          size: 1.25,
          y: null,
          animate: 'none',
        },
      });
    });
    leaveForStudio(p);
    router.push('/studio');
  };

  const field = 'min-h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-ink';
  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <Panel
          title="1. Choose the moment"
          note={
            spike
              ? `People replayed ${clock(spike.start)}–${clock(spike.end)} ${spike.size.toFixed(1)} times as often as the seconds around it.`
              : 'This film has no audience data yet, so choose the part yourself.'
          }
        >
          {report && (
            <>
              <TimeChart
                title="Plays of each second"
                series={[{ label: 'Plays', values: report.plays, color: '#8b7cff' }]}
                bands={[{ ...range, color: '#4aa8ff', label: 'Highlight' }]}
                cuts={cuts}
                height={130}
                onPick={(t) => {
                  if (source.current) source.current.currentTime = t;
                }}
              />
              <label className="mt-4 flex items-center gap-4 text-sm">
                <span className="shrink-0 text-ink2">Wanted length</span>
                <input
                  type="range"
                  min={4}
                  max={30}
                  value={target}
                  onChange={(e) => setTarget(Number(e.target.value))}
                  className="grow accent-accent"
                />
                <span className="w-10 text-right font-mono tabular-nums">{target} s</span>
              </label>
            </>
          )}
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {(['start', 'end'] as const).map((edge) => (
              <fieldset key={edge} className="rounded-lg border border-line p-3">
                <legend className="px-1 text-[13px] text-ink2">
                  {edge === 'start' ? 'Starts at' : 'Ends at'}
                </legend>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    aria-label={`${edge === 'start' ? 'Start' : 'End'} in seconds`}
                    min={0}
                    max={duration}
                    step={0.04}
                    value={Number(range[edge].toFixed(2))}
                    onChange={(e) => e.target.value !== '' && move(edge, Number(e.target.value))}
                    className={`${field} font-mono`}
                  />
                  {cuts.length > 1 && (
                    <>
                      <Button
                        small
                        onClick={() => toCut(edge, -1)}
                        aria-label="To the cut before"
                        title="To the cut before"
                      >
                        <ChevronLeft size={16} />
                      </Button>
                      <Button
                        small
                        onClick={() => toCut(edge, 1)}
                        aria-label="To the next cut"
                        title="To the next cut"
                      >
                        <ChevronRight size={16} />
                      </Button>
                    </>
                  )}
                </div>
              </fieldset>
            ))}
          </div>
          <p className="mt-3 text-[13px] text-ink2">
            {(range.end - range.start).toFixed(1)} s. {why.join('. ')}
            {why.length > 0 && '.'}
          </p>
        </Panel>

        <Panel
          title="2. Captions"
          note={
            asset
              ? 'Type them in, in seconds of the film.'
              : 'Written by Whisper from the film’s sound. Fix anything it misheard.'
          }
          actions={
            <div className="flex gap-2">
              <Button
                small
                onClick={() =>
                  setCues((all) =>
                    [
                      ...all,
                      { start: range.start, end: Math.min(range.end, range.start + 2), text: '' },
                    ].sort((a, b) => a.start - b.start),
                  )
                }
              >
                <Plus size={14} aria-hidden="true" /> Add
              </Button>
              {inside.length > 0 && (
                <Button
                  small
                  onClick={() =>
                    download(
                      'captions.srt',
                      toSrt(
                        inside.map((c) => ({
                          ...c,
                          start: c.start - range.start,
                          end: Math.min(c.end, range.end) - range.start,
                        })),
                      ),
                    )
                  }
                >
                  <Download size={14} aria-hidden="true" /> SRT
                </Button>
              )}
            </div>
          }
        >
          {inside.length === 0 ? (
            <p className="text-sm text-ink2">Nobody speaks in this part.</p>
          ) : (
            <ul className="space-y-2">
              {cues.map((c, i) =>
                inside.includes(c) ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: captions have no id, and editing must keep focus
                  <li key={i} className="flex items-center gap-2">
                    {(['start', 'end'] as const).map((edge) => (
                      <input
                        key={edge}
                        type="number"
                        step={0.1}
                        aria-label={`Caption ${edge} in seconds`}
                        value={Number(c[edge].toFixed(2))}
                        onChange={(e) =>
                          setCues((all) =>
                            all.map((x, k) =>
                              k === i ? { ...x, [edge]: Number(e.target.value) } : x,
                            ),
                          )
                        }
                        className={`${field} !w-20 px-2 font-mono text-[13px]`}
                      />
                    ))}
                    <input
                      aria-label="Caption text"
                      value={c.text}
                      maxLength={300}
                      onChange={(e) =>
                        setCues((all) =>
                          all.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)),
                        )
                      }
                      className={field}
                    />
                    <Button
                      small
                      look="quiet"
                      aria-label="Remove caption"
                      onClick={() => setCues((all) => all.filter((_, k) => k !== i))}
                    >
                      <Trash2 size={15} />
                    </Button>
                  </li>
                ) : null,
              )}
            </ul>
          )}
          {inside.length > 0 && (
            <label className="mt-3 flex items-center gap-2 text-sm text-ink2">
              <input
                type="checkbox"
                checked={burn}
                onChange={(e) => setBurn(e.target.checked)}
                className="accent-accent"
              />
              Draw captions on the video
            </label>
          )}
        </Panel>

        <Panel
          title="3. Title and description"
          actions={
            <Button small onClick={() => void describe()} disabled={writing}>
              <Sparkles size={14} aria-hidden="true" /> {writing ? 'Writing' : 'Suggest'}
            </Button>
          }
        >
          <div className="space-y-3">
            <input
              aria-label="Title"
              placeholder="Title"
              maxLength={100}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className={field}
            />
            <textarea
              aria-label="Description"
              placeholder="Description"
              rows={3}
              maxLength={500}
              value={about}
              onChange={(e) => setAbout(e.target.value)}
              className={`${field} py-2`}
            />
            {madeBy && <p className="text-[13px] text-ink3">{madeBy}</p>}
          </div>
        </Panel>
      </div>

      <div className="space-y-4 xl:sticky xl:top-20">
        <Preview src={src} range={range} result={result} videoRef={source} />
        <Panel title="4. Export">
          {service.ready ? (
            <div className="space-y-4">
              <ServiceNote service={service} need="Rendering" />
              <fieldset className="flex flex-wrap gap-4 text-sm">
                <legend className="sr-only">Shapes</legend>
                {SHAPES.map((s) => (
                  <label key={s.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-accent"
                      checked={shapes.includes(s.id)}
                      onChange={(e) =>
                        setShapes((all) =>
                          SHAPES.map((x) => x.id).filter((x) =>
                            x === s.id ? e.target.checked : all.includes(x),
                          ),
                        )
                      }
                    />
                    {s.label} {s.id}
                  </label>
                ))}
              </fieldset>
              {batch.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {batch.map((b) => (
                    <li
                      key={`${b.start}-${b.end}`}
                      className="flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => setRange(b)}
                        className="font-mono text-accent2 hover:underline"
                      >
                        {b.start.toFixed(2)}–{b.end.toFixed(2)} s
                      </button>
                      <Button
                        small
                        look="quiet"
                        aria-label="Remove from batch"
                        onClick={() => setBatch((x) => x.filter((y) => y !== b))}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  look="main"
                  disabled={busy !== '' || shapes.length === 0}
                  onClick={() => void render()}
                >
                  {busy || (batch.length > 1 ? `Render ${batch.length} highlights` : 'Render')}
                </Button>
                <Button
                  disabled={batch.some((b) => b.start === range.start && b.end === range.end)}
                  onClick={() => setBatch((b) => [...b, range])}
                >
                  <Plus size={16} aria-hidden="true" /> Add to batch
                </Button>
              </div>
              {jobs.filter(Boolean).map((j) => (
                <JobProgress key={j.id} job={j} />
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              {!result && (
                <p className="text-sm leading-relaxed text-ink2">
                  Only the suggested 8-second cut is rendered in advance. Open yours in the Studio
                  to export it from the browser.
                </p>
              )}
              <ServiceNote service={service} need="Rendering here" />
            </div>
          )}
          {error && (
            <div className="mt-3">
              <Failed>{error}</Failed>
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            {SHAPES.map((s) => (
              <Button key={s.id} small onClick={() => openInStudio(s.id)}>
                <Clapperboard size={14} aria-hidden="true" /> {s.label} in Studio
              </Button>
            ))}
          </div>
          <p className="mt-3 text-xs text-ink3">
            Nothing is posted anywhere. You download the files.
          </p>
        </Panel>
      </div>
    </div>
  );
}

function Preview({
  src,
  range,
  result,
  videoRef,
}: {
  src: string;
  range: { start: number; end: number };
  result?: Result;
  videoRef: React.RefObject<HTMLVideoElement | null>;
}) {
  const [shape, setShape] = useState<Shape>('9:16');
  const [side, setSide] = useState(true);
  const [safe, setSafe] = useState(false);
  const made = useRef<HTMLVideoElement>(null);
  const shown = useRef('');
  const version = result?.versions.find((v) => v.shape === shape) ?? result?.versions[0];
  useEffect(() => {
    if (videoRef.current) videoRef.current.currentTime = range.start;
  }, [range.start, videoRef]);

  // The source follows the finished clip, so both show the same moment.
  const match = () => {
    const a = videoRef.current;
    const b = made.current;
    if (!a || !b || !version) return;
    const want = range.start + b.currentTime;
    if (Math.abs(a.currentTime - want) > 0.12) a.currentTime = want;
  };
  const original = (
    <video
      ref={videoRef}
      src={src}
      playsInline
      preload="auto"
      muted={Boolean(version)}
      controls={!version}
      className="aspect-video w-full bg-black"
      onTimeUpdate={(e) => {
        const v = e.currentTarget;
        if (!version && !v.paused && v.currentTime >= range.end) v.currentTime = range.start;
      }}
    />
  );
  return (
    <Panel
      title={version ? 'Finished clip' : 'Preview'}
      note={
        result?.recorded
          ? 'Rendered in advance by the media service'
          : version
            ? 'Rendered just now by the media service'
            : 'The original film. This cut has not been rendered.'
      }
      actions={
        result && (
          <Segments
            label="Shape"
            value={version!.shape}
            onChange={setShape}
            options={SHAPES.filter((s) => result.versions.some((v) => v.shape === s.id)).map(
              (s) => ({ id: s.id, label: s.label }),
            )}
          />
        )
      }
    >
      {version ? (
        <div className={`grid items-center gap-4 ${side ? 'sm:grid-cols-2' : ''}`}>
          <div className={side ? '' : 'hidden'}>
            {original}
            <p className="mt-1.5 text-center text-[13px] text-ink2">Before</p>
          </div>
          <div>
            <div className="relative mx-auto w-fit">
              {/* biome-ignore lint/a11y/useMediaCaption: captions are drawn on the clip */}
              <video
                key={version.src}
                ref={made}
                src={version.src}
                controls
                playsInline
                preload="auto"
                className="max-h-[420px] max-w-full bg-black"
                onLoadedMetadata={(e) => {
                  // Clips often start on a dark frame, so show the middle until somebody plays it.
                  shown.current = version.src;
                  e.currentTarget.currentTime = e.currentTarget.duration * 0.55;
                }}
                onPlay={(e) => {
                  if (shown.current) e.currentTarget.currentTime = 0;
                  shown.current = '';
                  match();
                  void videoRef.current?.play().catch(() => {});
                }}
                onPause={() => videoRef.current?.pause()}
                onSeeked={match}
                onTimeUpdate={match}
              />
              {safe && (
                <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                  <div
                    className="absolute border border-dashed border-warn"
                    style={version.shape === '9:16' ? { inset: '12% 14% 22% 6%' } : { inset: '5%' }}
                  />
                </div>
              )}
            </div>
            <p className="mt-1.5 text-center text-[13px] text-ink2">After</p>
          </div>
        </div>
      ) : (
        original
      )}
      {version && result && (
        <>
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm text-ink2">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="accent-accent"
                checked={side}
                onChange={(e) => setSide(e.target.checked)}
              />
              Show the original beside it
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="accent-accent"
                checked={safe}
                onChange={(e) => setSafe(e.target.checked)}
              />
              Safe area
            </label>
          </div>
          {safe && version.shape === '9:16' && (
            <p className="mt-1 text-xs text-ink3">
              Our estimate of where phone apps put their buttons. Check the app you publish to.
            </p>
          )}
          <div className="mt-4 grid grid-cols-3 gap-2">
            {result.thumbnails.map((t, i) => (
              <a
                key={t}
                href={t}
                download={`thumbnail-${i + 1}.jpg`}
                className="group relative overflow-hidden rounded-lg"
                title="Download this thumbnail"
              >
                <img
                  src={t}
                  alt={`Thumbnail ${i + 1}`}
                  className="aspect-video w-full object-cover"
                />
              </a>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {result.versions.map((v) => (
              <a
                key={v.shape}
                href={v.src}
                download={`highlight-${slug(v.shape)}.mp4`}
                className={buttonClass('plain', true)}
              >
                <Download size={14} aria-hidden="true" />{' '}
                {SHAPES.find((s) => s.id === v.shape)?.label} MP4
              </a>
            ))}
            <a href={result.otio} download="highlight.otio" className={buttonClass('plain', true)}>
              <Download size={14} aria-hidden="true" /> OTIO timeline
            </a>
          </div>
        </>
      )}
    </Panel>
  );
}
