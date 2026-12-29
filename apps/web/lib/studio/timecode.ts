/** Frame rates as exact fractions. Mirrors services/media/streampulse_media/timecode.py. */
export interface Rate {
  num: number;
  den: number;
}

export const RATES: Array<Rate & { label: string }> = [
  { label: '23.976', num: 24000, den: 1001 },
  { label: '24', num: 24, den: 1 },
  { label: '25', num: 25, den: 1 },
  { label: '29.97', num: 30000, den: 1001 },
  { label: '30', num: 30, den: 1 },
  { label: '50', num: 50, den: 1 },
  { label: '59.94', num: 60000, den: 1001 },
  { label: '60', num: 60, den: 1 },
];

export const perSecond = (r: Rate): number => r.num / r.den;
export const rateLabel = (r: Rate): string =>
  RATES.find((x) => x.num === r.num && x.den === r.den)?.label ?? perSecond(r).toFixed(3);

const dropped = (r: Rate): number =>
  r.den === 1001 && r.num === 30000 ? 2 : r.den === 1001 && r.num === 60000 ? 4 : 0;

/** The standard rate within 0.4% of a measured one, or null. Browsers only report times. */
export function nearestRate(fps: number): Rate | null {
  const best = RATES.reduce((a, b) =>
    Math.abs(perSecond(b) - fps) < Math.abs(perSecond(a) - fps) ? b : a,
  );
  return Math.abs(perSecond(best) - fps) / fps < 0.004 ? { num: best.num, den: best.den } : null;
}

/** HH:MM:SS:FF, or HH:MM:SS;FF where drop-frame applies. Only numbers are dropped, never frames. */
export function toTimecode(frame: number, r: Rate): string {
  let f = Math.max(0, Math.round(frame));
  const base = Math.round(perSecond(r));
  const skip = dropped(r);
  if (skip) {
    const perMinute = base * 60 - skip;
    const perTen = perMinute * 10 + skip;
    const tens = Math.floor(f / perTen);
    const rest = f % perTen;
    f += skip * 9 * tens;
    if (rest >= base * 60) f += skip * (Math.floor((rest - base * 60) / perMinute) + 1);
  }
  const two = (n: number) => String(n).padStart(2, '0');
  const s = Math.floor(f / base);
  return `${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}${skip ? ';' : ':'}${two(f % base)}`;
}

/** Returns null for text that is not a timecode at this rate. */
export function fromTimecode(text: string, r: Rate): number | null {
  const m = /^(\d\d):(\d\d):(\d\d)([:;])(\d\d)$/.exec(text.trim());
  if (!m) return null;
  const [hh, mm, ss, ff] = [m[1], m[2], m[3], m[5]].map(Number) as [number, number, number, number];
  const base = Math.round(perSecond(r));
  if (mm > 59 || ss > 59 || ff >= base) return null;
  const frame = ((hh * 60 + mm) * 60 + ss) * base + ff;
  if (m[4] === ':') return frame;
  const skip = dropped(r);
  if (!skip || (mm % 10 && ss === 0 && ff < skip)) return null;
  const total = hh * 60 + mm;
  return frame - skip * (total - Math.floor(total / 10));
}
