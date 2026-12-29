import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const PAGES = [
  '/',
  '/live',
  '/intelligence',
  '/studio',
  '/highlights',
  '/quality-control',
  '/render-farm',
  '/copilot',
  '/architecture',
  '/demo',
  '/benchmarks',
];

for (const width of [1440, 390]) {
  for (const path of PAGES) {
    test(`${path} at ${width}px works and is accessible`, async ({ page }) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(path);
      await expect(page.locator('h1').first()).toBeAttached();
      await page.waitForTimeout(1500);
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wide, 'the page scrolls sideways').toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      expect(
        violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
      ).toEqual([]);
      expect(problems).toEqual([]);
    });
  }
}

test('the ten-step demo starts without signing in', async ({ page }) => {
  await page.goto('/');
  await page
    .getByRole('link', { name: /Engineering Demo/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/demo/);
  await expect(page.locator('h1').first()).toBeAttached();
});
