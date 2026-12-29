import { type Effects, type Lut, parseCube } from '@streampulse/effects';

/** Starting points. Each sets ordinary sliders, so everything can still be changed. */
export const LOOKS: Array<{ id: string; label: string; effects: Effects }> = [
  {
    id: 'lift',
    label: 'Lift the shadows',
    effects: { exposure: 0.6, lift: 0.03, gamma: 1.25, contrast: 1.05 },
  },
  {
    id: 'warm',
    label: 'Warm evening',
    effects: { temperature: 0.35, contrast: 1.12, saturation: 1.12, vignette: 0.25 },
  },
  {
    id: 'night',
    label: 'Cold night',
    effects: {
      temperature: -0.4,
      exposure: -0.35,
      saturation: 0.8,
      contrast: 1.15,
      vignette: 0.35,
    },
  },
  { id: 'mono', label: 'Black and white', effects: { saturation: 0, contrast: 1.25, grain: 0.3 } },
  {
    id: 'dream',
    label: 'Soft glow',
    effects: { bloom: 0.9, bloom_threshold: 0.55, contrast: 0.92, exposure: 0.15 },
  },
  {
    id: 'old',
    label: 'Old film',
    effects: { saturation: 0.55, temperature: 0.3, contrast: 0.95, grain: 0.6, vignette: 0.5 },
  },
  { id: 'embers', label: 'Embers', effects: { embers: 1, bloom: 0.6, temperature: 0.2 } },
  { id: 'hologram', label: 'Hologram', effects: { hologram: 0.85, bloom: 0.5, saturation: 0.6 } },
];

/** Writes a .cube file from a formula, for the two LUTs that come with the Studio. */
function cube(
  title: string,
  f: (r: number, g: number, b: number) => [number, number, number],
  size = 17,
): string {
  const rows = [`TITLE "${title}"`, `LUT_3D_SIZE ${size}`];
  const at = (i: number) => i / (size - 1);
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++)
        rows.push(
          f(at(r), at(g), at(b))
            .map((v) => Math.min(1, Math.max(0, v)).toFixed(5))
            .join(' '),
        );
  return rows.join('\n');
}
const curve = (v: number) => v * v * (3 - 2 * v);
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

export interface NamedLut {
  id: string;
  name: string;
  text: string;
}
export const BUILT_IN_LUTS: NamedLut[] = [
  {
    id: 'lut-print',
    name: 'Film print',
    text: cube('Film print', (r, g, b) => {
      const s = (v: number) => mix(v, curve(v), 0.55) * 0.95 + 0.02;
      return [s(r) + 0.015, s(g), mix(s(b), 0.35, 0.08)];
    }),
  },
  {
    id: 'lut-split',
    name: 'Blue shadows, warm lights',
    text: cube('Split tone', (r, g, b) => {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const k = curve(y);
      return [r + mix(-0.06, 0.07, k), g + mix(-0.005, 0.015, k), b + mix(0.07, -0.07, k)];
    }),
  },
];

export const readLut = (l: NamedLut): Lut => parseCube(l.text);
