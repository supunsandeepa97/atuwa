import { defineConfig } from '@playwright/test';

// End-to-end tests drive the BUILT app (out\) through Playwright's Electron support.
// No browser is downloaded: Electron is the browser. Run with `npm run test:e2e`.
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: './e2e/.results',
});
