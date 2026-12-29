import { defineConfig } from '@playwright/test';

const PORT = 3200;
const url = process.env.E2E_URL ?? `http://localhost:${PORT}`;

// Chrome, not Chromium: the sample videos are H.264, which Chromium cannot decode.
export default defineConfig({
  testDir: 'e2e',
  outputDir: '../../node_modules/.cache/playwright',
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: url,
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    launchOptions: {
      args: [
        `--use-angle=${process.platform === 'darwin' ? 'metal' : 'swiftshader'}`,
        '--enable-unsafe-swiftshader',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  webServer: process.env.E2E_URL
    ? undefined
    : { command: `npx next start -p ${PORT}`, url, reuseExistingServer: !process.env.CI },
});
