import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';

// Needs the whole stack: a site built with the addresses of both services, and E2E_API set.
const API = process.env.E2E_API;
test.skip(!API, 'Set E2E_API to the address of the analytics API.');
const clip = path.join(__dirname, 'fixtures/count-24.mp4');
const upload = 'input[type=file][accept^=video]';

test('counts the seconds a viewer really watched', async ({ page, request }) => {
  const watched = async (): Promise<number> =>
    (await (await request.get(`${API}/metrics?origin=live`)).json()).totalWatchSeconds;
  const before = await watched();
  await page.goto('/watch/sintel-trailer');
  const video = page.locator('video').first();
  await video.evaluate((v: HTMLVideoElement) => {
    v.muted = true;
    return v.play();
  });
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 })
    .toBeGreaterThan(6);
  const played = await video.evaluate((v: HTMLVideoElement) => {
    v.pause();
    return v.currentTime;
  });
  // A paused video adds nothing.
  await page.waitForTimeout(4000);
  const counted = (await watched()) - before;
  expect(Math.abs(counted - played)).toBeLessThan(1);
});

test('checks an uploaded video', async ({ page }) => {
  await page.goto('/quality-control');
  await page.locator(upload).setInputFiles(clip);
  await expect(page.getByText('Checks passed')).toBeVisible({ timeout: 40_000 });
  await expect(page.getByText('Recorded result.')).toHaveCount(0);
  await expect(page.getByText('Has an audio track').first()).toBeVisible();
});

test('a Studio render holds every frame, in order', async ({ page }, info) => {
  await page.goto('/studio');
  await expect(page.locator('[data-track] > div').first()).toBeVisible({ timeout: 20_000 });
  await page.locator('summary', { hasText: 'File' }).click();
  await page.getByRole('button', { name: 'New project' }).click();
  await page.locator(upload).setInputFiles(clip);
  await expect(page.locator('[data-track] > div')).toHaveCount(1);
  await page.getByRole('button', { name: 'Export' }).click();
  await page.getByRole('button', { name: 'Render', exact: true }).click();
  const link = page.getByRole('link', { name: 'Download the video' });
  await expect(link).toBeVisible({ timeout: 40_000 });
  const saved = page.waitForEvent('download');
  await link.click();
  const file = info.outputPath('render.mp4');
  await (await saved).saveAs(file);
  // One row of eight gray pixels for each frame: the bits of its number.
  const raw = execFileSync('ffmpeg', [
    ...['-v', 'error', '-i', file, '-vf', 'scale=8:1:flags=area,format=gray'],
    ...['-fps_mode', 'passthrough', '-f', 'rawvideo', '-'],
  ]);
  const numbers = Array.from({ length: raw.length / 8 }, (_, i) =>
    [...raw.subarray(i * 8, i * 8 + 8)].reduce((n, v) => n * 2 + (v > 127 ? 1 : 0), 0),
  );
  expect(numbers).toEqual(Array.from({ length: 90 }, (_, i) => i));
});

test('the render farm runs a job', async ({ page }, info) => {
  await page.goto('/render-farm');
  // The same work on the same file is never done twice, so this needs a file of its own.
  const name = `fresh-${Date.now()}.mp4`;
  const fresh = info.outputPath(name);
  const mark = `comment=${name}`;
  execFileSync('ffmpeg', ['-v', 'error', '-i', clip, '-c', 'copy', '-metadata', mark, fresh]);
  await page.locator(upload).setInputFiles(fresh);
  await expect(
    page.getByLabel('Video', { exact: true }).locator('option', { hasText: name }),
  ).toHaveCount(1, { timeout: 30_000 });
  const add = page.getByRole('button', { name: /^Add/ });
  await expect(add).toBeEnabled({ timeout: 30_000 });
  const finished = page.getByText('Finished', { exact: true }).locator('..');
  const before = Number((await finished.innerText()).match(/\d+/)?.[0]);
  await page.getByLabel('Video', { exact: true }).selectOption({ label: name });
  await add.click();
  await expect
    .poll(async () => Number((await finished.innerText()).match(/\d+/)?.[0]), { timeout: 40_000 })
    .toBeGreaterThan(before);
});

test('a 3D title from Blender lands on the timeline without its screen', async ({ page }) => {
  test.skip(!process.env.BLENDER, 'Set BLENDER, here and for the worker.');
  test.setTimeout(150_000);
  await page.goto('/studio');
  const clips = page.locator('[data-track] > div');
  await expect(clips.first()).toBeVisible({ timeout: 20_000 });
  const before = await clips.count();
  await page.getByRole('button', { name: '3D title' }).click();
  const box = page.getByRole('dialog', { name: '3D title' });
  await box.getByLabel('Words').fill(`T${Date.now() % 1000}`);
  await box.getByLabel('Seconds').fill('0.5');
  await box.getByLabel('Height').selectOption('360');
  await box.getByRole('button', { name: 'Draw the title' }).click();
  await expect(clips).toHaveCount(before + 1, { timeout: 120_000 });
  await expect(page.getByText('Remove the screen color')).toBeAttached();
});
