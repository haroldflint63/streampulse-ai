'use client';
import { Eye, EyeOff, Volume2, VolumeX } from 'lucide-react';
import { type PointerEvent, type RefObject, useEffect, useRef } from 'react';
import { WAVE_RATE, waveform } from '../../lib/studio/files';
import {
  type Clip,
  endOf,
  lengthOf,
  type Media,
  moveClip,
  type Project,
  snap,
  type Track,
  trimClip,
} from '../../lib/studio/project';
import { perSecond, toTimecode } from '../../lib/studio/timecode';
import { type Live, useLiveValue } from './state';

const HEAD = 116;
const ROW = { video: 60, audio: 48 };
const RULER = 30;
const STEPS = [1, 2, 5, 10, 24, 48, 120, 240, 480, 1200, 2400, 7200, 14400];
export const MEDIA_DRAG = 'application/x-streampulse-media';

export interface TimelineProps {
  project: Project;
  media: Media[];
  selected: string | null;
  range: { start: number; end: number } | null;
  zoom: number;
  frame: Live<number>;
  scroller: RefObject<HTMLDivElement | null>;
  onSeek: (frame: number) => void;
  onSelect: (id: string | null) => void;
  /** The key joins the steps of one drag, so they undo together. */
  onChange: (p: Project, key?: string) => void;
  onSettle: () => void;
  onDropMedia: (id: string, track: string, frame: number) => void;
  onDropFiles: (files: File[], track: string, frame: number) => void;
}

export function Timeline(props: TimelineProps) {
  const { project, media, selected, range, zoom, frame, scroller, onSeek, onSelect } = props;
  const drag = useRef<{
    base: Project;
    clip: Clip;
    mode: 'move' | 'start' | 'end';
    x: number;
    moved: boolean;
  } | null>(null);
  const fps = perSecond(project.fps);
  const total = lengthOf(project) + Math.round(fps * 12);
  const width = Math.max(600, total * zoom);
  const step = STEPS.find((s) => s * zoom >= 92) ?? 28800;
  const rows = [...project.tracks.filter((t) => t.kind === 'video')].reverse();
  rows.push(...project.tracks.filter((t) => t.kind === 'audio'));

  const frameAt = (clientX: number) => {
    const box = scroller.current!;
    const x = clientX - box.getBoundingClientRect().left + box.scrollLeft - HEAD;
    return Math.max(0, Math.round(x / zoom));
  };
  const scrub = (e: PointerEvent<HTMLElement>) => {
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId);
    if (e.buttons & 1) onSeek(frameAt(e.clientX));
  };

  const grab = (e: PointerEvent<HTMLElement>, clip: Clip, mode: 'move' | 'start' | 'end') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    onSelect(clip.id);
    drag.current = { base: project, clip, mode, x: e.clientX, moved: false };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientX - d.x) < 3) return;
    d.moved = true;
    const by = Math.round((e.clientX - d.x) / zoom);
    const reach = e.altKey ? 0 : 8 / zoom;
    const at = (f: number) => snap(d.base, f, reach, frame.get(), d.clip.id);
    const m = media.find((x) => x.id === d.clip.asset);
    if (d.mode === 'move') {
      const start = d.clip.start + by;
      const left = at(start);
      const right = at(start + d.clip.length) - d.clip.length;
      const best = left !== start ? left : right;
      const over = document
        .elementsFromPoint(e.clientX, e.clientY)
        .find((x) => x instanceof HTMLElement && x.dataset.track) as HTMLElement | undefined;
      props.onChange(moveClip(d.base, d.clip.id, best, over?.dataset.track), `move-${d.clip.id}`);
    } else {
      const edge = (d.mode === 'start' ? d.clip.start : endOf(d.clip)) + by;
      props.onChange(trimClip(d.base, d.clip.id, d.mode, at(edge), m), `${d.mode}-${d.clip.id}`);
    }
  };
  const drop = () => {
    if (drag.current?.moved) props.onSettle();
    drag.current = null;
  };

  return (
    <div
      ref={scroller}
      className="relative h-full overflow-auto bg-bg [scrollbar-color:#2a2e3a_transparent]"
    >
      <div style={{ width: width + HEAD }} className="relative min-h-full">
        <div className="sticky top-0 z-20 flex" style={{ height: RULER }}>
          <div
            className="sticky left-0 z-10 shrink-0 border-b border-r border-line bg-panel"
            style={{ width: HEAD }}
          />
          <div
            className="relative grow cursor-ew-resize touch-none border-b border-line bg-panel"
            onPointerDown={scrub}
            onPointerMove={scrub}
          >
            {Array.from({ length: Math.ceil(total / step) }, (_, i) => i * step).map((f) => (
              <span
                key={f}
                className="absolute top-0 h-full select-none border-l border-line pl-1.5 pt-1 font-mono text-[11px] leading-none text-ink3"
                style={{ left: f * zoom }}
              >
                {toTimecode(f, project.fps)}
              </span>
            ))}
            {range && (
              <span
                className="absolute bottom-0 h-1.5 bg-accent2"
                style={{ left: range.start * zoom, width: (range.end - range.start) * zoom }}
              />
            )}
            {project.markers.map((m) => (
              <button
                key={`${m.frame}-${m.name}`}
                type="button"
                title={m.name || 'Marker'}
                aria-label={`Marker ${m.name}, ${toTimecode(m.frame, project.fps)}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onSeek(m.frame)}
                className="absolute bottom-0 h-3.5 w-3 -translate-x-1/2"
                style={{
                  left: m.frame * zoom,
                  background: m.color,
                  clipPath: 'polygon(0 0,100% 0,100% 60%,50% 100%,0 60%)',
                }}
              />
            ))}
          </div>
        </div>
        {rows.map((t) => (
          <Row
            key={t.id}
            track={t}
            height={ROW[t.kind]}
            onMute={() =>
              props.onChange({
                ...project,
                tracks: project.tracks.map((x) => (x.id === t.id ? { ...x, muted: !x.muted } : x)),
              })
            }
            onEmpty={(e) => {
              onSelect(null);
              onSeek(frameAt(e.clientX));
            }}
            onDrop={(e) => {
              const id = e.dataTransfer.getData(MEDIA_DRAG);
              const at = snap(project, frameAt(e.clientX), 8 / zoom, frame.get());
              if (id) props.onDropMedia(id, t.id, at);
              else if (e.dataTransfer.files.length)
                props.onDropFiles([...e.dataTransfer.files], t.id, at);
            }}
          >
            {t.clips.map((c) => (
              <Block
                key={c.id}
                clip={c}
                media={media.find((m) => m.id === c.asset)}
                kind={t.kind}
                fps={fps}
                zoom={zoom}
                height={ROW[t.kind] - 8}
                selected={c.id === selected}
                label={toTimecode(c.start, project.fps)}
                onGrab={grab}
                onMove={move}
                onDrop={drop}
                onSelect={() => onSelect(c.id)}
              />
            ))}
          </Row>
        ))}
        <Playhead frame={frame} zoom={zoom} scroller={scroller} />
      </div>
    </div>
  );
}

function Row({
  track: t,
  height,
  children,
  onMute,
  onEmpty,
  onDrop,
}: {
  track: Track;
  height: number;
  children: React.ReactNode;
  onMute: () => void;
  onEmpty: (e: PointerEvent) => void;
  onDrop: (e: React.DragEvent) => void;
}) {
  const Icon = t.kind === 'video' ? (t.muted ? EyeOff : Eye) : t.muted ? VolumeX : Volume2;
  const what = t.kind === 'video' ? (t.muted ? 'Show' : 'Hide') : t.muted ? 'Unmute' : 'Mute';
  return (
    <div className="flex border-b border-line" style={{ height }}>
      <div
        className="sticky left-0 z-10 flex shrink-0 items-center justify-between gap-1 border-r border-line bg-panel pl-3 pr-1.5"
        style={{ width: HEAD }}
      >
        <span className="truncate text-xs text-ink2">{t.name || t.id}</span>
        <button
          type="button"
          onClick={onMute}
          aria-label={`${what} ${t.name || t.id}`}
          title={what}
          className={`grid h-8 w-8 shrink-0 place-items-center rounded-md hover:bg-panel2 ${t.muted ? 'text-warn' : 'text-ink3'}`}
        >
          <Icon size={15} />
        </button>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: clips are buttons, and the library has an Add button */}
      <div
        data-track={t.id}
        className={`relative grow ${t.muted ? 'opacity-40' : ''}`}
        onPointerDown={(e) => e.target === e.currentTarget && onEmpty(e)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          onDrop(e);
        }}
      >
        {children}
      </div>
    </div>
  );
}

const LOOK = {
  media: 'border-[#4a4f62] bg-[#232733]',
  text: 'border-accent/60 bg-accent/25',
  color: 'border-[#4a4f62] bg-panel2',
} as const;

function Block({
  clip: c,
  media,
  kind,
  fps,
  zoom,
  height,
  selected,
  label,
  onGrab,
  onMove,
  onDrop,
  onSelect,
}: {
  clip: Clip;
  media?: Media;
  kind: 'video' | 'audio';
  fps: number;
  zoom: number;
  height: number;
  selected: boolean;
  label: string;
  onGrab: (e: PointerEvent<HTMLElement>, c: Clip, mode: 'move' | 'start' | 'end') => void;
  onMove: (e: PointerEvent<HTMLElement>) => void;
  onDrop: () => void;
  onSelect: () => void;
}) {
  const name =
    c.kind === 'text'
      ? c.text?.text || 'Text'
      : c.kind === 'color'
        ? 'Color'
        : (media?.name ?? 'Missing file');
  const width = Math.max(3, c.length * zoom);
  const touched = Object.keys(c.effects).length > 0;
  return (
    <div
      className={`absolute top-1 overflow-hidden rounded-md border ${LOOK[c.kind]} ${selected ? 'z-10 !border-accent2 ring-1 ring-accent2' : ''} ${c.kind === 'media' && !media ? '!border-bad' : ''}`}
      style={{
        left: c.start * zoom,
        width,
        height,
        background: c.kind === 'color' ? c.color : undefined,
      }}
    >
      {c.kind === 'media' && media && (
        <Picture
          clip={c}
          media={media}
          fps={fps}
          width={width}
          height={height}
          strip={kind === 'video'}
        />
      )}
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`${name}, from ${label}`}
        className="absolute inset-0 cursor-grab touch-none select-none text-left focus-visible:outline-offset-[-2px] active:cursor-grabbing"
        onPointerDown={(e) => onGrab(e, c, 'move')}
        onPointerMove={onMove}
        onPointerUp={onDrop}
        onPointerCancel={onDrop}
        onClick={onSelect}
      >
        {width > 34 && (
          <span className="absolute left-0 top-0 max-w-full truncate rounded-br bg-black/65 px-1.5 py-0.5 text-[11px] leading-tight text-ink">
            {name}
            {c.speed !== 1 && <span className="ml-1.5 text-accent2">{c.speed}×</span>}
            {touched && <span className="ml-1.5 text-accent">fx</span>}
          </span>
        )}
      </button>
      {width > 18 &&
        (['start', 'end'] as const).map((side) => (
          <span
            key={side}
            aria-hidden="true"
            className={`absolute inset-y-0 w-2 cursor-ew-resize touch-none bg-white/0 hover:bg-accent2/70 ${side === 'start' ? 'left-0' : 'right-0'}`}
            onPointerDown={(e) => onGrab(e, c, side)}
            onPointerMove={onMove}
            onPointerUp={onDrop}
            onPointerCancel={onDrop}
          />
        ))}
    </div>
  );
}

const strips = new Map<string, Promise<HTMLImageElement | null>>();
/** Sixty small pictures in a row, made by the media service. Local files have none. */
function stripOf(m: Media): Promise<HTMLImageElement | null> {
  const url =
    m.id === 'sample' || m.id === 'sample-damaged'
      ? '/demo/strip.jpg'
      : m.remote
        ? m.url.replace(/files\/proxy\.mp4$/, 'files/strip.jpg')
        : null;
  if (!url) return Promise.resolve(null);
  let p = strips.get(url);
  if (!p) {
    p = new Promise((resolve) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => resolve(null);
      i.src = url;
    });
    strips.set(url, p);
  }
  return p;
}

/** Small pictures and the sound's outline, drawn on one canvas for each clip. */
function Picture({
  clip: c,
  media: m,
  fps,
  width,
  height,
  strip,
}: {
  clip: Clip;
  media: Media;
  fps: number;
  width: number;
  height: number;
  strip: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = Math.min(4096, Math.round(width));
  useEffect(() => {
    let on = true;
    void Promise.all([strip ? stripOf(m) : null, m.audio ? waveform(m) : null]).then(
      ([image, peaks]) => {
        const g = on && ref.current?.getContext('2d');
        if (!g) return;
        g.clearRect(0, 0, w, height);
        const from = (c.source_in * m.fps.den) / m.fps.num;
        const seconds = (c.length / fps) * c.speed;
        const duration = (m.frames * m.fps.den) / m.fps.num;
        if (image) {
          const tile = image.width / 60;
          const show = (tile * height) / image.height;
          for (let x = 0; x < w; x += show) {
            const t = from + ((x + show / 2) / w) * seconds;
            const n = Math.min(59, Math.max(0, Math.floor((t / duration) * 60)));
            g.drawImage(image, n * tile, 0, tile, image.height, x, 0, show, height);
          }
        }
        if (peaks) {
          const h = strip ? height * 0.38 : height * 0.8;
          if (strip) {
            g.fillStyle = 'rgba(11,12,16,0.55)';
            g.fillRect(0, height - h, w, h);
          }
          g.fillStyle = strip ? 'rgba(74,168,255,0.9)' : '#4aa8ff';
          for (let x = 0; x < w; x += 2) {
            const a = Math.floor((from + (x / w) * seconds) * WAVE_RATE);
            const b = Math.max(a + 1, Math.floor((from + ((x + 2) / w) * seconds) * WAVE_RATE));
            let top = 0;
            for (let i = a; i < b; i++) top = Math.max(top, peaks[i] ?? 0);
            const bar = Math.max(1, Math.min(1, top * c.volume) * h);
            g.fillRect(x, strip ? height - bar : (height - bar) / 2, 1.4, bar);
          }
        }
      },
    );
    return () => {
      on = false;
    };
  }, [c.source_in, c.length, c.speed, c.volume, m, fps, w, height, strip]);
  return <canvas ref={ref} width={w} height={height} className="absolute inset-0 h-full w-full" />;
}

function Playhead({
  frame,
  zoom,
  scroller,
}: {
  frame: Live<number>;
  zoom: number;
  scroller: RefObject<HTMLDivElement | null>;
}) {
  const at = useLiveValue(frame);
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const x = at * zoom;
    const room = box.clientWidth - HEAD;
    if (x < box.scrollLeft || x > box.scrollLeft + room - 24)
      box.scrollLeft = Math.max(0, x - room * 0.2);
  }, [at, zoom, scroller]);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 z-[15] w-px bg-bad"
      style={{ left: HEAD + at * zoom }}
    >
      <div
        className="sticky top-0 z-30 h-3 w-3 -translate-x-1/2 bg-bad"
        style={{ clipPath: 'polygon(0 0,100% 0,50% 100%)' }}
      />
    </div>
  );
}
