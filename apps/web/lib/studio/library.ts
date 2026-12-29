import { type Asset, call, follow, MEDIA_API, mediaUrl, submit, upload } from '../media';
import type { Media, Project } from './project';
import type { Rate } from './timecode';

/** Films that ship with the site, so everything works without an upload. */
const FILM_FPS: Rate = { num: 24, den: 1 };
const film = (id: string, name: string, url: string, frames = 1253): Media => ({
  id,
  name,
  url,
  fps: FILM_FPS,
  frames,
  width: 854,
  height: 480,
  audio: true,
});
export const SAMPLES: Media[] = [
  film('sample', 'sintel-trailer.mp4', '/media/sintel-trailer.mp4'),
  film('sample-damaged', 'sintel-damaged.mp4', '/demo/damaged.mp4'),
  {
    id: 'sample-screen',
    name: 'green-screen.mp4',
    url: '/media/green-screen.mp4',
    fps: { num: 30000, den: 1001 },
    frames: 120,
    width: 1280,
    height: 720,
    audio: false,
  },
];

export const fromAsset = (a: Asset): Media => ({
  id: a.id,
  name: a.name,
  // The proxy has a keyframe every half second, so it follows the playhead without waiting.
  url: mediaUrl(a.files['proxy.mp4'] ?? a.url),
  fps: { num: a.info.fps_num, den: a.info.fps_den },
  frames: a.info.frames,
  width: a.info.width,
  height: a.info.height,
  audio: Boolean(a.info.audio_codec),
  uneven: a.info.variable_rate,
  remote: true,
});

/** Sends a file the browser can read to the media service, which keeps one copy of each. */
export async function sendFile(
  file: File,
  onProgress: (share: number, note: string) => void = () => {},
): Promise<Asset> {
  const { asset, job } = await upload(file, (s) => onProgress(s / 2, 'Uploading'));
  const done = await follow(job.id, (j) => onProgress(0.5 + j.progress / 2, j.note || 'Preparing'));
  if (done.state !== 'done') throw new Error(done.error || 'The file could not be prepared.');
  return call<Asset>(`/assets/${asset.id}`);
}

export async function sendUrl(
  url: string,
  name: string,
  onProgress?: (s: number, n: string) => void,
) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${name} could not be read.`);
  return sendFile(new File([await res.blob()], name, { type: 'video/mp4' }), onProgress);
}

/** Uploads what the service does not have yet and points the clips at its copies. */
export async function onService(
  project: Project,
  media: Media[],
  onProgress?: (s: number, n: string) => void,
): Promise<{ project: Project; added: Map<string, Asset> }> {
  const added = new Map<string, Asset>();
  const used = new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.asset).filter(Boolean)));
  for (const id of used) {
    const m = media.find((x) => x.id === id);
    if (!m) throw new Error('A clip uses a file that is not in the library.');
    if (!m.remote) added.set(m.id, await sendUrl(m.url, m.name, onProgress));
  }
  const tracks = project.tracks.map((t) => ({
    ...t,
    clips: t.clips.map((c) =>
      c.asset && added.has(c.asset) ? { ...c, asset: added.get(c.asset)!.id } : c,
    ),
  }));
  return { project: { ...project, tracks }, added };
}

export const renderOnService = (project: Project, options: Record<string, unknown> = {}) =>
  submit('render', { project, ...options });

export const hasService = Boolean(MEDIA_API);

const HANDOFF = 'streampulse.studio.open';

/** Leaves a project for the Studio to open. Go to /studio afterwards. */
export function leaveForStudio(project: Project): void {
  sessionStorage.setItem(HANDOFF, JSON.stringify(project));
}
export function takeFromHandoff(): unknown {
  const text = sessionStorage.getItem(HANDOFF);
  sessionStorage.removeItem(HANDOFF);
  return text ? JSON.parse(text) : null;
}
