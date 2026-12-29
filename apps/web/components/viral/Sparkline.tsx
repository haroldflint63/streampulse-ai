'use client';

/** A small line without axes. The number beside it carries the value. */
export function Sparkline({
  data,
  className = '',
  stroke = '#8b7cff',
}: {
  data: number[];
  className?: string;
  stroke?: string;
}) {
  if (data.length < 2) return <div className={className} />;
  const lo = Math.min(...data);
  const span = Math.max(1, Math.max(...data) - lo);
  const points = data
    .map(
      (v, i) =>
        `${((i / (data.length - 1)) * 100).toFixed(1)},${(30 - ((v - lo) / span) * 28).toFixed(1)}`,
    )
    .join(' ');
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className={className} aria-hidden="true">
      <polyline
        points={points}
        fill="none"
        stroke={stroke}
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
