'use client';
import { useState } from 'react';
import { mediaToken, type useMedia } from '../../lib/media';
import { Button, Failed } from '../ui';

type Service = ReturnType<typeof useMedia>;

/** Says what is missing for real processing, or asks for the access token when one is needed. */
export function ServiceNote({ service, need }: { service: Service; need: string }) {
  const [token, setToken] = useState('');
  const [saved, setSaved] = useState(false);
  if (service.state === 'none')
    return (
      <p className="text-[13px] leading-relaxed text-ink2">
        {need} needs the media service, which this site is not connected to. Run{' '}
        <code className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-xs">docker compose up</code>{' '}
        from the repository to use your own files.
      </p>
    );
  if (service.state === 'down')
    return (
      <Failed retry={() => void service.refresh()}>The media service is not answering.</Failed>
    );
  if (service.ready && service.can?.token && !mediaToken.get() && !saved)
    return (
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          mediaToken.set(token.trim());
          setSaved(true);
        }}
      >
        <label className="grow text-[13px] text-ink2">
          Access token, kept in this tab only
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className="mt-1 block min-h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-ink"
          />
        </label>
        <Button type="submit">Use it</Button>
      </form>
    );
  return null;
}
