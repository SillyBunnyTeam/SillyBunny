import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config.js';
import { SUITE_IGNORE } from './e2e-servers.js';

// The dialog frame, side panels and their callers. Safari/iOS WebKit is a supported baseline, and these
// surfaces rely on `<dialog>`, `inert`, `backdrop-filter` and touch gestures, where WebKit differs most. The last three
// specs measure the layout that settings pages, windows and panels share: percentage padding, `vw` widths and transitions.
// `conversation-list` is here for the drag of a row by pointer events, the one Tab stop of the list and its menu keys;
// `conversation-folders` for the drop of a row on a folder, the Alt keys across the sections and the menu of a heading.
// `conversation-emoji-chooser` is here for the roving grid, the bottom sheet, the long press and the colour font, which differ per engine.
// `conversation-details-bulk` is here for selection mode on the window's header, the long press and Shift-click of a grid, the Escape key and the sheet of a phone, which the engines handle differently.
// `dynamic-styles-applied` is here because WebKit restarts a `<link>` load when its `media` changes, so whether a sheet applies when the loader's promise resolves differs per engine.
// The four chat scroll specs (`chat-scroll-regressions`, `chat-send-scroll`, `mobile-message-edit`, `chat-scroll-state-machine`) are here because the engines differ in when `content-visibility: auto` renders a skipped message (WebKit and Firefox only once it is inside the viewport) and in how the viewport follows a message that grows, so an anchor that holds in Chromium can move the view in another engine.
// `colour-picker-dismissal` is here because the engines dispatch the click that ends a drag differently, and a dialog or sheet that closes on a click of its scrim would close on a drag that began inside it.
// `support-modules` is here because start-up timing differs most between the engines (the first-run Welcome walk, the end of the preloader, a settings page that scales in), and `bootApp()` and `openPage()` are the start of the app and of a settings page for every spec.
// `toast-conversation-composer` is here because the engines differ in `getClientRects()` of a hidden composer and in how `elementsFromPoint()` reads a composer under a sheet, which decide the bar that a toast sits above.
export const DIALOG_SPECS = [
    'support-modules',
    'dynamic-styles-applied',
    'conversation-emoji-chooser',
    'colour-picker-dismissal',
    'conversation-list',
    'conversation-details-bulk',
    'conversation-folders',
    'sillybunny-dialog-frame',
    'sillybunny-dialog-tiers',
    'popup-scroll',
    'popup-animation-none',
    'window-dialogs',
    'window-content-dialogs',
    'window-media-dialogs',
    'window-tools-dialogs',
    'tag-manager',
    'character-folders',
    'native-dialog-replacements',
    'side-panel-engine',
    'side-panel-adapters',
    'sheet-swipe',
    'sillybunny-chats-archive',
    'sillybunny-chats-archive-layout',
    'sillybunny-overlays',
    'utility-dialogs',
    'utility-dialog-first-paint',
    'destructive-first-paint',
    'misc-form-dialogs',
    'preset-lorebook-dialogs',
    'connection-manager-dialogs',
    'dialogs-accessibility',
    'dialog-opening-layout',
    'welcome-transitions',
    'settings-content-clamp',
    'side-panel-wide-step',
    'chat-column-resize',
    'chat-scroll-regressions',
    'chat-send-scroll',
    'mobile-message-edit',
    'chat-scroll-state-machine',
    'toast-conversation-composer',
];

// Specs whose assertions read the wall clock: a minimum count of painted frames, steady frame gaps, or a limit in
// milliseconds. Frame-timing assertions need the CPU to themselves, so these run in their own project on one worker
// while no other test runs. `welcome-transitions` samples every frame of a slide in real time, and `popup-animation-none`
// times how long a closing popup stays in the document. The other specs of DIALOG_SPECS compare layout values per frame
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
    testMatch: DIALOG_SPECS.map(name => `**/${name}.e2e.js`),
    // Playwright's `page.route` does not see a request that a service worker handles. The app's worker claims
    // the page, so stubs are skipped for the requests it takes over, and a destructive call such as
    // /api/users/reset-settings reaches the real server. Blocking the worker keeps every request routable.
    projects: getBrowserProjects('webkit', { serviceWorkers: 'block' }),
});
