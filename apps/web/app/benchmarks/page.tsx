import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import api from '../../../../bench/results/api.json';
import coverage from '../../../../bench/results/coverage.json';
import parity from '../../../../bench/results/parity.json';
import qc from '../../../../bench/results/quality-control.json';
import scenes from '../../../../bench/results/scenes.json';
import speed from '../../../../bench/results/speed.json';
import { Page as Layout, Panel, pct, Stat } from '../../components/ui';

export const metadata: Metadata = {
  title: 'Engineering benchmarks',
  description: 'Measured speed, accuracy and recovery, with the scripts that produced each number.',
};

const CHECK_NAMES: Record<string, string> = {
  audio_track: 'Missing audio',
  black: 'Black frames',
  clipping: 'Audio clipping',
  compression: 'Compression blocks',
  decode: 'File damage',
  frame_rate: 'Wrong frame rate',
  freeze: 'Frozen picture',
  resolution: 'Wrong size',
  silence: 'Silence',
  sync: 'Late sound',
  timestamps: 'Missing frames',
};
const CHANGE_NAMES: Record<string, string> = {
  cut: 'Cuts',
  fade: 'Fades through black',
  dissolve: 'Dissolves',
  flash: 'Flash to white',
  'quick cut': 'Shots under 0.4 s',
};
const COMMANDS = `REDIS_URL=redis://localhost:6379/5 node bench/api.mjs
cd services/media
python bench/accuracy.py
REDIS_URL=redis://localhost:6379/5 python bench/speed.py`;

const count = (n: number) => n.toLocaleString('en-US');
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
const worst = Math.max(...Object.values(parity.cases).map((c) => c.max));

export default function Page() {
  const m = api.machine;
  return (
    <Layout
      title="Engineering benchmarks"
      lead={`Every number here was written to a file by a script in the repository. They were measured on ${day(speed.measuredAt)} on one ${m.cpu} with ${m.cores} cores and ${m.memoryGb} GB of memory, not in production.`}
    >
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Viewers connected at once"
          value={count(api.viewersAtOnce)}
          note={`One server process. WebSocket round trip of ${api.webSocketRoundTrip.p95} ms or less for 95%.`}
        />
        <Stat
          label="Events per second"
          value={count(api.eventsPerSecond)}
          note={`${count(api.eventsAccepted)} accepted, ${count(api.eventsCounted)} counted. This was the load sent, not the limit.`}
        />
        <Stat
          label="Replacing a killed worker"
          value={`${speed.recovery.medianTakeoverSeconds.toFixed(1)} s`}
          note={`Median of ${speed.recovery.kills} kills. A worker's lease lasts ${speed.recovery.leaseSeconds} s.`}
        />
        <Stat
          label="Preview against final render"
          value={`${worst} of 255`}
          note={`Largest difference in any pixel, over ${Object.keys(parity.cases).length} pictures.`}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="API response time" note="Milliseconds, with every viewer connected" flush>
          <Table
            head={['', 'Median', '95%', '99%', 'Slowest']}
            rows={[
              ['Send 50 events', ...times(api.postEvents)],
              ['Read live metrics', ...times(api.readMetrics)],
              ['WebSocket round trip', ...times(api.webSocketRoundTrip)],
            ]}
          />
          <Note>
            The load came from the same computer, so there is no network delay in these times. The
            server used at most {api.memoryMb.peak} MB of memory.
          </Note>
        </Panel>

        <Panel
          title="Video processing"
          note={`A ${speed.film.seconds}-second 1080p film at ${speed.film.fps} fps, middle of three runs`}
          flush
        >
          <Table
            head={['', 'Seconds', 'Frames/s', 'Memory']}
            rows={speed.jobs.map((j) => [
              j.title,
              j.seconds.toFixed(1),
              count(j.framesPerSecond),
              `${count(j.memoryMb.python + j.memoryMb.ffmpeg)} MB`,
            ])}
          />
          <Note>Memory is the peak of Python plus the peak of its largest FFmpeg process.</Note>
        </Panel>

        <Panel
          title="Quality control accuracy"
          note={`${qc.films} films. ${qc.clean} had nothing wrong, and each of the others had one planted defect.`}
          flush
        >
          <div className="flex gap-8 px-4 pt-4 sm:px-5">
            <Big label="Reports that were right" value={pct(qc.precision, 1)} />
            <Big label="Defects found" value={pct(qc.recall, 1)} />
          </div>
          <Table
            head={['Defect', 'Found', 'False alarms']}
            rows={Object.entries(qc.checks)
              .sort(([, a], [, b]) => (a.recall ?? 0) - (b.recall ?? 0))
              .map(([id, c]) => [
                CHECK_NAMES[id] ?? id,
                <Share key={id} part={c.found} whole={c.found + c.missed} />,
                String(c.falseAlarms),
              ])}
          />
          <Note>
            Clipping is the weak check: heavy distortion in noise-like sound is often missed. The
            films were made for this test, and real defects are less tidy, so expect less on a real
            archive.
          </Note>
        </Panel>

        <Panel
          title="Scene detection accuracy"
          note={`${scenes.joins} known joins in ${scenes.films} films cut together from the Sintel trailer`}
          flush
        >
          <div className="flex gap-8 px-4 pt-4 sm:px-5">
            <Big label="Reports that were right" value={pct(scenes.precision, 1)} />
            <Big label="Joins found" value={pct(scenes.recall, 1)} />
          </div>
          <p className="px-4 pt-5 text-sm leading-relaxed text-ink2 sm:px-5">
            The original trailer is harder. Of {scenes.trailer.found + scenes.trailer.missed}{' '}
            changes labelled by eye, it finds {scenes.trailer.found}, with{' '}
            {scenes.trailer.falseAlarms || 'no'} false alarms:
          </p>
          <Table
            head={['Kind of change', 'Found']}
            rows={Object.entries(scenes.trailer.kinds).map(([id, k]) => [
              CHANGE_NAMES[id] ?? id,
              <Share key={id} part={k.found} whole={k.labelled} />,
            ])}
          />
          <Note>
            Shots under 0.4 seconds are skipped on purpose. Dissolves and flashes are not supported.
          </Note>
        </Panel>

        <Panel title="Test coverage" note="Lines that run during the unit tests" flush>
          <Table
            head={['', 'Lines']}
            rows={[
              ['Media service, Python', `${coverage.python.lines}%`],
              ['API and libraries, TypeScript', `${coverage.typescript.lines}%`],
            ]}
          />
          <Note>
            The TypeScript figure leaves out the browser tests. They cover the Studio, the renderer
            and every page, but do not record coverage.
          </Note>
        </Panel>

        <Panel title="Measure it yourself" note="Needs Redis, FFmpeg and k6">
          <pre className="whitespace-pre-wrap break-words rounded-lg border border-line bg-bg p-4 font-mono text-[12.5px] leading-relaxed">
            <code>{COMMANDS}</code>
          </pre>
          <p className="mt-4 text-sm leading-relaxed text-ink2">
            Each script writes its results and the machine it ran on to <code>bench/results</code>,
            and this page reads those files. The checks were tuned on one set of films and measured
            on another.
          </p>
        </Panel>
      </div>
    </Layout>
  );
}

const times = (t: { p50: number; p95: number; p99: number; max: number }) =>
  [t.p50, t.p95, t.p99, t.max].map((v) => (v < 1 ? '<1' : String(Math.round(v * 10) / 10)));

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="px-4 py-2 sm:px-5">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-ink3">
            {head.map((h, i) => (
              <th
                key={h || 'name'}
                className={`py-2 font-medium ${i ? 'text-right' : 'text-left'}`}
              >
                {h || <span className="sr-only">Name</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={String(r[0])} className="border-t border-line">
              {r.map((cell, i) =>
                i ? (
                  <td key={head[i]} className="py-2.5 pl-3 text-right tabular-nums">
                    {cell}
                  </td>
                ) : (
                  <th key={head[i]} scope="row" className="py-2.5 text-left font-normal text-ink2">
                    {cell}
                  </th>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Share({ part, whole }: { part: number; whole: number }) {
  return (
    <span className="inline-flex items-center gap-3">
      <span
        aria-hidden="true"
        className="h-1.5 w-20 overflow-hidden rounded-full bg-panel2 sm:w-28"
      >
        <span
          className="block h-full rounded-full bg-accent"
          style={{ width: `${(100 * part) / whole}%` }}
        />
      </span>
      <span className="w-16">
        {part} of {whole}
      </span>
    </span>
  );
}

const Big = ({ label, value }: { label: string; value: string }) => (
  <div>
    <div className="text-[13px] text-ink2">{label}</div>
    <div className="mt-0.5 text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
  </div>
);

const Note = ({ children }: { children: ReactNode }) => (
  <p className="border-t border-line px-4 py-3 text-[13px] leading-relaxed text-ink3 sm:px-5">
    {children}
  </p>
);
