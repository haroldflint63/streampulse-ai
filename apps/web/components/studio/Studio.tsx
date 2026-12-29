'use client';
import type { Effects } from '@streampulse/effects';
import {
  Bookmark,
  Columns2,
  Download,
  FolderOpen,
  Keyboard,
  Magnet,
  Minus,
  Pause,
  Play,
  Plus,
  Redo2,
  Repeat,
  Scissors,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Analysis, loadDemo } from '../../lib/demo';
import { download } from '../../lib/files';
import { type Asset, call, saveProject, useMedia } from '../../lib/media';
import { forgetLocal, localFiles, openLocal } from '../../lib/studio/files';
import { fromAsset, SAMPLES, takeFromHandoff } from '../../lib/studio/library';
import { fromOtio, toOtio } from '../../lib/studio/otio';
import { Player, type Quality } from '../../lib/studio/player';
import { BUILT_IN_LUTS, type NamedLut, readLut } from '../../lib/studio/presets';
import {
  addClip,
  emptyProject,
  endOf,
  findClip,
  History,
  lengthOf,
  type Media,
  newClip,
  newId,
  type Project,
  parseProject,
  patchClip,
  removeClip,
  roomFor,
  setSpeed,
  splitClip,
  type TextSpec,
  type Track,
} from '../../lib/studio/project';
import { drawScope, SAMPLE, SCOPES, type Scope } from '../../lib/studio/scopes';
import { fromTimecode, perSecond, RATES, toTimecode } from '../../lib/studio/timecode';
import { Button } from '../ui';
import { ExportDialog } from './ExportDialog';
import { Inspector, rgb } from './Inspector';
import { Library } from './Library';
import { Live, useLiveValue } from './state';
import { Timeline } from './Timeline';
import { SCREEN, Title3D } from './Title3D';

const SAVED = 'streampulse.studio.project';
const LUTS = 'streampulse.studio.luts';
const SIZES = [
  [1920, 1080],
  [1280, 720],
  [854, 480],
  [1080, 1920],
  [720, 1280],
  [1080, 1080],
  [720, 720],
] as const;
const KEYS: Array<[string, string]> = [
  ['Space', 'Play or pause'],
  ['J, K, L', 'Back one second, pause, play'],
  ['← →', 'One frame. With Shift, ten'],
  ['Home, End', 'First or last frame'],
  ['S', 'Split the clip at the playhead'],
  ['I, O', 'Mark the start or end of a range'],
  ['X', 'Clear the range'],
  ['M', 'Add or remove a marker'],
  ['Delete', 'Remove the clip. With Shift, close the gap'],
  [', .', 'Move the clip by one frame'],
  ['Ctrl or ⌘ Z', 'Undo. With Shift, redo'],
  ['+ −', 'Zoom the timeline'],
  ['Alt while dragging', 'Do not snap'],
];

const starter = (): Project => {
  let p = emptyProject({ name: 'Sintel trailer', width: 854, height: 480 });
  p = addClip(p, 'v1', newClip({ asset: 'sample', start: 0, length: 1253 }));
  const text: TextSpec = {
    style: 'lower_third',
    text: 'Sintel',
    sub: 'Blender Foundation, 2010',
    color: '#ffffff',
    accent: '#8b7cff',
    size: 1,
    y: null,
    animate: 'slide',
  };
  return addClip(p, 'v2', newClip({ kind: 'text', start: 532, length: 42, text }));
};

export function Studio() {
  const service = useMedia();
  const history = useRef<History | null>(null);
  const [, redraw] = useState(0);
  const [ready, setReady] = useState(false);
  const [local, setLocal] = useState<Media[]>([]);
  const [luts, setLuts] = useState<NamedLut[]>(BUILT_IN_LUTS);
  const [selected, setSelected] = useState<string | null>(null);
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const [loop, setLoop] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [quality, setQuality] = useState<Quality>(1);
  const [wipe, setWipe] = useState<number | null>(null);
  const [scope, setScope] = useState<Scope>('waveform');
  const [picking, setPicking] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [titling, setTitling] = useState(false);
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [saved, setSaved] = useState<{ id: string; version: number } | null>(null);
  const [scenes, setScenes] = useState<number[] | null>(null);
  const [sizes, setSizes] = useState({ left: 232, right: 312, bottom: 280 });
  const canvas = useRef<HTMLCanvasElement>(null);
  const scopeCanvas = useRef<HTMLCanvasElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const [frame] = useState(() => new Live(0));

  const media = useMemo(
    () => [...SAMPLES, ...service.assets.filter((a) => a.ready).map(fromAsset), ...local],
    [service.assets, local],
  );
  const project = history.current?.now ?? null;
  const length = project ? lengthOf(project) : 0;
  const found = project ? findClip(project, selected) : null;

  const show = useCallback(() => {
    redraw((n) => n + 1);
    const h = history.current;
    if (h) player.current?.setProject(h.now);
  }, []);
  const change = useCallback(
    (next: Project, key: string | null = null) => {
      history.current?.push(next, key);
      show();
    },
    [show],
  );
  const settle = useCallback(() => history.current?.settle(), []);

  // ---- starting --------------------------------------------------------------------------------
  useEffect(() => {
    let on = true;
    void (async () => {
      const files = await localFiles();
      if (!on) return;
      setLocal(files);
      let first: Project | null = null;
      try {
        const given = takeFromHandoff() ?? JSON.parse(localStorage.getItem(SAVED) ?? 'null');
        if (given) first = parseProject(given);
        setLuts([
          ...BUILT_IN_LUTS,
          ...(JSON.parse(localStorage.getItem(LUTS) ?? '[]') as NamedLut[]),
        ]);
      } catch {
        setMessage('The saved project could not be read, so this is a new one.');
      }
      const p = first ?? starter();
      history.current = new History(p);
      try {
        const family = getComputedStyle(document.body).fontFamily;
        // A font that is missing here, such as Arial on Linux, must not stop the editor.
        await Promise.allSettled([
          document.fonts.load(`600 40px ${family}`),
          document.fonts.load(`400 40px ${family}`),
        ]);
        if (!on || !canvas.current) return;
        const made = new Player(canvas.current, family);
        made.onFrame = frame.set.bind(frame);
        made.onState = setPlaying;
        made.onProblem = setMessage;
        player.current = made;
      } catch (e) {
        setMessage(
          e instanceof Error
            ? `${e.message} The Studio cannot draw here.`
            : 'The Studio cannot draw here.',
        );
      }
      setReady(true);
    })();
    const box = localStorage.getItem('streampulse.studio.sizes');
    if (box) setSizes(JSON.parse(box));
    return () => {
      on = false;
      player.current?.close();
      player.current = null;
    };
  }, [frame]);

  useEffect(() => {
    const p = player.current;
    if (!ready || !p) return;
    p.setMedia(media);
    show();
  }, [ready, media, show]);
  useEffect(() => {
    if (!ready || !player.current) return;
    for (const l of luts) player.current.addLut(l.id, readLut(l));
    player.current.redraw();
  }, [ready, luts]);

  // Fits the whole project, and starts on a frame that shows something.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only once, when everything is ready
  useEffect(() => {
    if (!ready || !project) return;
    const room = (scroller.current?.clientWidth ?? 1000) - 150;
    setZoom(Math.min(8, Math.max(0.05, room / Math.max(1, length))));
    void player.current?.seek(
      Math.min(Math.max(0, length - 1), length > 600 ? 548 : Math.floor(length * 0.4)),
    );
    setSelected(project.tracks[0]?.clips.at(0)?.id ?? null);
  }, [ready]);

  useEffect(() => {
    if (!project) return;
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(SAVED, JSON.stringify(project));
      } catch {
        setMessage('There is no room to save this project in the browser. Save it as a file.');
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [project]);

  useEffect(() => {
    const p = player.current;
    if (!p) return;
    p.quality = quality;
    p.wipe = wipe;
    p.loop = loop && range ? range : null;
    p.redraw();
  }, [quality, wipe, loop, range]);

  // ---- scopes ----------------------------------------------------------------------------------
  useEffect(() => {
    const p = player.current;
    const out = scopeCanvas.current?.getContext('2d');
    if (!ready || !p || !out) return;
    const small = new OffscreenCanvas(SAMPLE.width, SAMPLE.height);
    const g = small.getContext('2d', { willReadFrequently: true })!;
    let last = 0;
    const draw = () => {
      const now = performance.now();
      if (p.playing && now - last < 90) return;
      last = now;
      g.drawImage(p.canvas, 0, 0, SAMPLE.width, SAMPLE.height);
      drawScope(out, g.getImageData(0, 0, SAMPLE.width, SAMPLE.height).data, scope);
    };
    p.onDraw = draw;
    draw();
    return () => {
      p.onDraw = () => {};
    };
  }, [ready, scope]);

  // ---- editing ---------------------------------------------------------------------------------
  const seek = useCallback((f: number) => {
    const p = player.current;
    const h = history.current;
    if (p && h) void p.seek(Math.min(Math.max(0, f), Math.max(0, lengthOf(h.now) - 1)));
  }, []);
  const mediaOf = (id: string | null | undefined) => media.find((m) => m.id === id);

  const split = () => {
    if (!project) return;
    const at = frame.get();
    const target =
      found && at > found.clip.start && at < endOf(found.clip)
        ? found.clip
        : [...project.tracks]
            .reverse()
            .flatMap((t) => t.clips)
            .find((c) => at > c.start && at < endOf(c));
    if (target) change(splitClip(project, target.id, at, mediaOf(target.asset)));
  };
  const remove = (close: boolean) => {
    if (!project || !selected) return;
    change(removeClip(project, selected, close));
    setSelected(null);
  };
  const addMedia = (m: Media, track?: string, at?: number, effects: Effects = {}) => {
    if (!project) return;
    const kind = m.width > 0 ? 'video' : 'audio';
    const chosen = project.tracks.find((t) => t.id === track);
    if (chosen?.kind === 'video' && kind === 'audio')
      return setMessage('A sound file belongs on an audio track.');
    const empty = lengthOf(project) === 0;
    // An empty timeline takes its size and rate from the first clip.
    let base =
      empty && kind === 'video'
        ? { ...project, fps: m.fps, width: m.width & ~1, height: m.height & ~1 }
        : project;
    const clip = newClip({ asset: m.id, start: at ?? (empty ? 0 : frame.get()), length: 1 });
    clip.effects = effects;
    clip.length = roomFor(clip, m, base.fps);
    let line = chosen;
    if (!line) {
      // The lowest track that is free here, so a new clip lies over what is already there.
      const free = (t: Track) =>
        t.clips.every((c) => endOf(c) <= clip.start || c.start >= endOf(clip));
      line = base.tracks.find((t) => t.kind === kind && t.name !== 'Titles' && free(t));
    }
    if (!line) {
      const n = base.tracks.filter((t) => t.kind === kind && t.name !== 'Titles').length + 1;
      line = {
        id: newId(),
        kind,
        name: `${kind === 'video' ? 'Video' : 'Audio'} ${n}`,
        muted: false,
        clips: [],
      };
      const titles = base.tracks.findIndex((t) => t.name === 'Titles');
      const place = kind === 'video' && titles >= 0 ? titles : base.tracks.length;
      base = { ...base, tracks: base.tracks.toSpliced(place, 0, line) };
    }
    change(addClip(base, line.id, clip));
    setSelected(clip.id);
  };
  const addText = (kind: TextSpec['style'] | 'color') => {
    if (!project) return;
    const seconds = Math.round(perSecond(project.fps) * 3);
    const top = [...project.tracks].reverse().find((t) => t.kind === 'video')!;
    const words = {
      title: ['Your title', ''],
      lower_third: ['Name', 'What they do'],
      caption: ['What somebody says', ''],
    };
    const clip =
      kind === 'color'
        ? newClip({ kind: 'color', start: frame.get(), length: seconds, color: '#1b1e27' })
        : newClip({
            kind: 'text',
            start: frame.get(),
            length: seconds,
            text: {
              style: kind,
              text: words[kind][0]!,
              sub: words[kind][1]!,
              color: '#ffffff',
              accent: '#8b7cff',
              size: 1,
              y: null,
              animate: kind === 'lower_third' ? 'slide' : 'fade',
            },
          });
    change(addClip(project, kind === 'color' ? project.tracks[0]!.id : top.id, clip));
    setSelected(clip.id);
  };
  const openFiles = async (files: File[], track?: string, at?: number) => {
    for (const f of files) {
      if (/\.(otio|json)$/i.test(f.name)) {
        await openProject(f);
        continue;
      }
      setBusy('Reading');
      try {
        const m = await openLocal(f);
        setLocal((all) => [...all, m]);
        player.current?.setMedia([...media, m]);
        addMedia(m, track, at);
      } catch (e) {
        setMessage(e instanceof Error ? e.message : 'The file could not be opened.');
      }
      setBusy('');
    }
  };
  const openProject = async (f: File) => {
    try {
      const text = await f.text();
      const isOtio = f.name.toLowerCase().endsWith('.otio');
      const { project: p, lost } = isOtio
        ? fromOtio(text, media)
        : { project: parseProject(JSON.parse(text)), lost: [] as string[] };
      setSaved(null);
      setSelected(null);
      change(p);
      setMessage(
        lost.length
          ? `Opened, without: ${lost.slice(0, 3).join('; ')}${lost.length > 3 ? `, and ${lost.length - 3} more` : ''}.`
          : '',
      );
    } catch (e) {
      setMessage(
        `${f.name} could not be opened. ${e instanceof Error && e.name !== 'ZodError' ? e.message : 'It is not a project file.'}`,
      );
    }
  };
  const openLut = async (f: File) => {
    try {
      const lut = {
        id: `lut-${newId()}`,
        name: f.name.replace(/\.cube$/i, ''),
        text: await f.text(),
      };
      readLut(lut);
      const own = [...luts.filter((l) => !BUILT_IN_LUTS.includes(l)), lut];
      setLuts([...BUILT_IN_LUTS, ...own]);
      if (project && selected && found)
        change(
          patchClip(project, selected, {
            effects: { ...found.clip.effects, lut: lut.id, lut_amount: 1 },
          }),
        );
      localStorage.setItem(LUTS, JSON.stringify(own));
    } catch (e) {
      setMessage(
        e instanceof Error && e.name !== 'QuotaExceededError'
          ? e.message
          : 'The LUT works now, but is too large to keep for next time.',
      );
    }
  };
  const mark = () => {
    if (!project) return;
    const at = frame.get();
    const has = project.markers.some((m) => m.frame === at);
    change({
      ...project,
      markers: has
        ? project.markers.filter((m) => m.frame !== at)
        : [
            ...project.markers,
            { frame: at, name: `Marker ${project.markers.length + 1}`, color: '#8b7cff' },
          ],
    });
  };
  const setIn = () =>
    setRange((r) => ({ start: frame.get(), end: r && r.end > frame.get() ? r.end : length }));
  const setOut = () =>
    setRange((r) => ({ start: r && r.start <= frame.get() ? r.start : 0, end: frame.get() + 1 }));
  const zoomBy = (k: number) => setZoom((z) => Math.min(24, Math.max(0.05, z * k)));
  const saveOnline = async () => {
    if (!project) return;
    try {
      setSaved(await saveProject(project, saved?.id ?? null, saved?.version ?? 0));
      setMessage('Saved on the media service.');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'It could not be saved.');
    }
  };

  // Scene changes are known for the sample and for files the service has prepared.
  const picked = found?.clip.asset;
  useEffect(() => {
    setScenes(null);
    if (!picked) return;
    const asset = service.assets.find((a) => a.id === picked);
    const load =
      picked === 'sample'
        ? loadDemo<Analysis>('analysis.json')
        : asset?.files['analysis.json']
          ? call<Analysis>(asset.files['analysis.json'])
          : null;
    let on = true;
    void load
      ?.then((a) => on && setScenes(a.shots.slice(1).map((s) => s.start_frame)))
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [picked, service.assets]);
  const splitScenes = () => {
    if (!project || !found || !scenes) return;
    const m = mediaOf(found.clip.asset);
    if (!m) return;
    let p = project;
    let id = found.clip.id;
    for (const s of scenes) {
      const c = findClip(p, id)!.clip;
      const at =
        c.start +
        Math.ceil(((s - c.source_in) / perSecond(m.fps) / c.speed) * perSecond(p.fps) - 0.001);
      if (at <= c.start || at >= endOf(c)) continue;
      p = splitClip(p, id, at, m);
      id = p.tracks.flatMap((t) => t.clips).find((x) => x.start === at && x.asset === c.asset)!.id;
    }
    change(p);
  };

  // ---- keyboard --------------------------------------------------------------------------------
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const t = e.target as HTMLElement;
    if (
      exporting ||
      titling ||
      help ||
      t.closest('input:not([type=range]):not([type=checkbox]), textarea, select, dialog')
    )
      return;
    const h = history.current;
    if (!h || !project) return;
    const at = frame.get();
    const cmd = e.metaKey || e.ctrlKey;
    if (cmd && e.key.toLowerCase() === 'z') {
      if (e.shiftKey) h.redo();
      else h.undo();
      show();
    } else if (cmd || (t.matches('input[type=range]') && /^(Arrow|Home|End)/.test(e.key))) return;
    else if (e.key === ' ') player.current?.toggle();
    else if (e.key === 'k') player.current?.pause();
    else if (e.key === 'l') void player.current?.play();
    else if (e.key === 'j') seek(at - Math.round(perSecond(project.fps)));
    else if (e.key === 'ArrowLeft') seek(at - (e.shiftKey ? 10 : 1));
    else if (e.key === 'ArrowRight') seek(at + (e.shiftKey ? 10 : 1));
    else if (e.key === 'Home') seek(0);
    else if (e.key === 'End') seek(length - 1);
    else if (e.key === 's') split();
    else if (e.key === 'i') setIn();
    else if (e.key === 'o') setOut();
    else if (e.key === 'x') setRange(null);
    else if (e.key === 'm') mark();
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(e.shiftKey);
    else if ((e.key === ',' || e.key === '.') && found) {
      const start = found.clip.start + (e.key === ',' ? -1 : 1);
      const others = found.track.clips.filter((c) => c.id !== found.clip.id);
      if (
        start >= 0 &&
        !others.some((c) => start < endOf(c) && c.start < start + found.clip.length)
      )
        change(patchClip(project, found.clip.id, { start }), 'nudge');
    } else if (e.key === '+' || e.key === '=') zoomBy(1.4);
    else if (e.key === '-') zoomBy(1 / 1.4);
    else if (e.key === '?') setHelp(true);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  // React listens for the wheel passively, which cannot stop the page from zooming.
  // biome-ignore lint/correctness/useExhaustiveDependencies: attached once the timeline exists
  useEffect(() => {
    const el = scroller.current;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY * 0.004));
    };
    el?.addEventListener('wheel', wheel, { passive: false });
    return () => el?.removeEventListener('wheel', wheel);
  }, [ready]);

  const pickColor = async (e: React.MouseEvent<HTMLCanvasElement>) => {
    const p = player.current;
    if (!picking || !p || !project || !found) return;
    const box = p.canvas.getBoundingClientRect();
    const k = Math.min(box.width / p.canvas.width, box.height / p.canvas.height);
    const x = (e.clientX - box.left - (box.width - p.canvas.width * k) / 2) / k;
    const y = (e.clientY - box.top - (box.height - p.canvas.height * k) / 2) / k;
    const color = p.plainColor(x, y);
    setPicking(false);
    if (color)
      change(
        patchClip(project, found.clip.id, {
          effects: { ...found.clip.effects, key_on: 1, key_color: color },
        }),
      );
  };
  const resize =
    (edge: keyof typeof sizes, sign: 1 | -1) => (e: React.PointerEvent<HTMLElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      const from = edge === 'bottom' ? e.clientY : e.clientX;
      const base = sizes[edge];
      const el = e.currentTarget;
      const move = (m: globalThis.PointerEvent) => {
        const by = ((edge === 'bottom' ? m.clientY : m.clientX) - from) * sign;
        const [lo, hi] = edge === 'bottom' ? [160, window.innerHeight * 0.65] : [180, 460];
        setSizes((s) => ({ ...s, [edge]: Math.min(hi, Math.max(lo, base + by)) }));
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        setSizes((s) => {
          localStorage.setItem('streampulse.studio.sizes', JSON.stringify(s));
          return s;
        });
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up, { once: true });
    };

  const h = history.current;
  const icon =
    'grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink2 hover:bg-panel2 hover:text-ink disabled:opacity-35 aria-pressed:bg-panel2 aria-pressed:text-accent';
  const select = 'min-h-8 rounded-md border border-line bg-bg px-2 text-xs text-ink2';
  const canSee = quality === 1 ? '1' : quality === 0.5 ? '2' : '4';
  return (
    <div
      className="flex flex-col lg:h-[calc(100dvh-56px)] lg:overflow-hidden"
      style={
        {
          '--left': `${sizes.left}px`,
          '--right': `${sizes.right}px`,
          '--bottom': `${sizes.bottom}px`,
        } as React.CSSProperties
      }
    >
      <h1 className="sr-only">VFX Studio</h1>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-panel px-3 py-1.5">
        <input
          aria-label="Project name"
          value={project?.name ?? ''}
          maxLength={200}
          onChange={(e) => project && change({ ...project, name: e.target.value }, 'name')}
          onBlur={settle}
          className="min-h-9 w-44 rounded-lg border border-transparent bg-transparent px-2 text-sm font-semibold hover:border-line focus:border-line"
        />
        <button
          type="button"
          className={icon}
          aria-label="Undo"
          title="Undo"
          disabled={!h?.canUndo}
          onClick={() => {
            h?.undo();
            show();
          }}
        >
          <Undo2 size={17} />
        </button>
        <button
          type="button"
          className={icon}
          aria-label="Redo"
          title="Redo"
          disabled={!h?.canRedo}
          onClick={() => {
            h?.redo();
            show();
          }}
        >
          <Redo2 size={17} />
        </button>
        {project && (
          <>
            <select
              aria-label="Frame size"
              className={select}
              value={`${project.width}x${project.height}`}
              onChange={(e) => {
                const [width, height] = e.target.value.split('x').map(Number) as [number, number];
                change({ ...project, width, height });
              }}
            >
              {!SIZES.some(([w, hh]) => w === project.width && hh === project.height) && (
                <option value={`${project.width}x${project.height}`}>
                  {project.width} × {project.height}
                </option>
              )}
              {SIZES.map(([w, hh]) => (
                <option key={`${w}x${hh}`} value={`${w}x${hh}`}>
                  {w} × {hh}
                </option>
              ))}
            </select>
            <select
              aria-label="Frame rate"
              title={
                length > 0 ? 'The frame rate can change while the timeline is empty' : undefined
              }
              disabled={length > 0}
              className={`${select} disabled:opacity-60`}
              value={`${project.fps.num}/${project.fps.den}`}
              onChange={(e) => {
                const [num, den] = e.target.value.split('/').map(Number) as [number, number];
                change({ ...project, fps: { num, den } });
              }}
            >
              {RATES.map((r) => (
                <option key={r.label} value={`${r.num}/${r.den}`}>
                  {r.label} fps
                </option>
              ))}
            </select>
          </>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            className={icon}
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts"
            onClick={() => setHelp(true)}
          >
            <Keyboard size={17} />
          </button>
          <FileMenu
            project={project}
            media={media}
            online={service.ready}
            onOpen={(f) => void openProject(f)}
            onNew={() => {
              setSaved(null);
              setSelected(null);
              setRange(null);
              change(emptyProject());
            }}
            onSample={() => {
              setSaved(null);
              setRange(null);
              change(starter());
            }}
            onSaveOnline={() => void saveOnline()}
          />
          <Button
            look="main"
            small
            disabled={!ready || length === 0}
            onClick={() => {
              player.current?.pause();
              setExporting(true);
            }}
          >
            <Download size={15} aria-hidden="true" /> Export
          </Button>
        </div>
      </div>
      {message && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-line bg-panel2 px-4 py-2 text-[13px]"
        >
          {message}
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setMessage('')}
            className="grid h-7 w-7 place-items-center rounded text-ink2 hover:text-ink"
          >
            <X size={15} />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside
          aria-label="Library"
          className="order-2 max-h-72 overflow-y-auto border-line bg-panel max-lg:border-t lg:order-none lg:max-h-none lg:w-[var(--left)] lg:shrink-0"
        >
          <Library
            media={media}
            busy={busy}
            onAdd={(m) => addMedia(m)}
            onText={addText}
            onTitle3D={service.can?.blender ? () => setTitling(true) : undefined}
            onFiles={(f) => void openFiles(f)}
            onForget={(m) => {
              void forgetLocal(m.id);
              setLocal((all) => all.filter((x) => x.id !== m.id));
            }}
          />
        </aside>
        <Grip onPointerDown={resize('left', 1)} />
        <section
          aria-label="Preview"
          className="order-first flex min-w-0 flex-1 flex-col lg:order-none"
        >
          <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black max-lg:aspect-video">
            <canvas
              ref={canvas}
              onClick={(e) => void pickColor(e)}
              className={`absolute inset-0 h-full w-full object-contain ${picking ? 'cursor-crosshair' : ''}`}
            />
            {!ready && (
              <p className="relative animate-pulse text-sm text-ink2">Opening the Studio</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-line bg-panel px-2 py-1">
            <Clock frame={frame} project={project} onSeek={seek} />
            <div className="mx-auto flex items-center">
              <button
                type="button"
                className={icon}
                aria-label="First frame"
                title="First frame"
                onClick={() => seek(0)}
              >
                <SkipBack size={17} />
              </button>
              <button
                type="button"
                className={icon}
                aria-label="Back one frame"
                title="Back one frame"
                onClick={() => seek(frame.get() - 1)}
              >
                <StepBack size={17} />
              </button>
              <button
                type="button"
                className="mx-1 grid h-10 w-10 place-items-center rounded-full bg-ink text-bg hover:bg-white"
                aria-label={playing ? 'Pause' : 'Play'}
                title={playing ? 'Pause' : 'Play'}
                onClick={() => player.current?.toggle()}
              >
                {playing ? (
                  <Pause size={18} fill="currentColor" />
                ) : (
                  <Play size={18} fill="currentColor" className="ml-0.5" />
                )}
              </button>
              <button
                type="button"
                className={icon}
                aria-label="Forward one frame"
                title="Forward one frame"
                onClick={() => seek(frame.get() + 1)}
              >
                <StepForward size={17} />
              </button>
              <button
                type="button"
                className={icon}
                aria-label="Last frame"
                title="Last frame"
                onClick={() => seek(length - 1)}
              >
                <SkipForward size={17} />
              </button>
            </div>
            <button
              type="button"
              className={icon}
              aria-pressed={loop}
              disabled={!range}
              aria-label="Repeat the range"
              title={range ? 'Repeat the range' : 'Mark a range with I and O first'}
              onClick={() => setLoop(!loop)}
            >
              <Repeat size={16} />
            </button>
            <button
              type="button"
              className={icon}
              aria-pressed={wipe !== null}
              aria-label="Compare before and after"
              title="Compare before and after"
              onClick={() => setWipe(wipe === null ? 0.5 : null)}
            >
              <Columns2 size={16} />
            </button>
            <label className="text-xs text-ink3">
              <span className="sr-only">Preview resolution</span>
              <select
                className={select}
                value={canSee}
                onChange={(e) => setQuality((1 / Number(e.target.value)) as Quality)}
              >
                <option value="1">Full</option>
                <option value="2">Half</option>
                <option value="4">Quarter</option>
              </select>
            </label>
          </div>
          {wipe !== null && (
            <label className="flex items-center gap-3 border-t border-line bg-panel px-4 py-1.5 text-[13px] text-ink2">
              Before
              <input
                type="range"
                aria-label="Where before ends and after begins"
                min={0}
                max={1}
                step={0.005}
                value={wipe}
                onChange={(e) => setWipe(Number(e.target.value))}
                className="grow accent-accent"
              />
              After
            </label>
          )}
        </section>
        <Grip onPointerDown={resize('right', -1)} />
        <aside
          aria-label="Settings"
          className="order-3 flex flex-col border-line bg-panel max-lg:border-t lg:order-none lg:w-[var(--right)] lg:shrink-0"
        >
          <div className="border-b border-line p-3">
            <canvas
              ref={scopeCanvas}
              width={256}
              height={160}
              role="img"
              aria-label={`${SCOPES.find((s) => s.id === scope)?.label} of the picture`}
              className="h-32 w-full rounded-md bg-black"
            />
            <div className="mt-2 flex flex-wrap gap-1">
              {SCOPES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={scope === s.id}
                  onClick={() => setScope(s.id)}
                  className="min-h-7 rounded-md px-2 text-xs text-ink2 hover:text-ink aria-pressed:bg-panel2 aria-pressed:text-ink"
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Inspector
              clip={found?.clip ?? null}
              media={mediaOf(found?.clip.asset)}
              luts={luts}
              picking={picking}
              scenes={Boolean(scenes?.some((s) => found && s > found.clip.source_in))}
              onChange={(patch, key) =>
                project &&
                selected &&
                change(patchClip(project, selected, patch), `${selected}-${key}`)
              }
              onSettle={settle}
              onSpeed={(v) =>
                project &&
                selected &&
                change(
                  setSpeed(project, selected, v, mediaOf(found?.clip.asset)),
                  `${selected}-speed`,
                )
              }
              onPick={() => setPicking(!picking)}
              onLut={(f) => void openLut(f)}
              onSplitScenes={splitScenes}
            />
          </div>
        </aside>
      </div>

      <Grip flat onPointerDown={resize('bottom', -1)} />
      <section
        aria-label="Timeline"
        className="flex h-[340px] shrink-0 flex-col border-t border-line lg:h-[var(--bottom)]"
      >
        <div className="flex items-center gap-0.5 overflow-x-auto border-b border-line bg-panel px-2 py-0.5">
          <button
            type="button"
            className={icon}
            aria-label="Split at the playhead"
            title="Split at the playhead (S)"
            onClick={split}
          >
            <Scissors size={16} />
          </button>
          <button
            type="button"
            className={icon}
            aria-label="Remove the clip"
            title="Remove the clip (Delete)"
            disabled={!found}
            onClick={() => remove(false)}
          >
            <Trash2 size={16} />
          </button>
          <button
            type="button"
            className={icon}
            aria-label="Remove the clip and close the gap"
            title="Remove and close the gap (Shift+Delete)"
            disabled={!found}
            onClick={() => remove(true)}
          >
            <Magnet size={16} />
          </button>
          <button
            type="button"
            className={icon}
            aria-label="Add or remove a marker"
            title="Marker (M)"
            onClick={mark}
          >
            <Bookmark size={16} />
          </button>
          <span className="mx-1 h-5 w-px bg-line" />
          <Button small look="quiet" title="Start of the range (I)" onClick={setIn}>
            In
          </Button>
          <Button small look="quiet" title="End of the range (O)" onClick={setOut}>
            Out
          </Button>
          {range && project && (
            <span className="flex items-center gap-1 whitespace-nowrap font-mono text-xs text-accent2">
              {toTimecode(range.end - range.start, project.fps)}
              <button
                type="button"
                aria-label="Clear the range"
                title="Clear the range (X)"
                onClick={() => setRange(null)}
                className="grid h-7 w-7 place-items-center rounded hover:bg-panel2"
              >
                <X size={13} />
              </button>
            </span>
          )}
          <span className="mx-1 h-5 w-px bg-line" />
          {(['video', 'audio'] as const).map((kind) => (
            <Button
              key={kind}
              small
              look="quiet"
              disabled={!project || project.tracks.length >= 20}
              onClick={() => {
                if (!project) return;
                const n = project.tracks.filter((t) => t.kind === kind).length + 1;
                change({
                  ...project,
                  tracks: [
                    ...project.tracks,
                    {
                      id: newId(),
                      kind,
                      name: `${kind === 'video' ? 'Video' : 'Audio'} ${n}`,
                      muted: false,
                      clips: [],
                    },
                  ],
                });
              }}
            >
              <Plus size={13} aria-hidden="true" />{' '}
              {kind === 'video' ? 'Video track' : 'Audio track'}
            </Button>
          ))}
          <div className="ml-auto flex items-center">
            <button
              type="button"
              className={icon}
              aria-label="Zoom out"
              title="Zoom out"
              onClick={() => zoomBy(1 / 1.4)}
            >
              <Minus size={15} />
            </button>
            <input
              type="range"
              aria-label="Timeline zoom"
              min={Math.log(0.05)}
              max={Math.log(24)}
              step={0.01}
              value={Math.log(zoom)}
              onChange={(e) => setZoom(Math.exp(Number(e.target.value)))}
              className="w-28 accent-accent"
            />
            <button
              type="button"
              className={icon}
              aria-label="Zoom in"
              title="Zoom in"
              onClick={() => zoomBy(1.4)}
            >
              <Plus size={15} />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1">
          {project && (
            <Timeline
              project={project}
              media={media}
              selected={selected}
              range={range}
              zoom={zoom}
              frame={frame}
              scroller={scroller}
              onSeek={seek}
              onSelect={setSelected}
              onChange={change}
              onSettle={settle}
              onDropMedia={(id, track, at) => {
                const m = mediaOf(id);
                if (m) addMedia(m, track, at);
              }}
              onDropFiles={(files, track, at) => void openFiles(files, track, at)}
            />
          )}
        </div>
      </section>

      {exporting && project && player.current && (
        <ExportDialog
          project={project}
          media={media}
          luts={luts}
          player={player.current}
          range={range}
          service={service}
          onClose={() => setExporting(false)}
        />
      )}
      {titling && project && (
        <Title3D
          fps={project.fps}
          onClose={() => setTitling(false)}
          onReady={async (id) => {
            const asset = await call<Asset>(`/assets/${id}`);
            await service.refresh();
            addMedia(fromAsset(asset), undefined, undefined, { key_on: 1, key_color: rgb(SCREEN) });
          }}
        />
      )}
      {help && <Help onClose={() => setHelp(false)} />}
    </div>
  );
}

const Grip = ({
  flat,
  onPointerDown,
}: {
  flat?: boolean;
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
}) => (
  <div
    aria-hidden="true"
    onPointerDown={onPointerDown}
    className={`hidden shrink-0 touch-none bg-line transition-colors hover:bg-accent lg:block ${flat ? '-mb-px h-1 cursor-row-resize' : 'w-1 cursor-col-resize'}`}
  />
);

function Clock({
  frame,
  project,
  onSeek,
}: {
  frame: Live<number>;
  project: Project | null;
  onSeek: (f: number) => void;
}) {
  const at = useLiveValue(frame);
  const [typed, setTyped] = useState<string | null>(null);
  if (!project) return null;
  const go = () => {
    const f =
      typed === null
        ? null
        : /^\d+$/.test(typed)
          ? Number(typed)
          : fromTimecode(typed, project.fps);
    if (f !== null) onSeek(f);
    setTyped(null);
  };
  return (
    <div className="flex items-baseline gap-3 px-2">
      <input
        aria-label="Timecode. Type one, or a frame number, to go there"
        value={typed ?? toTimecode(at, project.fps)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={go}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setTyped(null);
        }}
        className="w-[112px] rounded bg-transparent font-mono text-[15px] tabular-nums hover:bg-panel2"
      />
      <span className="w-20 font-mono text-xs tabular-nums text-ink3">frame {at}</span>
    </div>
  );
}

function FileMenu({
  project,
  media,
  online,
  onOpen,
  onNew,
  onSample,
  onSaveOnline,
}: {
  project: Project | null;
  media: Media[];
  online: boolean;
  onOpen: (f: File) => void;
  onNew: () => void;
  onSample: () => void;
  onSaveOnline: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDetailsElement>(null);
  const name = project?.name.replace(/[^\w -]+/g, '').trim() || 'project';
  const items: Array<[string, () => void]> = [
    ['New project', onNew],
    ['Open the sample', onSample],
    ['Open a project or .otio file', () => input.current?.click()],
    [
      'Save as a project file',
      () =>
        project && download(`${name}.json`, JSON.stringify(project, null, 2), 'application/json'),
    ],
    [
      'Save as OpenTimelineIO',
      () => project && download(`${name}.otio`, toOtio(project, media), 'application/json'),
    ],
    ...(online ? [['Save on the media service', onSaveOnline] as [string, () => void]] : []),
  ];
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (box.current?.open && !box.current.contains(e.target as Node)) box.current.open = false;
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  return (
    <details ref={box} className="relative">
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-lg border border-line bg-panel2 px-2.5 text-[13px] font-semibold hover:border-ink3">
        <FolderOpen size={15} aria-hidden="true" /> File
      </summary>
      <ul className="absolute right-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-line bg-panel p-1.5 shadow-card">
        {items.map(([label, act]) => (
          <li key={label}>
            <button
              type="button"
              onClick={() => {
                act();
                if (box.current) box.current.open = false;
              }}
              className="block min-h-9 w-full rounded-lg px-3 text-left text-[13px] hover:bg-panel2"
            >
              {label}
            </button>
          </li>
        ))}
      </ul>
      <input
        ref={input}
        type="file"
        accept=".json,.otio"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onOpen(f);
        }}
      />
    </details>
  );
}

function Help({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => box.current?.showModal(), []);
  return (
    <dialog
      ref={box}
      onClose={onClose}
      aria-label="Keyboard shortcuts"
      className="m-auto w-[min(520px,94vw)] rounded-2xl border border-line bg-panel p-0 text-ink backdrop:bg-black/70"
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
        <h2 className="font-semibold">Keyboard shortcuts</h2>
        <Button small look="quiet" aria-label="Close" onClick={() => box.current?.close()}>
          <X size={18} />
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 p-5 text-sm">
        {KEYS.map(([k, what]) => (
          <div key={k} className="contents">
            <dt className="whitespace-nowrap font-mono text-[13px] text-ink">{k}</dt>
            <dd className="text-ink2">{what}</dd>
          </div>
        ))}
      </dl>
    </dialog>
  );
}
