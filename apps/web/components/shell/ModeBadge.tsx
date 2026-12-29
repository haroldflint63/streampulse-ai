'use client';
import type { DataMode } from '@streampulse/shared';
import Link from 'next/link';
import { MODE_TEXT, useLive } from '../../lib/live';

const DOT: Record<DataMode, string> = {
  LIVE: 'bg-good',
  SIMULATION: 'bg-warn',
  OFFLINE: 'bg-ink3',
};

export const ModeDot = ({ mode }: { mode: DataMode }) => (
  <span aria-hidden="true" className={`block h-2 w-2 shrink-0 rounded-full ${DOT[mode]}`} />
);

/** Always on screen, so nobody can mistake invented viewers for real ones. */
export function ModeBadge() {
  const { mode } = useLive();
  return (
    <Link
      href="/live"
      title={MODE_TEXT[mode].means}
      className="inline-flex min-h-8 items-center gap-2 rounded-lg border border-line bg-panel px-2.5 text-[13px] font-semibold text-ink hover:border-ink3"
    >
      <ModeDot mode={mode} />
      <span className="sr-only">Viewer numbers: </span>
      {MODE_TEXT[mode].label}
    </Link>
  );
}

export function ModeNote({ className = '' }: { className?: string }) {
  const { mode } = useLive();
  return (
    <p className={`flex items-start gap-2 text-[13px] leading-snug text-ink2 ${className}`}>
      <span className="mt-1.5">
        <ModeDot mode={mode} />
      </span>
      <span>
        <strong className="font-semibold text-ink">{MODE_TEXT[mode].label}.</strong>{' '}
        {MODE_TEXT[mode].means}
      </span>
    </p>
  );
}
