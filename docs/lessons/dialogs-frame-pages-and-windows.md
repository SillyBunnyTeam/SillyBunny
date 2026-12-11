# Dialog frame, Popup adapters, pages and Windows

**Read this when you change:** `public/scripts/popup.js`, `public/scripts/sillybunny-editor/popup-frame.js`, `public/scripts/sillybunny-editor/dialog.js`, `public/scripts/sillybunny-editor/adapters/`, `public/scripts/sillybunny-editor/page-chain.js`, `public/scripts/sillybunny-editor/page-motion.js`, `public/css/sillybunny-theme.css`, `public/css/sillybunny-editor-shell.css`, `public/css/sillybunny-windows.css`, `public/css/sillybunny-paper-theme.css`, `public/scripts/chats.js`.

## Layout changes of an adapted Popup

- **Rule:** Make every change that the user would see (DOM, classes, focus, layout) in `onOpening(popup)`, never in `onOpen`. Change the width split of response buttons inside `layoutWithoutTransitions()`.
- **Why:** `onOpen` runs after the opening animation, so the first frames show the upstream layout and then jump. A theme rule such as `transition: all` animates the button widths from their measuring value.
- **Guard:** `tests/dialog-opening-layout.e2e.js` (first frame against the settled size, and the Alert response tests), `tests/unit/sillybunny-popup-frame.test.js`, `tests/utility-dialog-first-paint.e2e.js`

## Measuring while a Popup opens

- **Rule:** In `onOpening`, read sizes with `offsetWidth` and `offsetHeight`, because `getBoundingClientRect()` returns the size at the opening scale (0.8). After a change that alters the footer or the content height, call `popup.sbFrame.contentChanged()` before you measure.
- **Why:** The footer height (`--sb-popup-response-height`) updates from a `ResizeObserver` after `onOpening` ends. Measured rectangles stack the response buttons with motion on, and a scroll position set in `onOpening` is off by the footer change.
- **Guard:** `tests/dialog-opening-layout.e2e.js`, `tests/swipe-picker.e2e.js` (`with motion on` reads the scroll position), `tests/unit/sillybunny-popup-frame.test.js`

## Fields read after the Popup resolves

- **Rule:** When the caller reads the controls of an upstream template after the Popup resolves, `onClose` calls `releaseRowIds(root)` and does not call `row.destroy()` on the rows that moved those controls. `adaptRegexEditor()` does this. This is an exception to step 4 of the adapter list in `docs/DIALOGS.md`.
- **Why:** Destroying the rows takes the controls out of the template, and every value reads `undefined`.
- **Guard:** `tests/window-dialogs.e2e.js` (`Regex editor Window … saves exact script values`)

## Focus that scrolls a clipped container

- **Rule:** Call `focus({ preventScroll: true })` for an element inside a translated page or an `overflow: hidden` ancestor. Use `overflow: clip` where nothing may scroll the box. `wrapTab()` in `dialog.js` calls `focus()` without it.
- **Why:** Gecko and Blink scroll an `overflow: hidden` ancestor to reveal the focused element, and the page shifts.
- **Guard:** none: no test covers `preventScroll` on a dialog page. Check a new focus call by hand with a pushed page.

## Wrapping a sheet title

- **Rule:** Add no `-webkit-line-clamp` or other wrap to `.sb-dialog__title`. A wrap needs `bindHeaderLayout()` to keep the single-line width of the title first.
- **Why:** `bindHeaderLayout()` reads the title's `scrollWidth`, and a wrapping title reports the room it has. The title clips by 2px and `.sb-dialog__pages` grows wider than the sheet.
- **Guard:** `tests/tag-manager.e2e.js` (title `scrollWidth` within `clientWidth`), `tests/sillybunny-chats-archive-layout.e2e.js` (the surface does not overflow sideways).

## Shared dialog entry field

- **Rule:** Give each dialog search input the classes `text_pole sb-dialog__entry`. Keep the `.text_pole.sb-dialog__entry` rule in `sillybunny-theme.css` more specific than upstream `.text_pole` rules, and copy it into no surface sheet.
- **Why:** A surface copy or a weaker rule forks the field, and it paints unstyled over its leading glyph.
- **Guard:** partial: `expectSharedDialogEntryStyles()` in `tests/helpers/dialog-entry-parity.js` compares rest and focus with a reference field. Five specs call it; a new search input needs its own call.

## Popup header controls after the frame moves them

- **Rule:** Match `.popup-button-close` and `.sb-dialog__close` as `> :is(.sb-dialog__header-start, .sb-dialog__header-end) > :is(…)`, never `> .popup-button-close`. Keep `.popup-controls { display: contents }` inside the header end, and `.sb-dialog__close` out of the paper theme's radius override. Keep Close in the shared header.
- **Why:** Once the frame moves a node, upstream `.popup-button-close` and `.right_menu_button` rules win. The round button changes shape or gains a spacer, and a nested Close falls under 44×44 on a coarse pointer.
- **Guard:** partial: `tests/window-dialogs.e2e.js` (API Keys header parity; Data Bank Close and API Keys Add and Close at 44×44), `tests/unit/secret-key-manager-dialog-adapter.test.js`; the paper theme is not tested.

## Window stylesheet scope

- **Rule:** `public/css/sillybunny-windows.css` loads by script with the first window, after `sillybunny-home.css`. Scope each rule in it for art or content that Home also draws to its own window, for example `.sbBundledExtrasDialog …`.
- **Why:** An unscoped rule of equal weight beats Home's rule once any window has opened, and a sizing test that runs before any window passes.
- **Guard:** partial: `tests/home-assistants.e2e.js` (`keep the box of their art once a window has opened`) opens Bundled Extras only.

## Row text that wraps in a Window

- **Rule:** In a Window whose rows hold keycaps, chips or buttons, opt the row out of the shared `.ds-row-text { overflow-wrap: anywhere }` in `public/css/sillybunny-windows.css`: `flex-wrap: wrap` on `.ds-row`, `min-inline-size: min-content; overflow-wrap: break-word` on `.ds-row-text`. A nowrap note line needs `contain: inline-size`.
- **Why:** At 200% text on a phone, labels break letter by letter.
- **Guard:** partial: `tests/dialogs-accessibility.e2e.js` (`200% text: no label is clipped` also reports a word that breaks across lines) for the windows that `tests/helpers/surfaces/home.js` registers.

## Name of the start response

- **Rule:** Name the start response of an explicit-action Dialog or Window after the outcome, such as "Discard Changes", only where closing goes ahead with the unedited input, as in the prompt inspector. Everywhere else it is Cancel.
- **Why:** "Discard" on a response that abandons the operation tells the user that closing does something it does not.
- **Guard:** partial: `tests/unit/sillybunny-dialog-responses.test.js` and `tests/unit/sillybunny-destructive-confirm.test.js` test verbs and Cancel focus on confirms; no test reads the name of a Dialog's start response.

## Scrollable boxes inside a flex-column dialog page

- **Rule:** Give a horizontally scrolling box inside a flex-column page `flex: none`, set `overflow-wrap: normal` and `word-break: normal` on table cells, and add `tabindex="0"` with a region label so keyboard users can scroll it.
- **Why:** Without `flex: none` the box collapses to 1px when the page scrolls, inherited `overflow-wrap: anywhere` crushes columns, and Safari cannot focus it without `tabindex="0"`.
- **Guard:** partial: `tests/help-layout.e2e.js`, `tests/unit/help-sync.test.js` (Chromium only; Safari keyboard Tab behaviour is untested)

## Keycaps inside tinted boxes and inline text

- **Rule:** Inside a tinted note or table, drop a keycap's translucent fill and draw a 1px `--sb-shell-border` ring beside its lower edge. Give inline topic keycaps `line-height: 1.2` and `0.08em` block padding to fit inside `--sb-line-body`.
- **Why:** A 10% body-ink fill over a tint drops contrast under 4.5:1 on bundled themes, and a taller inline keycap inflates paragraph line spacing.
- **Guard:** `tests/help-topic-theme-contrast.test.js`, `tests/help-layout.e2e.js`
