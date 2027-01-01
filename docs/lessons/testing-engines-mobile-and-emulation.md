# Testing: engine differences, mobile and what emulation cannot show

**Read this when you change:** `tests/support/engines.js`, `tests/playwright.webkit.config.js`, `tests/playwright.firefox.config.js`, `tests/support/helpers/browser-neutral.js`, `tests/support/helpers/page-contrast.js`, `tests/e2e/home/splash.e2e.js`, `tests/e2e/dialogs/native-dialog-replacements.e2e.js`, `tests/e2e/mobile/mobile-ios26-keyboard-layout.e2e.js`, `tests/e2e/mobile/mobile-firefox-selection-viewport.e2e.js`, `tests/e2e/mobile/mobile-keyboard-visible-viewport.e2e.js`, `tests/e2e/mobile/mobile-character-toggle-and-panels.e2e.js`, `tests/e2e/conversation/conversation-action-sheet-focus.e2e.js`, `tests/e2e/dialogs/composer-menu-sheets.e2e.js`, `tests/e2e/mobile/pull-to-reload.e2e.js`, `tests/unit/ci/webkit-prefix-companions.test.js`, `tests/e2e/settings/settings-classic-scrollbars.e2e.js`.

## Look for an engine helper before a workaround

- **Rule:** Check for a helper before you work around an engine. Use `trackClipboard()` and `copiedText()` (`tests/support/helpers/browser-neutral.js`) for the clipboard. Compare font families without quotes (`tests/e2e/settings/font-import.e2e.js`). In headless Firefox, pause animations and seek them (`seekStep` in `tests/e2e/lists/background-folders.e2e.js`).
- **Why:** WebKit and Firefox cannot grant clipboard permissions, WebKit serialises quotes differently, and headless Firefox draws a frame every 50 to 100 ms. Such a test fails in one engine without a defect.
- **Guard:** none: each helper is the guard where a spec uses it.

## A spec runs in WebKit and Firefox by its tag

- **Rule:** Put the tests of a spec for WebKit and Firefox in `inEngines()` (`tests/support/engines.js`). Give a test that one engine cannot run `{ tag: '@no-firefox' }` or `'@no-webkit'` and a comment that names the engine behaviour. Never tag a title.
- **Why:** The configs select by `grep`, so a misspelt tag drops a test from both engines without a message.
- **Guard:** GUARD-6 in `tests/eslint-support-guards.cjs` rejects an unknown tag, and `tests/unit/ci/e2e-smoke-config.test.js` checks the comments.

## Features that Playwright cannot emulate in an engine

- **Rule:** Skip with a reason a test that needs a CDP session outside Chromium, a forced-colours palette in WebKit, or `prefers-contrast: more` styles in Firefox (`tests/e2e/home/splash.e2e.js`). A test of the app's own `@media (forced-colors: active)` rules still runs in WebKit.
- **Why:** The media query matches, but the engine has no session, applies no palette or does no restyle, so the test fails without a defect.
- **Guard:** partial: `tests/unit/ci/e2e-smoke-config.test.js` checks that each `@no-firefox` and `@no-webkit` tag has a comment that names the engine. A skip in a spec has no check.

## Headless engines hide compositor faults

- **Rule:** Treat a pass in headless Firefox or in Xvfb as no evidence about the compositor or about video capture.
- **Why:** Both engines draw in software, so a fault in the compositor does not show, and Firefox's capture tears even on a plain page.
- **Guard:** none: a limit of the setup.

## Forced colours: measure the pixels

- **Rule:** In a forced-colours test, measure contrast from rendered pixels with `readTextContrast()` in `tests/support/helpers/page-contrast.js`. Give an edge or a state that only a `box-shadow` draws an outline or a border under `forced-colors: active`.
- **Why:** Forced colours keep the alpha of a background colour, so a computed colour misleads. They drop every `box-shadow`, so a shadow-only edge or ring disappears.
- **Guard:** none: `tests/e2e/art/greeting-art.e2e.js`, `tests/e2e/connections/request-errors.e2e.js` and `tests/e2e/connections/connection-notices.e2e.js` read pixels. The `aria-invalid` fields of the persona entry and the tag manager (`sillybunny-persona-detail.css`, `sillybunny-tag-manager.css`) are not checked.

## A computed `visibility: hidden` that WebKit does not update

- **Rule:** In WebKit, select a control inside a Settings section that just became active with `force: true` (`tests/e2e/dialogs/native-dialog-replacements.e2e.js`). Do not read computed `visibility` there.
- **Why:** WebKit can keep a stale inherited `visibility: hidden` after the section activates. Playwright's actionability check then waits for the timeout, although the control shows.
- **Guard:** none: the spec forces the select; app code that reads computed `visibility` there can see the stale value too.

## A programmatic focus ring in WebKit

- **Rule:** A contrast test that samples pixels beside a focused control blurs the active element first (`document.activeElement?.blur()`, as `tests/e2e/home/getting-started.e2e.js` does).
- **Why:** A button that script focuses after a mouse click matches `:focus-visible` in WebKit and not in Chromium. Its inset ring then changes the pixels next to it.
- **Guard:** none: no test covers it.

## Scrollbars in headless Chromium

- **Rule:** A spec that reads the position of a column that a classic scrollbar affects starts Chromium without `--hide-scrollbars` (`launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] }`), as `tests/e2e/settings/settings-classic-scrollbars.e2e.js` does. `Emulation.setScrollbarsHidden` can only hide scrollbars.
- **Why:** Playwright hides the scrollbars of headless Chromium, so every read passes for the wrong reason.
- **Guard:** `tests/e2e/settings/settings-classic-scrollbars.e2e.js` (it expects the Interface page's gutter to take room, which fails when the scrollbars are hidden).

## Playwright does not set the Caps Lock state

- **Rule:** To test an indicator that follows `getModifierState('CapsLock')`, dispatch the key or pointer event with `modifierCapsLock: true` (`field.dispatchEvent('keydown', { key: 'A', modifierCapsLock: true })`). Do not press `CapsLock` with `keyboard.down()`.
- **Why:** `keyboard.down('CapsLock')` leaves the lock state `false` in the events that follow, so the test never sees the icon.
- **Guard:** none: a rule for writing tests; `tests/e2e/editors/sillybunny-editor-rows-layout.e2e.js` shows the pattern

## A simulated visual viewport is not Safari

- **Rule:** A spec that sets `visualViewport` height and offset in Chromium tests the page's code, not the browser. An iOS pan also shortens `innerHeight`. Treat a pass as no evidence for real iOS Safari, an insets-only keyboard or Gecko selection handles. Check keyboard changes on a device.
- **Why:** Real `visualViewport` events, keyboard animation and WebKit layout are out of reach, so a green spec can hide a device failure.
- **Guard:** none: no device run covers the keyboard path, and the `mobile-*` specs run in WebKit and Firefox only with a simulated viewport. `tests/e2e/art/greeting-art.e2e.js` simulates it too.

## Specs that run extracted production source

- **Rule:** `tests/e2e/mobile/mobile-ios26-keyboard-layout.e2e.js` and `tests/e2e/mobile/mobile-firefox-selection-viewport.e2e.js` cut named functions and one block (from `sbMobileShellLifecycle.viewportSync.subscribeWithKeyboardPath(` to `initializeMobileShellUi();`) out of `public/scripts/sillybunny-tabs.js`. When you rename or move one of them, update the extraction in both specs.
- **Why:** The spec throws `Missing production viewport/focus bindings` before it tests anything.
- **Guard:** the throw at `tests/e2e/mobile/mobile-ios26-keyboard-layout.e2e.js` and `tests/e2e/mobile/mobile-firefox-selection-viewport.e2e.js`.

## The WebKit prefix test has blind spots

- **Rule:** `tests/unit/ci/webkit-prefix-companions.test.js` checks `backdrop-filter` and `user-select` in fork CSS, inline CSS and bundled agent templates. It skips `tests/support/fixtures/upstream-origin-public-files.json` and does not see camelCase properties such as `style.backdropFilter`; check those by hand. Keep its own scanner when you extend it.
- **Why:** A missing `-webkit-` companion in a skipped place passes. The scanner reads nested CSS, which a stock parser did not when the test was written.
- **Guard:** none for the blind spots; `tests/unit/ci/webkit-prefix-companions.test.js` covers the scanner. The parser claim is from the old text, not rechecked.

## Touch scripts for Pull to Reload

- **Rule:** In `tests/e2e/mobile/pull-to-reload.e2e.js`, give each `Input.dispatchTouchEvent` a `timestamp`. Count `load` events, not `framenavigated`, and wait for `load` up to 60 s. Raise the resource timing buffer with `performance.setResourceTimingBufferSize`.
- **Why:** Without timestamps a loaded machine stretches the 350 ms press rule. The Back sentinel makes same-document navigations. A start makes more requests than the 250 resource timing entries that the page keeps.
- **Guard:** `tests/e2e/mobile/pull-to-reload.e2e.js` shows each pattern.

## Source that a spec evaluates as a plain script

- **Rule:** Keep `public/scripts/mobile-send-button.js` free of `import` lines. Callers pass `isTouchDevice` in.
- **Why:** `tests/e2e/chat/roleplay-composer-visibility.e2e.js` strips `export ` and evaluates the file as a plain script, so an `import` breaks that spec.
- **Guard:** `tests/e2e/chat/roleplay-composer-visibility.e2e.js`.

## Touch and mobile specs

- **Rule:** A spec that needs the touch trigger of a message at 390px runs with `hasTouch: true, isMobile: true`. A default context at that width has the hover toolbar, because both follow `(pointer: coarse)`. A spec that taps a sheet item right after a long-press release waits first (`AFTER_RELEASE_MS` in `tests/e2e/chat/message-selection.e2e.js`).
- **Why:** The click that follows the release is swallowed for `CLICK_SWALLOW_MS`, so an early tap picks nothing.
- **Guard:** none: the traps live in the specs themselves.

## Colour picker drags and touch

- **Rule:** A spec that must change the colour by a drag releases away from the corner where it started. At 390px, drag with a mouse in Chromium and WebKit only.
- **Why:** The plane clamps to its corners, and the top left is white. Firefox gives `page.mouse` no pointer events in a touch context.
- **Guard:** none: no test covers it.

## Drag-select in WebKit Playwright tests before right-clicking text

- **Rule:** Create text selections in WebKit Playwright tests by dragging with the mouse instead of calling Selection APIs in `page.evaluate`.
- **Why:** WebKit clears script-created selections when `contextmenu` fires, so right-click tests lose the selection before the handler reads it.
- **Guard:** none: WebKit-specific browser behaviour outside unit coverage.

## Firefox and a phone context

- **Rule:** In a spec with `isMobile`, give the phone size to `test.use({ viewport })`. Do not call `setViewportSize()` before the page has a viewport meta (`tests/e2e/conversation/conversation-action-sheet-focus.e2e.js`). A test that must call it first is `@no-firefox`.
- **Why:** Playwright's Firefox has no mobile mode, and there the call never returns on a blank page, so the test times out.
- **Guard:** none: `tests/e2e/dialogs/composer-menu-sheets.e2e.js` and `tests/e2e/mobile/mobile-character-toggle-and-panels.e2e.js` carry the tag.

## Sampling an animation in WebKit and Firefox

- **Rule:** Start a frame sampler at the first frame that shows the panel, not at the tap, and run it until it holds the settled frames that the test reads. Do not assert a count of frames in a window.
- **Why:** WebKit draws a frame only every 100 ms or so before input arrives, and a runner with no free CPU draws few frames, so a count measures the machine.
- **Guard:** `tests/e2e/mobile/mobile-character-toggle-and-panels.e2e.js`.

## A fixture page of aborted requests in WebKit

- **Rule:** Strip the `@import` lines from CSS that a spec adds with `addStyleTag()` to a page whose requests are all aborted (`tests/e2e/mobile/mobile-ios26-keyboard-layout.e2e.js`).
- **Why:** WebKit fires `error` on a `<style>` whose import fails, so `addStyleTag()` rejects. Chromium does not.
- **Guard:** `tests/e2e/mobile/mobile-ios26-keyboard-layout.e2e.js` and `tests/e2e/mobile/mobile-firefox-selection-viewport.e2e.js`.
