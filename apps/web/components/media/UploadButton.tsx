'use client';
import { Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Asset } from '../../lib/media';
import { sendFile } from '../../lib/studio/library';
import { Button } from '../ui';
import { Bar } from './JobProgress';

/** Sends one of your own files to the media service and waits until it is ready. */
export function UploadButton({
  onReady,
  limitMb,
}: {
  onReady: (a: Asset) => void;
  limitMb: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState<{ share: number; note: string } | null>(null);
  const [error, setError] = useState('');
  const send = async (file: File) => {
    setError('');
    if (file.size > limitMb * 1_048_576) return setError(`The limit is ${limitMb} MB.`);
    setNow({ share: 0, note: 'Uploading' });
    try {
      onReady(await sendFile(file, (share, note) => setNow({ share, note })));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The upload failed.');
    }
    setNow(null);
  };
  return (
    <div className="space-y-2">
      <input
        ref={input}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void send(f);
        }}
      />
      <Button disabled={now !== null} onClick={() => input.current?.click()}>
        <Upload size={16} aria-hidden="true" /> {now ? now.note : 'Upload a video'}
      </Button>
      {now && <Bar share={now.share} label="Upload" />}
      {error && (
        <p role="alert" className="text-[13px] text-bad">
          {error}
        </p>
      )}
      <p className="text-xs text-ink3">Only files you own or are allowed to use.</p>
    </div>
  );
}
