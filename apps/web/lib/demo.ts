'use client';
import { useEffect, useState } from 'react';
import type { Project } from './studio/project';

/** Files in public/demo, made by services/media/scripts/build_demo.py with the real service. */
export interface Shot {
  index: number;
  start: number;
  end: number;
  start_frame: number;
  end_frame: number;
  kind: 'start' | 'cut' | 'fade';
}
export interface Analysis {
  shots: Shot[];
  motion: { rate: number; level: number[]; camera: string[]; columns: number[][] };
  picture: [number, number, number, number];
}
export type Severity = 'error' | 'warning' | 'info';
export interface QcIssue {
  id: number;
  check: string;
  severity: Severity;
  title: string;
  detail: string;
  fix: string;
  start: number | null;
  end: number | null;
  value: number | null;
  frame?: number;
  end_frame?: number;
  timecode?: string;
  thumbnail?: string;
}
export interface QcReport {
  score: number;
  checks: Array<{
    id: string;
    title: string;
    status: 'passed' | 'note' | 'warning' | 'failed' | 'skipped';
    why: string;
  }>;
  issues: QcIssue[];
  measured: Record<string, unknown>;
  info: import('./media').MediaInfo;
}
export interface Cue {
  start: number;
  end: number;
  text: string;
}
export interface Summary {
  madeAt: string;
  machine: string;
  ffmpeg: string;
  faults: Array<{ check: string; start: number; end: number; label: string }>;
  scores: { clean: number; damaged: number; repaired: number };
  repair: { project: Omit<Project, 'version'>; seconds: number; renderer: string };
  highlight: {
    versions: Array<{ shape: string; file: string; width: number; height: number; frames: number }>;
    cues: Cue[];
    start: number;
    end: number;
    seconds: number;
    plan: { reasons: string[]; scenes: number[] };
  };
  captions: Cue[];
  compare: { psnr: number; ssim: number; vmaf: number | null; vmaf_note: string; frames: number };
  farm: { killedAt: number; recovered: number };
}
export interface FarmWorker {
  id: string;
  alive: boolean;
  op: string;
  job: string;
  cpu: number;
  memory_mb: number;
  done: number;
  gpu: string;
}
export interface FarmJob {
  id: string;
  op: string;
  title: string;
  state: string;
  progress: number;
  worker: string;
  attempts: number;
  priority: string;
  error: string;
  took?: number | null;
  seconds_left?: number | null;
}
export interface FarmFrame {
  t: number;
  queue: { ready: number; delayed: number; running: number; dead: number };
  recovered: number;
  totals: Record<string, number>;
  workers: FarmWorker[];
  jobs: FarmJob[];
  logs: Array<{ t: number; worker: string; text: string }>;
}
export interface Recording {
  killedAt: number;
  frames: FarmFrame[];
}

const kept = new Map<string, Promise<unknown>>();

export function loadDemo<T>(name: string): Promise<T> {
  let p = kept.get(name);
  if (!p) {
    p = fetch(`/demo/${name}`).then((r) => {
      if (!r.ok) throw new Error(`/demo/${name} answered ${r.status}`);
      return r.json();
    });
    p.catch(() => kept.delete(name));
    kept.set(name, p);
  }
  return p as Promise<T>;
}

export function useDemo<T>(name: string | null): { data: T | null; failed: boolean } {
  const [state, set] = useState<{ name: string | null; data: T | null; failed: boolean }>({
    name: null,
    data: null,
    failed: false,
  });
  useEffect(() => {
    if (!name) return;
    let on = true;
    loadDemo<T>(name)
      .then((data) => on && set({ name, data, failed: false }))
      .catch(() => on && set({ name, data: null, failed: true }));
    return () => {
      on = false;
    };
  }, [name]);
  return state.name === name ? state : { data: null, failed: false };
}

export const FILM = '/media/sintel-trailer.mp4';
