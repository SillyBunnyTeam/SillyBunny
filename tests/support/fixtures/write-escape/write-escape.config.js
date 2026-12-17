import { defineConfig } from '@playwright/test';

/*
 * The config of the fixture that tests/e2e/ci/support-modules.e2e.js runs in a child Playwright process, because a test that must
 * fail cannot be asserted from inside itself. `browserName` comes from the parent's project.
 */
export default defineConfig({
    testMatch: 'escape.fixture.js',
    workers: 1,
    retries: 0,
    outputDir: process.env.SB_FIXTURE_OUTPUT,
    use: { browserName: process.env.SB_FIXTURE_BROWSER ?? 'chromium', serviceWorkers: 'block' },
});
