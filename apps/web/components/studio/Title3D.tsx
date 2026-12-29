'use client';
import { Box, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { follow, type Job, jobFile, submit } from '../../lib/media';
import { sendUrl } from '../../lib/studio/library';
import type { Rate } from '../../lib/studio/timecode';
import { JobProgress } from '../media/JobProgress';
import { Button, Failed } from '../ui';

/** The green that the title stands on, and that the clip's key then removes. */
export const SCREEN = '#00b140';
const field = 'mt-1 min-h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-ink';

/** Asks the media service to draw a title in Blender, and hands back its asset. */
export function Title3D({
  fps,
  onReady,
  onClose,
}: {
  fps: Rate;
  onReady: (assetId: string) => Promise<void>;
  onClose: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const gone = useRef(false);
  const [text, setText] = useState('SINTEL');
  const [metal, setMetal] = useState('gold');
  const [seconds, setSeconds] = useState(2);
  const [height, setHeight] = useState(540);
  const [job, setJob] = useState<Job | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const busy = note !== '';
  useEffect(() => {
    gone.current = false;
    box.current?.showModal();
    return () => {
      gone.current = true;
    };
  }, []);
  const draw = async () => {
    setError('');
    setNote('Drawing');
    try {
      const params = { text: text.trim(), metal, seconds, height, fps, background: SCREEN };
      const done = await follow((await submit('title3d', params)).id, setJob);
      if (done.state !== 'done') throw new Error(done.error || 'The drawing stopped.');
      setNote('Adding');
      const asset = await sendUrl(jobFile(done, 'video.mp4'), `${params.text}-3d.mp4`);
      if (gone.current) return;
      await onReady(asset.id);
      box.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The title could not be drawn.');
    }
    setNote('');
  };
  return (
    <dialog
      ref={box}
      onClose={onClose}
      aria-label="3D title"
      className="m-auto w-[min(440px,94vw)] rounded-2xl border border-line bg-panel p-0 text-ink backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h2 className="font-semibold">3D title</h2>
        <Button small look="quiet" aria-label="Close" onClick={() => box.current?.close()}>
          <X size={18} />
        </Button>
      </div>
      <form
        className="space-y-4 p-5 text-[13px] text-ink2"
        onSubmit={(e) => {
          e.preventDefault();
          void draw();
        }}
      >
        <label className="block">
          Words
          <input
            value={text}
            maxLength={40}
            required
            pattern=".*\S.*"
            onChange={(e) => setText(e.target.value)}
            className={field}
          />
        </label>
        <div className="grid grid-cols-3 gap-3">
          <label>
            Metal
            <select value={metal} onChange={(e) => setMetal(e.target.value)} className={field}>
              <option value="gold">Gold</option>
              <option value="steel">Steel</option>
              <option value="copper">Copper</option>
            </select>
          </label>
          <label>
            Seconds
            <input
              type="number"
              min={0.5}
              max={6}
              step={0.5}
              value={seconds}
              onChange={(e) => setSeconds(Number(e.target.value))}
              className={field}
            />
          </label>
          <label>
            Height
            <select
              value={height}
              onChange={(e) => setHeight(Number(e.target.value))}
              className={field}
            >
              {[360, 540, 720, 1080].map((h) => (
                <option key={h} value={h}>
                  {h}p
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="leading-relaxed">
          Blender draws every frame on the media service. This can take seconds for each frame. The
          green behind the letters is removed on the timeline.
        </p>
        {error && <Failed>{error}</Failed>}
        {job && busy && <JobProgress job={job} />}
        <Button type="submit" look="main" disabled={busy}>
          <Box size={16} aria-hidden="true" /> {note || 'Draw the title'}
        </Button>
      </form>
    </dialog>
  );
}
