import { Page as Layout, Panel } from '../../components/ui';

const DECISIONS: Array<{ title: string; text: string; cost: string }> = [
  {
    title: 'Players report which seconds played, not how long the page was open',
    text: 'Each player sends the exact spans that played. Retention, repeat plays and watch time all come from those, so a paused tab counts for nothing.',
    cost: 'Players do more work, and old clients that send only totals cannot be used for retention.',
  },
  {
    title: 'Redis Streams between the API and the counters',
    text: 'An event is stored before the API answers. A consumer confirms it only after counting it, so events left by a crashed consumer are claimed and counted by another.',
    cost: 'The same event can arrive twice. Every event has an id, and the second copy is ignored.',
  },
  {
    title: 'A lease for every render job',
    text: 'A worker must renew its job every few seconds. When it stops, the job goes back in the queue. Each start gets a new number, and results with an old number are refused.',
    cost: 'A lost job is noticed when its lease ends, not at once.',
  },
  {
    title: 'The same shaders in the browser and in the renderer',
    text: 'Effects are written once in GLSL. The Studio runs them with WebGL 2, and the Python renderer runs the same files. A test compares their pictures.',
    cost: 'Every effect must work within the limits of WebGL 2.',
  },
  {
    title: 'Frame rates are fractions, and positions are whole frames',
    text: '29.97 is stored as 30000/1001. Seconds appear only on screen, so a cut never drifts over a long timeline.',
    cost: 'Browsers seek by time, so the Studio aims at the middle of each frame.',
  },
  {
    title: 'The AI may choose words but not numbers',
    text: 'The model calls tools that return measured data. Each number in its answer is looked up in that data. If one is missing, fixed rules write the answer instead.',
    cost: 'A correct answer that uses its own arithmetic is refused too.',
  },
];

const VIEWING: Array<[string, string]> = [
  ['Player', 'Reports the spans that played, with an id for each event'],
  ['Fastify API', 'Checks each event and limits each address'],
  ['Redis Stream', 'Keeps events until they are counted'],
  ['Consumer group', 'Counts each event once, then confirms it'],
  ['PostgreSQL', 'Keeps events for reports'],
  ['WebSocket', 'Sends new totals to every open page'],
];
const VIDEO: Array<[string, string]> = [
  ['Upload', 'Size, type, length and picture size are checked'],
  ['FastAPI', 'Stores one copy of each file and adds a job'],
  ['Redis queue', 'Priorities, retries and a lease for each job'],
  ['Python workers', 'FFmpeg, OpenCV and the shaders'],
  ['Result folder', 'Appears only when the job is complete'],
  ['Studio', 'Plays the proxy and downloads the result'],
];
const FAILURES: Array<[string, string]> = [
  [
    'The viewer loses the network',
    'Events wait in the browser and are sent later. None is counted twice.',
  ],
  ['A counting process dies', 'Another claims the events it had not confirmed.'],
  ['Redis is not configured', 'The API counts in memory, on one server only.'],
  ['A render worker is killed', 'Its lease ends and another worker starts the job again.'],
  ['A file cannot be decoded', 'The job fails with the reason, and is not tried again.'],
  ['The AI is slow or wrong', 'Fixed rules answer from the same data.'],
  [
    'No servers at all',
    'The site shows a labelled simulation and recorded results. The Studio still works.',
  ],
];

export function Architecture() {
  return (
    <Layout
      title="Architecture"
      lead="Two systems share one site. One counts what viewers really played. The other processes video in a queue that survives losing a worker."
    >
      <div className="space-y-4">
        <Panel title="From a viewer to a chart">
          <Flow steps={VIEWING} />
        </Panel>
        <Panel title="From an upload to a finished video">
          <Flow steps={VIDEO} />
        </Panel>
        <Panel title="When something fails" flush>
          <dl>
            {FAILURES.map(([failure, result]) => (
              <div
                key={failure}
                className="grid gap-x-6 gap-y-0.5 border-b border-line px-4 py-2.5 text-sm last:border-0 sm:grid-cols-[260px_1fr] sm:px-5"
              >
                <dt className="font-semibold">{failure}</dt>
                <dd className="text-ink2">{result}</dd>
              </div>
            ))}
          </dl>
        </Panel>
        <h2 className="pt-6 text-xl font-semibold tracking-tight">Decisions and what they cost</h2>
        <div className="grid gap-x-10 gap-y-7 md:grid-cols-2">
          {DECISIONS.map((d) => (
            <section key={d.title}>
              <h3 className="font-semibold">{d.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-ink2">{d.text}</p>
              <p className="mt-1.5 text-sm leading-relaxed text-ink2">
                <strong className="font-semibold text-ink">Cost:</strong> {d.cost}
              </p>
            </section>
          ))}
        </div>
      </div>
    </Layout>
  );
}

function Flow({ steps }: { steps: Array<[string, string]> }) {
  return (
    <ol className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2 lg:grid-cols-6">
      {steps.map(([name, text]) => (
        <li key={name} className="bg-panel p-3.5">
          <div className="text-sm font-semibold">{name}</div>
          <p className="mt-1 text-[13px] leading-snug text-ink2">{text}</p>
        </li>
      ))}
    </ol>
  );
}
