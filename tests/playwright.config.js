import { defineConfig } from '@playwright/test';
// SillyBunny: opt-in Chromium JS coverage collection for nightly client reach reporting.
import { installE2eClientCoverage } from './e2e-client-coverage.js';
// SillyBunny: by default the fork starts a managed server on a free port with an isolated account per worker.
import { ALLOW_MAINTAINER_SERVER_VARIABLE, MAINTAINER_DEFAULT_URL, SUITE_IGNORE, getServerConfig } from './e2e-servers.js';

// SillyBunny: attaches page V8 coverage in worker processes only when SILLYBUNNY_E2E_COVERAGE_DIR is set.
installE2eClientCoverage();

// SillyBunny: refuse implicit port 4444 fallback outside CI unless SILLYBUNNY_ALLOW_MAINTAINER_SERVER=1 is set.
const explicitBaseURL = process.env.SILLYBUNNY_TEST_BASE_URL || process.env.ST_BASE_URL || process.env.PLAYWRIGHT_BASE_URL;
const baseURL = explicitBaseURL
    || (process.env.CI || process.env[ALLOW_MAINTAINER_SERVER_VARIABLE] === '1' ? MAINTAINER_DEFAULT_URL : undefined);
// SillyBunny: Playwright imports this config again in each worker, and a worker reads its server and account here.
const sillyBunny = await getServerConfig();

export default defineConfig({
    testMatch: '*.e2e.js',
    // SillyBunny: `foundation/` runs under playwright.foundation.config.js and `audit/` holds the opt-in audit specs, which run under playwright.audit.config.js; this suite runs neither.
    testIgnore: [...SUITE_IGNORE],
    // SillyBunny: retry once on CI to surface flakes without hiding local regressions.
    retries: process.env.CI ? 1 : 0,
    // SillyBunny: a test that passes only on its retry is green unless a run sets SILLYBUNNY_FAIL_ON_FLAKY_TESTS=1. The nightly sets it, so a flaky test turns its shard red and the report names it; each workflow that runs this config chooses for itself.
    failOnFlakyTests: process.env.SILLYBUNNY_FAIL_ON_FLAKY_TESTS === '1',
    use: {
        baseURL,
        // SillyBunny: `page.route()` does not see a request that the app's service worker answers, so a stub or an injected failure is skipped, and a destructive write reaches the server. A worker that outlives a test also keeps a cache that the next test meets. A spec that tests the worker states `test.use({ serviceWorkers: 'allow' })`.
        serviceWorkers: 'block',
        // SillyBunny: CI records only the first retry of a failing test, because recording every test run slows a large sharded suite and a failed test always has that retry. A local run has no retries, so it keeps the recording of any failed test.
        trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
        video: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
        screenshot: 'only-on-failure',
        // SillyBunny: the server and account storage state of this worker, plus request headers.
        ...sillyBunny.use,
    },
    // SillyBunny: '50%' of a large machine is more workers than one server can serve before tests time out.
    workers: sillyBunny.workers,
    fullyParallel: true,
    // SillyBunny: the servers, first boot priming and cleanup, when the config starts them.
    ...sillyBunny.config,
});
