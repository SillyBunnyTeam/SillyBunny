# Mobile viewport, touch and side panels

**Read this when you change:** `public/scripts/viewport-coordinator.js`, `public/scripts/sillybunny-tabs.js`, `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`, `public/scripts/mobile-shell-lifecycle/`, `public/scripts/sillybunny-action-menu.js`, `public/scripts/browser-fixes.js`, `public/css/sillybunny-mobile-shell.css`, `public/css/sillybunny-mobile-navigation.css`, `public/css/sillybunny-tabs/`, `public/css/sillybunny-conversation.css`, `public/scripts/sillybunny-editor/touch-focus.js`, `public/scripts/sillybunny-haptics.js`, `public/scripts/sillybunny-swipe-back.js`, `public/scripts/sillybunny-editor/side-panel.js`, `public/scripts/sillybunny-editor/breakpoints.js`, `public/css/sillybunny-side-panel.css`, `public/css/sillybunny-theme.css`.

## Reading the visible viewport and the keyboard

- **Rule:** Read the visible rectangle and the keyboard with `getVisibleViewportRect()` and `isKeyboardOpen()` from `public/scripts/viewport-coordinator.js`, and listen with `subscribeViewport()`. Read `window.visualViewport` directly only for scale or pan offsets. Never subtract it from `innerHeight`.
- **Why:** The Android app's WebView never shrinks `visualViewport` for the keyboard. Safari on iOS takes the distance that it pans the page off `innerHeight`.
- **Guard:** `tests/unit/mobile/viewport-and-haptic-source-scans.test.js` (a new file that reads `visualViewport` fails with its line); `tests/unit/mobile/viewport-coordinator-visible-rect.test.js` and `tests/e2e/mobile/mobile-keyboard-visible-viewport.e2e.js` guard the coordinator. A new read in a listed function and a subtraction from `innerHeight` are not found.

## Popovers in the visible viewport

- **Rule:** Place a fixed popover with `positionPopover()` in `public/scripts/sillybunny-action-menu.js`. It clips to the visible rectangle only, never also to `innerWidth` or `innerHeight`. An open popover places itself again on `visualViewport` `resize` and `scroll`, once per frame.
- **Why:** WebKit reports `innerWidth` and `innerHeight` as the visual size while pinch-zoomed, so a second clip collapses a panned viewport to nothing. A pan or a keyboard fires no window resize.
- **Guard:** `tests/unit/dialogs/sillybunny-action-menu.test.js` (zoomed and panned viewport; placed again once per frame, also for the host keyboard)

## Sheets above the keyboard

- **Rule:** A bottom sheet fixed to the layout viewport reads `--sb-keyboard-inset`. A shell panel does not: it shrinks through `--sb-shell-viewport-height`. Do not replace `env(keyboard-inset-height)` in `sillybunny-mobile-shell.css` with `--sb-keyboard-inset`.
- **Why:** The shell height already removes the keyboard, so the inset would count it twice. A sheet without the inset stays under the keyboard in a mobile browser.
- **Guard:** `tests/e2e/mobile/mobile-keyboard-visible-viewport.e2e.js` (picker and composer menu sheets, pinch-zoom), `tests/unit/mobile/viewport-coordinator-visible-rect.test.js`

## Full-height layers above the phone layout

- **Rule:** Above 768px, a layer as tall as the window takes its height from `var(--sb-keyboard-viewport-height, 100dvh)` and adds `var(--sb-keyboard-viewport-top, 0px)` to its `top`. Do not read `--sb-shell-viewport-height` there.
- **Why:** The keyboard covers the lower part of a `100dvh` layer, and the Android app does not pan to reveal it. The shell height also shrinks on a pinch-zoom.
- **Guard:** partial: `tests/e2e/mobile/wide-keyboard-viewport.e2e.js` (chat, Conversation, Settings, a docked panel, pinch-zoom); a new layer is not checked.

## Shell layers follow the visual viewport offset

- **Rule:** In every mobile browser, `#top-bar` takes its `top` from `--sb-topbar-viewport-top` and `#sheld` adds `--sb-shell-viewport-top` to its `top` and uses `overflow: clip`. `#send_textarea` keeps `overscroll-behavior: contain`.
- **Why:** Android Firefox pans `visualViewport.offsetTop` while `window.scrollY` stays 0 when the user drags a selection handle, and the top bar and the chat leave the screen.
- **Guard:** partial: `tests/e2e/mobile/mobile-firefox-selection-viewport.e2e.js` (pan, small phone, landscape, desktop) simulates `offsetTop` in Chromium; no test drives Gecko.

## Side insets of a sheet

- **Rule:** Pad the sides of a sheet host with `env(safe-area-inset-left, 0px)` and `env(safe-area-inset-right, 0px)`. A script clamp that keeps a floating layer off the edge reads `--sb-safe-area-left` and `--sb-safe-area-right` from `:root`.
- **Why:** A sheet or layer meets a notch. Script cannot read `env()`, and Playwright cannot fake an inset.
- **Guard:** partial: `tests/unit/dialogs/toast-sheet-css.test.js` (`bottom sheets and the safe area`) pins the two sheet rules and the press-tooltip clamp; the clamp in `sillybunny-tabs.js` is a string check.

## Touch devices and text focus

- **Rule:** On a touch device, no navigation focuses a text entry, unless a physical key has unlocked auto-focus. Use `avoidsAutoTextFocus`, `focusAutoTarget`, `showModalWithoutTextAutoFocus` and `blurActiveTextEntry` from `public/scripts/sillybunny-editor/touch-focus.js`, not `.focus()` or `[autofocus]`. A tap that asks to type calls `focusForTyping()`, or `focusOnlyTextEntry()` for a one-field prompt, in its handler. Use `isCoarseTouchDevice()` otherwise.
- **Why:** A programmatic focus opens the soft keyboard; iOS opens it only for a `focus()` in the tap.
- **Guard:** partial: `tests/e2e/mobile/mobile-intent-focus.e2e.js`, `tests/e2e/mobile/mobile-touch-autofocus.e2e.js` (simulated `Tab`, three engines, no real soft keyboard) and `tests/unit/mobile/sillybunny-touch-focus.test.js`. A floating or split iPad keyboard keeps the viewport full, so the check misses it.

## Haptic feedback

- **Rule:** Call `haptic(kind)` from `public/scripts/sillybunny-haptics.js` for every haptic cue. Do not call `navigator.vibrate` or the native host's `triggerHaptic` directly.
- **Why:** `haptic()` tries the native host first and falls back to a 10 ms vibration after a user activation. A direct call is silent in browsers or is dropped by the app's WebView.
- **Guard:** `tests/unit/mobile/viewport-and-haptic-source-scans.test.js` (a direct `vibrate` or host `triggerHaptic` call fails with its line) and `tests/unit/mobile/sillybunny-haptics.test.js` (`haptic()` itself)

## Default side of a side panel

- **Rule:** A panel that changes what the main view shows (Author's Note, CFG, Recent Chats) defaults to the start side. A panel that only inspects it (Token Probabilities) defaults to the end side. A saved `Move to Other Side` choice (`movingUIState`, keyed by panel id) wins.
- **Why:** A panel on the wrong side breaks the habit that acting panels sit at the start and reading panels at the end.
- **Guard:** partial: `tests/e2e/mobile/side-panel-adapters.e2e.js` checks the side of the four panels it lists; a new panel is not checked.

## Content that renders only for a shown view

- **Rule:** When a panel's content is skipped while its view is hidden, pass the render to the `onOpen` option of `registerSidePanel()`. It runs after the panel is shown and before focus.
- **Why:** The panel opens blank and stays blank until the next event that renders it. Token Probabilities did this when it opened before any chat event.
- **Guard:** `tests/e2e/mobile/side-panel-adapters.e2e.js` (`Token Probabilities shows its notice when it opens…`); a new panel is not checked.

## A pane that is translated out of sight

- **Rule:** On a phone, `syncSettingsPaneInert()` makes the pane that is not showing `inert`; run it before focus moves into the pane that came into view. Any other pane that you slide out of an `overflow: hidden` box needs the same.
- **Why:** The pane keeps its tab stops, and focus there scrolls the box sideways and crops the sidebar.
- **Guard:** `tests/e2e/settings/sillybunny-settings-pane-focus.e2e.js` (Tab and Shift+Tab never enter the hidden pane; `inert` after a late build). Another pane is not checked.

## A script that mirrors a CSS media query

- **Rule:** A script that mirrors a stylesheet step imports the constant from `public/scripts/sillybunny-editor/breakpoints.js` (`LAYOUT_MOBILE_QUERY`, `MENU_SHEET_QUERY`, `BOTTOM_BAR_COMPACT_QUERY`). It does not write the pixel value again.
- **Why:** A copy keeps the old value when the stylesheet moves the step. Script and CSS then lay out different widths between the two values.
- **Guard:** `tests/unit/settings/sillybunny-breakpoints.test.js` (a `matchMedia('(max-width: …px')` literal, and a viewport size compared with a number, fail with the line)

## A button that keeps the focus in a field

- **Rule:** Do not cancel `pointerdown` on a button to keep the focus in the field beside it. Keep the field's text through its `focusout` instead, or cancel only a mouse press (`event.pointerType === 'mouse'`).
- **Why:** Playwright's WebKit with touch sends no `click` after a tap whose `pointerdown` was cancelled, so Safari on a phone can ignore the tap.
- **Guard:** partial: `tests/e2e/extensions/extension-key-rows.e2e.js` (Apply of the key rows, tapped, in the WebKit project); another button has no test.

## A gesture that hands a page over to its slide

- **Rule:** Let the finger hold the property that the page's own slide animates, and start that slide from the held value. Do not add a second animation, such as `translate` over a `transform` transition. Read the page once the direction is clear, not at `pointerdown`.
- **Why:** WebKit starts two animations at different moments, so the page jumps. A layout read at each touch delays every tap and scroll.
- **Guard:** partial: `tests/e2e/mobile/swipe-back.e2e.js` (the slide in Chromium, the end position in three engines); no test measures the cost of a touch.
