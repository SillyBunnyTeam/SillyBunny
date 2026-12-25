# Testing: layout, art, Home and chat specs

**Read this when you change:** `tests/e2e/home/home-layout.e2e.js`, `tests/e2e/chat/composer-bar-fold.e2e.js`, `tests/e2e/mobile/action-menu-viewport.e2e.js`, `tests/e2e/chat/chat-scroll-regressions.e2e.js`, `tests/e2e/chat/roleplay-drafts.e2e.js`, `tests/e2e/mobile/side-panel-adapters.e2e.js`, `tests/e2e/dialogs/avatar-viewer.e2e.js`, `tests/e2e/extensions/chat-style-expressions.e2e.js`, `tests/support/helpers/theme-message-contrast.js`, `tests/e2e/art/art-*.e2e.js`, `tests/e2e/art/home-hero-art.e2e.js`, `tests/e2e/home/managed-updates.e2e.js`, `tests/support/helpers/logo.js`, `tests/support/helpers/settled-read.js`, `tests/e2e/settings/sillybunny-settings-consistency.e2e.js`.

## A helper for a fit decision measures what the code measures

- **Rule:** A test helper for a fit decision measures the form that the code measures (for the Home title, the version beside the title), not the placement on screen.
- **Why:** A helper that read the version in its current placement never found the switch point at 390px and 360px.
- **Guard:** `tests/unit/home/sillybunny-home-header-fit.test.js`, `tests/e2e/home/home-layout.e2e.js`

## Edges that touch in a geometry check

- **Rule:** A check that a side panel and the chat do not overlap treats edges within 0.5px as touching.
- **Why:** A fractional chat width put its edge 0.00002px inside a panel in Firefox, where a whole width met the panel exactly.
- **Guard:** `tests/e2e/mobile/side-panel-adapters.e2e.js` (the `intersects` check with a 0.5px margin)

## Constants copied into a spec

- **Rule:** When a spec needs a timing constant of production code that it cannot import, keep the copy equal and say so in a comment. `tests/e2e/chat/chat-scroll-regressions.e2e.js` uses 80 ms, the first entry of `CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS` in `public/scripts/chat-render-lifecycle/scroll-state.js`.
- **Why:** Another value lets the test pass without the race that it should reproduce.
- **Guard:** none: no test compares the two values.

## Skipped history in a spec: no distance, no forced render

- **Rule:** A spec of a message that `content-visibility: auto` skips names no distance at which it renders: scroll in steps until `isMessageContentSkipped()` is false (`scrollChatUpUntilRendered()`). For a laid-out message above the viewport, take one of the newest 20, which never skip. Set no inline `content-visibility: visible`.
- **Why:** Chromium renders a skipped message before it is in view, WebKit and Firefox only inside it. Firefox lays out nothing after an inline `visible`.
- **Guard:** `tests/e2e/chat/chat-scroll-regressions.e2e.js`

## Mocking the chat list and proving that the picker stays quiet

- **Rule:** After a spec routes `/api/characters/chats`, dispatch a window `focus` event so that the page reads the mocked list. To prove that a resize does not rebuild `#sb-bottom-chat-select`, watch the element with a `MutationObserver`. Do not count requests to that route.
- **Why:** A resize still loads the chat sidebar's list, so the request count is not zero.
- **Guard:** `tests/e2e/chat/composer-bar-fold.e2e.js`

## Home specs that need a chat file

- **Rule:** A spec that checks the first chat of a character with no chat runs against the real, isolated server (`assertIsolatedServer`).
- **Why:** The request that opens the chat makes the file, and a stubbed chat route never does.
- **Guard:** `tests/e2e/home/home-fresh-character-chat.e2e.js`

## Expression sprite specs

- **Rule:** A spec of the chat-style sprites stops `sb:expression-changed` and `sb:expression-sprites-changed` at `window` in the capture phase, as `tests/e2e/extensions/chat-style-expressions.e2e.js` does.
- **Why:** The extension's two-second poll sends those events and marks a new message, which hides a missing watch of the chat children.
- **Guard:** `tests/e2e/extensions/chat-style-expressions.e2e.js` (the streamed reply)

## Measuring contrast of message text

- **Rule:** Treat `tests/unit/settings/bundled-theme-message-contrast.test.js` as a floor for edits and check a change on the rendered page. When a spec reads `getComputedStyle(...).color` after it hides the text, read the colours first.
- **Why:** The model can read higher than the render where a picture has blurred bright spots. A theme with `transition-duration` on `*` gives a colour in the middle of a fade.
- **Guard:** none: no test compares the model with the render.

## The zoomed avatar spec

- **Rule:** In `tests/e2e/dialogs/avatar-viewer.e2e.js`, press the avatar a second time only above 1024px. Wait for the window with the `open()` helper before you read it. Drag the window sideways only.
- **Why:** Up to 1024px the picture covers its opener. The first press loads the module, so an early read sees the old window. The picture is as tall as the page under the top bar, so it cannot move up.
- **Guard:** `tests/e2e/dialogs/avatar-viewer.e2e.js` (the `open()` helper, `coversItsAvatar`, the sideways drag)

## Text that fits before the fonts load

- **Rule:** A spec that measures the top bar title reads it after a reload and after the fit has settled (`settleFit()`). Do not read the first load.
- **Why:** The first load measures the title before the fonts settle, so the title width differs from every later load.
- **Guard:** `tests/e2e/settings/topbar-layout.e2e.js` (`draws the same bar whichever icons-only value an earlier build stored for phones`) shows the pattern; none enforces it.

## Screen scale in a spec

- **Rule:** A spec that checks even art pixels launches Chromium with `--force-device-scale-factor=<scale>` and a window of the wanted size, and opens the context with `viewport: null`. Do not use `deviceScaleFactor`, which is not a screen scale.
- **Why:** `deviceScaleFactor` lays the page out in CSS pixels, so the check finds seams that no real screen has.
- **Guard:** partial: `tests/e2e/art/art-pixel-evenness.e2e.js` (launches at the scale and fails when the launch did not take); another spec can repeat the mistake.

## A change of scale cannot be emulated through the DevTools protocol

- **Rule:** Test a reaction to a change of screen scale with a mocked `(resolution: …dppx)` query (`tests/unit/art/sillybunny-login-art.test.js`). In Firefox, call `page.emulateMedia` after the load, or skip the test of the starting colour scheme.
- **Why:** `Emulation.setDeviceMetricsOverride` fires no event on a resolution query, and Firefox reports the light scheme to a page loaded over HTTP.
- **Guard:** none: `tests/unit/art/sillybunny-login-art.test.js` and `tests/e2e/art/login-art.e2e.js` show the pattern.

## Check which file a picture shows

- **Rule:** For a `srcset` picture, compare `currentSrc` with the file meant for `devicePixelRatio` (`expectRealLogo` in `tests/support/helpers/logo.js`) at scales 1, 2 and 3, not `naturalWidth > 0`. A test of an art slot reads the picture, not the box.
- **Why:** Any `srcset` entry loads, so the wrong file passes a load check, and an empty box passes a size check.
- **Guard:** partial: `tests/support/helpers/logo.js` for the logos; `tests/e2e/home/home-assistants.e2e.js` reads the picture's `src` and rectangle for the cards; no test enforces it in a new spec.

## Reading a size that a fit sets

- **Rule:** A test that reads the size of a fitted picture polls with `settledRead` (`tests/support/helpers/settled-read.js`). A test of layout size reads `offsetWidth`, not `getBoundingClientRect()`, when the picture is zoomed by a transform.
- **Why:** The fit lands a frame or two after the render, and a zoomed picture's rectangle is larger than its box.
- **Guard:** none: no test covers it.

## A spec that depends on the hour

- **Rule:** A spec that reads the Home hero sets the hour (`chooseHeroArt()` picks the night hero from 19:00 to 05:59, local time), as `tests/e2e/art/home-hero-art.e2e.js` does with `DAY` and `NIGHT`.
- **Why:** The two heroes differ in width and balance, so a bound that holds in the day fails in the evening.
- **Guard:** partial: `tests/unit/art/sillybunny-home-hero-art.test.js` (the choice); no test checks that each Home spec fixes the hour.

## A card menu read while Home replaces its cards

- **Rule:** Before a spec reads a Home card menu, wait for the render it follows and for the status answers the app took in (`homeRendered()`, `statusTaken()` in `tests/e2e/home/managed-updates.e2e.js`). Hold a slow answer with `world.holdStatus()`, not a delay.
- **Why:** An open menu holds the replacement of the cards back, so a read before it shows the old labels, and the menu keeps them.
- **Guard:** partial: `tests/e2e/home/managed-updates.e2e.js`; another Home spec can still read a card menu without the wait.

## A reload test of the composer text

- **Rule:** A spec that reloads the page and reads `#send_textarea` stops the page from writing the `*_userInput` key of `localStorage` and sets `autocomplete="off"` on the box before the reload (`startOnChat()` and `reopenChat()` in `roleplay-drafts.e2e.js`). Firefox restores the box's text anyway.
- **Why:** Upstream's "Restore User Input" and the browser's own restore can refill the box with text that the test emptied or sent. The test then fails or passes for another cause.
- **Guard:** none: a spec that skips it passes on most runs.

## A `display: contents` wrapper in a layout walk

- **Rule:** A helper that walks siblings and skips those without client rects counts a `display: contents` wrapper as on the page when a child is (`visible` in `readBackendCategorySpacing`).
- **Why:** The wrapper has no box of its own, so the walk steps past the content it holds and measures a gap across it, or misses the boundary that it is.
- **Guard:** partial: `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (`Backend categories keep … boundaries`); other walks have no check.
