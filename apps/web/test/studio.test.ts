import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { rateFrom } from '../lib/studio/files';
import { fromOtio, toOtio } from '../lib/studio/otio';
import {
  addClip,
  type Clip,
  emptyProject,
  endOf,
  History,
  type Media,
  moveClip,
  newClip,
  type Project,
  parseProject,
  removeClip,
  setSpeed,
  snap,
  sourceFrame,
  splitClip,
  trimClip,
} from '../lib/studio/project';
import { chroma, histogram } from '../lib/studio/scopes';
import { fromTimecode, nearestRate, RATES, toTimecode } from '../lib/studio/timecode';

const film: Media = {
  id: 'film',
  name: 'film.mp4',
  url: '',
  fps: { num: 30000, den: 1001 },
  frames: 300,
  width: 640,
  height: 360,
  audio: true,
};
const with1 = (over: Partial<Clip> = {}): { p: Project; id: string } => {
  const c = newClip({ asset: 'film', start: 10, length: 100, ...over });
  return { p: addClip(emptyProject(), 'v1', c), id: c.id };
};
const shown = (p: Project, frame: number): number | null => {
  const c = p.tracks[0]!.clips.find((x) => x.start <= frame && frame < endOf(x));
  return c ? sourceFrame(c, frame, film.fps, p.fps) : null;
};

describe('timecode', () => {
  it('follows SMPTE drop-frame', () => {
    const r = { num: 30000, den: 1001 };
    for (const [f, t] of [
      [1799, '00:00:59;29'],
      [1800, '00:01:00;02'],
      [17982, '00:10:00;00'],
      [107892, '01:00:00;00'],
    ] as const) {
      expect(toTimecode(f, r)).toBe(t);
      expect(fromTimecode(t, r)).toBe(f);
    }
    expect(fromTimecode('00:01:00;00', r)).toBeNull();
  });
  it('gives every frame its own number at every rate', () => {
    for (const r of RATES)
      for (let f = 0; f < 40_000; f += 7) expect(fromTimecode(toTimecode(f, r), r)).toBe(f);
  });
  it('recognises measured rates', () => {
    expect(nearestRate(29.96)).toEqual({ num: 30000, den: 1001 });
    expect(nearestRate(17)).toBeNull();
  });
});

describe('editing', () => {
  it('splits without changing a single frame', () => {
    for (const speed of [1, 0.5, 2]) {
      const { p, id } = with1({ speed, source_in: 7 });
      const before = Array.from({ length: 130 }, (_, f) => shown(p, f));
      const after = splitClip(p, id, 57, film);
      expect(after.tracks[0]!.clips).toHaveLength(2);
      const now = Array.from({ length: 130 }, (_, f) => shown(after, f));
      const off = before.map((b, i) =>
        b === null ? (now[i] === null ? 0 : 99) : Math.abs(b - now[i]!),
      );
      // Source positions are whole frames, so another rate can shift by one at most.
      expect(Math.max(...off)).toBeLessThanOrEqual(1);
      expect(now[57]).toBe(before[57]);
    }
  });
  it('trims the start and keeps the rest in place', () => {
    const { p, id } = with1();
    const after = trimClip(p, id, 'start', 30, film);
    expect(shown(after, 29)).toBeNull();
    expect(shown(after, 30)).toBe(shown(p, 30));
    expect(endOf(after.tracks[0]!.clips[0]!)).toBe(110);
  });
  it('cannot trim past the source or a neighbour', () => {
    const { p, id } = with1({ start: 50, source_in: 10 });
    expect(trimClip(p, id, 'start', 0, film).tracks[0]!.clips[0]!.source_in).toBeGreaterThanOrEqual(
      0,
    );
    expect(trimClip(p, id, 'end', 9_999, film).tracks[0]!.clips[0]!.length).toBe(232);
    const two = addClip(p, 'v1', newClip({ asset: 'film', start: 170, length: 20 }));
    expect(trimClip(two, id, 'end', 9_999, film).tracks[0]!.clips[0]!.length).toBe(120);
  });
  it('never lets clips overlap', () => {
    const { p, id } = with1({ start: 0, length: 50 });
    let q = addClip(p, 'v1', newClip({ asset: 'film', start: 20, length: 30 }));
    q = moveClip(q, id, 45);
    expect(() => parseProject(q)).not.toThrow();
    expect(q.tracks[0]!.clips).toHaveLength(2);
  });
  it('changes speed and keeps the same part of the film', () => {
    const { p, id } = with1();
    const fast = setSpeed(p, id, 2, film).tracks[0]!.clips[0]!;
    expect(fast.length).toBe(50);
    expect(sourceFrame(fast, 59, film.fps, p.fps)).toBeCloseTo(shown(p, 109)!, -1);
  });
  it('closes the gap when asked', () => {
    const { p, id } = with1({ start: 0, length: 20 });
    const two = addClip(p, 'v1', newClip({ asset: 'film', start: 20, length: 20 }));
    expect(removeClip(two, id, true).tracks[0]!.clips[0]!.start).toBe(0);
    expect(removeClip(two, id).tracks[0]!.clips[0]!.start).toBe(20);
  });
  it('snaps to edges within reach only', () => {
    const { p } = with1();
    expect(snap(p, 107, 5, 0)).toBe(110);
    expect(snap(p, 90, 5, 0)).toBe(90);
  });
  it('undoes a whole drag at once', () => {
    const { p, id } = with1();
    const h = new History(p);
    for (let i = 0; i < 10; i++) h.push(moveClip(h.now, id, 20 + i), 'drag');
    h.settle();
    h.undo();
    expect(h.now).toBe(p);
    h.redo();
    expect(h.now.tracks[0]!.clips[0]!.start).toBe(29);
  });
});

describe('OpenTimelineIO', () => {
  const project = (): Project => {
    let p = emptyProject({
      name: 'Trip',
      markers: [{ frame: 12, name: 'Here', color: '#7c6cff' }],
    });
    p = addClip(
      p,
      'v1',
      newClip({
        asset: 'film',
        start: 5,
        length: 20,
        source_in: 10,
        speed: 2,
        effects: { blur: 3 },
      }),
    );
    p = addClip(p, 'v1', newClip({ asset: 'film', start: 40, length: 12, opacity: 0.5 }));
    p = addClip(
      p,
      'v2',
      newClip({
        kind: 'text',
        start: 0,
        length: 24,
        text: {
          style: 'title',
          text: 'Hello',
          sub: '',
          color: '#ffffff',
          accent: '#7c6cff',
          size: 1,
          y: null,
          animate: 'fade',
        },
      }),
    );
    return p;
  };
  it('comes back the same', () => {
    const p = project();
    const { project: back, lost } = fromOtio(toOtio(p, [film]), [film]);
    expect(lost).toEqual([]);
    expect(back).toEqual(p);
  });
  it('says what is missing instead of guessing', () => {
    const { project: back, lost } = fromOtio(toOtio(project(), [film]), []);
    expect(back.tracks[0]!.clips).toHaveLength(0);
    expect(lost).toHaveLength(2);
    expect(() => fromOtio('{"OTIO_SCHEMA":"Clip.1"}', [])).toThrow(/timeline/);
  });
  const python = process.env.TEST_PYTHON ?? '';
  it.skipIf(!existsSync(python))('is read and written the same by the official library', () => {
    const p = project();
    const service = path.resolve(__dirname, '../../../services/media');
    const code = `
import sys, json, opentimelineio as otio
from streampulse_media import otio_io
t = otio_io.read_text(sys.stdin.read())
p, lost = otio_io.from_otio(t, lambda url, name: "film")
facts = {"film": {"name": "film.mp4", "url": "film.mp4", "fps": (30000, 1001), "frames": 300}}
print(json.dumps({"project": p.model_dump(mode="json"), "lost": lost,
  "otio": otio.adapters.write_to_string(otio_io.to_otio(p, facts), "otio_json")}))`;
    const out = JSON.parse(
      execFileSync(python, ['-c', code], {
        cwd: service,
        input: toOtio(p, [film]),
        encoding: 'utf8',
      }),
    );
    expect(out.lost).toEqual([]);
    expect(parseProject(out.project)).toEqual(p);
    expect(fromOtio(out.otio, [film]).project).toEqual(p);
  });
});

describe('measuring a local file', () => {
  const at = (rate: number, n = 40) => Array.from({ length: n }, (_, i) => i / rate);
  it('names the standard rate, also when the browser skipped frames', () => {
    expect(rateFrom(at(30000 / 1001))).toEqual({ fps: { num: 30000, den: 1001 }, uneven: false });
    const skipped = at(24, 60).filter((_, i) => i % 7 !== 3);
    expect(rateFrom(skipped)).toEqual({ fps: { num: 24, den: 1 }, uneven: false });
  });
  it('says when frames are not evenly spaced', () => {
    let t = 0;
    const phone = Array.from({ length: 40 }, (_, i) => (t += i % 3 ? 0.033 : 0.052));
    expect(rateFrom(phone)?.uneven).toBe(true);
    expect(rateFrom([0, 0.04])).toBeNull();
  });
});

describe('scopes', () => {
  it('puts gray in the middle and red up and left', () => {
    expect(chroma(128, 128, 128).map((v) => Math.abs(v) < 1e-9)).toEqual([true, true]);
    const [u, v] = chroma(255, 0, 0);
    expect(u).toBeLessThan(0);
    expect(v).toBeCloseTo(0.5, 2);
  });
  it('counts every pixel once in each channel', () => {
    const h = histogram(new Uint8ClampedArray([255, 0, 10, 255, 255, 5, 10, 255]));
    expect([h[0][255], h[1][0], h[1][5], h[2][10]]).toEqual([2, 1, 1, 2]);
  });
});
