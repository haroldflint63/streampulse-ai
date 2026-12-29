import type { Job } from '../../lib/media';
import { Tag, type Tone } from '../ui';

export const STATE: Record<string, { label: string; tone: Tone }> = {
  queued: { label: 'Waiting', tone: 'plain' },
  running: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'plain' },
};

export function Bar({ share, label }: { share: number; label: string }) {
  const value = Math.round(Math.min(1, Math.max(0, share)) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-1.5 overflow-hidden rounded-full bg-panel2"
    >
      <div
        className="h-full rounded-full bg-accent2 transition-[width] duration-300"
        style={{ width: `${value}%` }}
      />
    </div>
  );
}

export function JobProgress({ job }: { job: Job }) {
  const s = STATE[job.state]!;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="font-semibold">{job.title}</span>
        <Tag tone={s.tone}>{s.label}</Tag>
      </div>
      <Bar share={job.state === 'done' ? 1 : job.progress} label={job.title} />
      <p className="text-[13px] text-ink2" aria-live="polite">
        {job.error ||
          [
            job.note,
            job.worker && `on ${job.worker}`,
            job.attempts > 1 && `attempt ${job.attempts}`,
            job.seconds_left != null && `about ${Math.ceil(job.seconds_left)} s left`,
          ]
            .filter(Boolean)
            .join(' · ')}
      </p>
    </div>
  );
}
