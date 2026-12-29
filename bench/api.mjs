// Measures the analytics API: starts it with Redis, runs bench/load.js, writes results/api.json.
//   REDIS_URL=redis://localhost:6379/5 node bench/api.mjs     (k6 on the PATH, or K6=/path/to/k6)
// Load and server share this machine, so the numbers are lower than two machines would give.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const { REDIS_URL, K6 = 'k6' } = process.env;
if (!REDIS_URL) throw new Error('Set REDIS_URL to an empty Redis database.');
const VIEWERS = Number(process.env.VIEWERS ?? 1000);
const SECONDS = Number(process.env.SECONDS ?? 40);
const POSTS = Number(process.env.POSTS ?? 40);
const PORT = Number(process.env.PORT ?? 8099);
const API = `http://127.0.0.1:${PORT}`;

const server = spawn(process.execPath, ['apps/api/dist/server.js'], {
  cwd: root,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    PATH: process.env.PATH,
    PORT: String(PORT),
    REDIS_URL,
    DEMO_MODE: 'false',
    // The limit is per address, and here every viewer has the same one.
    RATE_LIMIT_PER_MINUTE: '1000000',
  },
});
const health = () => fetch(`${API}/health`).then((r) => r.json());
const usage = () => {
  const out = spawnSync('ps', ['-o', '%cpu=,rss=', '-p', String(server.pid)]).stdout.toString();
  const [cpu, kb] = out.trim().split(/\s+/).map(Number);
  return { cpu, mb: Math.round(kb / 1024) };
};
try {
  for (let i = 0; ; i++) {
    if (await health().catch(() => null)) break;
    if (i > 100) throw new Error('The API did not start.');
    await new Promise((r) => setTimeout(r, 100));
  }
  const before = await fetch(`${API}/metrics?origin=live`).then((r) => r.json());
  if (before.totalEvents)
    throw new Error('This Redis database already holds events. Use an empty one.');
  const idle = usage();
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'k6-')), 'k6.json');
  const peak = { mb: 0, clients: 0, cpu: 0 };
  const load = spawn(
    K6,
    [
      'run',
      '--quiet',
      '--no-usage-report',
      '-e',
      `OUT=${file}`,
      '-e',
      `API=${API}`,
      '-e',
      `VIEWERS=${VIEWERS}`,
      '-e',
      `SECONDS=${SECONDS}`,
      '-e',
      `POSTS=${POSTS}`,
      path.join(root, 'bench/load.js'),
    ],
    { stdio: 'inherit' },
  );
  const watch = setInterval(async () => {
    const h = await health().catch(() => null);
    const u = usage();
    peak.clients = Math.max(peak.clients, h?.clients ?? 0);
    peak.mb = Math.max(peak.mb, u.mb);
    peak.cpu = Math.max(peak.cpu, u.cpu);
  }, 1000);
  const code = await new Promise((done) => load.on('exit', done));
  clearInterval(watch);
  if (code !== 0 && code !== 99) throw new Error(`k6 stopped with code ${code}`);
  await new Promise((r) => setTimeout(r, 1000));
  const counted = (await fetch(`${API}/metrics?origin=live`).then((r) => r.json())).totalEvents;
  const m = JSON.parse(readFileSync(file, 'utf8'));
  const ms = (k) => ({
    p50: +m[k].med.toFixed(1),
    p95: +m[k]['p(95)'].toFixed(1),
    p99: +m[k]['p(99)'].toFixed(1),
    max: +m[k].max.toFixed(1),
  });
  const result = {
    measuredAt: new Date().toISOString(),
    machine: {
      cpu: os.cpus()[0].model,
      cores: os.cpus().length,
      memoryGb: Math.round(os.totalmem() / 2 ** 30),
      os: `${os.type()} ${os.release()}`,
      node: process.version,
    },
    setup: {
      viewers: VIEWERS,
      seconds: SECONDS,
      eventsPerSecond: POSTS * 50,
      readsPerSecond: 50,
      processes: 1,
    },
    viewersConnected: m.ws_connected.count,
    viewersAtOnce: peak.clients,
    eventsAccepted: m.events_accepted.count,
    eventsCounted: counted,
    eventsPerSecond: Math.round(m.events_accepted.count / (SECONDS - 8)),
    snapshotsDelivered: m.ws_snapshots.count,
    failedChecks: m.checks.fails,
    postEvents: ms('http_req_duration{path:events}'),
    readMetrics: ms('http_req_duration{path:metrics}'),
    webSocketRoundTrip: ms('ws_round_trip'),
    memoryMb: { idle: idle.mb, peak: peak.mb },
    peakCpuPercent: peak.cpu,
    limitsMet: code === 0,
  };
  writeFileSync(path.join(root, 'bench/results/api.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(result);
} finally {
  server.kill();
}
