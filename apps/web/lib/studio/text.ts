import type { TextSpec } from './project';

/** Titles, lower thirds and captions. Same layout as services/media/streampulse_media/text.py. */
export function motion(
  kind: TextSpec['animate'],
  t: number,
  length: number,
): [opacity: number, shift: number] {
  if (kind === 'none') return [1, 0];
  const ramp = Math.min(0.4, length / 3);
  const k = Math.max(0, Math.min(1, t / ramp, (length - t) / ramp));
  const eased = 1 - (1 - k) ** 3;
  return [eased, kind === 'slide' && t < length / 2 ? -0.06 * (1 - eased) : 0];
}

function wrap(c: OffscreenCanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const part of text.split('\n')) {
    let line = '';
    for (const word of part.split(/\s+/).filter(Boolean)) {
      const trial = line ? `${line} ${word}` : word;
      if (line && c.measureText(trial).width > width) {
        lines.push(line);
        line = word;
      } else line = trial;
    }
    lines.push(line);
  }
  return lines;
}

const alpha = (hex: string, a: number): string =>
  `rgba(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(',')},${a})`;

export function drawText(
  spec: TextSpec,
  width: number,
  height: number,
  family: string,
): OffscreenCanvas {
  const canvas = new OffscreenCanvas(width, height);
  const c = canvas.getContext('2d')!;
  const unit = (Math.min(width, (height * 16) / 9) / 1920) * spec.size;
  const font = (size: number, weight: 400 | 600) => {
    c.font = `${weight} ${Math.max(6, Math.round(size))}px ${family}`;
  };
  c.textBaseline = 'middle';
  if (spec.style === 'title') {
    font(120 * unit, 600);
    const lines = wrap(c, spec.text, width * 0.86);
    const step = 132 * unit;
    let y = height * (spec.y ?? 0.5) - (step * lines.length + (spec.sub ? 70 * unit : 0)) / 2;
    c.textAlign = 'center';
    c.fillStyle = spec.color;
    for (const line of lines) {
      c.fillText(line, width / 2, y + step / 2);
      y += step;
    }
    if (spec.sub) {
      font(44 * unit, 400);
      c.fillStyle = alpha(spec.color, 215 / 255);
      c.fillText(spec.sub, width / 2, y + 35 * unit);
    }
  } else if (spec.style === 'lower_third') {
    const x = width * 0.07;
    const y = height * (spec.y ?? 0.76);
    c.fillStyle = spec.accent;
    c.fillRect(x, y, 8 * unit, 128 * unit);
    font(62 * unit, 600);
    c.fillStyle = spec.color;
    c.fillText(spec.text, x + 32 * unit, y + 40 * unit);
    font(36 * unit, 400);
    c.fillStyle = alpha(spec.color, 215 / 255);
    c.fillText(spec.sub, x + 32 * unit, y + 100 * unit);
  } else {
    font(56 * unit, 600);
    const lines = wrap(c, spec.text, width * 0.84);
    const step = 72 * unit;
    let y = height * (spec.y ?? 0.86) - (step * lines.length) / 2;
    c.textAlign = 'center';
    for (const line of lines) {
      const half = c.measureText(line).width / 2 + 20 * unit;
      c.fillStyle = 'rgba(10,11,15,0.745)';
      c.fillRect(width / 2 - half, y, half * 2, step);
      c.fillStyle = spec.color;
      c.fillText(line, width / 2, y + step / 2);
      y += step;
    }
  }
  return canvas;
}
