import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { buildSync } from 'esbuild';

// The Studio previews with WebGL and the media service renders with Python. Both must draw the
// same picture, so the browser is checked here against the pictures Python made.
const DIR = path.join(__dirname, '../../../packages/effects');
const file = (name: string) => readFileSync(path.join(DIR, 'test', name));
const png = (name: string) =>
  `data:image/png;base64,${file(`reference/${name}.png`).toString('base64')}`;
const cases: Array<{ name: string }> = JSON.parse(file('cases.json').toString());
const lut = JSON.parse(file('reference/lut.json').toString());

const bundle = buildSync({
  entryPoints: [path.join(DIR, 'src/index.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'fx',
  write: false,
}).outputFiles[0]!.text;

const seen: Record<string, { mean: number; max: number }> = {};
// `WRITE_RESULTS=1 npx playwright test parity` keeps the numbers for the benchmarks page.
test.afterAll(async ({ browser }) => {
  if (!process.env.WRITE_RESULTS || Object.keys(seen).length !== cases.length) return;
  const result = { measuredAt: new Date().toISOString(), chrome: browser.version(), cases: seen };
  writeFileSync(
    path.join(__dirname, '../../../bench/results/parity.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  );
});

for (const c of cases) {
  test(`the browser draws "${c.name}" like the media service`, async ({ page }) => {
    await page.addScriptTag({ content: bundle });
    const off = await page.evaluate(
      async ({ c, lut, source, want }) => {
        // biome-ignore lint/suspicious/noExplicitAny: the bundle is a global of this page
        const { FrameRenderer } = (window as any).fx;
        const load = async (src: string) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          return img;
        };
        const image = await load(source);
        const [width, height] = [image.width, image.height];
        const renderer = new FrameRenderer(new OffscreenCanvas(width, height));
        renderer.resize(width, height);
        const rgba = new Float32Array((lut.data.length / 3) * 4).fill(1);
        for (let i = 0; i < lut.data.length; i++) rgba[((i / 3) | 0) * 4 + (i % 3)] = lut.data[i];
        renderer.addLut('test', { size: lut.size, data: rgba });
        renderer.draw([{ image, width, height, ...c }], 37, 1.54);
        const got: Uint8Array = renderer.read();
        const g = new OffscreenCanvas(width, height).getContext('2d')!;
        g.drawImage(await load(want), 0, 0);
        const ref = g.getImageData(0, 0, width, height).data;
        const diffs: number[] = [];
        for (let i = 0; i < ref.length; i++) if (i % 4 < 3) diffs.push(Math.abs(ref[i]! - got[i]!));
        diffs.sort((a, b) => a - b);
        return {
          mean: diffs.reduce((a, b) => a + b) / diffs.length,
          p99: diffs[Math.floor(diffs.length * 0.99)]!,
          max: diffs.at(-1)!,
        };
      },
      { c, lut, source: png('source'), want: png(c.name) },
    );
    seen[c.name] = { mean: +off.mean.toFixed(4), max: off.max };
    console.log(`${c.name}: mean ${off.mean.toFixed(3)}, p99 ${off.p99}, max ${off.max} of 255`);
    expect(off.mean).toBeLessThan(1);
    expect(off.p99).toBeLessThanOrEqual(6);
  });
}
