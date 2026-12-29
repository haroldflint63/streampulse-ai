// k6 load test for the analytics API: viewers on WebSockets, players sending events, and readers.
// bench/api.mjs starts a server and runs this. To test another server you own:
//   k6 run -e API=http://localhost:8080 -e VIEWERS=200 bench/load.js
import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';
import { WebSocket } from 'k6/websockets';

const API = __ENV.API || 'http://localhost:8080';
const VIEWERS = Number(__ENV.VIEWERS || 500);
const SECONDS = Number(__ENV.SECONDS || 40);
const POSTS = Number(__ENV.POSTS || 40);
const BATCH = 50;

const roundTrip = new Trend('ws_round_trip', true);
const connected = new Counter('ws_connected');
const snapshots = new Counter('ws_snapshots');
const accepted = new Counter('events_accepted');

export const options = {
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    viewers: {
      executor: 'per-vu-iterations',
      exec: 'viewer',
      vus: VIEWERS,
      iterations: 1,
      maxDuration: `${SECONDS + 20}s`,
    },
    players: {
      executor: 'constant-arrival-rate',
      exec: 'player',
      rate: POSTS,
      duration: `${SECONDS - 8}s`,
      startTime: '5s',
      preAllocatedVUs: 60,
    },
    readers: {
      executor: 'constant-arrival-rate',
      exec: 'reader',
      rate: 50,
      duration: `${SECONDS - 8}s`,
      startTime: '5s',
      preAllocatedVUs: 60,
    },
  },
  thresholds: {
    checks: ['rate>0.999'],
    'http_req_duration{path:events}': ['p(95)<250'],
    'http_req_duration{path:metrics}': ['p(95)<250'],
    ws_connected: [`count>=${VIEWERS}`],
    ws_round_trip: ['p(95)<250'],
  },
};

export function viewer() {
  // Arriving over four seconds. All at once would measure the system's queue for new connections.
  setTimeout(watch, ((exec.vu.idInTest % VIEWERS) / VIEWERS) * 4000);
}

function watch() {
  const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/ws`);
  let timer;
  ws.onopen = () => {
    connected.add(1);
    timer = setInterval(() => ws.send(JSON.stringify({ type: 'ping', sentAt: Date.now() })), 1000);
    setTimeout(
      () => {
        clearInterval(timer);
        ws.close();
      },
      (SECONDS - 4) * 1000,
    );
  };
  ws.onmessage = (m) => {
    const got = JSON.parse(m.data);
    if (got.type === 'pong') roundTrip.add(Date.now() - got.data.sentAt);
    if (got.type === 'metrics') snapshots.add(1);
  };
  ws.onclose = () => clearInterval(timer);
}

export function player() {
  const n = exec.scenario.iterationInTest;
  const at = (n % 100) * 5;
  const body = Array.from({ length: BATCH }, (_, i) => ({
    eventId: `k6-${n}-${i}`,
    userId: `viewer-${i}-${n % 40}`,
    sessionId: `session-${i}-${n % 40}`,
    movieId: ['sintel-trailer', 'big-buck-bunny', 'sintel'][i % 3],
    event: 'progress',
    timestamp: Date.now(),
    position: at + 5,
    played: [at, at + 5],
    duration: 596,
  }));
  const res = http.post(`${API}/watch-events/batch`, JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    tags: { path: 'events' },
  });
  if (check(res, { 'events accepted': (r) => r.status === 200 }))
    accepted.add(res.json('accepted'));
}

export function reader() {
  const res = http.get(`${API}/metrics?origin=live`, { tags: { path: 'metrics' } });
  check(res, { 'metrics read': (r) => r.status === 200 });
}

export function handleSummary(data) {
  const values = Object.fromEntries(Object.entries(data.metrics).map(([k, m]) => [k, m.values]));
  const text = JSON.stringify(values, null, 2);
  return __ENV.OUT ? { [__ENV.OUT]: text } : { stdout: text };
}
