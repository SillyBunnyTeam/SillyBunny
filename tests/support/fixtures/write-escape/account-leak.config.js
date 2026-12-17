import { defineConfig } from '@playwright/test';

/*
 * The config of the fixture that tests/e2e/ci/support-modules.e2e.js runs in a child Playwright process for a spec of real writes that
 * leaves the account of its worker changed. It reads the account of the parent run, so the parent passes what its own project uses
 * (`baseURL`, `storageState`, `extraHTTPHeaders`) in `SB_FIXTURE_USE`.
 */
export default defineConfig({
    testMatch: 'account-leak.fixture.js',
    workers: 1,
    retries: 0,
    timeout: 120_000,
    outputDir: process.env.SB_FIXTURE_OUTPUT,
    use: { ...JSON.parse(process.env.SB_FIXTURE_USE), browserName: process.env.SB_FIXTURE_BROWSER ?? 'chromium', serviceWorkers: 'block' },
});
