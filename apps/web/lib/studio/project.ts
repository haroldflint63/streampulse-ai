import type { Effects } from '@streampulse/effects';
import { z } from 'zod';
import { perSecond, type Rate } from './timecode';

/**
 * The timeline. services/media/streampulse_media/project.py reads the same document.
 * Nothing here ever changes a media file. Every function returns a new project.
 */
const id = z.string().regex(/^[\w-]{1,40}$/);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const pair = z.tuple([z.number(), z.number()]);

export const TextSpec = z.object({
  style: z.enum(['title', 'lower_third', 'caption']).default('title'),
  text: z.string().max(300),
  sub: z.string().max(300).default(''),
  color: color.default('#ffffff'),
  accent: color.default('#7c6cff'),
  size: z.number().min(0.3).max(3).default(1),
  y: z.number().min(0).max(1).nullable().default(null),
  animate: z.enum(['none', 'fade', 'slide']).default('fade'),
});
const Placement = z.object({
  crop: z.tuple([z.number(), z.number(), z.number(), z.number()]).default([0, 0, 1, 1]),
  position: pair.default([0.5, 0.5]),
  scale: z.number().min(0.05).max(8).default(1),
  angle: z.number().min(-6.3).max(6.3).default(0),
  cover: z.boolean().default(false),
});
const PLACED = { crop: [0, 0, 1, 1], position: [0.5, 0.5], scale: 1, angle: 0, cover: false } as {
  crop: [number, number, number, number];
  position: [number, number];
  scale: number;
  angle: number;
  cover: boolean;
};
const Clip = z.object({
  id,
  kind: z.enum(['media', 'text', 'color']).default('media'),
  asset: id.nullable().default(null),
  start: z.number().int().min(0),
  length: z.number().int().positive(),
  /** First frame, counted in the source's own rate. */
  source_in: z.number().int().min(0).default(0),
  speed: z.number().min(0.1).max(8).default(1),
  volume: z.number().min(0).max(4).default(1),
  opacity: z.number().min(0).max(1).default(1),
  effects: z.record(z.string(), z.unknown()).default({}),
  placement: Placement.default(PLACED),
  text: TextSpec.nullable().default(null),
  color: color.default('#000000'),
});
const Track = z.object({
  id,
  kind: z.enum(['video', 'audio']),
  name: z.string().max(60).default(''),
  muted: z.boolean().default(false),
  clips: z.array(Clip).max(500).default([]),
});
const Marker = z.object({
  frame: z.number().int().min(0),
  name: z.string().max(120).default(''),
  color: color.default('#7c6cff'),
});
export const ProjectDoc = z.object({
  version: z.literal(1).default(1),
  name: z.string().max(200).default('Untitled'),
  fps: z.object({ num: z.number().int().positive(), den: z.number().int().positive().max(1001) }),
  width: z.number().int().min(16).max(4096),
  height: z.number().int().min(16).max(4096),
  /** The first track is at the back. */
  tracks: z.array(Track).max(20),
  markers: z.array(Marker).max(500).default([]),
});

export type TextSpec = z.infer<typeof TextSpec>;
export type Placement = z.infer<typeof Placement>;
export type Clip = Omit<z.infer<typeof Clip>, 'effects'> & { effects: Effects };
export type Track = Omit<z.infer<typeof Track>, 'clips'> & { clips: Clip[] };
export type Marker = z.infer<typeof Marker>;
export type Project = Omit<z.infer<typeof ProjectDoc>, 'tracks'> & { tracks: Track[] };

/** What the editor knows about a media file. */
export interface Media {
  id: string;
  name: string;
  url: string;
  fps: Rate;
  frames: number;
  width: number;
  height: number;
  audio: boolean;
  /** Frame spacing varies, so frame numbers are estimates in the browser. */
  uneven?: boolean;
  /** Set when the media service has the original. */
  remote?: boolean;
}

export const newId = (): string => crypto.randomUUID().slice(0, 8);

export function parseProject(data: unknown): Project {
  const p = ProjectDoc.parse(data) as Project;
  for (const t of p.tracks) {
    t.clips.sort((a, b) => a.start - b.start);
    for (let i = 1; i < t.clips.length; i++) {
      const before = t.clips[i - 1]!;
      if (before.start + before.length > t.clips[i]!.start) throw new Error('Two clips overlap.');
    }
  }
  return p;
}

export const emptyProject = (over: Partial<Project> = {}): Project => ({
  version: 1,
  name: 'Untitled',
  fps: { num: 24, den: 1 },
  width: 1920,
  height: 1080,
  tracks: [
    { id: 'v1', kind: 'video', name: 'Video 1', muted: false, clips: [] },
    { id: 'v2', kind: 'video', name: 'Titles', muted: false, clips: [] },
    { id: 'a1', kind: 'audio', name: 'Audio 1', muted: false, clips: [] },
  ],
  markers: [],
  ...over,
});

export const newClip = (over: Partial<Clip> & Pick<Clip, 'start' | 'length'>): Clip => ({
  id: newId(),
  kind: 'media',
  asset: null,
  source_in: 0,
  speed: 1,
  volume: 1,
  opacity: 1,
  effects: {},
  placement: { ...PLACED },
  text: null,
  color: '#000000',
  ...over,
});

export const endOf = (c: Pick<Clip, 'start' | 'length'>): number => c.start + c.length;
export const lengthOf = (p: Project): number =>
  Math.max(0, ...p.tracks.flatMap((t) => t.clips.map(endOf)));
export const findClip = (
  p: Project,
  clipId: string | null,
): { clip: Clip; track: Track } | null => {
  for (const track of p.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { clip, track };
  }
  return null;
};

/** The source frame shown at timeline frame `at`. The Python renderer uses the same sum. */
export function sourceFrame(c: Clip, at: number, source: Rate, line: Rate): number {
  const seconds = ((at - c.start) * line.den) / line.num;
  return c.source_in + Math.floor(seconds * c.speed * perSecond(source) + 0.001);
}

/** Timeline frames that the source can still fill, from the clip's first frame. */
export function roomFor(c: Clip, media: Media | undefined, line: Rate): number {
  if (c.kind !== 'media' || !media) return Number.POSITIVE_INFINITY;
  const seconds = (media.frames - c.source_in) / perSecond(media.fps) / c.speed;
  return Math.max(1, Math.floor(seconds * perSecond(line) + 0.001));
}

const withTrack = (p: Project, trackId: string, change: (t: Track) => Track): Project => ({
  ...p,
  tracks: p.tracks.map((t) => (t.id === trackId ? change(t) : t)),
});
const sorted = (clips: Clip[]): Clip[] => [...clips].sort((a, b) => a.start - b.start);

export function patchClip(p: Project, clipId: string, patch: Partial<Clip>): Project {
  const found = findClip(p, clipId);
  if (!found) return p;
  return withTrack(p, found.track.id, (t) => ({
    ...t,
    clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
  }));
}

/** The start nearest to `wanted` where a clip fits without touching another. */
export function freeStart(clips: Clip[], length: number, wanted: number, skip?: string): number {
  const others = sorted(clips.filter((c) => c.id !== skip));
  const gaps: Array<[number, number]> = [];
  let at = 0;
  for (const c of others) {
    if (c.start - at >= length) gaps.push([at, c.start - length]);
    at = endOf(c);
  }
  gaps.push([at, Number.POSITIVE_INFINITY]);
  const near = gaps.map(([lo, hi]) => Math.min(hi, Math.max(lo, wanted)));
  return near.reduce((a, b) => (Math.abs(b - wanted) < Math.abs(a - wanted) ? b : a));
}

export function addClip(p: Project, trackId: string, clip: Clip): Project {
  return withTrack(p, trackId, (t) => ({
    ...t,
    clips: sorted([...t.clips, { ...clip, start: freeStart(t.clips, clip.length, clip.start) }]),
  }));
}

export function moveClip(p: Project, clipId: string, start: number, toTrack?: string): Project {
  const found = findClip(p, clipId);
  if (!found) return p;
  const target = p.tracks.find((t) => t.id === (toTrack ?? found.track.id)) ?? found.track;
  const kindFits =
    target.kind === found.track.kind || (target.kind === 'audio' && found.clip.kind === 'media');
  const track = kindFits ? target : found.track;
  const at = freeStart(track.clips, found.clip.length, Math.max(0, Math.round(start)), clipId);
  const without = withTrack(p, found.track.id, (t) => ({
    ...t,
    clips: t.clips.filter((c) => c.id !== clipId),
  }));
  return withTrack(without, track.id, (t) => ({
    ...t,
    clips: sorted([...t.clips, { ...found.clip, start: at }]),
  }));
}

/** Moves one end of a clip. It stops at its neighbours and at the ends of its source. */
export function trimClip(
  p: Project,
  clipId: string,
  side: 'start' | 'end',
  to: number,
  media?: Media,
): Project {
  const found = findClip(p, clipId);
  if (!found) return p;
  const { clip, track } = found;
  const i = track.clips.indexOf(clip);
  if (side === 'end') {
    const next = track.clips[i + 1]?.start ?? Number.POSITIVE_INFINITY;
    const longest = Math.min(next - clip.start, roomFor(clip, media, p.fps));
    return patchClip(p, clipId, {
      length: Math.min(longest, Math.max(1, Math.round(to) - clip.start)),
    });
  }
  const before = i > 0 ? endOf(track.clips[i - 1]!) : 0;
  let start = Math.min(endOf(clip) - 1, Math.max(before, Math.round(to)));
  let source = clip.source_in;
  if (clip.kind === 'media' && media) {
    const perFrame = (clip.speed * perSecond(media.fps)) / perSecond(p.fps);
    start = Math.max(start, Math.ceil(clip.start - clip.source_in / perFrame - 1e-6));
    source = Math.max(0, sourceFrame(clip, start, media.fps, p.fps));
  }
  return patchClip(p, clipId, { start, length: endOf(clip) - start, source_in: source });
}

/** Cuts a clip in two at a timeline frame. Together the parts show exactly what it did before. */
export function splitClip(p: Project, clipId: string, at: number, media?: Media): Project {
  const found = findClip(p, clipId);
  if (!found || at <= found.clip.start || at >= endOf(found.clip)) return p;
  const { clip, track } = found;
  const second: Clip = {
    ...clip,
    id: newId(),
    start: at,
    length: endOf(clip) - at,
    source_in:
      clip.kind === 'media' && media ? sourceFrame(clip, at, media.fps, p.fps) : clip.source_in,
  };
  return withTrack(p, track.id, (t) => ({
    ...t,
    clips: sorted([
      ...t.clips.map((c) => (c.id === clipId ? { ...c, length: at - c.start } : c)),
      second,
    ]),
  }));
}

/** Removes a clip. `close` also moves the later ones on its track to fill the gap. */
export function removeClip(p: Project, clipId: string, close = false): Project {
  const found = findClip(p, clipId);
  if (!found) return p;
  const { clip, track } = found;
  return withTrack(p, track.id, (t) => ({
    ...t,
    clips: t.clips
      .filter((c) => c.id !== clipId)
      .map((c) => (close && c.start > clip.start ? { ...c, start: c.start - clip.length } : c)),
  }));
}

/** Changes the speed and keeps the same part of the source, so the clip gets shorter or longer. */
export function setSpeed(p: Project, clipId: string, speed: number, media?: Media): Project {
  const found = findClip(p, clipId);
  if (!found) return p;
  const { clip, track } = found;
  const next = track.clips[track.clips.indexOf(clip) + 1]?.start ?? Number.POSITIVE_INFINITY;
  const changed = { ...clip, speed };
  const wanted = Math.max(1, Math.round((clip.length * clip.speed) / speed));
  const length = Math.min(wanted, next - clip.start, roomFor(changed, media, p.fps));
  return patchClip(p, clipId, { speed, length });
}

/** Clip ends, markers and the playhead pull on a dragged edge. */
export function snap(
  p: Project,
  frame: number,
  reach: number,
  playhead: number,
  skip?: string,
): number {
  const points = [0, playhead, ...p.markers.map((m) => m.frame)];
  for (const t of p.tracks)
    for (const c of t.clips) if (c.id !== skip) points.push(c.start, endOf(c));
  const near = points.reduce((a, b) => (Math.abs(b - frame) < Math.abs(a - frame) ? b : a), 0);
  return Math.abs(near - frame) <= reach ? near : frame;
}

/** Undo and redo. Changes made in one drag share a key and undo together. */
export class History {
  private past: Project[] = [];
  private future: Project[] = [];
  private key: string | null = null;

  constructor(public now: Project) {}

  push(next: Project, key: string | null = null): void {
    if (next === this.now) return;
    if (key === null || key !== this.key) {
      this.past.push(this.now);
      if (this.past.length > 200) this.past.shift();
    }
    this.key = key;
    this.now = next;
    this.future = [];
  }

  /** Ends a drag, so the next one is a separate step. */
  settle(): void {
    this.key = null;
  }

  undo(): void {
    const p = this.past.pop();
    if (!p) return;
    this.future.push(this.now);
    this.now = p;
    this.key = null;
  }

  redo(): void {
    const p = this.future.pop();
    if (!p) return;
    this.past.push(this.now);
    this.now = p;
    this.key = null;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
}
