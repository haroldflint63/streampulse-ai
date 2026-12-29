import { type Clip, type Media, newClip, type Project, parseProject, type Track } from './project';
import { nearestRate, perSecond, type Rate } from './timecode';

/**
 * OpenTimelineIO in the browser, so a timeline can move to and from other editors without a server.
 * The Python service uses the official library; tests check that both read each other's files.
 */
type Json = Record<string, unknown>;
const KEY = 'streampulse';

const time = (value: number, rate: number): Json => ({
  OTIO_SCHEMA: 'RationalTime.1',
  rate,
  value,
});
const range = (start: number, length: number, rate: number): Json => ({
  OTIO_SCHEMA: 'TimeRange.1',
  start_time: time(start, rate),
  duration: time(length, rate),
});

export function toOtio(p: Project, media: Media[]): string {
  const rate = perSecond(p.fps);
  const clip = (c: Clip): Json => {
    const m = media.find((x) => x.id === c.asset);
    const source = m ? perSecond(m.fps) : rate;
    return {
      OTIO_SCHEMA: 'Clip.2',
      metadata: { [KEY]: { ...c, fps: m ? [m.fps.num, m.fps.den] : undefined } },
      name: m?.name ?? c.text?.text ?? c.kind,
      source_range: {
        OTIO_SCHEMA: 'TimeRange.1',
        start_time: time(m ? c.source_in : 0, source),
        duration: time((c.length * source) / rate, source),
      },
      effects:
        c.speed === 1
          ? []
          : [
              {
                OTIO_SCHEMA: 'LinearTimeWarp.1',
                metadata: {},
                name: '',
                effect_name: 'LinearTimeWarp',
                time_scalar: c.speed,
              },
            ],
      markers: [],
      enabled: true,
      media_references: {
        DEFAULT_MEDIA: m
          ? {
              OTIO_SCHEMA: 'ExternalReference.1',
              metadata: {},
              name: m.name,
              available_range: range(0, m.frames, source),
              available_image_bounds: null,
              target_url: m.remote ? `streampulse:${m.id}/${m.name}` : m.name,
            }
          : {
              OTIO_SCHEMA: 'MissingReference.1',
              metadata: {},
              name: '',
              available_range: null,
              available_image_bounds: null,
            },
      },
      active_media_reference_key: 'DEFAULT_MEDIA',
    };
  };
  const track = (t: Track): Json => {
    const children: Json[] = [];
    let at = 0;
    for (const c of t.clips) {
      if (c.start > at) {
        children.push({
          OTIO_SCHEMA: 'Gap.1',
          metadata: {},
          name: '',
          source_range: range(0, c.start - at, rate),
          effects: [],
          markers: [],
          enabled: true,
        });
      }
      children.push(clip(c));
      at = c.start + c.length;
    }
    return {
      OTIO_SCHEMA: 'Track.1',
      metadata: { [KEY]: { id: t.id } },
      name: t.name || t.id,
      source_range: null,
      effects: [],
      markers: [],
      enabled: !t.muted,
      children,
      kind: t.kind === 'audio' ? 'Audio' : 'Video',
    };
  };
  return JSON.stringify(
    {
      OTIO_SCHEMA: 'Timeline.1',
      metadata: { [KEY]: { width: p.width, height: p.height, fps: [p.fps.num, p.fps.den] } },
      name: p.name,
      global_start_time: time(0, rate),
      tracks: {
        OTIO_SCHEMA: 'Stack.1',
        metadata: {},
        name: 'tracks',
        source_range: null,
        effects: [],
        markers: p.markers.map((m) => ({
          OTIO_SCHEMA: 'Marker.2',
          metadata: { [KEY]: { color: m.color } },
          name: m.name,
          color: 'PURPLE',
          comment: '',
          marked_range: range(m.frame, 1, rate),
        })),
        enabled: true,
        children: p.tracks.map(track),
      },
    },
    null,
    2,
  );
}

const object = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(object) : []);
const seconds = (t: unknown): number => {
  const { value, rate } = object(t) as { value?: number; rate?: number };
  return rate ? Number(value) / rate : 0;
};
const schema = (v: Json): string => String(v.OTIO_SCHEMA ?? '').split('.')[0]!;

/** Reads a timeline from any program, and lists what could not be kept. */
export function fromOtio(text: string, media: Media[]): { project: Project; lost: string[] } {
  let data: Json;
  try {
    data = object(JSON.parse(text));
  } catch {
    throw new Error('This is not a readable .otio file.');
  }
  if (schema(data) !== 'Timeline') throw new Error('The file does not hold a timeline.');
  const stack = object(data.tracks);
  const own = object(object(data.metadata)[KEY]);
  const lost: string[] = [];
  const firstRate = (): number => {
    const start = object(data.global_start_time).rate;
    if (typeof start === 'number') return start;
    for (const t of list(stack.children))
      for (const c of list(t.children)) {
        const r = object(object(c.source_range).duration).rate;
        if (typeof r === 'number') return r;
      }
    return 24;
  };
  const given = own.fps as [number, number] | undefined;
  const fps: Rate = given
    ? { num: given[0], den: given[1] }
    : (nearestRate(firstRate()) ?? { num: Math.round(firstRate()), den: 1 });
  const rate = perSecond(fps);

  const tracks: Track[] = [];
  list(stack.children).forEach((t, i) => {
    if (schema(t) !== 'Track') {
      lost.push(`${t.name || 'An item'}: nested timelines`);
      return;
    }
    const clips: Clip[] = [];
    let at = 0;
    for (const c of list(t.children)) {
      const kind = schema(c);
      if (kind === 'Transition') {
        lost.push(`${t.name}: a transition`);
        continue;
      }
      const span = object(c.source_range);
      const refs = object(c.media_references);
      const reference = object(
        refs[String(c.active_media_reference_key ?? 'DEFAULT_MEDIA')] ?? c.media_reference,
      );
      const cover = c.source_range ? span : object(reference.available_range);
      const start = Math.round(at * rate);
      at += seconds(cover.duration);
      const length = Math.max(1, Math.round(at * rate) - start);
      if (kind === 'Gap') continue;
      if (kind !== 'Clip') {
        lost.push(`${t.name}: ${c.name || kind}`);
        continue;
      }
      const kept = object(object(c.metadata)[KEY]);
      const { fps: _, ...settings } = kept;
      if (kept.kind === 'text' || kept.kind === 'color') {
        clips.push({
          ...newClip({ start, length }),
          ...(settings as Partial<Clip>),
          start,
          length,
        });
        continue;
      }
      const url = String(reference.target_url ?? '');
      const remote = /^streampulse:([\w-]+)\//.exec(url)?.[1];
      const file = decodeURIComponent(url.split('/').at(-1) ?? '');
      const m =
        media.find((x) => x.id === remote || x.id === kept.asset) ??
        media.find((x) => x.name === file || x.name === c.name);
      if (!m) {
        lost.push(`${c.name}: its media is not in the library`);
        continue;
      }
      let speed = 1;
      for (const e of list(c.effects)) {
        if (schema(e) === 'LinearTimeWarp') speed = Number(e.time_scalar) || 1;
        else lost.push(`${c.name}: effect ${e.effect_name || e.name}`);
      }
      clips.push({
        ...newClip({ start, length }),
        ...(settings as Partial<Clip>),
        asset: m.id,
        start,
        length,
        speed,
        source_in: Math.max(0, Math.round(seconds(cover.start_time) * perSecond(m.fps))),
      });
    }
    tracks.push({
      id: String(object(object(t.metadata)[KEY]).id ?? `track-${i}`),
      kind: t.kind === 'Audio' ? 'audio' : 'video',
      name: String(t.name ?? ''),
      muted: t.enabled === false,
      clips,
    });
  });
  const markers = list(stack.markers).map((m) => ({
    frame: Math.max(0, Math.round(seconds(object(m.marked_range).start_time) * rate)),
    name: String(m.name ?? ''),
    color: String(object(object(m.metadata)[KEY]).color ?? '#7c6cff'),
  }));
  const project = parseProject({
    version: 1,
    name: String(data.name || 'Imported'),
    fps,
    width: Number(own.width ?? 1920),
    height: Number(own.height ?? 1080),
    tracks,
    markers,
  });
  return { project, lost };
}
