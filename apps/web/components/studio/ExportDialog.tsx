'use client';
import { Download, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { download } from '../../lib/files';
import {
  call,
  follow,
  type Job,
  jobFile,
  mediaToken,
  mediaUrl,
  type useMedia,
} from '../../lib/media';
import { onService, renderOnService } from '../../lib/studio/library';
import type { Player } from '../../lib/studio/player';
import type { NamedLut } from '../../lib/studio/presets';
import { lengthOf, type Media, type Project } from '../../lib/studio/project';
import { perSecond, toTimecode } from '../../lib/studio/timecode';
import { Bar, JobProgress } from '../media/JobProgress';
import { ServiceNote } from '../media/ServiceNote';
import { Button, buttonClass, Failed } from '../ui';

const fileName = (p: Project) => p.name.replace(/[^\w -]+/g, '').trim() || 'video';

async function sendLuts(project: Project, luts: NamedLut[]): Promise<Project> {
  const used = new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.effects.lut)));
  const ids = new Map<string, string>();
  for (const l of luts.filter((x) => used.has(x.id))) {
    const form = new FormData();
    form.append('file', new File([l.text], `${l.id}.cube`));
    const token = mediaToken.get();
    const res = await fetch(mediaUrl('/luts'), {
      method: 'POST',
      body: form,
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
    if (!res.ok) throw new Error(`${l.name} was not accepted.`);
    ids.set(l.id, ((await res.json()) as { id: string }).id);
  }
  return {
    ...project,
    tracks: project.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) =>
        c.effects.lut
          ? { ...c, effects: { ...c.effects, lut: ids.get(c.effects.lut) ?? c.effects.lut } }
          : c,
      ),
    })),
  };
}

export function ExportDialog({
  project,
  media,
  luts,
  player,
  range,
  service,
  onClose,
}: {
  project: Project;
  media: Media[];
  luts: NamedLut[];
  player: Player;
  range: { start: number; end: number } | null;
  service: ReturnType<typeof useMedia>;
  onClose: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const stop = useRef<AbortController | null>(null);
  const [share, setShare] = useState<number | null>(null);
  const [made, setMade] = useState<{ url: string; name: string } | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [height, setHeight] = useState(project.height);
  const [quality, setQuality] = useState('high');
  const length = lengthOf(project);
  const part = range ?? { start: 0, end: length };
  const seconds = (part.end - part.start) / perSecond(project.fps);
  const busy = share !== null || note !== '' || job?.state === 'queued' || job?.state === 'running';

  useEffect(() => {
    box.current?.showModal();
    return () => stop.current?.abort();
  }, []);
  useEffect(() => () => void (made && URL.revokeObjectURL(made.url)), [made]);

  const record = async () => {
    setError('');
    setMade(null);
    setShare(0);
    stop.current = new AbortController();
    try {
      const { blob, type } = await player.record(part, setShare, stop.current.signal);
      setMade({
        url: URL.createObjectURL(blob),
        name: `${fileName(project)}.${type.includes('mp4') ? 'mp4' : 'webm'}`,
      });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError'))
        setError(e instanceof Error ? e.message : 'The recording failed.');
    }
    setShare(null);
  };
  const render = async () => {
    setError('');
    setJob(null);
    try {
      setNote('Sending files');
      const sent = await onService(await sendLuts(project, luts), media, (_, n) => setNote(n));
      const begun = await renderOnService(sent.project, {
        height: height === project.height ? null : height,
        quality,
        first: part.start,
        last: part.end,
      });
      setNote('');
      stop.current = new AbortController();
      const done = await follow(begun.id, setJob, stop.current.signal);
      if (done.state === 'failed') setError(done.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The render failed.');
    }
    setNote('');
  };

  const select =
    'mt-1 block min-h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-ink';
  return (
    <dialog
      ref={box}
      onClose={onClose}
      onCancel={(e) => busy && share !== null && e.preventDefault()}
      aria-label="Export"
      className="m-auto w-[min(560px,94vw)] rounded-2xl border border-line bg-panel p-0 text-ink backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h2 className="font-semibold">Export</h2>
        <Button small look="quiet" aria-label="Close" onClick={() => box.current?.close()}>
          <X size={18} />
        </Button>
      </div>
      <div className="space-y-6 p-5">
        <p className="text-sm text-ink2">
          {range ? 'The marked range' : 'The whole timeline'}, {seconds.toFixed(1)} s, from{' '}
          <span className="font-mono text-[13px]">{toTimecode(part.start, project.fps)}</span> to{' '}
          <span className="font-mono text-[13px]">{toTimecode(part.end, project.fps)}</span>.
        </p>
        {error && <Failed>{error}</Failed>}
        <section>
          <h3 className="text-[15px] font-semibold">Record in this browser</h3>
          <p className="mt-1 text-sm leading-relaxed text-ink2">
            Plays the timeline once and records it, so it takes {seconds.toFixed(0)} s. Keep this
            tab visible. A slow computer may skip frames.
          </p>
          <div className="mt-3 space-y-3">
            {share !== null ? (
              <>
                <Bar share={share} label="Recording" />
                <Button onClick={() => stop.current?.abort()}>Stop</Button>
              </>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  look={made ? 'plain' : 'main'}
                  disabled={busy || length === 0}
                  onClick={() => void record()}
                >
                  {made ? 'Record again' : 'Record'}
                </Button>
                {made && (
                  <a href={made.url} download={made.name} className={buttonClass('main')}>
                    <Download size={16} aria-hidden="true" /> {made.name}
                  </a>
                )}
              </div>
            )}
          </div>
        </section>
        <section className="border-t border-line pt-5">
          <h3 className="text-[15px] font-semibold">Render every frame exactly</h3>
          <p className="mt-1 text-sm leading-relaxed text-ink2">
            The media service draws each frame from the original files with the same effects.
          </p>
          <div className="mt-3 space-y-3">
            <ServiceNote service={service} need="An exact render" />
            {service.ready && (
              <>
                <div className="grid grid-cols-2 gap-3 text-[13px] text-ink2">
                  <label>
                    Picture height
                    <select
                      value={height}
                      onChange={(e) => setHeight(Number(e.target.value))}
                      className={select}
                    >
                      {[...new Set([project.height, 480, 720, 1080, 2160])].map((h) => (
                        <option key={h} value={h}>
                          {h}p
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Quality
                    <select
                      value={quality}
                      onChange={(e) => setQuality(e.target.value)}
                      className={select}
                    >
                      <option value="high">High</option>
                      <option value="standard">Standard</option>
                      <option value="small">Small file</option>
                    </select>
                  </label>
                </div>
                {job && <JobProgress job={job} />}
                <div className="flex flex-wrap gap-2">
                  {job?.state === 'done' ? (
                    <a href={jobFile(job, 'video.mp4', true)} className={buttonClass('main')}>
                      <Download size={16} aria-hidden="true" /> Download the video
                    </a>
                  ) : (
                    <Button
                      look="main"
                      disabled={busy || length === 0}
                      onClick={() => void render()}
                    >
                      {note || 'Render'}
                    </Button>
                  )}
                  {job && (job.state === 'queued' || job.state === 'running') && (
                    <Button onClick={() => void call(`/jobs/${job.id}/cancel`, { method: 'POST' })}>
                      Cancel
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
        </section>
        <section className="flex flex-wrap gap-2 border-t border-line pt-5">
          <Button
            small
            onClick={async () => {
              const picture = await player.picture();
              if (picture) download(`${fileName(project)}-frame-${player.frame}.png`, picture);
            }}
          >
            <Download size={14} aria-hidden="true" /> This frame as PNG
          </Button>
        </section>
      </div>
    </dialog>
  );
}
