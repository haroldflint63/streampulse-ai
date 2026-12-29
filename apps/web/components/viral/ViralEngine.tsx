'use client';
import type { ViralAlert, ViralSnapshot } from '@streampulse/shared';
import { Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { VIRAL_WEIGHTS } from '../../lib/viralEngine';
import { ViralSimulator } from '../../lib/viralSim';
import { Provenance } from '../Provenance';
import { Button, Panel, Skeleton } from '../ui';
import { AlertFeed } from './AlertFeed';
import { StreamCard } from './StreamCard';
import { VelocityChart } from './VelocityChart';
import { WhyTrending } from './WhyTrending';

const SIGNALS: Record<keyof typeof VIRAL_WEIGHTS, string> = {
  viewerVelocity: 'Growth in viewers',
  chatVelocity: 'Speed of chat',
  anomalyScore: 'How unusual it is',
  sentiment: 'Mood of chat',
  trendMatch: 'Fit with trends',
  platformPopularity: 'Size of the channel',
  viewersBase: 'Viewers now',
};

/** The Viral Moment Engine: scores live streams every second and explains the score. */
export function ViralEngine() {
  const [snap, setSnap] = useState<ViralSnapshot | null>(null);
  const [alerts, setAlerts] = useState<ViralAlert[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [spiking, setSpiking] = useState<string | null>(null);
  const sim = useRef<ViralSimulator | null>(null);

  useEffect(() => {
    const s = new ViralSimulator({
      onSnapshot: (x) => setSnap({ ...x, streams: [...x.streams] }),
      onAlert: (a) => setAlerts((old) => [a, ...old].slice(0, 20)),
      onSpike: (id) => {
        setSpiking(id);
        setPicked(id);
      },
    });
    sim.current = s;
    s.start();
    return () => s.stop();
  }, []);
  useEffect(() => {
    if (!spiking) return;
    const t = setTimeout(() => setSpiking(null), 25_000);
    return () => clearTimeout(t);
  }, [spiking]);

  if (!snap) return <Skeleton className="h-96" />;
  const stream = snap.streams.find((s) => s.id === picked) ?? snap.streams[0] ?? null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Provenance className="max-w-2xl">
          <strong className="font-semibold text-ink">Simulated streams.</strong> These channels do
          not exist. The scoring is real, and the same function would score real ones.
        </Provenance>
        <Button look="main" onClick={() => sim.current?.triggerSpike()} disabled={spiking !== null}>
          <Zap size={16} aria-hidden="true" />{' '}
          {spiking ? 'Watch the ranking' : 'Start a sudden spike'}
        </Button>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-2">
          {snap.streams.map((s, i) => (
            <StreamCard
              key={s.id}
              stream={s}
              rank={i + 1}
              active={s.id === stream?.id}
              spiking={s.id === spiking}
              onClick={() => setPicked(s.id)}
            />
          ))}
        </div>
        <div className="space-y-4 lg:sticky lg:top-[72px]">
          <WhyTrending stream={stream} />
          {stream && (
            <Panel title="Viewers, last minute" note={stream.channel}>
              <VelocityChart data={stream.viewerHistory.map((v, t) => ({ t, v }))} />
            </Panel>
          )}
          <AlertFeed alerts={alerts} />
          <Panel title="How the score adds up" note="Fixed weights, chosen by hand">
            <ul className="space-y-2 text-sm">
              {Object.entries(VIRAL_WEIGHTS).map(([k, w]) => (
                <li key={k} className="grid grid-cols-[1fr_6rem_2.5rem] items-center gap-3">
                  <span className="text-ink2">{SIGNALS[k as keyof typeof VIRAL_WEIGHTS]}</span>
                  <span className="h-1.5 overflow-hidden rounded bg-panel2">
                    <span
                      className="block h-full rounded bg-accent"
                      style={{ width: `${(w / 0.22) * 100}%` }}
                    />
                  </span>
                  <span className="text-right tabular-nums">{Math.round(w * 100)}%</span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}
