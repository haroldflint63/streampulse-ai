import type { ReactNode } from 'react';
import { ModeDot } from './shell/ModeBadge';

/** Says where recorded or simulated results come from. */
export function Provenance({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p className={`flex items-start gap-2 text-[13px] leading-snug text-ink2 ${className}`}>
      <span className="mt-1.5">
        <ModeDot mode="SIMULATION" />
      </span>
      <span>{children}</span>
    </p>
  );
}
