# Testing: locators, routes and asserted values

**Read this when you change:** `tests/support/helpers/action-sheet.js`, `tests/support/helpers/open-picker.js`, `tests/support/helpers/route-fetch.js`, `tests/support/helpers/toasts.js`, `tests/support/helpers/dialog-pages.js`, `tests/support/helpers/frontend-asset-url.js`, `tests/support/helpers/maintainer-server.js`, `tests/support/helpers/dialog-entry-parity.js`, `tests/e2e/chat/streaming-render-work.e2e.js`, `tests/e2e/home/welcome-startup.e2e.js`, `tests/frontend/OriginalPromptMacro.e2e.js`, `tests/playwright*.config.js`.

## A locator that matches an element that is leaving

- **Rule:** Match the open element only: `dialog.popup[open]:not([closing])`, `OPEN_ACTION_MENU` or `OPEN_ACTION_SHEET` (`tests/support/helpers/action-sheet.js`), `openPicker()` (`tests/support/helpers/open-picker.js`) or `.sb-action-popover:not([hidden])`. Or wait for the old element to go. Do not use `:visible` for a leaving sheet.
- **Why:** With motion on, a closing popup, sheet or popover stays in the DOM until its exit ends, so a bare locator matches two elements and strict mode fails. Role matching does not skip inert nodes.
- **Guard:** none: the specs and `tests/support/helpers/action-sheet.js` apply it.

## A locator on a shared component class

- **Rule:** Scope a locator on a class that a shared builder produces to the section of the surface (`.sb-connections-profile`), not to the class alone. `.ds-profile-row` comes from `createProfileRow()` and appears in the Connections panel, the preset rows and the in-chat agents.
- **Why:** The locator matches every surface that builds the component, and strict mode fails the test.
- **Guard:** none: no test covers it.

## Header button and empty-page action with one name

- **Rule:** An empty Tag Manager shows New and an empty Folder Manager shows New Folder, the same accessible names as their header buttons. Scope a click on the header button to `.sb-dialog__header-end`.
- **Why:** A strict locator matches two controls and fails.
- **Guard:** none: no test covers it.

## Choosing in a hidden native select

- **Rule:** When a select row adopts a `<select>`, choose through the row's trigger and the picker's option in a spec. The native select is hidden.
- **Why:** A spec that acts on the hidden select does not do what a user does.
- **Guard:** none: no test covers it.

## Two pages and two Close buttons during a slide

- **Rule:** Get the Close of an `openDialog` host with `visiblePageClose(host)` from `tests/support/helpers/dialog-pages.js`. For a Popup page, match `.sb-dialog__close:not(.sb-dialog__back)`. Count only animations whose target is inside the surface under test. Wait for a closing menu to leave before you query `menuitem`.
- **Why:** A slide keeps two pages, each with a Close, in the DOM, and a closing menu keeps its items. A strict locator counts them all and fails instead of waiting.
- **Guard:** partial: `visiblePageClose()` in `tests/support/helpers/dialog-pages.js` waits for exactly one unhidden page; the other three points have no helper.

## Finding a toast in either container

- **Rule:** Read a toast with `TOAST_SELECTOR` from `tests/support/helpers/toasts.js`, never with `#toast-container` alone. Clear the success message that the app shows at startup before a spec reads the first message. Wait for the slide-in before you read a box.
- **Why:** A toast sits in `#sb-toast-overlay`, and the startup message in `#toast-container` answers `#toast-container > .sb-form-notification` before the message that the spec made.
- **Guard:** none: `tests/support/helpers/toasts.js` holds the selectors; a spec that reads one container fails only on its own assertion.

## A route handler that reads a body after the test ends

- **Rule:** Fetch a real response in a route handler with `fetchJsonOrSkip()` or `fetchBodyOrSkip()` from `tests/support/helpers/route-fetch.js`. Return when the result is `null`.
- **Why:** A request still in flight when the test ends makes `route.fetch()` or the body read throw `Response has been disposed`, which shows as a load flake. The helper returns `null` for teardown errors only and rethrows the rest.
- **Guard:** none: the helper is the guard.

## A spec that serves app modules from a map

- **Rule:** When a module under test gains an import, add that file to the spec's map (`modules` in `tests/e2e/chat/streaming-render-work.e2e.js`). Answer a path outside the map with an error, not an empty module.
- **Why:** An empty module hides that the file was never served. The failure reads `does not provide an export named …`, which names the export and not the missing file.
- **Guard:** none: `tests/e2e/chat/streaming-render-work.e2e.js` still answers an unknown path with an empty body.

## Requests are recorded, not read from the timing buffer

- **Rule:** To prove that a request did or did not happen, record it with `page.on('request')`, as `tests/e2e/settings/backgrounds-tabs-query.e2e.js` does. Do not read `performance.getEntriesByType('resource')` after a full boot.
- **Why:** The resource timing buffer holds a limited number of entries, so a check can miss a request and pass by mistake. A check that must read the buffer raises it with `performance.setResourceTimingBufferSize()`.
- **Guard:** none: no test covers it.

## The data of one dry run

- **Rule:** To read what one `Generate()` dry run built, give the call a `cacheScope` of its own and keep only the `GENERATE_AFTER_DATA` data with that scope. Do not take the first event with `once()`.
- **Why:** The top bar, and Prompt Manager while it is open, start dry runs of their own. Such a run can read the card before the test changes it, and its event can come first.
- **Guard:** partial: `tests/frontend/OriginalPromptMacro.e2e.js` names its run; nothing finds a new test that takes the first event.

## A route that matches an app asset

- **Rule:** Match `/scripts/*.js` and `/css/*.css` through `assetRouteRegex()`, `matchesAssetPath()` and `normalizeAssetPathname()` (`tests/support/helpers/frontend-asset-url.js`). To reach a test-only export, read the unminified file with `readRawPublicAsset()` or proxy the module with `?sb_orig=1` (`tests/e2e/art/art-motion.e2e.js`). Never regex-patch an unexported name.
- **Why:** The built frontend serves hashed `/frontend-assets/<path>-<12hex>` files. A raw-URL route misses them or the spec passes vacuously, and Terser mangles unexported identifiers.
- **Guard:** none: a spec with a raw route passes on the unbuilt tree.

## A route that holds a module until the test says so

- **Rule:** Release a held module for every request of it, also a later one: each handler waits for one promise per file. Do not keep the handler of one request in a map by file name.
- **Why:** WebKit asks again for a module that is still loading when another file imports it, and waits for both answers. The request that nobody releases looks like a page that never loads, in WebKit only.
- **Guard:** none: a test that fails for this reason fails in every WebKit run

## Service workers hide requests from `page.route()`

- **Rule:** Leave service workers blocked: `tests/playwright.config.js` sets `serviceWorkers: 'block'` for every config that spreads it. A context that a spec makes with `browser.newContext()` states it itself, and a spec that tests the worker states `test.use({ serviceWorkers: 'allow' })`.
- **Why:** Once `/sw.js` controls the page, `page.route()` misses the requests that the worker answers. The failure is never injected, or the stub is skipped and the write reaches the real test server.
- **Guard:** partial: `tests/unit/ci/e2e-smoke-config.test.js` asserts it for the configs; a `browser.newContext()` without the option is not caught.

## The last route that a page registers runs first

- **Rule:** Register a route that patches one file after the spec's catch-all route, and call `route.fallback()` to pass a request on. A catch-all page route of a spec with stubbed writes ends in `fallback()`, never `continue()`.
- **Why:** `route.continue()` skips the context routes that answer the writes, so the spec's saves reach the server and every later spec boots with them.
- **Guard:** `stubWrites()` (`tests/support/app/writes.js`) fails the test whose stubbed write the server answered, and lint refuses `route.continue()` (GUARD-5 in `tests/.eslintrc.cjs`). A write sent by `route.fetch()` or `page.request` is deliberate, and is not seen.
## Stubbing a module URL

- **Rule:** A stub of a module URL must match the URL that the page requests: the composer imports `public/scripts/chats.js`, not a Conversation `chats.js`. The catch-all route that answers every `POST /api/*` with `{}` makes an upload resolve with no path. A spec that needs a failing upload registers its own route after `openConversation()`.
- **Why:** A stub that never runs leaves the test asserting nothing about the upload.
- **Guard:** none: no test covers it.

## A whole-object assertion on a record that other code normalises

- **Rule:** Assert the fields that the code under test owns with `toMatchObject`, not `toEqual` on the whole record. This holds for a persona record that `getPersonaRecord()` completes on its first read.
- **Why:** Under load the assertion sees the record before or after another reader adds `appendices` and `activeAppendices`, so the same test passes and fails.
- **Guard:** partial: `tests/e2e/home/welcome-startup.e2e.js` uses `toMatchObject`. Three other places in it compare stored values with `toEqual`; whether another reader can change those records was not checked.
