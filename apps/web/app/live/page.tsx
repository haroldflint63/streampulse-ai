'use client';
import { CATALOG } from '@streampulse/shared';
import { useEffect, useState } from 'react';
import { AlertList, TopList } from '../../components/AnalyticsLists';
import { ModeNote } from '../../components/shell/ModeBadge';
import {
  Button,
  Empty,
  Page,
  Panel,
  pct,
  Segments,
  Skeleton,
  Stat,
  Tag,
} from '../../components/ui';
import { Sparkline } from '../../components/viral/Sparkline';
import { useLive } from '../../lib/live';

const STATUS = {
  idle: ['plain', 'Not set up'],
  connecting: ['warn', 'Connecting'],
  open: ['good', 'Connected'],
  reconnecting: ['warn', 'Reconnecting'],
  closed: ['bad', 'Disconnected'],
  error: ['bad', 'Not answering'],
} as const;

export default function LivePage() {
  const { mode, metrics, history, server, delivery, insight, choose, forget } = useLive();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [tone, text] = STATUS[server.status];
  return (
    <Page
      title="Live analytics"
      lead="Watch time here is the video that actually played. Skipping to the end adds nothing, and an event sent twice counts once."
      actions={
        <Segments
          label="Whose viewing to show"
          value={mode === 'LIVE' ? 'LIVE' : mode}
          onChange={choose}
          options={[
            ...(server.configured ? [{ id: 'LIVE' as const, label: 'Real viewers' }] : []),
            { id: 'SIMULATION' as const, label: 'Simulated' },
            { id: 'OFFLINE' as const, label: 'This browser' },
          ]}
        />
      }
    >
      <ModeNote className="mb-4" />
      {!metrics || !ready ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {['a', 'b', 'c', 'd'].map((k) => (
            <Skeleton key={k} />
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat
              label="Watching now"
              value={metrics.activeUsers.toLocaleString()}
              note="Heard from in the last 15 s"
            />
            <Stat
              label="Watched so far"
              value={`${(metrics.totalWatchSeconds / 60).toFixed(1)} min`}
              note="Counting repeats"
            />
            <Stat
              label="Time to first frame"
              value={
                metrics.startupMs?.samples ? `${Math.round(metrics.startupMs.p50)} ms` : 'No data'
              }
              note={
                metrics.startupMs?.samples
                  ? `95% under ${Math.round(metrics.startupMs.p95)} ms, ${metrics.startupMs.samples} starts`
                  : undefined
              }
            />
            <Stat
              label="Time spent buffering"
              value={pct(metrics.rebufferRatio ?? 0, 2)}
              note="Share of waiting and watching"
            />
          </div>
          <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
            <Panel title="Viewers" note="The last two minutes">
              {history.length > 1 ? (
                <Sparkline data={history} className="h-32 w-full" />
              ) : (
                <div className="flex h-32 items-center justify-center text-sm text-ink2">
                  Collecting the first seconds
                </div>
              )}
            </Panel>
            <Panel title="Connection">
              <dl className="space-y-3 text-sm">
                <Row name="Server">
                  <Tag tone={tone}>{text}</Tag>
                </Row>
                <Row name="Round trip">
                  {server.latencyMs === null ? 'Not measured' : `${server.latencyMs.toFixed(0)} ms`}
                </Row>
                <Row name="Events per second">{metrics.eventsPerSecond.toFixed(1)}</Row>
                <Row name="Events counted">{metrics.totalEvents.toLocaleString()}</Row>
                <Row name="Your events waiting">{delivery.waiting}</Row>
              </dl>
              {!server.configured && (
                <p className="mt-4 text-[13px] leading-relaxed text-ink2">
                  This site runs without the backend, which needs a server of its own. Run it with
                  Docker to count real viewers.
                </p>
              )}
            </Panel>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Most watched now" flush>
              <TopList topMovies={metrics.topMovies} catalog={CATALOG} />
            </Panel>
            <Panel
              title="Early exits"
              note="Films where at least half of recent viewers left before 30%"
              flush
            >
              <AlertList alerts={metrics.dropOffAlerts} />
            </Panel>
          </div>
          {insight && (
            <Panel
              title="Summary"
              note={
                insight.source === 'groq'
                  ? 'Written by an AI model from the numbers above'
                  : 'Written by fixed rules'
              }
            >
              <p className="leading-relaxed">{insight.insight}</p>
              <p className="mt-2 text-ink2">{insight.recommendation}</p>
            </Panel>
          )}
          {mode === 'OFFLINE' && (
            <Panel title="Your viewing">
              {metrics.totalEvents === 0 ? (
                <Empty title="Nothing played yet">
                  Play any film, then come back. Seek and replay to see how they are counted.
                </Empty>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink2">
                  <p>{metrics.totalEvents} player events are kept in this browser.</p>
                  <Button small look="danger" onClick={forget}>
                    Delete them
                  </Button>
                </div>
              )}
            </Panel>
          )}
        </div>
      )}
    </Page>
  );
}

const Row = ({ name, children }: { name: string; children: React.ReactNode }) => (
  <div className="flex items-center justify-between gap-4">
    <dt className="text-ink2">{name}</dt>
    <dd className="font-semibold tabular-nums">{children}</dd>
  </div>
);
