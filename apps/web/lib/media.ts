'use client';
import { useCallback, useEffect, useState } from 'react';
import type { Project } from './studio/project';

/** The Python media service. Without its address the site shows recorded results instead. */
export const MEDIA_API = (process.env.NEXT_PUBLIC_MEDIA_API ?? '').trim().replace(/\/$/, '');
const TOKEN_KEY = 'streampulse.media-token';

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  fps_num: number;
  fps_den: number;
  frames: number;
  variable_rate: boolean;
  video_codec: string | null;
  audio_codec: string | null;
  size: number;
}
export interface Asset {
  id: string;
  name: string;
  info: MediaInfo;
  url: string;
  ready: boolean;
  files: Record<string, string>;
}
export interface Job {
  id: string;
  op: string;
  title: string;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  progress: number;
  note: string;
  worker: string;
  error: string;
  attempts: number;
  priority: string;
  created: number;
  started: number;
  finished: number;
  seconds_left: number | null;
  params: Record<string, unknown>;
  result: Record<string, unknown> & { files?: string[] };
}
export interface Capabilities {
  ffmpeg: string;
  vmaf: boolean;
  speech: boolean;
  blender: boolean;
  storage: 'disk' | 's3';
  token: boolean;
  limits: { upload_mb: number; seconds: number; pixels: number };
  jobs: Record<string, string>;
  color: { spaces: string[]; views: Record<string, string[]>; default: [string, string] };
}

export class MediaError extends Error {}

/** Kept for this tab only, and sent to the media service and nowhere else. */
export const mediaToken = {
  get: () =>
    typeof sessionStorage === 'undefined' ? '' : (sessionStorage.getItem(TOKEN_KEY) ?? ''),
  set: (v: string) => sessionStorage.setItem(TOKEN_KEY, v),
};

export const mediaUrl = (path: string): string => `${MEDIA_API}${path}`;

export async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = mediaToken.get();
  if (token) headers.set('authorization', `Bearer ${token}`);
  if (typeof init.body === 'string') headers.set('content-type', 'application/json');
  let res: Response;
  try {
    res = await fetch(mediaUrl(path), { ...init, headers, cache: 'no-store' });
  } catch {
    throw new MediaError('The media service is not answering.');
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok)
    throw new MediaError(body?.error?.message ?? `The media service answered ${res.status}.`);
  return body as T;
}

export const submit = (op: string, params: Record<string, unknown>, priority = 'normal') =>
  call<Job>('/jobs', { method: 'POST', body: JSON.stringify({ op, params, priority }) });

export const jobFile = (job: Pick<Job, 'id'>, name: string, download = false) =>
  mediaUrl(`/jobs/${job.id}/files/${name}${download ? '?download=true' : ''}`);

/** XMLHttpRequest, because fetch cannot report how much has been sent. */
export function upload(
  file: File,
  onProgress: (share: number) => void,
): Promise<{ asset: Asset; job: Job }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', mediaUrl('/assets'));
    const token = mediaToken.get();
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new MediaError('The upload was interrupted.'));
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText);
        if (xhr.status < 300) resolve(body);
        else
          reject(
            new MediaError(body.error?.message ?? `The media service answered ${xhr.status}.`),
          );
      } catch {
        reject(new MediaError(`The media service answered ${xhr.status}.`));
      }
    };
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Asks until the job is over. */
export async function follow(
  id: string,
  onChange: (j: Job) => void,
  signal?: AbortSignal,
): Promise<Job> {
  for (;;) {
    const job = await call<Job>(`/jobs/${id}`, { signal });
    onChange(job);
    if (job.state === 'done' || job.state === 'failed' || job.state === 'cancelled') return job;
    await wait(500);
    if (signal?.aborted) return job;
  }
}

/** 'none' without an address, otherwise whether the service answers. */
export function useMedia() {
  const [state, setState] = useState<'none' | 'checking' | 'ready' | 'down'>(
    MEDIA_API ? 'checking' : 'none',
  );
  const [can, setCan] = useState<Capabilities | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const refresh = useCallback(async () => {
    if (!MEDIA_API) return;
    try {
      setAssets(await call<Asset[]>('/assets'));
      setCan(await call<Capabilities>('/capabilities'));
      setState('ready');
    } catch {
      setState('down');
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { state, ready: state === 'ready', can, assets, refresh };
}

export const saveProject = (project: Project, id: string | null, version: number) =>
  call<{ id: string; version: number }>(id ? `/projects/${id}` : '/projects', {
    method: id ? 'PUT' : 'POST',
    body: JSON.stringify({ project, version }),
  });
