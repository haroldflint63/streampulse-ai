import { type Media, newId } from './project';
import { nearestRate, type Rate } from './timecode';

/** Files opened in the browser. They stay on this computer: IndexedDB keeps them between visits. */
export const MAX_LOCAL_MB = 1024;
const KEEP_MB = 300;

function store<T>(mode: IDBTransactionMode, use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('streampulse-studio', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('files', mode);
      const req = use(tx.objectStore('files'));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

type Kept = Omit<Media, 'url'> & { file: Blob };

/** Browsers do not tell the frame rate, so this plays a moment and times the frames. */
export async function measureRate(url: string): Promise<{ fps: Rate; uneven: boolean }> {
  const v = document.createElement('video');
  v.muted = true;
  v.src = url;
  v.playsInline = true;
  const times: number[] = [];
  const guess = { fps: { num: 30, den: 1 }, uneven: true };
  if (!('requestVideoFrameCallback' in v)) return guess;
  try {
    await v.play();
  } catch {
    return guess;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2_500);
    const next = (_: number, m: VideoFrameCallbackMetadata) => {
      times.push(m.mediaTime);
      if (times.length >= 40) {
        clearTimeout(timer);
        resolve();
      } else v.requestVideoFrameCallback(next);
    };
    v.requestVideoFrameCallback(next);
  });
  v.pause();
  v.removeAttribute('src');
  v.load();
  return rateFrom(times) ?? guess;
}

/** Skipped frames leave gaps of whole frames, so the usual gap is one frame. */
export function rateFrom(times: number[]): { fps: Rate; uneven: boolean } | null {
  const gaps = times
    .slice(1)
    .map((t, i) => t - times[i]!)
    .filter((g) => g > 0.004);
  if (gaps.length < 8) return null;
  const usual = [...gaps].sort((a, b) => a - b)[gaps.length >> 1]!;
  const counts = gaps.map((g) => Math.max(1, Math.round(g / usual)));
  const frame = gaps.reduce((a, b) => a + b, 0) / counts.reduce((a, b) => a + b, 0);
  const uneven =
    gaps.filter((g, i) => Math.abs(g - counts[i]! * frame) > frame * 0.2).length >
    gaps.length * 0.1;
  const fps = nearestRate(1 / frame);
  return {
    fps: fps ?? { num: Math.max(1, Math.round(1 / frame)), den: 1 },
    uneven: uneven || !fps,
  };
}

export async function openLocal(file: File): Promise<Media> {
  if (!file.type.startsWith('video/') && !file.type.startsWith('audio/'))
    throw new Error(`${file.name} is not a video or sound file.`);
  if (file.size > MAX_LOCAL_MB * 1_048_576)
    throw new Error(`${file.name} is larger than ${MAX_LOCAL_MB} MB.`);
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.preload = 'metadata';
  v.src = url;
  await new Promise<void>((resolve, reject) => {
    v.onloadedmetadata = () => resolve();
    v.onerror = () => reject(new Error(`This browser cannot play ${file.name}.`));
  });
  const picture = v.videoWidth > 0;
  const { fps, uneven } = picture
    ? await measureRate(url)
    : { fps: { num: 25, den: 1 }, uneven: false };
  const media: Media = {
    id: `local-${newId()}`,
    name: file.name,
    url,
    fps,
    frames: Math.max(1, Math.floor((v.duration * fps.num) / fps.den + 0.01)),
    width: v.videoWidth,
    height: v.videoHeight,
    audio: true,
    uneven,
  };
  if (file.size <= KEEP_MB * 1_048_576) {
    const { url: _, ...facts } = media;
    await store('readwrite', (s) => s.put({ ...facts, file } satisfies Kept)).catch(() => {});
  }
  return media;
}

export async function localFiles(): Promise<Media[]> {
  const all = await store<Kept[]>('readonly', (s) => s.getAll()).catch(() => []);
  return all.map(({ file, ...m }) => ({ ...m, url: URL.createObjectURL(file) }));
}

export const forgetLocal = (id: string) => store('readwrite', (s) => s.delete(id));

const waves = new Map<string, Promise<number[] | null>>();
export const WAVE_RATE = 50;

/** The loudest sample in each fiftieth of a second. Long files are left out, as they fill the memory. */
export function waveform(m: Media): Promise<number[] | null> {
  let w = waves.get(m.id);
  if (!w) {
    w = (async () => {
      if (m.id.startsWith('sample') && m.id !== 'sample-screen') {
        const res = await fetch('/demo/waveform.json');
        return ((await res.json()) as { peaks: number[] }).peaks;
      }
      if (m.remote) {
        const res = await fetch(m.url.replace(/files\/proxy\.mp4$/, 'files/waveform.json'));
        return res.ok ? ((await res.json()) as { peaks: number[] }).peaks : null;
      }
      const res = await fetch(m.url);
      const body = await res.arrayBuffer();
      if (body.byteLength > 200 * 1_048_576) return null;
      const audio = await new OfflineAudioContext(1, 1, 8_000).decodeAudioData(body);
      const x = audio.getChannelData(0);
      const n = Math.floor(audio.sampleRate / WAVE_RATE);
      return Array.from({ length: Math.floor(x.length / n) }, (_, i) => {
        let top = 0;
        for (let k = i * n; k < (i + 1) * n; k++) top = Math.max(top, Math.abs(x[k]!));
        return Number(top.toFixed(3));
      });
    })().catch(() => null);
    waves.set(m.id, w);
  }
  return w;
}
