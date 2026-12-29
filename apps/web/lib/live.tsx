'use client';
import {
  type Aggregator,
  AudienceStream,
  SAMPLE_SHAPE,
  SAMPLE_VIDEO,
} from '@streampulse/analytics';
import {
  type AggregateMetrics,
  CATALOG,
  type DataMode,
  type Insight,
  type WatchEvent,
} from '@streampulse/shared';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { API_BASE, WS_URL } from './api';
import { type DeliveryState, EventDelivery } from './delivery';
import { clearViewing, loadViewing, newAggregator, saveViewing } from './viewing';
import { WsClient, type WsStatus } from './wsClient';

interface Live {
  mode: DataMode;
  metrics: AggregateMetrics | null;
  insight: Insight | null;
  /** The last two minutes of viewers, one value a second. */
  history: number[];
  server: { configured: boolean; status: WsStatus; latencyMs: number | null };
  delivery: DeliveryState;
  choose: (mode: DataMode) => void;
  /** Reports something this browser's player did. */
  record: (e: WatchEvent) => void;
  forget: () => void;
}

const Context = createContext<Live | null>(null);
const SIMULATED_VIEWERS = 120;
const HISTORY = 120;

/**
 * Where the numbers on screen come from. Exactly one source at a time, and it is always named:
 *  - LIVE: the server, counting real players. Only while the connection is open.
 *  - SIMULATION: invented viewers, in this browser, through the same counting code.
 *  - OFFLINE: only what this browser itself has played.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [wanted, setWanted] = useState<DataMode>(API_BASE ? 'LIVE' : 'SIMULATION');
  const [status, setStatus] = useState<WsStatus>('idle');
  const [latencyMs, setLatency] = useState<number | null>(null);
  const [fromServer, setFromServer] = useState<AggregateMetrics | null>(null);
  const [local, setLocal] = useState<AggregateMetrics | null>(null);
  const [insight, setInsight] = useState<Insight | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const [delivery, setDelivery] = useState<DeliveryState>({ waiting: 0, sent: 0, failing: false });
  const own = useRef<Aggregator | null>(null);
  const events = useRef<WatchEvent[]>([]);
  const sender = useRef<EventDelivery | null>(null);

  useEffect(() => {
    if (!WS_URL) return;
    const client = new WsClient(WS_URL);
    client.onStatus(setStatus);
    client.onLatency(setLatency);
    client.on((m) => {
      // Simulated totals from the server are ignored here. LIVE means real players only.
      if (m.type === 'metrics' && m.data.mode !== 'SIMULATION') setFromServer(m.data);
      if (m.type === 'insight') setInsight(m.data);
    });
    client.connect();
    return () => client.disconnect();
  }, []);

  const open = status === 'open' && fromServer !== null;
  const mode: DataMode = wanted === 'LIVE' && !open ? 'OFFLINE' : wanted;

  // Own viewing: kept for OFFLINE, whatever is on screen now.
  useEffect(() => {
    own.current = newAggregator('live');
    events.current = loadViewing();
    for (const e of events.current) own.current.ingest(e);
    if (API_BASE) sender.current = new EventDelivery(`${API_BASE}/watch-events/batch`, setDelivery);
    const leave = () => {
      saveViewing(events.current);
      sender.current?.last();
    };
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, []);

  useEffect(() => {
    if (mode === 'LIVE') return;
    if (mode === 'OFFLINE') {
      const show = () => {
        const m = own.current?.snapshot();
        if (m) setLocal({ ...m, mode: 'OFFLINE' });
      };
      show();
      const t = setInterval(show, 1_000);
      return () => clearInterval(t);
    }
    const totals = newAggregator('simulation');
    const videos = CATALOG.map((m) => ({ id: m.id, duration: m.runtimeMinutes * 60 }));
    // Begins as if it had been running for two minutes, so the first screen is not empty.
    const audience = new AudienceStream(videos, SIMULATED_VIEWERS, Date.now() - 120_000, {
      [SAMPLE_VIDEO]: SAMPLE_SHAPE,
    });
    const step = () => {
      for (const e of audience.take(Date.now())) totals.ingest(e);
    };
    step();
    setLocal(totals.snapshot());
    const t = setInterval(step, 250);
    const s = setInterval(() => setLocal(totals.snapshot()), 1_000);
    return () => {
      clearInterval(t);
      clearInterval(s);
    };
  }, [mode]);

  const metrics = mode === 'LIVE' ? fromServer : local?.mode === mode ? local : null;

  const viewers = metrics?.activeUsers;
  const at = metrics?.serverTime;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new history for each source
  useEffect(() => setHistory([]), [mode]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one value for each snapshot
  useEffect(() => {
    if (viewers !== undefined) setHistory((h) => [...h.slice(1 - HISTORY), viewers]);
  }, [at]);

  const record = useCallback((e: WatchEvent) => {
    own.current?.ingest(e);
    events.current = [...events.current.slice(-1_999), e];
    if (e.event !== 'progress') saveViewing(events.current);
    sender.current?.add(e);
  }, []);
  const forget = useCallback(() => {
    clearViewing();
    events.current = [];
    own.current = newAggregator('live');
    setLocal({ ...own.current.snapshot(), mode: 'OFFLINE' });
  }, []);

  const value = useMemo<Live>(
    () => ({
      mode,
      metrics,
      insight: mode === 'LIVE' ? insight : null,
      history,
      server: { configured: Boolean(API_BASE), status, latencyMs: open ? latencyMs : null },
      delivery,
      choose: setWanted,
      record,
      forget,
    }),
    [mode, metrics, insight, history, status, open, latencyMs, delivery, record, forget],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useLive(): Live {
  const live = useContext(Context);
  if (!live) throw new Error('useLive needs a LiveProvider');
  return live;
}

export const MODE_TEXT: Record<DataMode, { label: string; means: string }> = {
  LIVE: { label: 'Live', means: 'Counted by the server from real players.' },
  SIMULATION: {
    label: 'Simulated',
    means: 'These viewers are invented. They run through the same counting code as real ones.',
  },
  OFFLINE: {
    label: 'This browser only',
    means: 'No server is connected. Only what you played here is counted.',
  },
};
