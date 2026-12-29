'use client';
import {
  Box,
  Captions,
  FileVideo,
  Plus,
  RectangleHorizontal,
  SquareDashedBottom,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { useRef } from 'react';
import type { Media, TextSpec } from '../../lib/studio/project';
import { perSecond, rateLabel } from '../../lib/studio/timecode';
import { Button, clock } from '../ui';
import { MEDIA_DRAG } from './Timeline';

const TITLES: Array<{ style: TextSpec['style'] | 'color'; label: string; icon: typeof Type }> = [
  { style: 'title', label: 'Title', icon: Type },
  { style: 'lower_third', label: 'Lower third', icon: SquareDashedBottom },
  { style: 'caption', label: 'Caption', icon: Captions },
  { style: 'color', label: 'Solid color', icon: RectangleHorizontal },
];

export function Library({
  media,
  busy,
  onAdd,
  onText,
  onTitle3D,
  onFiles,
  onForget,
}: {
  media: Media[];
  busy: string;
  onAdd: (m: Media) => void;
  onText: (kind: TextSpec['style'] | 'color') => void;
  /** Missing when the media service has no Blender. */
  onTitle3D?: () => void;
  onFiles: (files: File[]) => void;
  onForget: (m: Media) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="p-3">
      <input
        ref={input}
        type="file"
        multiple
        accept="video/*,audio/*"
        className="hidden"
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      <Button className="w-full" disabled={busy !== ''} onClick={() => input.current?.click()}>
        <Upload size={16} aria-hidden="true" /> {busy || 'Open your files'}
      </Button>
      <p className="mt-2 text-xs leading-snug text-ink3">
        They stay on this computer. Use only files you may use.
      </p>
      <h3 className="mb-1.5 mt-5 text-[13px] font-semibold">Media</h3>
      <ul className="space-y-1">
        {media.map((m) => (
          <li
            key={m.id}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(MEDIA_DRAG, m.id);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            className="group flex cursor-grab items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-panel2"
          >
            <FileVideo size={16} className="shrink-0 text-ink3" aria-hidden="true" />
            <span className="min-w-0 grow">
              <span className="block truncate text-[13px]">{m.name}</span>
              <span className="block text-xs text-ink3">
                {clock(m.frames / perSecond(m.fps))}
                {m.width > 0 && ` · ${rateLabel(m.fps)} fps`}
              </span>
            </span>
            {m.id.startsWith('local-') && (
              <button
                type="button"
                aria-label={`Remove ${m.name}`}
                title="Remove"
                onClick={() => onForget(m)}
                className="grid h-8 w-7 place-items-center rounded text-ink3 opacity-0 hover:text-bad focus:opacity-100 group-hover:opacity-100"
              >
                <Trash2 size={14} />
              </button>
            )}
            <button
              type="button"
              aria-label={`Add ${m.name} to the timeline`}
              title="Add to the timeline"
              onClick={() => onAdd(m)}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-line text-ink2 hover:border-ink3 hover:text-ink"
            >
              <Plus size={15} />
            </button>
          </li>
        ))}
      </ul>
      <h3 className="mb-1.5 mt-5 text-[13px] font-semibold">Titles and color</h3>
      <div className="grid grid-cols-2 gap-1.5">
        {TITLES.map((t) => (
          <button
            key={t.style}
            type="button"
            onClick={() => onText(t.style)}
            className="flex min-h-14 flex-col items-center justify-center gap-1 rounded-lg border border-line text-xs text-ink2 hover:border-ink3 hover:text-ink"
          >
            <t.icon size={17} aria-hidden="true" /> {t.label}
          </button>
        ))}
      </div>
      {onTitle3D && (
        <Button small className="mt-2 w-full" onClick={onTitle3D}>
          <Box size={15} aria-hidden="true" /> 3D title
        </Button>
      )}
    </div>
  );
}
