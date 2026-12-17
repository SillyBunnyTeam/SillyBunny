# Stylesheet loading

**Read this when you change:** `public/index.html`, `public/css/sillybunny-theme/**`, `public/css/sillybunny-tabs/**`, `public/css/sillybunny-settings/**`, `public/scripts/performance-loader.js`, `public/scripts/dynamic-styles.js`, `public/scripts/sillybunny-code-face.js`, `public/scripts/sillybunny-window-styles.js`, `public/scripts/sillybunny-editor/list-shell.js`, `public/css/sillybunny-editor-shell.css`, `public/css/sillybunny-tabs.css`, `public/scripts/sillybunny-character-import.js`, `public/scripts/chats.js`.

## Deferred stylesheets and the `load` event

- **Rule:** `script.js` waits for `DOMContentLoaded`, never for `load`. `performance-loader.js` activates deferred sheets from the `sb-app-ready` or `sb-welcome-shown` mark, or from a fallback timer at `load`: 10 s, or 15 s while `#preloader` shows. A start-up module must not call `SillyBunnyLoadStylesheet` or `loadStylesheetAsync()` before `load`.
- **Why:** An activated sheet delays `load` and the service worker registration that follows it. A slow sheet then holds the start of the app.
- **Guard:** partial: `tests/unit/settings/sillybunny-performance-loader.test.js`, `tests/unit/connections/tokenizer-cache-and-boot-waterfall.test.js` ("never listens for window.load"), `tests/e2e/settings/settings-style-guards.e2e.js` (no unlinked sheet is requested before `load`, and a shell's remembered tab requests none at start-up; the banner waits for `load`)

## Panel sheets belong to their surface

- **Rule:** The idle activation skips links with `data-sb-panel-style` (five in `index.html`, such as `sillybunny-entity-list.css`). A surface that uses their classes loads the sheet with `loadStylesheetAsync()`, starts the load with its module import, waits before it shows rows, and opens unstyled with a warning when the load fails.
- **Why:** Another surface that loaded the sheet by chance hid the gap, and rows then stack unstyled.
- **Guard:** partial: `tests/unit/extensions/in-chat-agents-list-styles.test.js`, `tests/unit/server/admin-panel-styles.test.js`, `tests/e2e/lists/character-list-open-requests.e2e.js`; Chat History and the Data Bank have unit tests too, and no test finds a new surface that skips the load

## Editors wait for the shared editor sheet

- **Rule:** A surface that uses the shared editor rules loads them with `loadListEditorStyles()` or `EDITOR_CHROME_STYLESHEET` (`sillybunny-editor/list-shell.js`) and shows only after the sheet applies. The static character and group editors use `holdEditorsUntilStyled()`, which sets `visibility: hidden !important` inline. Keep rules that outside surfaces use (`.sb-editor-section`) in `sillybunny-tabs.css`.
- **Why:** The first visible frame shows an unstyled header, and the mobile shell's `!important` beats a plain `hidden`.
- **Guard:** partial: `tests/e2e/editors/editor-styles-first-frame.e2e.js`, `tests/unit/editors/sillybunny-editor-styles-gate.test.js` (the gate; no test finds a surface that skips it)

## The `media` of a stylesheet link

- **Rule:** Give a stylesheet link its final `media` before the request starts, and never change it afterwards. When a loader activates a placeholder, set `media` before `rel`. A link that a caller inserts and `loadStylesheetAsync()` adopts by id must not start as `print`.
- **Why:** WebKit restarts the load when `media` changes. The promise then resolves before the rules apply, and a window that measures its content reads an unstyled page.
- **Guard:** partial: `tests/e2e/settings/dynamic-styles-applied.e2e.js` (the loader paths; in the WebKit config; not run on a real Safari or iOS device)

## A sheet is in effect when `loadStylesheetAsync()` resolves, not at its `load` event

- **Rule:** Wait for the promise of `loadStylesheetAsync()` before you measure content that the sheet styles. Do not read layout from the `load` event of your own `<link>`.
- **Why:** WebKit applies no sheet while any other stylesheet link is still loading, so a sheet's `load` event fires before its rules are in effect there. In WebKit the promise also waits for the other links that are loading.
- **Guard:** `tests/e2e/settings/dynamic-styles-applied.e2e.js` (the loader paths, with a second sheet held in flight; in the WebKit config)

## Rows that need a stylesheet that loads late

- **Rule:** A page that builds `createButtonRow()` or `createRow({ activatable: true })` before the deferred `css/sillybunny-editor-shell.css` has loaded needs its own pointer, hover, press, focus and chevron rules. The Presets page keeps them in `sillybunny-settings.css` under `.sb-prompting-panel`.
- **Why:** Another page often loads the sheet first and hides the gap. On a cold load the row shows a default cursor and no hover.
- **Guard:** partial: `tests/e2e/connections/sillybunny-backend-settings.e2e.js` reads the cursor of Edit Prompts with `#deferred-editor-shell-css` disabled; no other row is tested.

## Font load before first layout

- **Rule:** A page that prints text in a face that nothing else loads activates the deferred font sheet itself, then waits for `document.fonts.load()`, bounded in time, before it shows. Share `loadCodeFace()` in `public/scripts/sillybunny-code-face.js` (or `ensureWindowStyles({ codeFace: true })`) for the code face.
- **Why:** A deferred sheet has no face until it is active, so the first layout uses the fallback face and the page changes height when the web font arrives.
- **Guard:** partial: `tests/unit/data/character-import-panel.test.js` (`code face`), `tests/unit/dialogs/sillybunny-window-styles.test.js`, `tests/unit/settings/sillybunny-about.test.js`; Help has no unit test.

## Rules that move to the settings sheet keep their ties

- **Rule:** `sillybunny-settings.css` loads on the first open of the settings page. Move a rule into it only when no other surface needs it (dialogs use `.ds-row-switch`) and no later rule ties with it. The hold covers only `.sb-settings-body`: rules for the page frame, and anything measured on open, stay served.
- **Why:** The sheet comes after the other sheets, so a tie that a later rule won goes to the moved rule.
- **Guard:** partial: `tests/e2e/settings/settings-stylesheet-first-open.e2e.js` (the held frame equals the settled one; no content shows before the sheet); no test finds a tie.

## A focus step into the held settings body

- **Rule:** The settings body is `inert` until the settings sheet applies, and `focus()` into it does nothing. A script that moves the focus into the page, as `focusUiSurface()` in `script.js` does for the character editor, must ask again when the hold ends.
- **Why:** The focus stays on the body, which WebKit shows on the first open.
- **Guard:** `tests/e2e/mobile/expanded-editor-touch.e2e.js`, `tests/e2e/dialogs/window-content-dialogs.e2e.js` (Maximized text editor and Creator's Notes)

## A style read right after a control is shown

- **Rule:** To decide whether a control can take the focus, call `isVisibleFocusTarget()` of `sillybunny-editor/selection-mode.js`, as Conversation Mode does. Do not copy it. It reads the boxes (`getClientRects()`) before the style.
- **Why:** While a stylesheet of the head loads, WebKit answers a style read from the old style. A control shown a moment ago reads `display: none`, and the focus goes to the next fallback.
- **Guard:** `tests/e2e/dialogs/window-dialogs.e2e.js` (Data Bank Bulk Edit), `tests/e2e/chat/message-selection.e2e.js` (`Cancel gives the focus back to the menu button of the message while a stylesheet is still loading…`)
