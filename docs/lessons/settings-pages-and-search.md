# Settings pages and sidebar search

**Read this when you change:** `public/css/sillybunny-tabs.css`, `public/css/sillybunny-character-import.css`, `public/scripts/sillybunny-tabs.js`, `public/scripts/sillybunny-settings-content.js`, `public/scripts/sillybunny-settings-search.js`, `public/scripts/openai.js`, `public/index.html` (settings markup).

## Busy child of the settings scroller

- **Rule:** A page that takes the class `sb-shell-panel-scroller` marks a direct child `aria-busy="true"` only to hold the page back. If the busy child is real content, exempt it, as `#sb_character_import_panel > #sb_character_import_content { visibility: visible }` does.
- **Why:** `.sb-shell-panel-scroller > [aria-busy='true']` is `visibility: hidden`, so the whole page stays unpainted while the busy state lasts.
- **Guard:** partial: `tests/e2e/data/character-import.e2e.js` (`a running import shows its Loading page…`) covers the Import page only.

## Gutter of a centred settings column

- **Rule:** Give the padded scroller of a preference page `scrollbar-gutter: stable both-edges` only under `:root[data-sb-classic-scrollbars]`. `syncClassicScrollbars()` in `sillybunny-settings-content.js` sets the attribute after a probe. Do not make the gutter unconditional.
- **Why:** A classic scrollbar sits inside the padded box and puts the centred column half a scrollbar off the pane's centre. An unconditional gutter narrows every column, because Chromium reserves it even when the scrollbar is hidden.
- **Guard:** `tests/e2e/settings/settings-classic-scrollbars.e2e.js`, `tests/unit/settings/sillybunny-settings-content.test.js` (the probe)

## A new settings control needs a `rows` entry

- **Rule:** Add the selector of a control that you add to a Customize page in `public/index.html` to the `rows` of its group in `public/scripts/sillybunny-settings-content.js`. Give its markup a `ds-row-subtitle` element.
- **Why:** A control that no list names stays under its upstream heading, alone at the end of its page, with placeholder text for the group and the row.
- **Guard:** `tests/unit/settings/sillybunny-settings-rows-coverage.test.js` (no control outside a group, and a subtitle on every row but the listed ones), `tests/unit/settings/sillybunny-settings-content.test.js` (each control sits in an ordered group or in `tests/support/fixtures/settings-rows-allowlist.json`, and every `rows` selector resolves)

## One stored value, one switch

- **Rule:** A setting with one stored value gets one switch, whatever the device. Do not add one switch per device for the same key, as `#sb-desktop-compact-mode-input` and `#sb-mobile-compact-mode-input` did for `sb-compact-mode`. The two bar switches keep `desktop` in their ids, because the settings inventory and the search specs name them.
- **Why:** Two switches write one value, so the page offers a device choice that does not exist.
- **Guard:** partial: `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (`Compact Mode is one switch for the one stored value, whatever the width`), `tests/unit/settings/settings-inventory.test.js` (the recorded fixture, which lags the tree until someone records it again).

## Former names of a regrouped settings group

- **Rule:** When a regrouping or a rename changes the title of a settings group, put the former title in the group's `data-sb-search-aliases` (names joined by `|`). Set it from `searchAliases` in the group's entry in `sillybunny-settings-content.js`; `groupSettingsIntoDrawers()` writes it for `OPENAI_SETTINGS_GROUPS`.
- **Why:** Search matches the titles that exist, so a user who types the old name finds nothing.
- **Guard:** partial: `tests/unit/settings/sillybunny-settings-content.test.js` (`Search aliases of regrouped settings`) and `tests/unit/settings/sillybunny-settings-search.test.js` (`a group name keeps all of its rows, and so does a name it had before`) cover the present groups; a new regrouping without an alias fails no test.

## Per-tab search index

- **Rule:** The universal search reads one cached index per tab (`tabState.searchIndex`). Set it to `null` when the rows of a tab change. `setActiveTab()` drops the index of the tab that opens.
- **Why:** A row that a tab gains after its first search is missing from the universal results until another path drops the index.
- **Guard:** partial: `tests/unit/settings/sillybunny-observer-scoping.test.js` and `tests/unit/settings/sillybunny-tabs-search-index.test.js` (a row added after the first search is found once its tab opens); a row change that drops the index outside `setActiveTab()` has no test.

## Search module loads on demand

- **Rule:** Load `public/scripts/sillybunny-settings-search.js` through `createDeferredModule` (`loadSettingsSearchModule` in `sillybunny-tabs.js`), never through a static import. Opening the search field preloads it.
- **Why:** A static import adds a request to every start.
- **Guard:** `tests/unit/server/startup-module-graph.test.js` (the module is not reachable by static import), `tests/e2e/settings/frontend-performance.e2e.js` (`STARTUP_RESOURCE_LIMIT`)

## A document Escape listener under an open window

- **Rule:** A `document` keydown listener for Escape in the capture phase returns early when the event's target sits inside an open `dialog` that the listener does not own.
- **Why:** The capture phase runs before the window's own handler, so the top-bar search closed behind Help and Help stayed open on that Escape.
- **Guard:** `tests/e2e/home/help-shortcuts.e2e.js`

## A drawer header that stops being a toggle

- **Rule:** When a drawer is flattened, its header loses the marks that the keyboard and accessibility passes give a toggle: `interactable`, `tabindex`, `role` and `aria-expanded` (`flattenSettingsDrawer()`).
- **Why:** Those passes mark the toggle when it is added, and whether they run before or after the flattening depends on when the drawer was built. A heading that kept the marks is a Tab stop and a button that does nothing, on some loads only.
- **Guard:** `tests/unit/settings/sillybunny-settings-content.test.js` (`the heading of a flattened drawer is no control…`)

## Focus into a page that has just opened

- **Rule:** To focus a control of a settings page that a control of another page opened, walk its focusable controls and take the first that `isVisibleFocusTarget()` accepts and `shouldSkipAutoFocus()` does not skip; with none, focus the page's sidebar tab (`focusFirstControlOf()` in `sillybunny-tabs.js`).
- **Why:** The first match can be hidden, or its page still being built, and the focus then falls to the document, where Escape misses the settings page.
- **Guard:** `tests/unit/settings/settings-page-switch-focus.test.js`, `tests/e2e/connections/sillybunny-backend-settings.e2e.js` (`Edit Prompts moves focus into the Prompt Editor…`)
