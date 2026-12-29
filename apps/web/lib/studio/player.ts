import { FrameRenderer, type Layer, type Lut } from '@streampulse/effects';
import { type Clip, endOf, lengthOf, type Media, type Project, sourceFrame } from './project';
import { drawText, motion } from './text';
import { perSecond } from './timecode';

interface Source {
  el: HTMLVideoElement;
  gain: GainNode | null;
  /** Set after a failure, so one bad file does not stop the others. */
  broken: boolean;
}
export type Quality = 1 | 0.5 | 0.25;

const AHEAD_S = 1.5;
const settled = (el: HTMLVideoElement, name: string, ms = 4_000) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      el.removeEventListener(name, done);
      el.removeEventListener('error', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    el.addEventListener(name, done);
    el.addEventListener('error', done);
  });

/**
 * Plays a project on a canvas.
 *
 * When still, it waits for the exact frame of every clip and then draws. While playing, the sound
 * clock leads: each clip plays by itself and is put back in place if it drifts.
 */
export class Player {
  readonly gl: FrameRenderer;
  private readonly stage: OffscreenCanvas;
  private readonly view: CanvasRenderingContext2D;
  private sources = new Map<string, Source>();
  private texts = new Map<string, OffscreenCanvas>();
  private solids = new Map<string, OffscreenCanvas>();
  private audio: AudioContext | null = null;
  private out: GainNode | null = null;
  private project!: Project;
  private media = new Map<string, Media>();
  private raf = 0;
  private startedAt = 0;
  private startedFrame = 0;
  private wanted: number | null = null;
  private seeking = false;
  private taking: CanvasCaptureMediaStreamTrack | null = null;
  private last: Array<{ layer: Layer; plain: Layer }> = [];
  frame = 0;
  playing = false;
  private closed = false;
  quality: Quality = 0.5;
  /** Where the untouched picture ends, 0 to 1, or null for no comparison. */
  wipe: number | null = null;
  loop: { start: number; end: number } | null = null;
  onFrame: (frame: number) => void = () => {};
  onState: (playing: boolean) => void = () => {};
  onDraw: () => void = () => {};
  onProblem: (text: string) => void = () => {};

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly font: string,
  ) {
    this.stage = new OffscreenCanvas(16, 16);
    this.gl = new FrameRenderer(this.stage);
    this.view = canvas.getContext('2d', { alpha: false, willReadFrequently: false })!;
  }

  setMedia(all: Media[]): void {
    this.media = new Map(all.map((m) => [m.id, m]));
  }

  addLut(id: string, lut: Lut): void {
    this.gl.addLut(id, lut);
  }

  setProject(p: Project): void {
    this.project = p;
    const used = new Set(p.tracks.flatMap((t) => t.clips.map((c) => this.key(c))));
    for (const [key, s] of this.sources) {
      if (used.has(key)) continue;
      s.el.pause();
      s.el.removeAttribute('src');
      s.el.load();
      s.gain?.disconnect();
      this.sources.delete(key);
    }
    if (this.playing) this.sync(this.frame);
    else void this.seek(this.frame);
  }

  /** Splitting a clip gives it a new element, because two parts can be needed at once. */
  private key(c: Clip): string {
    return `${c.id}:${c.asset}`;
  }

  private source(c: Clip): Source | null {
    const m = this.media.get(c.asset ?? '');
    if (!m) return null;
    const key = this.key(c);
    let s = this.sources.get(key);
    if (!s) {
      const el = document.createElement('video');
      el.playsInline = true;
      el.preload = 'auto';
      if (/^https?:/.test(m.url)) el.crossOrigin = 'anonymous';
      el.src = m.url;
      const made: Source = { el, gain: null, broken: false };
      el.addEventListener('error', () => {
        made.broken = true;
        this.onProblem(`${m.name} cannot be played by this browser.`);
      });
      this.sources.set(key, made);
      s = made;
    }
    if (this.audio && !s.gain && !s.broken) {
      s.gain = this.audio.createGain();
      this.audio.createMediaElementSource(s.el).connect(s.gain).connect(this.out!);
    }
    return s;
  }

  private active(frame: number, ahead = 0): Clip[] {
    return this.project.tracks
      .filter((t) => !t.muted)
      .flatMap((t) => t.clips)
      .filter((c) => c.kind === 'media' && c.start <= frame + ahead && frame < endOf(c));
  }

  private timeAt(c: Clip, frame: number): number {
    const m = this.media.get(c.asset ?? '')!;
    // The middle of a frame, so rounding cannot show the one before it.
    const at = Math.min(
      m.frames - 1,
      sourceFrame(c, Math.max(c.start, frame), m.fps, this.project.fps),
    );
    return (at + 0.5) / perSecond(m.fps);
  }

  /** Shows one exact frame. Only the newest of several quick requests is drawn. */
  async seek(frame: number): Promise<void> {
    this.frame = Math.max(0, Math.round(frame));
    this.onFrame(this.frame);
    if (this.playing) return this.restart();
    this.wanted = this.frame;
    if (this.seeking) return;
    this.seeking = true;
    try {
      while (this.wanted !== null) {
        const at: number = this.wanted;
        this.wanted = null;
        await Promise.all(
          this.active(at).map(async (c) => {
            const s = this.source(c);
            if (!s || s.broken) return;
            s.el.pause();
            if (s.el.readyState < 1) await settled(s.el, 'loadedmetadata');
            const t = this.timeAt(c, at);
            if (Math.abs(s.el.currentTime - t) > 1e-4 || s.el.readyState < 2) {
              s.el.currentTime = t;
              await settled(s.el, 'seeked');
            }
          }),
        );
        if (this.wanted === null) this.draw(at);
      }
    } finally {
      this.seeking = false;
    }
  }

  async play(): Promise<void> {
    if (this.playing) return;
    if (!this.audio) {
      this.audio = new AudioContext({ latencyHint: 'interactive' });
      this.out = this.audio.createGain();
      const limit = this.audio.createDynamicsCompressor();
      limit.threshold.value = -1;
      limit.ratio.value = 20;
      limit.attack.value = 0.002;
      this.out.connect(limit).connect(this.audio.destination);
    }
    // Without a click first, browsers leave this waiting. The picture can play anyway.
    await Promise.race([this.audio.resume(), new Promise((r) => setTimeout(r, 300))]);
    const stop = this.loop?.end ?? lengthOf(this.project);
    if (this.frame >= stop - 1) this.frame = this.loop?.start ?? 0;
    this.playing = true;
    this.onState(true);
    await this.restart();
  }

  private async restart(): Promise<void> {
    cancelAnimationFrame(this.raf);
    const from = this.frame;
    await Promise.all(
      this.active(from).map(async (c) => {
        const s = this.source(c);
        if (!s || s.broken) return;
        if (s.el.readyState < 1) await settled(s.el, 'loadedmetadata');
        s.el.currentTime = this.timeAt(c, from);
        await settled(s.el, 'seeked', 1_500);
      }),
    );
    if (this.closed || !this.playing || this.frame !== from) return;
    const sound = this.audio?.state === 'running' ? this.audio : null;
    const now = () => (sound ? sound.currentTime : performance.now() / 1000);
    this.startedAt = now();
    this.startedFrame = from;
    this.sync(from);
    const tick = () => {
      if (!this.playing) return;
      const passed = (now() - this.startedAt) * perSecond(this.project.fps);
      const at = this.startedFrame + Math.floor(passed + 0.001);
      const end = this.loop?.end ?? lengthOf(this.project);
      if (at >= end) {
        if (this.loop) {
          this.frame = this.loop.start;
          void this.restart();
        } else {
          this.pause();
          void this.seek(Math.max(0, end - 1));
        }
        return;
      }
      if (at !== this.frame) {
        this.frame = at;
        this.sync(at);
        this.draw(at);
        this.onFrame(at);
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  /** Starts, stops and corrects the clips' own playback, and gets the next ones ready. */
  private sync(frame: number): void {
    const now = new Set(this.active(frame).map((c) => this.key(c)));
    for (const [key, s] of this.sources) if (!now.has(key) && !s.el.paused) s.el.pause();
    for (const c of this.active(frame, Math.ceil(AHEAD_S * perSecond(this.project.fps)))) {
      const s = this.source(c);
      if (!s || s.broken) continue;
      if (!now.has(this.key(c))) {
        const first = this.timeAt(c, c.start);
        if (s.el.readyState >= 1 && !s.el.seeking && Math.abs(s.el.currentTime - first) > 0.02)
          s.el.currentTime = first;
        continue;
      }
      const t = this.timeAt(c, frame);
      s.el.playbackRate = Math.min(8, Math.max(0.1, c.speed));
      s.el.preservesPitch = true;
      if (s.gain) s.gain.gain.value = c.volume;
      if (Math.abs(s.el.currentTime - t) > 0.12 * Math.max(1, c.speed) && !s.el.seeking)
        s.el.currentTime = t;
      if (this.playing && s.el.paused) void s.el.play().catch(() => {});
    }
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    for (const s of this.sources.values()) s.el.pause();
    this.onState(false);
    // The exact frame replaces whatever playback happened to show.
    void this.seek(this.frame);
  }

  toggle(): void {
    if (this.playing) this.pause();
    else void this.play();
  }

  redraw(): void {
    if (!this.playing) void this.seek(this.frame);
  }

  private layers(
    frame: number,
    width: number,
    height: number,
  ): Array<{ layer: Layer; plain: Layer }> {
    const out: Array<{ layer: Layer; plain: Layer }> = [];
    const fps = perSecond(this.project.fps);
    for (const track of this.project.tracks) {
      if (track.kind !== 'video' || track.muted) continue;
      const c = track.clips.find((x) => x.start <= frame && frame < endOf(x));
      if (!c) continue;
      let image: Layer['image'];
      let size: [number, number] = [width, height];
      let { opacity } = c;
      let placement: Layer['placement'] = c.placement;
      if (c.kind === 'text' && c.text) {
        const key = `${width}x${height}${JSON.stringify(c.text)}`;
        let canvas = this.texts.get(key);
        if (!canvas) {
          if (this.texts.size > 60) this.texts.clear();
          canvas = drawText(c.text, width, height, this.font);
          this.texts.set(key, canvas);
        }
        image = canvas;
        const [seen, shift] = motion(c.text.animate, (frame - c.start) / fps, c.length / fps);
        opacity *= seen;
        placement = {
          ...c.placement,
          position: [c.placement.position[0] + shift, c.placement.position[1]],
        };
      } else if (c.kind === 'color') {
        let canvas = this.solids.get(c.color);
        if (!canvas) {
          canvas = new OffscreenCanvas(16, 16);
          const g = canvas.getContext('2d')!;
          g.fillStyle = c.color;
          g.fillRect(0, 0, 16, 16);
          this.solids.set(c.color, canvas);
        }
        image = canvas;
        size = [16, 16];
        placement = { ...c.placement, cover: true };
      } else {
        const s = this.sources.get(this.key(c));
        if (!s || s.broken || s.el.readyState < 2) continue;
        image = s.el;
        size = [s.el.videoWidth, s.el.videoHeight];
      }
      const layer: Layer = {
        image,
        width: size[0],
        height: size[1],
        effects: c.effects,
        placement,
        opacity,
      };
      out.push({ layer, plain: { ...layer, effects: {} } });
    }
    return out;
  }

  draw(frame: number): void {
    // A seek may still finish after the page has gone.
    if (this.closed) return;
    const width = Math.max(16, Math.round((this.project.width * this.quality) / 2) * 2);
    const height = Math.max(16, Math.round((this.project.height * this.quality) / 2) * 2);
    this.gl.resize(width, height);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.last = this.layers(frame, width, height);
    const seconds = frame / perSecond(this.project.fps);
    this.gl.draw(
      this.last.map((l) => l.layer),
      frame,
      seconds,
    );
    this.view.drawImage(this.stage, 0, 0);
    if (this.wipe !== null) {
      const edge = Math.round(width * this.wipe);
      this.gl.draw(
        this.last.map((l) => l.plain),
        frame,
        seconds,
      );
      if (edge > 0) this.view.drawImage(this.stage, 0, 0, edge, height, 0, 0, edge, height);
      this.view.fillStyle = '#eceef4';
      this.view.fillRect(edge - 1, 0, 2, height);
    }
    // The scopes read the picture back, which is too slow while recording.
    if (this.taking) this.taking.requestFrame();
    else this.onDraw();
  }

  /** Records the preview while it plays. It takes as long as the video lasts. */
  async record(
    { start, end }: { start: number; end: number },
    onProgress: (share: number) => void,
    signal: AbortSignal,
  ): Promise<{ blob: Blob; type: string }> {
    const type = [
      'video/mp4;codecs=avc1.640028,mp4a.40.2',
      'video/webm;codecs=vp9,opus',
      'video/webm',
    ].find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) throw new Error('This browser cannot record video.');
    const before = { quality: this.quality, loop: this.loop, wipe: this.wipe };
    this.pause();
    this.loop = null;
    this.wipe = null;
    this.quality = 1;
    await this.play();
    this.pause();
    await this.seek(start);
    // Zero means: take a picture only when told, which is once for each frame drawn.
    const stream = this.canvas.captureStream(0);
    this.taking = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
    const sound = this.audio!.createMediaStreamDestination();
    this.out!.connect(sound);
    for (const t of sound.stream.getAudioTracks()) stream.addTrack(t);
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 12_000_000 });
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const stopped = new Promise<void>((r) => {
      recorder.onstop = () => r();
    });
    try {
      this.loop = { start, end: end + 1 };
      recorder.start(1000);
      await this.play();
      await new Promise<void>((resolve, reject) => {
        const timer = setInterval(() => {
          onProgress((this.frame - start) / Math.max(1, end - start));
          if (signal.aborted || this.frame >= end - 1 || !this.playing) {
            clearInterval(timer);
            if (signal.aborted) reject(new DOMException('Stopped', 'AbortError'));
            else resolve();
          }
        }, 15);
      });
    } finally {
      this.pause();
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      this.taking = null;
      this.out!.disconnect(sound);
      Object.assign(this, before);
      this.redraw();
    }
    return { blob: new Blob(parts, { type }), type: type.split(';')[0]! };
  }

  /** The color at a place on the canvas before any effects, 0 to 1. A few pixels are averaged. */
  plainColor(x: number, y: number): [number, number, number] | null {
    const { width, height } = this.canvas;
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    this.gl.draw(
      this.last.map((l) => l.plain),
      this.frame,
      0,
    );
    const small = new OffscreenCanvas(5, 5);
    const g = small.getContext('2d')!;
    g.drawImage(this.stage, Math.round(x) - 2, Math.round(y) - 2, 5, 5, 0, 0, 5, 5);
    const px = g.getImageData(0, 0, 5, 5).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) sum[c]! += px[i + c]!;
    return sum.map((v) => Number((v / 25 / 255).toFixed(4))) as [number, number, number];
  }

  picture(): Promise<Blob | null> {
    return new Promise((r) => this.canvas.toBlob(r, 'image/png'));
  }

  close(): void {
    this.closed = true;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    for (const s of this.sources.values()) {
      s.el.pause();
      s.el.removeAttribute('src');
      s.el.load();
    }
    this.sources.clear();
    void this.audio?.close();
    this.gl.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
