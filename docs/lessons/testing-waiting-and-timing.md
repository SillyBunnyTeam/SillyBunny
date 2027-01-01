# Testing: waits, timers, clocks and animation

**Read this when you change:** `tests/.eslintrc.cjs`, `tests/support/app/boot.js`, `tests/support/app/open.js`, `tests/support/app/chat.js`, `tests/support/helpers/quiet-frames.js`, `tests/support/helpers/page-clock.js`, `tests/support/helpers/settled-read.js`, `tests/support/helpers/surfaces/steps.js`, `tests/support/helpers/surfaces/home.js`, `tests/support/helpers/surfaces/chat-steps.js`, `tests/support/helpers/conversation-list-steps.js`, `tests/support/helpers/chat-scroll-regression-helpers.js`.

## Predicates of `waitForFunction()`

- **Rule:** Pass `waitForFunction()` a synchronous predicate, or use `expect.poll(() => page.evaluate(async () => ...))`. Wrap a call that can throw while the app starts (`getContext()`) in `try`/`catch` and return `false`, as `bootApp()` does.
- **Why:** Playwright takes a returned Promise as true, so an `async` predicate never waits. A predicate that throws fails the wait on a slow page.
- **Guard:** partial: `tests/.eslintrc.cjs` bans an `async` function as predicate, not one that returns a Promise. Nothing finds a bare `getContext()?.eventSource…has('app_ready')` (`tests/e2e/connections/koboldcpp-chat-controls.e2e.js`).

## One read right after an action

- **Rule:** Poll a value that a frame, an observer or a lazy builder settles: `expect.poll()`, `expect(...).toPass()` or `settledRead()` (`tests/support/helpers/settled-read.js`). This covers row lists, a page's groups, observer counts, fitted box heights, `scrollLeft`, a fill under a transition, and the current chat.
- **Why:** A one-shot read passes on a quiet machine and fails under load. A Tab walk on a page that is still `aria-busy` runs past the last control.
- **Guard:** none: `expectNames()` and `expectHeadingLabels()` in `tests/support/helpers/conversation-list-steps.js` wait for the Conversation list, and a spec that reloads waits for `reloadApp()` or `waitUntilReady()` first; a one-shot read still passes on a quiet machine.

## A chat open can load the chat twice

- **Rule:** Open a chat from a Home card with `openChatFromHome()` (`tests/support/app/chat.js`) and send after it returns. For a Recent Chats entry, poll `getCurrentChatId()` until it is the requested chat.
- **Why:** A character that has a chat file loads it, then a new chat. The greeting shows before a load ends, and a message sent then makes the new chat skip its first-message events.
- **Guard:** partial: `tests/unit/ci/support-app-chat.test.js`, `tests/e2e/ci/support-modules.e2e.js` (a held second load). Used by `request-errors`, `greeting-art` and the two sprite specs; `connection-notices` still waits for the greeting.

## Races with app timers

- **Rule:** To reproduce a race with a timer that a chat load starts, hold the request that starts it with `page.route()` and release it after the step. Or start a page timer with the delay of the app timer (`scrollMessageNearTopBeforeQueuedChatLoadPin()`).
- **Why:** A step can land between an app timer and the frame it queued. The failure is rare on a local run.
- **Guard:** none: a pattern.

## Inline style that app code rewrites

- **Rule:** To hold an element visible that app code hides on a timer, inject a `<style>` rule with `!important` and remove it in cleanup (`tests/e2e/mobile/side-panel-engine.e2e.js`). Do not set an inline `display`.
- **Why:** The Expressions worker sets inline `display: none` on `#visual-novel-wrapper` while a character chat is open, so an inline value is overwritten within moments.
- **Guard:** none: no test covers it.

## Focus and scroll that the app moves after a load

- **Rule:** After a spec loads a chat, wait for a page timer with `debounce_timeout.short` (`waitForComposerFocusStep()` in `tests/e2e/art/greeting-art.e2e.js`) before it focuses a control or presses a key, unless `avoidsAutoTextFocus()` is true. Before it scrolls, turn the wheel over `#chat`.
- **Why:** The app focuses the composer a debounce after each load, and a chat from Home loads twice, so a focus can come when the composer has it. It takes Enter from buttons.
- **Guard:** partial: `tests/e2e/art/greeting-art.e2e.js`; `seedChat` in `tests/e2e/mobile/action-menu-viewport.e2e.js` waits for the composer focus only; `openRoleplayTranscript` in `tests/support/helpers/transcript.js` waits for it where the device takes it.

## A blur that the app undoes

- **Rule:** To press a key with no text field focused, focus a control that the app's own focus step skips (`.sbGreetingArtOpen` in `tests/e2e/art/greeting-art.e2e.js`), not `blur()` once the composer has focus.
- **Why:** The app focuses `#send_textarea` after each load of a chat, and a chat can load twice, so a blur can come before the last focus step. The key then reaches the composer and scrolls nothing.
- **Guard:** `tests/e2e/art/greeting-art.e2e.js` (`stays where a person has scrolled it with the key`)

## A field that the page focuses a moment after it opens

- **Rule:** After a click that opens a field the page focuses itself, such as the search of the settings sidebar, wait for `toBeFocused()` before the spec acts on the field, and leave it with Tab, as a user does. Do not call `blur()`.
- **Why:** The page calls `focus()` on a timer after the click. A script `blur()` that comes first is undone, and the focus ring stays.
- **Guard:** `tests/e2e/settings/settings-style-guards.e2e.js` (`the search entry of the sidebar draws one focus ring…`)

## A key press or a fill right after an overlay opens

- **Rule:** After a click or key opens a sheet, menu, picker or panel, call `waitForFocusInside()` (`tests/support/helpers/overlay-focus.js`) before Escape, a row focus or a `fill()`, and wait for its removal before the next click (`escapeOpenMenu()` in `tests/e2e/home/home-layout.e2e.js`).
- **Why:** An overlay takes focus in a `requestAnimationFrame`, also from a row or field focused earlier. An early key goes astray, and the open backdrop catches the next click.
- **Guard:** partial: `tests/e2e/dialogs/dialogs-accessibility.e2e.js` and `tests/e2e/mobile/side-panel-adapters.e2e.js` wait; another spec can repeat the mistake.

## Waits that an endless animation or a lazy image holds

- **Rule:** Wait for animations with `settle()` (`tests/support/helpers/surfaces/settle.js`), which counts only animations that end. Count a lazy `<img>` only when it is shown inside the viewport (`homeSettled()` in `tests/support/helpers/surfaces/home.js`). Wait for `running` transitions, each with a limit (`settleTransitions()`).
- **Why:** `getAnimations().length === 0` is never true while a spinner runs, and an off-screen lazy image never completes. The wait then lasts until the test timeout.
- **Guard:** none: the helpers are the guard.

## Frame counts need quiet frames first

- **Rule:** Before a test counts or times the frames of a motion, call `waitForQuietFrames(page)` (`tests/support/helpers/quiet-frames.js`).
- **Why:** WebKit keeps its main thread busy after `APP_READY`, so the first frames come seconds apart and the boot work reads as a stall.
- **Guard:** none: `tests/e2e/home/welcome-transitions.e2e.js` is the pattern.

## The Playwright clock: exact time

- **Rule:** Pause the clock for an exact-time check (`pauseClockSoon()` in `tests/support/helpers/page-clock.js`). Pin it with `setFixedTime` only inside the test that needs it. Patch `setTimeout`, `requestAnimationFrame` or `performance` after the first `page.clock` call.
- **Why:** Any `page.clock` call, `setFixedTime` too, injects the whole fake clock (`Date`, timers, `requestAnimationFrame`, `performance`). It runs on real time until paused, so a timed picture drifts. A patch made before the injection is replaced.
- **Guard:** none: the Why follows from the source of `playwright-core` (`_installIfNeeded()`). No test reproduces the wider race in `tests/e2e/home/home-layout.e2e.js`.

## The Playwright clock: proving that no write happened

- **Rule:** After a fake clock moves past a debounce, wait a short real tail before you assert that no write was sent (`WRITE_TAIL_MS` in `tests/e2e/editors/sillybunny-preset-autosave.e2e.js`). Poll for a write that you expect.
- **Why:** `runFor()` returns when the page's timer callbacks have run, and it does not wait for a request that they start. That request reaches the route handler later, in real time.
- **Guard:** none: no test covers it.

## A gesture that Playwright grants

- **Rule:** To test "no tap opened this", start the code from a timer longer than the activation and do not poll meanwhile (`tests/e2e/mobile/mobile-touch-autofocus.e2e.js`). To emit without a gesture, use CDP `Runtime.evaluate` with `userGesture: false` (`emitWithoutGesture` in `tests/e2e/home/getting-started.e2e.js`).
- **Why:** `page.evaluate()` and locator polling count as user activations for a few seconds, so `navigator.userActivation.isActive` is true.
- **Guard:** none: no test covers it.

## `focus()` or a key press before the page is ready for it

- **Rule:** Before `focus()` or `press()` on a control that a page shows late, wait until it is visible. When a deferred module handles the key, wait for a state that the feature sets on the page (`openRegex()` in `tests/e2e/extensions/regex-selection.e2e.js`), not for `import()` of the module.
- **Why:** `focus()` on a control with no box does nothing, and the key goes elsewhere. The test's `import()` can finish before the app starts the feature.
- **Guard:** none: a wait that is too short passes on a quiet machine.

## A click while a Settings page opens

- **Rule:** Open a Settings page with `openPage()` (`tests/support/app/open.js`), which returns after `#sb-settings-page` has lost `sb-settings-page--opening`. A test that opens the page by another route waits for that itself (`openCustomizeInterface()` in `tests/e2e/mobile/pull-to-reload.e2e.js`).
- **Why:** The page scales in, so Playwright finds the control not stable and retries the click with a forced scroll alignment. That leaves the panel scrolled, and a later gesture that needs a page at its top fails.
- **Guard:** partial: `tests/e2e/ci/support-modules.e2e.js` (`openPage()` returns after a slowed animation); a spec that calls `SillyBunnyShell.openTab()` and acts at once is not caught.

## Waiting for a settings save

- **Rule:** Wait for the `/api/settings/save` request that carries the value under test: `page.waitForRequest(request => request.url().endsWith('/api/settings/save') && request.postDataJSON()?.… === value)` (`tests/e2e/extensions/extension-module-identity.e2e.js`).
- **Why:** An extension queues a debounced save at start-up, and it can reach the server after the wait starts and before the value is typed. The test then reads a save without the value.
- **Guard:** none: a wait on the URL alone passes on a quiet machine.

## A journey near its timeout

- **Rule:** When a test fails only at its limit, time its steps against an older tree before you raise the limit, and split the journey by part. A journey about data may run with `reducedMotion: 'reduce'` if its motion has its own test and the spec stubs the settings save.
- **Why:** A raised limit hides a slow product change. A timeout names the call in flight, which reads as a hang.
- **Guard:** none: no test covers it.

## A state that one short motion holds

- **Rule:** Read a state that only a running motion holds (a class, a shadow, a clip) in the `evaluate` that starts the motion, and poll only for the state after it.
- **Why:** In WebKit a round trip outlasts a pop of the dialog, so the first poll comes after the state has gone and waits until the timeout.
- **Guard:** `tests/e2e/dialogs/sillybunny-dialog-frame.e2e.js` (`the surface has no shadow while a page slides…`)

## A key press on a control that a rebuild replaces

- **Rule:** After a step whose handler saves and then builds the surface again, mark the old node and wait until none is left before the next key press (`tests/e2e/connections/connection-manager-dialogs.e2e.js`).
- **Why:** The state changes before the rebuild, so a poll of the state passes early. A key sent after the focus of a control that the rebuild then replaces goes to the body.
- **Guard:** partial: `tests/e2e/connections/connection-manager-dialogs.e2e.js` (`Manage folders applies add, rename and delete…`); a missing wait fails only when the rebuild falls between the focus and the key.

## Motion that ends before the test looks

- **Rule:** To assert that a transition ran, record it in the page before the action: a `requestAnimationFrame` loop over `document.getAnimations()` that keeps the most it saw. Read the record after the action, and do not poll for the animation.
- **Why:** `check()` and a retrying assertion take as long as a transition, so a poll that starts after them finds nothing on a busy machine.
- **Guard:** none: `tests/e2e/editors/character-editor-rendering.e2e.js` records motion in the page, and nothing stops a new test from polling.

## A window that counts from an event

- **Rule:** Run a step that depends on a window counted from an event (the tap grace of the chat) in the task of that event, with a listener in the page. Do not send it as a later call.
- **Why:** Each call of the test costs a round trip, and on a busy machine the window has ended before the step arrives.
- **Guard:** partial: `tests/e2e/chat/chat-scroll-regressions.e2e.js` (message growth right after a tap, WebKit under load). No test prevents a new spec from running the step in a later call.
