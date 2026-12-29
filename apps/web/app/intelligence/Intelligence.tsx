'use client';
import {
  compareVideos,
  otherSampleReport,
  PLAYBACK_LIMITS,
  playbackProblems,
  rankScenes,
  SAMPLE_VIDEO,
  sampleReport,
  sceneAt,
  type VideoReport,
} from '@streampulse/analytics';
import { CATALOG } from '@streampulse/shared';
import { Scissors } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { TimeChart } from '../../components/charts/TimeChart';
import { Provenance } from '../../components/Provenance';
import {
  buttonClass,
  clock,
  Empty,
  Failed,
  Page,
  Panel,
  pct,
  Segments,
  Skeleton,
  Stat,
  Tag,
} from '../../components/ui';
import { ViralEngine } from '../../components/viral/ViralEngine';
import { API_BASE, getVideoReport } from '../../lib/api';
import { type Analysis, FILM, useDemo } from '../../lib/demo';

export function Intelligence() {
  const [view, setView] = useState<'film' | 'streams'>('film');
  return (
    <Page
      title="Viral intelligence"
      lead={
        view === 'film'
          ? 'Every line comes from the seconds that played in each session. A moment is marked only when it stands out more than chance would explain.'
          : 'Ranks live streams by how unusual their last few minutes are.'
      }
      actions={
        <Segments
          label="View"
          value={view}
          onChange={setView}
          options={[
            { id: 'film', label: 'Inside a film' },
            { id: 'streams', label: 'Across live streams' },
          ]}
        />
      }
    >
      {view === 'film' ? <Film /> : <ViralEngine />}
    </Page>
  );
}

function Film() {
  const [source, setSource] = useState<'sample' | 'live'>('sample');
  const [film, setFilm] = useState(SAMPLE_VIDEO);
  const sample = useMemo(() => sampleReport(), []);
  const [live, setLive] = useState<VideoReport | null | 'failed'>(null);
  const { data: analysis, failed } = useDemo<Analysis>('analysis.json');
  const video = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState(0);

  useEffect(() => {
    if (source !== 'live') return;
    setLive(null);
    getVideoReport(film)
      .then((r) => setLive(r ?? 'failed'))
      .catch(() => setLive('failed'));
  }, [source, film]);

  const report = source === 'sample' ? sample : live;
  const isSample = film === SAMPLE_VIDEO || source === 'sample';
  const go = (t: number) => {
    setAt(t);
    if (!video.current) return;
    video.current.currentTime = t;
    void video.current.play().catch(() => {});
  };

  const top = (
    <>
      {API_BASE && (
        <div className="flex flex-wrap items-center gap-3">
          <Segments
            label="Audience"
            value={source}
            onChange={setSource}
            options={[
              { id: 'sample', label: 'Sample audience' },
              { id: 'live', label: 'Real viewers' },
            ]}
          />
          {source === 'live' && (
            <select
              aria-label="Film"
              value={film}
              onChange={(e) => setFilm(e.target.value)}
              className="min-h-9 rounded-lg border border-line bg-panel px-3 text-sm"
            >
              {CATALOG.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {source === 'sample' && (
        <Provenance>
          <strong className="font-semibold text-ink">Simulated audience.</strong> 600 invented
          viewers of the Sintel trailer. The analysis is not told where they replay or leave; it
          finds that from their events. The shots are measured from the film.
        </Provenance>
      )}
    </>
  );

  if (report === 'failed')
    return (
      <div className="space-y-4">
        {top}
        <Failed>The server did not send the numbers for this film.</Failed>
      </div>
    );
  if (!report)
    return (
      <div className="space-y-4">
        {top}
        <Skeleton className="h-96" />
      </div>
    );
  if (report.sessions === 0)
    return (
      <div className="space-y-4">
        {top}
        <Panel>
          <Empty title="Nobody has watched this film yet">
            Play it once and come back. Numbers appear after the first session.
          </Empty>
        </Panel>
      </div>
    );

  const shots = isSample ? (analysis?.shots ?? []) : [];
  const ranked = rankScenes(report, shots);
  const spike = report.spikes[0];
  const drop = report.drops[0];
  const src = isSample ? FILM : CATALOG.find((m) => m.id === film)?.streamUrl;

  return (
    <div className="space-y-4">
      {top}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Sessions" value={report.sessions.toLocaleString()} />
        <Stat label="Seen on average" value={pct(report.averageViewed)} note="Share of the film" />
        <Stat label="Watched to the end" value={pct(report.completed / report.sessions)} />
        <Stat
          label="Watch time"
          value={`${(report.watchSeconds / 3600).toFixed(1)} h`}
          note="Counting repeats"
        />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Panel title="Plays of each second" note="Choose a point to jump there">
            <TimeChart
              title="How many times each second was played"
              series={[
                { label: 'All plays', values: report.plays, color: '#8b7cff' },
                { label: 'Repeat plays', values: report.replays, color: '#d98a1f' },
              ]}
              bands={
                spike
                  ? [{ start: spike.start, end: spike.end, color: '#8b7cff', label: 'Replayed' }]
                  : []
              }
              cuts={shots.map((s) => s.start)}
              at={at}
              onPick={go}
            />
          </Panel>
          <Panel title="Viewers still watching" note="Share of sessions that saw each second">
            <TimeChart
              title="Retention"
              series={[
                {
                  label: 'Still watching',
                  values: report.retention,
                  color: '#8b7cff',
                  format: (v) => pct(v),
                },
              ]}
              bands={
                drop
                  ? [{ start: drop.start, end: drop.end, color: '#ff6b74', label: 'Viewers left' }]
                  : []
              }
              at={at}
              onPick={go}
              max={1}
              height={140}
            />
          </Panel>
        </div>
        <div className="space-y-4">
          <div className="overflow-hidden rounded-xl border border-line bg-black">
            {/* biome-ignore lint/a11y/useMediaCaption: these films have no caption files */}
            <video
              ref={video}
              src={src}
              poster={
                isSample && spike
                  ? `/demo/shot-${sceneAt(shots, spike.peak)?.index ?? 0}.jpg`
                  : undefined
              }
              controls
              playsInline
              preload="metadata"
              className="aspect-video w-full"
              onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
            />
          </div>
          <Panel title="What stands out">
            <ul className="space-y-4 text-sm leading-relaxed">
              {spike ? (
                <li>
                  <Tag tone="info">Measured</Tag>
                  <p className="mt-1.5">
                    {clock(spike.start)}–{clock(spike.end)} played {spike.size.toFixed(1)} times as
                    often as the seconds around it. That is {spike.strength.toFixed(0)} times the
                    normal variation.
                  </p>
                  <button
                    type="button"
                    onClick={() => go(spike.start)}
                    className="mt-1 font-semibold text-accent2 hover:underline"
                  >
                    Play it
                  </button>
                </li>
              ) : (
                <li className="text-ink2">
                  No second was replayed more than chance would explain.
                </li>
              )}
              {drop && (
                <li>
                  <Tag tone="info">Measured</Tag>
                  <p className="mt-1.5">
                    {pct(drop.size)} of the remaining viewers left between {clock(drop.start)} and{' '}
                    {clock(drop.end)}.
                  </p>
                  <button
                    type="button"
                    onClick={() => go(Math.max(0, drop.start - 2))}
                    className="mt-1 font-semibold text-accent2 hover:underline"
                  >
                    Play it
                  </button>
                </li>
              )}
              {drop && shots.length > 0 && drop.end >= (shots.at(-1)?.start ?? 0) && (
                <li>
                  <Tag tone="warn">Possible reason</Tag>
                  <p className="mt-1.5">
                    The last scene, which is titles, begins at {clock(shots.at(-1)!.start)}. Viewers
                    may leave because of it, but these numbers cannot prove that.
                  </p>
                </li>
              )}
            </ul>
            {spike && isSample && (
              <Link href="/highlights" className={`${buttonClass('main')} mt-5 w-full`}>
                <Scissors size={16} aria-hidden="true" /> Make a highlight of this moment
              </Link>
            )}
          </Panel>
        </div>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Compare report={report} film={film} sample={source === 'sample'} />
        <Playback report={report} />
      </div>

      {failed && <Failed>The shot list could not be loaded.</Failed>}
      {ranked.length > 0 && (
        <Panel title="Scenes, most played first" flush>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm tabular-nums">
              <thead className="text-[13px] text-ink2">
                <tr className="border-b border-line">
                  <th className="px-4 py-2.5 font-normal sm:px-5">Scene</th>
                  <th className="px-3 py-2.5 font-normal">Time</th>
                  <th className="px-3 py-2.5 text-right font-normal">Plays per viewer</th>
                  <th className="px-3 py-2.5 text-right font-normal">Repeat plays</th>
                  <th className="px-3 py-2.5 text-right font-normal">Left during it</th>
                  <th className="px-4 py-2.5 font-normal sm:px-5">Camera</th>
                </tr>
              </thead>
              <tbody>
                {[...ranked]
                  .sort((a, b) => a.rank - b.rank)
                  .map((s) => (
                    <tr
                      key={s.index}
                      className="border-b border-line last:border-0 hover:bg-panel2/50"
                    >
                      <td className="px-4 py-2 sm:px-5">
                        <button
                          type="button"
                          onClick={() => go(s.start)}
                          className="flex items-center gap-3 text-left font-semibold hover:text-accent2"
                        >
                          <img
                            src={`/demo/shot-${s.index}.jpg`}
                            alt=""
                            className="h-10 w-[71px] rounded object-cover"
                          />
                          Scene {s.index + 1}
                        </button>
                      </td>
                      <td className="px-3 py-2 font-mono text-[13px]">
                        {clock(s.start)}–{clock(s.end)}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold">
                        {s.playsPerSession.toFixed(2)}
                      </td>
                      <td className="px-3 py-2 text-right">{s.replays}</td>
                      <td className="px-3 py-2 text-right">{pct(s.lost)}</td>
                      <td className="px-4 py-2 text-ink2 sm:px-5">
                        {analysis?.motion.camera[s.index]}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}

function Compare({ report, film, sample }: { report: VideoReport; film: string; sample: boolean }) {
  const [other, setOther] = useState('');
  const [loaded, setLoaded] = useState<VideoReport | null>(null);
  useEffect(() => {
    setLoaded(null);
    if (other)
      getVideoReport(other)
        .then(setLoaded)
        .catch(() => setLoaded(null));
  }, [other]);
  const against = sample ? otherSampleReport() : loaded?.sessions ? loaded : null;
  const c = against && compareVideos(report, against);
  // Films of different lengths are drawn against this film's length.
  const stretched =
    against &&
    report.retention.map(
      (_, i) =>
        against.retention[
          Math.min(
            against.retention.length - 1,
            Math.floor((i / report.retention.length) * against.retention.length),
          )
        ] ?? 0,
    );
  return (
    <Panel
      title="Compared with another audience"
      note={
        sample
          ? 'A second simulated audience of the same film'
          : 'Another film, stretched to the same length'
      }
      actions={
        sample ? undefined : (
          <select
            aria-label="Compare with"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            className="min-h-9 rounded-lg border border-line bg-bg px-3 text-sm"
          >
            <option value="">Choose a film</option>
            {CATALOG.filter((m) => m.id !== film).map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
        )
      }
    >
      {!c || !stretched ? (
        <p className="text-sm text-ink2">
          {other ? 'Nobody has watched that film yet.' : 'Choose a film to compare with.'}
        </p>
      ) : (
        <>
          <TimeChart
            title="Retention of both audiences"
            series={[
              {
                label: 'This audience',
                values: report.retention,
                color: '#8b7cff',
                format: (v) => pct(v),
              },
              { label: 'The other', values: stretched, color: '#d98a1f', format: (v) => pct(v) },
            ]}
            max={1}
            height={130}
          />
          <p className="mt-3 text-sm leading-relaxed">
            {pct(c.completed.a)} finished, against {pct(c.completed.b)}.{' '}
            <span className="text-ink2">
              {c.clear
                ? 'That difference is larger than chance would explain.'
                : 'A difference this small can be chance.'}
            </span>
          </p>
        </>
      )}
    </Panel>
  );
}

function Playback({ report }: { report: VideoReport }) {
  const problems = playbackProblems(report);
  const measured = report.startupMs.samples > 0;
  return (
    <Panel title="Playback">
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm tabular-nums">
        <dt className="text-ink2">Usual start</dt>
        <dd>{measured ? `${Math.round(report.startupMs.p50)} ms` : 'Not measured'}</dd>
        <dt className="text-ink2">Slowest 5% start after</dt>
        <dd>{measured ? `${Math.round(report.startupMs.p95)} ms` : 'Not measured'}</dd>
        <dt className="text-ink2">Time spent loading</dt>
        <dd>{pct(report.rebufferRatio, 2)}</dd>
        <dt className="text-ink2">Interruptions</dt>
        <dd>{report.stalls}</dd>
      </dl>
      <div className="mt-4 space-y-2 border-t border-line pt-4 text-sm">
        {problems.length === 0 ? (
          <Tag tone="good">Within our limits</Tag>
        ) : (
          problems.map((p) => (
            <p key={p.id}>
              <Tag tone="warn">Needs a look</Tag> <span className="mt-1.5 block">{p.text}</span>
            </p>
          ))
        )}
        <p className="text-[13px] text-ink3">
          Limits: {PLAYBACK_LIMITS.startupP95Ms / 1000} s to start,{' '}
          {pct(PLAYBACK_LIMITS.rebufferRatio)} of the time loading.
        </p>
      </div>
    </Panel>
  );
}
