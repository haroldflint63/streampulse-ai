'use client';
import {
  CheckCircle2,
  CircleAlert,
  CircleMinus,
  Download,
  Info,
  TriangleAlert,
  XCircle,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { TimeChart } from '../../components/charts/TimeChart';
import { JobProgress } from '../../components/media/JobProgress';
import { ServiceNote } from '../../components/media/ServiceNote';
import { UploadButton } from '../../components/media/UploadButton';
import { Provenance } from '../../components/Provenance';
import {
  Button,
  buttonClass,
  clock,
  Empty,
  Failed,
  Page,
  Panel,
  Segments,
  Skeleton,
  Stat,
} from '../../components/ui';
import {
  FILM,
  type QcIssue,
  type QcReport,
  type Severity,
  type Summary,
  useDemo,
} from '../../lib/demo';
import { call, follow, type Job, jobFile, mediaUrl, submit, useMedia } from '../../lib/media';
import { leaveForStudio } from '../../lib/studio/library';
import { newClip, type Project } from '../../lib/studio/project';
import { toTimecode } from '../../lib/studio/timecode';

const LEVEL: Record<Severity, { label: string; many: string; icon: typeof Info; color: string }> = {
  error: { label: 'Error', many: 'errors', icon: XCircle, color: 'text-bad' },
  warning: { label: 'Warning', many: 'warnings', icon: TriangleAlert, color: 'text-warn' },
  info: { label: 'Note', many: 'notes', icon: Info, color: 'text-accent2' },
};
const RESULT = {
  passed: { label: 'Passed', icon: CheckCircle2, color: 'text-good' },
  note: { label: 'Note', icon: Info, color: 'text-accent2' },
  warning: { label: 'Warning', icon: TriangleAlert, color: 'text-warn' },
  failed: { label: 'Failed', icon: XCircle, color: 'text-bad' },
  skipped: { label: 'Not checked', icon: CircleMinus, color: 'text-ink3' },
} as const;
type Copy = 'damaged' | 'repaired' | 'clean';
const COPIES: Array<{ id: Copy; label: string; src: string; about: string }> = [
  {
    id: 'damaged',
    label: 'Damaged copy',
    src: '/demo/damaged.mp4',
    about: 'We damaged this copy on purpose in four places. The checker was not told where.',
  },
  {
    id: 'repaired',
    label: 'After repair',
    src: '/demo/repaired.mp4',
    about: 'The four damaged parts were replaced from the original on a timeline, then rendered.',
  },
  {
    id: 'clean',
    label: 'Original',
    src: FILM,
    about: 'The trailer as published. Its fades and title cards explain most of the warnings.',
  },
];

export function QualityControl() {
  const [copy, setCopy] = useState<Copy>('damaged');
  const [asset, setAsset] = useState('');
  const service = useMedia();
  const recorded = useDemo<QcReport>(asset ? null : `qc-${copy}.json`);
  const { data: summary } = useDemo<Summary>('summary.json');
  const [job, setJob] = useState<Job | null>(null);
  const [own, setOwn] = useState<QcReport | null>(null);
  const [error, setError] = useState('');

  const check = async (id: string) => {
    setAsset(id);
    setOwn(null);
    setError('');
    if (!id) return setJob(null);
    try {
      const done = await follow((await submit('qc', { asset: id }, 'high')).id, setJob);
      if (done.state === 'done') setOwn(await call<QcReport>(`/jobs/${done.id}/files/qc.json`));
      else setError(done.error || 'The check stopped.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The check failed.');
    }
  };

  const shown = COPIES.find((c) => c.id === copy)!;
  const report = asset ? own : recorded.data;
  return (
    <Page
      title="Quality control"
      lead="Every problem comes with its exact frame, how bad it is, and what to do about it."
      actions={
        <Segments
          label="Copy"
          value={asset ? ('' as Copy) : copy}
          onChange={(c) => {
            void check('');
            setCopy(c);
          }}
          options={COPIES}
        />
      }
    >
      <div className="space-y-4">
        {!asset && (
          <Provenance>
            <strong className="font-semibold text-ink">Recorded result.</strong> {shown.about}
            {summary && ` Checked on ${summary.madeAt} with FFmpeg ${summary.ffmpeg}.`}
          </Provenance>
        )}
        {service.state !== 'none' && (
          <Panel title="Check your own video">
            <ServiceNote service={service} need="Checking a file" />
            {service.ready && (
              <div className="flex flex-wrap items-start gap-4">
                <UploadButton
                  limitMb={service.can?.limits.upload_mb ?? 200}
                  onReady={(a) => {
                    void service.refresh();
                    void check(a.id);
                  }}
                />
                {service.assets.length > 0 && (
                  <select
                    aria-label="Uploaded video"
                    value={asset}
                    onChange={(e) => void check(e.target.value)}
                    className="min-h-10 max-w-full rounded-lg border border-line bg-bg px-3 text-sm"
                  >
                    <option value="">Choose an uploaded video</option>
                    {service.assets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </Panel>
        )}
        {error && <Failed retry={() => void check(asset)}>{error}</Failed>}
        {asset && !own && job && !error && (
          <Panel>
            <JobProgress job={job} />
          </Panel>
        )}
        {recorded.failed && <Failed>The recorded report could not be loaded.</Failed>}
        {!asset && !report && !recorded.failed && <Skeleton className="h-[480px]" />}
        {report && (
          <Report
            key={asset || copy}
            report={report}
            src={asset ? mediaUrl(`/assets/${asset}/media`) : shown.src}
            picture={(name) =>
              asset && job
                ? jobFile(job, name)
                : copy === 'damaged'
                  ? `/demo/qc-damaged/${name}`
                  : null
            }
            download={(kind) =>
              asset && job
                ? mediaUrl(`/jobs/${job.id}/report.${kind}`)
                : copy === 'damaged'
                  ? `/demo/qc-damaged/report.${kind}`
                  : kind === 'json'
                    ? `/demo/qc-${copy}.json`
                    : null
            }
            repair={!asset && copy === 'damaged' ? summary?.repair.project : undefined}
          />
        )}
        {!asset && copy === 'repaired' && summary && <Compared summary={summary} />}
        {service.state === 'none' && (
          <ServiceNote service={service} need="Checking your own video" />
        )}
      </div>
    </Page>
  );
}

function Report({
  report,
  src,
  picture,
  download,
  repair,
}: {
  report: QcReport;
  src: string;
  picture: (name: string) => string | null;
  download: (kind: 'pdf' | 'csv' | 'json' | 'xlsx') => string | null;
  repair?: Summary['repair']['project'];
}) {
  const router = useRouter();
  const video = useRef<HTMLVideoElement>(null);
  const rate = { num: report.info.fps_num, den: report.info.fps_den };
  const fps = rate.num / rate.den;
  const [at, setAt] = useState(0);
  const [level, setLevel] = useState<'all' | Severity>('all');
  const [picked, setPicked] = useState<QcIssue | null>(null);
  const count = (s: Severity) => report.issues.filter((i) => i.severity === s).length;
  const passed = report.checks.filter((c) => c.status === 'passed').length;
  const ran = report.checks.filter((c) => c.status !== 'skipped').length;
  const list = report.issues.filter((i) => level === 'all' || i.severity === level);

  const go = (t: number) => {
    setAt(t);
    if (video.current) {
      video.current.pause();
      // The middle of the frame, so rounding cannot show the one before it.
      video.current.currentTime = (Math.round(t * fps) + 0.5) / fps;
    }
  };
  useEffect(() => {
    const first = report.issues.find((i) => i.start !== null) ?? null;
    setPicked(first);
    if (first?.start != null) setAt(first.start);
  }, [report]);

  const openRepair = () => {
    if (!repair) return;
    const damaged = repair.tracks[0]?.clips[0]?.asset;
    const project: Project = {
      ...repair,
      version: 1,
      markers: repair.markers.map((m) => ({ ...m, color: '#ff6b74' })),
      tracks: repair.tracks.map((t) => ({
        ...t,
        muted: false,
        clips: t.clips.map((c) =>
          newClip({ ...c, asset: c.asset === damaged ? 'sample-damaged' : 'sample' }),
        ),
      })),
    };
    leaveForStudio(project);
    router.push('/studio');
  };

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat
          label="Score"
          value={`${report.score} / 100`}
          note="Errors cost the most, notes nothing"
        />
        <Stat label="Checks passed" value={`${passed} of ${ran}`} />
        <Stat label="Errors" value={count('error')} />
        <Stat label="Warnings" value={count('warning')} />
        <Stat
          label="Length"
          value={clock(report.info.duration)}
          note={`${report.info.frames} frames`}
        />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-4">
          <div className="overflow-hidden rounded-xl border border-line bg-black">
            {/* biome-ignore lint/a11y/useMediaCaption: this is the file being checked, as it is */}
            <video
              ref={video}
              src={src}
              controls
              playsInline
              preload="auto"
              className="aspect-video w-full"
              onLoadedMetadata={() => go(at)}
              onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
            />
            <IssueStrip
              issues={report.issues}
              duration={report.info.duration}
              at={at}
              onPick={(i) => {
                setPicked(i);
                go(i.start ?? 0);
              }}
            />
          </div>
          {picked && (
            <Panel title={picked.title}>
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[auto_1fr]">
                <dt className="text-ink2">Where</dt>
                <dd className="font-mono text-[13px]">
                  {picked.start === null
                    ? 'The whole file'
                    : `${picked.timecode ?? toTimecode(picked.start * fps, rate)} · frame ${picked.frame ?? Math.round(picked.start * fps)}${picked.end_frame ? `–${picked.end_frame}` : ''}`}
                </dd>
                <dt className="text-ink2">What</dt>
                <dd>{picked.detail}</dd>
                <dt className="text-ink2">What to do</dt>
                <dd>{picked.fix}</dd>
              </dl>
            </Panel>
          )}
          {repair && (
            <Panel>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <p className="max-w-md text-sm leading-relaxed text-ink2">
                  The repair is a timeline of nine clips that takes the four bad parts from the
                  original.
                </p>
                <Button look="main" onClick={openRepair}>
                  Open the repair in the Studio
                </Button>
              </div>
            </Panel>
          )}
        </div>

        <Panel
          title="Issues"
          flush
          actions={
            <Segments
              label="Severity"
              value={level}
              onChange={setLevel}
              options={[
                { id: 'all', label: 'All' },
                { id: 'error', label: 'Errors' },
                { id: 'warning', label: 'Warnings' },
              ]}
            />
          }
        >
          {list.length === 0 ? (
            <Empty title={level === 'all' ? 'No issues found' : `No ${LEVEL[level].many}`} />
          ) : (
            <ul className="max-h-[620px] overflow-y-auto">
              {list.map((i) => {
                const L = LEVEL[i.severity];
                const pic = i.thumbnail ? picture(i.thumbnail) : null;
                return (
                  <li key={i.id} className="border-b border-line last:border-0">
                    <button
                      type="button"
                      aria-current={picked?.id === i.id}
                      onClick={() => {
                        setPicked(i);
                        if (i.start !== null) go(i.start);
                      }}
                      className={`flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-panel2/60 ${picked?.id === i.id ? 'bg-panel2' : ''}`}
                    >
                      {pic ? (
                        <img
                          src={pic}
                          alt=""
                          loading="lazy"
                          className="h-10 w-[71px] shrink-0 rounded bg-black object-cover"
                        />
                      ) : (
                        <span className="grid h-10 w-[71px] shrink-0 place-items-center rounded bg-panel2">
                          <CircleAlert size={16} className="text-ink3" aria-hidden="true" />
                        </span>
                      )}
                      <span className="min-w-0 grow">
                        <span className="block truncate text-sm font-semibold">{i.title}</span>
                        <span className="block truncate text-[13px] text-ink2">{i.detail}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span
                          className={`flex items-center justify-end gap-1 text-xs font-semibold ${L.color}`}
                        >
                          <L.icon size={13} aria-hidden="true" /> {L.label}
                        </span>
                        <span className="font-mono text-xs text-ink2">
                          {i.start === null
                            ? 'Whole file'
                            : (i.timecode ?? toTimecode(i.start * fps, rate))}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel title="Checks" flush>
          <ul className="grid sm:grid-cols-2">
            {report.checks.map((c) => {
              const R = RESULT[c.status];
              return (
                <li key={c.id} className="flex items-start gap-2.5 px-4 py-2 text-sm sm:px-5">
                  <R.icon size={16} className={`mt-0.5 shrink-0 ${R.color}`} aria-hidden="true" />
                  <span>
                    {c.title}
                    <span className="sr-only">: {R.label}</span>
                    {c.why && <span className="block text-[13px] text-ink3">{c.why}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </Panel>
        <Panel title="Measured">
          <Facts report={report} />
          <div className="mt-5 flex flex-wrap gap-2">
            {(['pdf', 'xlsx', 'csv', 'json'] as const).map((k) => {
              const href = download(k);
              return href ? (
                <a
                  key={k}
                  href={href}
                  download={`quality-report.${k}`}
                  className={buttonClass('plain', true)}
                >
                  <Download size={14} aria-hidden="true" /> {k.toUpperCase()} report
                </a>
              ) : null;
            })}
          </div>
        </Panel>
      </div>
      {Array.isArray(report.measured.bitrate_per_second) && (
        <Panel title="Bitrate" note="Megabits in each second of the file">
          <TimeChart
            title="Bitrate per second"
            series={[
              {
                label: 'Bitrate',
                values: report.measured.bitrate_per_second as number[],
                color: '#2f9be8',
                format: (v) => `${(v / 1e6).toFixed(2)} Mbit/s`,
              },
            ]}
            at={at}
            onPick={go}
            height={120}
          />
        </Panel>
      )}
    </>
  );
}

function IssueStrip({
  issues,
  duration,
  at,
  onPick,
}: {
  issues: QcIssue[];
  duration: number;
  at: number;
  onPick: (i: QcIssue) => void;
}) {
  const share = (t: number) => `${(Math.min(t, duration) / duration) * 100}%`;
  const color = { error: 'bg-bad', warning: 'bg-warn', info: 'bg-accent2/60' };
  return (
    <div className="relative h-8 border-t border-line bg-panel">
      {[...issues]
        .reverse()
        .filter((i) => i.start !== null)
        .map((i) => (
          <button
            key={i.id}
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            title={`${i.title}, ${clock(i.start!)}`}
            onClick={() => onPick(i)}
            className={`absolute top-1.5 h-5 min-w-1 rounded-sm ${color[i.severity]} hover:brightness-125`}
            style={{
              left: share(i.start!),
              width: share(Math.max(0, (i.end ?? i.start!) - i.start!)),
            }}
          />
        ))}
      <div
        className="pointer-events-none absolute inset-y-0 w-px bg-ink"
        style={{ left: share(at) }}
      />
    </div>
  );
}

function Facts({ report: { info, measured: m } }: { report: QcReport }) {
  const n = (v: unknown, unit: string) =>
    typeof v === 'number' ? `${v.toFixed(1)} ${unit}` : 'Not measured';
  const rows: Array<[string, string]> = [
    ['Picture', `${info.width} × ${info.height}, ${info.video_codec ?? 'none'}`],
    [
      'Frame rate',
      `${Number((info.fps_num / info.fps_den).toFixed(3))} per second, ${info.variable_rate ? 'uneven' : 'steady'}`,
    ],
    ['Sound', info.audio_codec ?? 'None'],
    ['Loudness', n(m.loudness_lufs, 'LUFS')],
    ['True peak', n(m.true_peak_dbfs, 'dBFS')],
    ['Loudness range', n(m.loudness_range, 'LU')],
    ['File size', `${(info.size / 1e6).toFixed(1)} MB`],
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink2">{k}</dt>
          <dd className="tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Compared({ summary: { compare: c } }: { summary: Summary }) {
  return (
    <Panel
      title="Repaired copy against the original"
      note={`All ${c.frames.toLocaleString()} frames compared, one by one`}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="PSNR" value={`${c.psnr.toFixed(1)} dB`} note="Above 40 dB is hard to see" />
        <Stat label="SSIM" value={c.ssim.toFixed(4)} note="1 means the same structure" />
        <Stat
          label="VMAF"
          value={c.vmaf === null ? 'Not measured' : c.vmaf.toFixed(1)}
          note={c.vmaf_note}
        />
      </div>
    </Panel>
  );
}
