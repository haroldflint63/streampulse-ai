'use client';
import { type ReactNode, useId, useRef, useState } from 'react';
import { clock } from '../ui';

export interface Series {
  label: string;
  values: number[];
  color: string;
  format?: (v: number) => string;
}
export interface Band {
  start: number;
  end: number;
  color: string;
  label: string;
}

/**
 * One measure against the time of a video. Bands mark moments; clicking goes there.
 * The table under it holds the same numbers for people who cannot see the chart.
 */
export function TimeChart({
  title,
  series,
  bands = [],
  cuts = [],
  at,
  onPick,
  height = 180,
  max,
  children,
}: {
  title: string;
  series: Series[];
  bands?: Band[];
  /** Shot changes, drawn as faint lines. */
  cuts?: number[];
  at?: number;
  onPick?: (t: number) => void;
  height?: number;
  max?: number;
  children?: ReactNode;
}) {
  const id = useId();
  const box = useRef<SVGSVGElement>(null);
  const [over, setOver] = useState<number | null>(null);
  const n = Math.max(1, ...series.map((s) => s.values.length));
  const top = max ?? Math.max(1e-9, ...series.flatMap((s) => s.values)) * 1.08;
  const W = 1000;
  const x = (t: number) => (t / n) * W;
  const y = (v: number) => height - (Math.min(v, top) / top) * (height - 6);
  const time = (e: { clientX: number }) => {
    const r = box.current!.getBoundingClientRect();
    return Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n)));
  };
  const line = (v: number[]) =>
    v.map((p, i) => `${i ? 'L' : 'M'}${x(i + 0.5).toFixed(1)} ${y(p).toFixed(1)}`).join('');
  const show = over ?? null;
  const format = (s: Series, v: number) =>
    (s.format ?? ((k: number) => Math.round(k).toLocaleString()))(v);

  return (
    <figure>
      {(series.length > 1 || bands.length > 0) && (
        <figcaption className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-ink2">
          {series.length > 1 &&
            series.map((s) => (
              <span key={s.label} className="inline-flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-0.5 w-4 rounded"
                  style={{ background: s.color }}
                />
                {s.label}
              </span>
            ))}
          {bands.map((b) => (
            <span key={`${b.label}-${b.start}`} className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-3 w-3 rounded-sm opacity-50"
                style={{ background: b.color }}
              />
              {b.label}, {clock(b.start)}–{clock(b.end)}
            </span>
          ))}
        </figcaption>
      )}
      <div className="relative">
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: the slider below does the same with keys */}
        <svg
          ref={box}
          viewBox={`0 0 ${W} ${height}`}
          preserveAspectRatio="none"
          className={`block w-full ${onPick ? 'cursor-pointer' : ''}`}
          style={{ height }}
          role="img"
          aria-labelledby={`${id}-t`}
          onPointerMove={(e) => setOver(time(e))}
          onPointerLeave={() => setOver(null)}
          onClick={(e) => onPick?.(time(e))}
        >
          <title id={`${id}-t`}>{title}</title>
          {[0.25, 0.5, 0.75].map((g) => (
            <line
              key={g}
              x1="0"
              x2={W}
              y1={y(top * g)}
              y2={y(top * g)}
              stroke="#2a2e3a"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {bands.map((b) => (
            <rect
              key={`${b.label}-${b.start}`}
              x={x(b.start)}
              width={Math.max(2, x(b.end) - x(b.start))}
              y="0"
              height={height}
              fill={b.color}
              opacity="0.2"
            />
          ))}
          {cuts.map((c) => (
            <line
              key={c}
              x1={x(c)}
              x2={x(c)}
              y1={height - 8}
              y2={height}
              stroke="#8a91a3"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {series.map((s, i) => (
            <g key={s.label}>
              {i === 0 && series.length === 1 && (
                <path
                  d={`${line(s.values)}L${x(s.values.length - 0.5)} ${height}L${x(0.5)} ${height}Z`}
                  fill={s.color}
                  opacity="0.12"
                />
              )}
              <path
                d={line(s.values)}
                fill="none"
                stroke={s.color}
                strokeWidth="2"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
          {at !== undefined && (
            <line
              x1={x(at)}
              x2={x(at)}
              y1="0"
              y2={height}
              stroke="#eceef4"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {show !== null && (
            <line
              x1={x(show + 0.5)}
              x2={x(show + 0.5)}
              y1="0"
              y2={height}
              stroke="#aab0bf"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {onPick && (
          <input
            type="range"
            aria-label={`${title}: go to a second`}
            min={0}
            max={n - 1}
            value={Math.min(n - 1, Math.floor(at ?? 0))}
            onChange={(e) => onPick(Number(e.target.value))}
            className="sr-only accent-accent2 focus:not-sr-only focus:block focus:w-full"
          />
        )}
        {show !== null && (
          <div
            className="pointer-events-none absolute top-1 z-10 rounded-lg border border-line bg-bg/95 px-2.5 py-1.5 text-xs shadow-card"
            style={
              show / n > 0.6
                ? { right: `${(1 - (show + 0.5) / n) * 100 + 1}%` }
                : { left: `${((show + 0.5) / n) * 100 + 1}%` }
            }
          >
            <div className="font-mono text-ink">{clock(show)}</div>
            {series.map((s) => (
              <div key={s.label} className="whitespace-nowrap text-ink2">
                {s.label}:{' '}
                <span className="font-semibold text-ink">{format(s, s.values[show] ?? 0)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-xs text-ink3" aria-hidden="true">
        {[0, 0.25, 0.5, 0.75, 1].map((q) => (
          <span key={q}>{clock(q * n)}</span>
        ))}
      </div>
      {children}
      <details className="mt-2 text-[13px] text-ink2">
        <summary className="cursor-pointer hover:text-ink">Show as a table</summary>
        <div className="mt-2 max-h-56 overflow-auto rounded-lg border border-line">
          <table className="w-full text-left tabular-nums">
            <thead className="sticky top-0 bg-panel2 text-ink">
              <tr>
                <th className="px-3 py-1.5 font-semibold">Time</th>
                {series.map((s) => (
                  <th key={s.label} className="px-3 py-1.5 font-semibold">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: n }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the row is that second
                <tr key={i} className="border-t border-line">
                  <td className="px-3 py-1 font-mono">{clock(i)}</td>
                  {series.map((s) => (
                    <td key={s.label} className="px-3 py-1">
                      {format(s, s.values[i] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
