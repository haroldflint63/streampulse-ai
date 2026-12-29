import { SHADERS, SPEC } from './shaders.generated.js';

export { FrameRenderer, type Layer, type Placement } from './renderer.js';
export { SHADERS, SPEC };

export type ParamId = (typeof SPEC)['groups'][number]['params'][number]['id'];
export interface Param {
  id: ParamId;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
}
export interface Effects extends Partial<Record<ParamId, number>> {
  /** The screen's colour, 0 to 1 per channel. */
  key_color?: [number, number, number];
  /** Id of an imported LUT. */
  lut?: string;
}

export const GROUPS = SPEC.groups as unknown as Array<{
  id: string;
  label: string;
  params: Param[];
}>;
export const PARAMS = GROUPS.flatMap((g) => g.params);
export const DEFAULTS = Object.fromEntries(PARAMS.map((p) => [p.id, p.default])) as Record<
  ParamId,
  number
>;

/** Only what differs from the defaults, inside the allowed range. */
export function clean(fx: Effects): Effects {
  const out: Effects = {};
  for (const p of PARAMS) {
    const v = fx[p.id];
    if (v === undefined || !Number.isFinite(v)) continue;
    const kept = Math.min(p.max, Math.max(p.min, v));
    if (kept !== p.default) out[p.id] = kept;
  }
  if (fx.key_color) out.key_color = fx.key_color;
  if (fx.lut) out.lut = fx.lut;
  return out;
}

export interface Lut {
  size: number;
  /** RGBA floats, red changing fastest. */
  data: Float32Array;
}

/** Reads a .cube file, the format Resolve and Premiere export. */
export function parseCube(text: string): Lut {
  let size = 0;
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('TITLE')) continue;
    const [first, ...rest] = line.split(/\s+/);
    if (first === 'LUT_3D_SIZE') size = Number(rest[0]);
    else if (first === 'LUT_1D_SIZE') throw new Error('This is a 1D LUT. Only 3D LUTs work here.');
    else if (first === 'DOMAIN_MIN' || first === 'DOMAIN_MAX') {
      const want = first === 'DOMAIN_MIN' ? 0 : 1;
      if (rest.some((v) => Number(v) !== want)) throw new Error('Only LUTs from 0 to 1 work here.');
    } else if (/^[-+.\d]/.test(first!)) {
      const rgb = [first, ...rest].map(Number);
      if (rgb.length !== 3 || rgb.some((v) => !Number.isFinite(v))) {
        throw new Error(`This line is not three numbers: ${line.slice(0, 60)}`);
      }
      values.push(rgb[0]!, rgb[1]!, rgb[2]!, 1);
    }
  }
  if (!(size >= 2 && size <= 65)) throw new Error('LUT_3D_SIZE must be between 2 and 65.');
  if (values.length !== size ** 3 * 4) {
    throw new Error(`Expected ${size ** 3} colors, but found ${values.length / 4}.`);
  }
  return { size, data: Float32Array.from(values) };
}
