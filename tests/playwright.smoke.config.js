import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config.js';
import { SMOKE_SPECS, SMOKE_TAGGED_SPECS } from './e2e-smoke-specs.js';

// Every pull request runs this set; the nightly and release runs cover the rest of the suite.
export default defineConfig({
    ...baseConfig,
    // Replace the default sequential/parallel projects so `SILLYBUNNY_TEST_SERVERS` does not pull in non-smoke specs.
    projects: [
        {
            name: 'chromium',
            testMatch: SMOKE_SPECS.map(name => `**/${name}.e2e.js`),
            use: { browserName: 'chromium' },
        },
        {
            name: 'chromium-tagged',
            testMatch: SMOKE_TAGGED_SPECS.map(name => `**/${name}.e2e.js`),
            grep: /@smoke/,
            use: { browserName: 'chromium' },
        },
    ],
});
