/** The four pictures colorists read. All use the same small copy of the frame. */
export type Scope = 'histogram' | 'waveform' | 'parade' | 'vectorscope';
export const SCOPES: Array<{ id: Scope; label: string }> = [
  { id: 'waveform', label: 'Waveform' },
  { id: 'parade', label: 'RGB parade' },
  { id: 'vectorscope', label: 'Vectorscope' },
  { id: 'histogram', label: 'Histogram' },
];
export const SAMPLE = { width: 192, height: 108 };

export const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Counts of each level, for red, green and blue. */
export function histogram(px: Uint8ClampedArray): [Uint32Array, Uint32Array, Uint32Array] {
  const out: [Uint32Array, Uint32Array, Uint32Array] = [
    new Uint32Array(256),
    new Uint32Array(256),
    new Uint32Array(256),
  ];
  for (let i = 0; i < px.length; i += 4) {
    out[0][px[i]!]! += 1;
    out[1][px[i + 1]!]! += 1;
    out[2][px[i + 2]!]! += 1;
  }
  return out;
}

/** Color as a position: the angle is the hue and the distance is the saturation (BT.709). */
export function chroma(r: number, g: number, b: number): [number, number] {
  const y = luma(r, g, b);
  return [(b - y) / 1.8556 / 255, (r - y) / 1.5748 / 255];
}

const W = 256;
const H = 160;
const RGB: Array<[number, number, number]> = [
  [255, 90, 95],
  [80, 220, 130],
  [95, 150, 255],
];

export function drawScope(ctx: CanvasRenderingContext2D, px: Uint8ClampedArray, kind: Scope): void {
  const { width: sw, height: sh } = SAMPLE;
  if (ctx.canvas.width !== W) ctx.canvas.width = W;
  if (ctx.canvas.height !== H) ctx.canvas.height = H;
  const image = ctx.createImageData(W, H);
  const d = image.data;
  for (let i = 3; i < d.length; i += 4) d[i] = 255;
  const add = (x: number, y: number, c: readonly number[], k: number) => {
    const i =
      (Math.min(H - 1, Math.max(0, Math.round(y))) * W +
        Math.min(W - 1, Math.max(0, Math.round(x)))) *
      4;
    d[i]! += c[0]! * k;
    d[i + 1]! += c[1]! * k;
    d[i + 2]! += c[2]! * k;
  };
  const level = (v: number) => (1 - v / 255) * (H - 1);
  if (kind === 'waveform' || kind === 'parade') {
    for (let y = 0; y < sh; y++)
      for (let x = 0; x < sw; x++) {
        const i = (y * sw + x) * 4;
        if (kind === 'waveform') {
          add((x / sw) * W, level(luma(px[i]!, px[i + 1]!, px[i + 2]!)), [200, 205, 220], 0.28);
        } else {
          for (let c = 0; c < 3; c++) add(((c + x / sw) / 3) * W, level(px[i + c]!), RGB[c]!, 0.42);
        }
      }
  } else if (kind === 'vectorscope') {
    for (let i = 0; i < px.length; i += 4) {
      const [u, v] = chroma(px[i]!, px[i + 1]!, px[i + 2]!);
      add(
        W / 2 + u * H,
        H / 2 - v * H,
        [60 + px[i]! * 0.7, 60 + px[i + 1]! * 0.7, 60 + px[i + 2]! * 0.7],
        0.3,
      );
    }
  } else {
    const counts = histogram(px);
    // The largest counts are often pure black, which would flatten everything else.
    const top = [...counts[0], ...counts[1], ...counts[2]].sort((a, b) => b - a)[12] || 1;
    counts.forEach((c, k) => {
      for (let v = 0; v < 256; v++) {
        const h = Math.min(1, c[v]! / top) * (H - 2);
        for (let y = 0; y < h; y++) add(v, H - 1 - y, RGB[k]!, 0.42);
      }
    });
  }
  ctx.putImageData(image, 0, 0);
  ctx.strokeStyle = 'rgba(170,176,191,0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (kind === 'vectorscope') {
    ctx.arc(W / 2, H / 2, H / 2 - 1, 0, Math.PI * 2);
    ctx.moveTo(W / 2, 0);
    ctx.lineTo(W / 2, H);
    ctx.moveTo(W / 2 - H / 2, H / 2);
    ctx.lineTo(W / 2 + H / 2, H / 2);
    // Skin of every tone lies close to this line.
    ctx.moveTo(W / 2, H / 2);
    ctx.lineTo(W / 2 - Math.cos(1) * (H / 2) * 0.75, H / 2 - Math.sin(1) * (H / 2) * 1.15);
  } else {
    for (const k of [0.25, 0.5, 0.75]) {
      ctx.moveTo(0, H * k + 0.5);
      ctx.lineTo(W, H * k + 0.5);
    }
  }
  ctx.stroke();
}
