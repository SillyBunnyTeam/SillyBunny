import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config.js';
import { SUITE_IGNORE } from './e2e-servers.js';

// A test runs here when it carries `@engines` and not `@no-webkit`. `inEngines()` of `support/engines.js` gives `@engines` to
// a whole spec file, and a comment beside the call says why the spec needs more than Chromium. The dialog frame, the side
// panels and their callers rely on `<dialog>`, `inert`, `backdrop-filter` and touch gestures, where WebKit differs most, and
// Safari/iOS WebKit is a supported baseline. A spec that needs a Chrome DevTools Protocol session, which only Chromium
// offers, carries no tag.

// Specs whose assertions read the wall clock: a minimum count of painted frames, steady frame gaps, or a limit in
// milliseconds. Frame-timing assertions need the CPU to themselves, so these run in their own project on one worker
// while no other test runs. `welcome-transitions` samples every frame of a slide in real time, and `popup-animation-none`
// times how long a closing popup stays in the document. The other tagged specs compare layout values per frame
// or per resize and do not depend on the frame rate. The paint-probe specs (`utility-dialog-first-paint`,
// `destructive-first-paint`) are left out: they require only the first frame of an opening dialog, and a failure there
// does not go away on a free CPU.
export const TIMING_SPECS = ['welcome-transitions', 'popup-animation-none'];
const timingGlobs = TIMING_SPECS.map(name => `**/${name}.e2e.js`);

/**
 * Gets the two projects of a browser: the main one without the timing specs, and the timing one that a run starts on
 * its own with `--project <browser>-timing --workers=1`. A project replaces the `testIgnore` of the config, so both carry it.
 * @param {string} browserName Playwright browser name, which is also the project name
 * @param {object} use Fixtures that both projects share
 * @returns {object[]}
 */
export function getBrowserProjects(browserName, use) {
    return [
        { name: browserName, testIgnore: [...SUITE_IGNORE, ...timingGlobs], use: { browserName, ...use } },
        // A project's `workers` limit does not keep the workers of other projects away, so a run must select this project alone.
        { name: `${browserName}-timing`, testMatch: timingGlobs, testIgnore: [...SUITE_IGNORE], workers: 1, use: { browserName, ...use } },
    ];
}

// Opt-in: `npm run test:e2e:webkit`. The default config stays Chromium only.
export default defineConfig({
    ...baseConfig,
    // WebKit boots the full app slower than Chromium and specs wait up to 60 s for `app_ready`.
    timeout: 60_000,
    grep: /@engines/,
    grepInvert: /@no-webkit/,
    // Playwright's `page.route` does not see a request that a service worker handles. The app's worker claims
    // the page, so stubs are skipped for the requests it takes over, and a destructive call such as
    // /api/users/reset-settings reaches the real server. Blocking the worker keeps every request routable.
    projects: getBrowserProjects('webkit', { serviceWorkers: 'block' }),
});
