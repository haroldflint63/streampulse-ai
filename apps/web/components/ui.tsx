import type { ButtonHTMLAttributes, ReactNode } from 'react';

export function Page({
  title,
  lead,
  actions,
  children,
  wide,
}: {
  title: string;
  lead?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      className={`mx-auto px-4 pb-16 pt-6 sm:px-6 lg:px-8 ${wide ? 'max-w-[1700px]' : 'max-w-[1280px]'}`}
    >
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-3xl">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
          {lead && <p className="mt-2 text-[15px] leading-relaxed text-ink2">{lead}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export function Panel({
  title,
  note,
  actions,
  children,
  className = '',
  flush,
}: {
  title?: string;
  note?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Leaves out the padding, for lists and pictures that touch the edge. */
  flush?: boolean;
}) {
  return (
    <section
      className={`min-w-0 overflow-hidden rounded-xl border border-line bg-panel ${className}`}
    >
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold">{title}</h2>
            {note && <p className="mt-0.5 text-[13px] leading-snug text-ink2">{note}</p>}
          </div>
          {actions}
        </div>
      )}
      <div className={flush ? '' : 'p-4 sm:p-5'}>{children}</div>
    </section>
  );
}

const LOOK = {
  main: 'bg-accent text-bg hover:bg-[#a094ff]',
  plain: 'border border-line bg-panel2 text-ink hover:border-ink3',
  quiet: 'text-ink2 hover:bg-panel2 hover:text-ink',
  danger: 'border border-bad/50 text-bad hover:bg-bad/10',
} as const;

export const buttonClass = (look: keyof typeof LOOK = 'plain', small = false) =>
  `inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${
    small ? 'min-h-8 px-2.5 text-[13px]' : 'min-h-10 px-4 text-sm'
  } ${LOOK[look]}`;

export function Button({
  look = 'plain',
  small,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof LOOK; small?: boolean }) {
  return <button type="button" className={`${buttonClass(look, small)} ${className}`} {...rest} />;
}

export function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-line bg-panel px-4 py-3.5">
      <div className="text-[13px] text-ink2">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
      {note && <div className="mt-1 text-xs leading-snug text-ink3">{note}</div>}
    </div>
  );
}

const TONE = {
  good: 'border-good/40 text-good',
  warn: 'border-warn/40 text-warn',
  bad: 'border-bad/40 text-bad',
  info: 'border-accent2/40 text-accent2',
  plain: 'border-line text-ink2',
} as const;
export type Tone = keyof typeof TONE;

export function Tag({ tone = 'plain', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-semibold ${TONE[tone]}`}
    >
      {children}
    </span>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <p className="font-semibold">{title}</p>
      {children && (
        <div className="mt-1.5 max-w-md text-sm leading-relaxed text-ink2">{children}</div>
      )}
    </div>
  );
}

export const Skeleton = ({ className = 'h-24' }: { className?: string }) => (
  <div aria-hidden="true" className={`animate-pulse rounded-xl bg-panel2/70 ${className}`} />
);

export function Failed({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-bad/40 bg-bad/5 p-4 text-sm text-ink">
      {children}
      {retry && (
        <Button small className="ml-3" onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ id: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="inline-flex flex-wrap rounded-lg border border-line bg-bg p-0.5">
      <legend className="sr-only">{label}</legend>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
          className={`min-h-8 rounded-md px-3 text-[13px] font-semibold transition ${
            o.id === value ? 'bg-panel2 text-ink' : 'text-ink2 hover:text-ink'
          }`}
        >
          {o.label}
        </button>
      ))}
    </fieldset>
  );
}

export const clock = (s: number): string => {
  const t = Math.max(0, s);
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
};
export const minutes = (m: number): string =>
  m < 1.5 ? `${Math.round(m * 60)} s` : `${Math.round(m)} min`;
export const pct = (x: number, digits = 0): string => `${(x * 100).toFixed(digits)}%`;
