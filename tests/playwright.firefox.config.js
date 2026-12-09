import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config.js';
import { restartCacheClearStatePath } from './helpers/restart-cache-clear-seed.js';
import { getBrowserProjects } from './playwright.webkit.config.js';

// The specs that WebKit runs, which include the Welcome and About slides, except the tests that carry `@no-firefox`. Current
// and previous Firefox are a supported baseline, and Gecko differs from Chromium in how it navigates, restyles and moves focus.
// A test that Playwright's Firefox cannot run for a reason that is not a defect of the page takes the tag and a comment
// beside it that names the engine behaviour.
//
// `welcome-slide-restyles` has no tag: it counts style recalculations in a trace of a Chrome DevTools Protocol
// session, which only Chromium offers. `welcome-transitions` skips its one CDP test (CPU throttling) by itself.

const managedServers = Boolean(baseConfig.webServer);

// Opt-in: `npm run test:e2e:firefox`. The default config stays Chromium only.
export default defineConfig({
    ...baseConfig,
    // Firefox boots the full app slower than Chromium and specs wait up to 60 s for `app_ready`.
    timeout: 60_000,
    grep: /@engines/,
    grepInvert: /@no-firefox/,
    // Managed servers already seed restart-cache-clear cookies into each worker's storage state.
    ...(managedServers ? {} : {
        globalSetup: './helpers/restart-cache-clear-seed.js',
        use: {
            ...baseConfig.use,
            // The restart cache clear reloads the first load of a context, which Gecko's goto() does not wait for.
            storageState: restartCacheClearStatePath(baseConfig.use.baseURL),
        },
    }),
    // As in the WebKit config: a request that the app's service worker handles skips `page.route` stubs.
    projects: getBrowserProjects('firefox', { serviceWorkers: 'block' }),
});
