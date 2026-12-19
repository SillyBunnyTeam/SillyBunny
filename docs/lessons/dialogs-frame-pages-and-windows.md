# Dialog frame, Popup adapters, pages and Windows

**Read this when you change:** `public/scripts/popup.js`, `public/scripts/sillybunny-editor/popup-frame.js`, `public/scripts/sillybunny-editor/dialog.js`, `public/scripts/sillybunny-editor/adapters/`, `public/scripts/sillybunny-editor/page-chain.js`, `public/scripts/sillybunny-editor/page-motion.js`, `public/css/sillybunny-theme.css`, `public/css/sillybunny-editor-shell.css`, `public/css/sillybunny-windows.css`, `public/css/sillybunny-paper-theme.css`, `public/scripts/chats.js`, `public/scripts/sillybunny-tabs.js` (the chat action buttons).

## Layout changes of an adapted Popup

- **Rule:** Make every change that the user would see (DOM, classes, focus, layout) in `onOpening(popup)`, never in `onOpen`. Change the width split of response buttons inside `layoutWithoutTransitions()`.
- **Why:** `onOpen` runs after the opening animation, so the first frames show the upstream layout and then jump. A theme rule such as `transition: all` animates the button widths from their measuring value.
- **Guard:** `tests/e2e/dialogs/dialog-opening-layout.e2e.js` (first frame against the settled size, and the Alert response tests), `tests/unit/dialogs/sillybunny-popup-frame.test.js`, `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`

## Measuring while a Popup opens

- **Rule:** In `onOpening`, read sizes with `offsetWidth` and `offsetHeight`, because `getBoundingClientRect()` returns the size at the opening scale (0.8). After a change that alters the footer or the content height, call `popup.sbFrame.contentChanged()` before you measure.
- **Why:** The footer height (`--sb-popup-response-height`) updates from a `ResizeObserver` after `onOpening` ends. Measured rectangles stack the response buttons with motion on, and a scroll position set in `onOpening` is off by the footer change.
- **Guard:** `tests/e2e/dialogs/dialog-opening-layout.e2e.js`, `tests/e2e/dialogs/swipe-picker.e2e.js` (`with motion on` reads the scroll position), `tests/unit/dialogs/sillybunny-popup-frame.test.js`

## A rectangle taken when a CSS animation ends

- **Rule:** Code that takes the rectangle of a Popup after its opening animation (`coverSurface()`) also runs on the `animationend` and `animationcancel` events of that surface. It never relies on `finished` alone for a CSS animation.
- **Why:** WebKit settles `finished` of a CSS animation after `animationend`, when Popup has removed `opening`. A page that waits for `finished` keeps the first-frame rectangle for that time.
- **Guard:** `tests/unit/dialogs/sillybunny-page-chain.test.js` (`coverSurface`), `tests/e2e/dialogs/sillybunny-dialog-frame.e2e.js` (`takes the settled Popup rectangle`, with `finished` held)

## Fields read after the Popup resolves

- **Rule:** When the caller reads the controls of an upstream template after the Popup resolves, `onClose` calls `releaseRowIds(root)` and does not call `row.destroy()` on the rows that moved those controls. `adaptRegexEditor()` does this. This is an exception to step 4 of the adapter list in `docs/DIALOGS.md`.
- **Why:** Destroying the rows takes the controls out of the template, and every value reads `undefined`.
- **Guard:** `tests/e2e/dialogs/window-dialogs.e2e.js` (`Regex editor Window … saves exact script values`)

## Focus that scrolls a clipped container

- **Rule:** A box that clips a page that slides in (`.sb-dialog__pages`) is `overflow: clip`. `preventScroll` on a focus call cannot stop the browser's own Tab move.
- **Why:** An `overflow: hidden` box is a scroll container. Blink, Gecko and WebKit scroll it to show the control that Tab focuses in the page that still slides.
- **Guard:** `tests/e2e/dialogs/dialog-page-slide-focus.e2e.js` (holds a slide at its first frame, then presses Tab and Shift+Tab; fails without `overflow: clip` in Chromium, WebKit and Firefox)

## Wrapping a sheet title

- **Rule:** Add no `-webkit-line-clamp` or other wrap to `.sb-dialog__title`. A wrap needs `bindHeaderLayout()` to keep the single-line width of the title first.
- **Why:** `bindHeaderLayout()` reads the title's `scrollWidth`, and a wrapping title reports the room it has. The title clips by 2px and `.sb-dialog__pages` grows wider than the sheet.
- **Guard:** `tests/e2e/lists/tag-manager.e2e.js` (title `scrollWidth` within `clientWidth`), `tests/e2e/extensions/sillybunny-chats-archive-layout.e2e.js` (the surface does not overflow sideways).

## Shared dialog entry field

- **Rule:** Give each dialog search input the classes `text_pole sb-dialog__entry`. Keep the `.text_pole.sb-dialog__entry` rule in `sillybunny-theme.css` more specific than upstream `.text_pole` rules, and copy it into no surface sheet.
- **Why:** A surface copy or a weaker rule forks the field, and it paints unstyled over its leading glyph.
- **Guard:** partial: `expectSharedDialogEntryStyles()` in `tests/support/helpers/dialog-entry-parity.js` compares rest and focus with a reference field. Five specs call it; a new search input needs its own call.

## Popup header controls after the frame moves them

- **Rule:** Match `.popup-button-close` and `.sb-dialog__close` as `> :is(.sb-dialog__header-start, .sb-dialog__header-end) > :is(…)`, never `> .popup-button-close`. Keep `.popup-controls { display: contents }` inside the header end, and `.sb-dialog__close` out of the paper theme's radius override. Keep Close in the shared header.
- **Why:** Once the frame moves a node, upstream `.popup-button-close` and `.right_menu_button` rules win. The round button changes shape or gains a spacer, and a nested Close falls under 44×44 on a coarse pointer.
- **Guard:** partial: `tests/e2e/dialogs/window-dialogs.e2e.js` (API Keys header parity; Data Bank Close and API Keys Add and Close at 44×44), `tests/unit/dialogs/secret-key-manager-dialog-adapter.test.js`; the paper theme is not tested.

## Window stylesheet scope

- **Rule:** `public/css/sillybunny-windows.css` loads by script with the first window, after `sillybunny-home.css`. Scope each rule in it for art or content that Home also draws to its own window, for example `.sbBundledExtrasDialog …`.
- **Why:** An unscoped rule of equal weight beats Home's rule once any window has opened, and a sizing test that runs before any window passes.
- **Guard:** partial: `tests/e2e/home/home-assistants.e2e.js` (`keep the box of their art once a window has opened`) opens Bundled Extras only.

## Row text that wraps in a Window

- **Rule:** In a Window whose rows hold keycaps, chips or buttons, opt the row out of the shared `.ds-row-text { overflow-wrap: anywhere }` in `public/css/sillybunny-windows.css`: `flex-wrap: wrap` on `.ds-row`, `min-inline-size: min-content; overflow-wrap: break-word` on `.ds-row-text`. A nowrap note line needs `contain: inline-size`.
- **Why:** At 200% text on a phone, labels break letter by letter.
- **Guard:** partial: `tests/e2e/dialogs/dialogs-accessibility.e2e.js` (`200% text: no label is clipped` also reports a word that breaks across lines) for the windows that `tests/support/helpers/surfaces/home.js` registers.

## Name of the start response

- **Rule:** Name the start response of an explicit-action Dialog or Window after the outcome, such as "Discard Changes", only where closing goes ahead with the unedited input, as in the prompt inspector. Everywhere else it is Cancel.
- **Why:** "Discard" on a response that abandons the operation tells the user that closing does something it does not.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-dialog-responses.test.js` and `tests/unit/dialogs/sillybunny-destructive-confirm.test.js` test verbs and Cancel focus on confirms; no test reads the name of a Dialog's start response.

## A motion that continues takes the start time of the one it replaces

- **Rule:** A retarget that continues an animation (`playSizeMotion()` in `dialog.js`) sets `startTime` to the document time less the time played, not `currentTime`. Bound the restart height by the start height of the motion.
- **Why:** A new animation stays pending until the next frame and holds its time, so each retarget moves the end back a frame. A bound that ignores the start height rejects every shrinking retarget.
- **Guard:** `tests/e2e/home/welcome-transitions.e2e.js` (`a page whose height keeps changing…`; `About to Troubleshooting and back…` in WebKit)

## A control that is disabled while its action opens a dialog

- **Rule:** A button that is disabled while its action runs hands the focus to the page body, which the dialog then records as its opener. `holdChatButton()` in `sillybunny-tabs.js` focuses the button again when the action ends and nothing else holds the focus.
- **Why:** The dialog closes with the focus on the body, so a keyboard user starts again from the top of the page.
- **Guard:** `tests/e2e/dialogs/sillybunny-overlays.e2e.js` (the Mass Delete Chats Window), `tests/unit/settings/shell-lazy-guards.test.js` (the button takes the focus again, and does not take one it did not hold)

## Moving a node that holds the focus

- **Rule:** `replaceWith()`, `remove()` and `append()` into another parent blur a focused node. Code that moves a focused title or button focuses it again afterwards; use `dialog.adoptTitle()` for a title.
- **Why:** The focus falls to the page, and a keyboard user tabs through the page behind the dialog. The chat actions sheet did it twice.
- **Guard:** `tests/unit/dialogs/sillybunny-dialog.test.js` (`adoptTitle …`), `tests/e2e/mobile/sillybunny-mobile-overlays.e2e.js` (the chat actions sheet), `tests/e2e/editors/persona-editor.e2e.js` (the property sheet)

## Scrollable boxes inside a flex-column dialog page

- **Rule:** Give a horizontally scrolling box inside a flex-column page `flex: none`, set `overflow-wrap: normal` and `word-break: normal` on table cells, and add `tabindex="0"` with a region label so keyboard users can scroll it.
- **Why:** Without `flex: none` the box collapses to 1px when the page scrolls, inherited `overflow-wrap: anywhere` crushes columns, and Safari cannot focus it without `tabindex="0"`.
- **Guard:** partial: `tests/e2e/home/help-layout.e2e.js`, `tests/unit/home/help-sync.test.js` (Chromium only; Safari keyboard Tab behaviour is untested)

## Keycaps inside tinted boxes and inline text

- **Rule:** Inside a tinted note or table, drop a keycap's translucent fill and draw a 1px `--sb-shell-border` ring beside its lower edge. Give inline topic keycaps `line-height: 1.2` and `0.08em` block padding to fit inside `--sb-line-body`.
- **Why:** A 10% body-ink fill over a tint drops contrast under 4.5:1 on bundled themes, and a taller inline keycap inflates paragraph line spacing.
- **Guard:** `tests/unit/home/help-topic-theme-contrast.test.js`, `tests/e2e/home/help-layout.e2e.js`
