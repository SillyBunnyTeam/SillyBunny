# Menus, popovers and pickers

**Read this when you change:** `public/scripts/sillybunny-action-menu.js`, `public/scripts/sillybunny-editor/picker.js`, `public/scripts/sillybunny-world-info-filter-names.js`, `public/scripts/sillybunny-editor/selection-mode.js`, `public/scripts/sillybunny-editor/sheet-gestures.js`, `public/scripts/sillybunny-sheet.js`, `public/scripts/sillybunny-conversation/pickers.js`, `public/scripts/sillybunny-conversation/conversation-list-controls.js`, `public/scripts/sillybunny-conversation/reactions-ui.js`, `public/scripts/sillybunny-message-actions.js`, `public/scripts/sillybunny-notification-centre.js`, `public/scripts/sillybunny-notification-swipe.js`, `public/css/sillybunny-home.css`, `public/css/sillybunny-theme.css`, any handler that opens a menu on a `ContextMenu` or `Shift+F10` keydown.

## Wide glyphs in action-menu icon boxes

- **Rule:** The icon box of `.sb-action-menu-item` is 14px wide, and `fa-fw` cannot widen it. Scale a wide glyph in the menu that uses it, as `sbHomeMenuIconFit` (0.8em) does. Do not widen the shared box.
- **Why:** A 1.25em glyph spills about 2px on each side and touches its label. A wider shared box moves every menu label in the app.
- **Guard:** partial: `tests/e2e/mobile/action-menu-viewport.e2e.js` (`the Assistant Menu item keeps the same gap between its icon and its label as the main menu`, popover and sheet) covers Home's menu only.

## Row menu in a short Window

- **Rule:** A row menu in a content-sized Window (`size: 'content'`) passes no `bounds` to `openActionMenu`, although `docs/DIALOGS.md` says to pass the dialog surface. `positionPopover()` keeps a menu inside `bounds`, down to `POPOVER_MIN_HEIGHT`.
- **Why:** A short Window leaves less room than the menu needs, so the items scroll inside it.
- **Guard:** partial: `tests/e2e/dialogs/window-content-dialogs.e2e.js` (`A short Window leaves room for the action menu of its rows`) covers the Admin Window only.

## Two pickers on one trigger

- **Rule:** Open the solo and the group start pickers through `openStartPicker()` in `pickers.js`. It calls `hideConversationPickers()` first. The shared `openPicker()` toggles shut when it is opened again from its own trigger.
- **Why:** Without the first close, a switch from one start picker to the other closes both.
- **Guard:** none: `tests/e2e/conversation/conversation-start-picker.e2e.js` opens each picker alone, and no test switches from one to the other.

## Picker count line

- **Rule:** A `multiple` picker takes `selectionCount: () => string`. It shows in a `role="status"` line, and `syncSelectionCount()` in `picker.js` writes the text only when it has changed.
- **Why:** A write on every redraw makes a screen reader read the count again when nothing was picked.
- **Guard:** `tests/foundation/conversation-mode.e2e.js` (the text and the live attributes), `tests/unit/dialogs/sillybunny-picker-scale.test.js` (the count node is changed in place, and equal text leaves it alone)

## A keydown that opens a menu also gets a `contextmenu` event

- **Rule:** A handler that opens a menu on a `ContextMenu` or `Shift+F10` keydown and also listens for `contextmenu` ignores the follow-up `contextmenu` event for a short window (`KEY_CONTEXTMENU_WINDOW_MS` in `conversation-list-controls.js` and `sillybunny-message-actions.js`, `CLICK_SWALLOW_MS` in `reactions-ui.js`, `KEY_CONTEXTMENU_MS` in `selection-mode.js`). A mouse `pointerdown` clears the window.
- **Why:** On Windows the browser sends `contextmenu` after the keydown. The menu then reopens without keyboard focus, or a popover that the keydown opened closes at once.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-focus-and-popovers.test.js` (the reaction chips), `tests/unit/chat/sillybunny-message-actions-context-menu.test.js` (the Menu key of a Roleplay message), `tests/unit/lists/sillybunny-selection-mode.test.js`. No test runs on Windows.

## A custom menu on a secondary click of selectable text

- **Rule:** Open a custom menu on `contextmenu` only after a mouse `pointerdown`, and let `event.pointerType` only veto. Read the user's selection at `pointerdown` (`rememberPointerDown()` in `sillybunny-message-actions.js`), not at `contextmenu`. Keep the browser menu on links, media, fields and a selection that did not change.
- **Why:** Browsers clear or replace the selection before `contextmenu`, and a touch or pen long press sends `contextmenu` while it selects text.
- **Guard:** partial: `tests/unit/chat/sillybunny-message-actions-context-menu.test.js` simulates the Chromium and Safari orders; real macOS, Safari, Windows and Firefox on a Mac were not run.

## A document listener behind a control that stops its click

- **Rule:** A listener on `document` that must see every click (an outside-click close, a history clear) takes it in the capture phase: `addEventListener('click', handler, true)`. Settings tabs, select rows, dialog buttons, sheets and the chat chip call `stopPropagation()`, so a bubble-phase listener never gets their clicks.
- **Why:** The open search, the quick switcher and the navigation history stayed after a click on such a control.
- **Guard:** partial: `tests/e2e/settings/topbar-layout.e2e.js` (the search), `tests/e2e/dialogs/quick-switcher.e2e.js`, `tests/unit/editors/sillybunny-object-navigation.test.js`. No test covers the menus in `openai.js`, `script.js` and the extensions.

## A press on the trigger of an open popover

- **Rule:** A popover that closes on a focus-out must not count on a press moving the focus to its trigger. `handleMouseDownCapture()` cancels `mousedown` on the trigger, so the click closes the popover.
- **Why:** Safari focuses the nearest focusable ancestor of a pressed button. The popover closes on the press, and the click opens it again.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-action-menu.test.js` (a model of Safari's order); Playwright's Linux WebKit focuses a pressed button, so no browser test shows it.

## Arrow keys in a menu that upstream builds

- **Rule:** A menu that `presentMenuAsSheet()` presents moves between its rows with `getMenuKeyTarget()`, and a row that is a bare `li` or `div` needs a Tab stop in the selectors of `keyboard.js`. A custom `openPopover()` of related controls passes `arrowKeys: true`.
- **Why:** A row that no key reaches leaves the arrow keys with nothing to move to, and a field loses the keys that it uses itself.
- **Guard:** `tests/e2e/dialogs/composer-menu-sheets.e2e.js` (options, wand, image-generation drop-down), `tests/e2e/dialogs/window-dialogs.e2e.js` (the Data Bank Add menu), `tests/unit/dialogs/sillybunny-menu-sheet.test.js` (the keys of the presenter and the fields that keep theirs)

## A first focus that a frame delays

- **Rule:** A surface that takes the focus in an animation frame after it opens does nothing when the focus is already inside it (`moveFocusIn()` in `sheet-gestures.js`, `openActionMenu()` and `openPopover()` in `sillybunny-action-menu.js`, `sillybunny-sheet.js`).
- **Why:** WebKit can run that frame after the first arrow keys, or after the opener focused a field. A late move then takes the focus away from where the user or the opener put it.
- **Guard:** `tests/unit/dialogs/sillybunny-menu-sheet.test.js` (the presented menus), `tests/unit/dialogs/sillybunny-sheet.test.js` (the sheet), `tests/unit/dialogs/sillybunny-action-menu.test.js` (`openActionMenu()` and `openPopover()`).

## Back and a surface that fades in

- **Rule:** A surface that Back closes sends `BACK_STATE_DIRTY_EVENT` as it opens, again when its opening motion has ended, and as it closes, and its selector is in `POPUP_LAYER_SELECTOR` (`sillybunny-android-bridge.js`).
- **Why:** The bridge takes a layer at opacity 0 for a closed one, so without the second event Back leaves the app with the surface open.
- **Guard:** partial: `tests/e2e/dialogs/notification-centre.e2e.js` (the layer that Back finds); no test presses the browser's own Back.

## The tap after a flick

- **Rule:** A surface that a swipe closes cancels the `touchstart` of its drag area, in a listener with `passive: false`, except on a control. One that also scrolls or is pressed cancels each `touchmove` of the swipe instead (`holdSwipedTouch()` in `sillybunny-toast-notification.js`).
- **Why:** After a flick that the page has not cancelled, Chromium drops the next tap anywhere in the page for about a second.
- **Guard:** partial: `tests/e2e/dialogs/notification-swipe.e2e.js` (`the tap after a flick reaches the page`, with touch input over CDP), for the cards of notifications only. The bottom sheets of `bindSheetGestures()` do not follow the rule yet.

## A field for a stored ID

- **Rule:** A field whose value the app compares as an ID (a tag's ID, an avatar file name) stores the ID and shows the name. It lists the items in the picker, and a typed name of one item, in any case, becomes its ID.
- **Why:** A plain text field wrote tag and persona names where the World Info scan compares IDs, so the filter never matched.
- **Guard:** `tests/unit/editors/world-info-filter-names.test.js` (both ways, and a real scan for each type and state), `tests/e2e/editors/world-info-editor.e2e.js` (a tag filter typed by name).
