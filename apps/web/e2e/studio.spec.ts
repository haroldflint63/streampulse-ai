import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const clips = (page: Page) => page.locator('[data-track] > div');
const timecode = (page: Page) => page.getByLabel(/^Timecode/);

async function open(page: Page) {
  await page.goto('/studio');
  await expect(clips(page).first()).toBeVisible({ timeout: 20_000 });
}

async function menu(page: Page, item: string) {
  await page.locator('summary', { hasText: 'File' }).click();
  await page.getByRole('button', { name: item }).click();
}

/** The number drawn as bars in the picture, read from the middle row of the preview. */
const shown = (page: Page) =>
  page
    .locator('canvas')
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const g = new OffscreenCanvas(c.width, c.height).getContext('2d')!;
      g.drawImage(c, 0, 0);
      let n = 0;
      for (let b = 0; b < 8; b++) {
        const x = Math.floor(((b + 0.5) / 8) * c.width);
        n = n * 2 + (g.getImageData(x, c.height >> 1, 1, 1).data[0]! > 127 ? 1 : 0);
      }
      return n;
    });

for (const rate of ['24', '2997', '60']) {
  test(`shows the exact frame at ${rate === '2997' ? '29.97' : rate} fps`, async ({ page }) => {
    await open(page);
    await menu(page, 'New project');
    await page
      .locator('input[type=file][accept^=video]')
      .setInputFiles(path.join(__dirname, `fixtures/count-${rate}.mp4`));
    // Opening a file into an empty project also puts it on the timeline.
    await expect(clips(page)).toHaveCount(1);
    for (const n of [0, 1, 2, 23, 24, 47, 48, 49, 77, 89, 30, 5]) {
      await timecode(page).fill(String(n));
      await timecode(page).press('Enter');
      await expect.poll(() => shown(page), { message: `frame ${n}` }).toBe(n);
    }
    for (let n = 6; n < 12; n++) {
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => shown(page), { message: `one step to ${n}` }).toBe(n);
    }
  });
}

test('splits, undoes, redoes and saves OpenTimelineIO', async ({ page }) => {
  await open(page);
  const before = await clips(page).count();
  await timecode(page).fill('20');
  await timecode(page).press('Enter');
  await page.keyboard.press('s');
  await expect(clips(page)).not.toHaveCount(before);
  const after = await clips(page).count();
  await page.keyboard.press('Control+z');
  await expect(clips(page)).toHaveCount(before);
  await page.keyboard.press('Control+Shift+z');
  await expect(clips(page)).toHaveCount(after);

  const saved = page.waitForEvent('download');
  await menu(page, 'Save as OpenTimelineIO');
  const otio = JSON.parse(readFileSync(await (await saved).path(), 'utf8'));
  expect(otio.OTIO_SCHEMA).toBe('Timeline.1');
  expect(otio.tracks.children.length).toBeGreaterThan(0);
});

test('a look changes the picture and undo brings it back', async ({ page }) => {
  await open(page);
  await timecode(page).fill('400');
  await timecode(page).press('Enter');
  const picture = () =>
    page
      .locator('canvas')
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const g = new OffscreenCanvas(32, 18).getContext('2d')!;
        g.drawImage(c, 0, 0, 32, 18);
        return [...g.getImageData(0, 0, 32, 18).data].join();
      });
  // The picture is ready once two reads agree.
  let start = '';
  await expect
    .poll(async () => {
      const last = start;
      start = await picture();
      return start === last;
    })
    .toBe(true);
  await page.locator('[data-track=v1] > div').first().click();
  await page.getByRole('button', { name: 'Warm evening' }).click();
  await expect.poll(picture).not.toBe(start);
  await page.keyboard.press('Control+z');
  await expect.poll(picture).toBe(start);
});
