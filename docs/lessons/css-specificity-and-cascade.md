# CSS specificity, cascade and upstream rules

**Read this when you change:** `public/css/**`, `public/style.css`, `public/css/sillybunny-theme.css`, `public/css/sillybunny-tabs.css`, `public/css/sillybunny-theme/**`, `public/css/sillybunny-tabs/**`, `public/css/sillybunny-settings/**`, `public/css/sillybunny-editor-shell.css`, `public/css/sillybunny-mobile-shell.css`, `public/css/sillybunny-windows.css`, `public/css/sillybunny-paper-theme.css`.

## `hidden` loses to a `display` rule

- **Rule:** Check that no rule sets `display` at higher specificity on a node that code hides with `hidden` (`.flex-container`, `.ds-row-suffix`, `.radio_group`, `.ds-select-row`). Add a `[hidden]` rule of higher specificity, without `!important` (`.ds-select-row[hidden]` in `sillybunny-tabs.css`, `public/scripts/extensions/guided-generations/style.css`), or remove the node.
- **Why:** The class's `display` outranks `[hidden]`, so a button folded into an overflow menu, or the bulk Toggle extensions button, stays visible. The design-rule ratchet counts `!important`.
- **Guard:** partial: `tests/e2e/chat/composer-bar-fold.e2e.js` (a folded button shows and wraps the row), `tests/e2e/extensions/extensions-manager-empty.e2e.js` (the bulk toggle hides when nothing is installed); no test covers a new folded control or class.

## Resting rules that name an id

- **Rule:** Wrap the id part of a resting rule for a row or button in `:where()`, or keep its specificity at or below the shared `:hover` and `:active` rules.
- **Why:** A resting rule that names an id outranks the shared pressed fill, so the pressed state never shows.
- **Guard:** partial: `tests/e2e/editors/world-info-editor.e2e.js` (`World Info pressed fills`: presses the row, the row menu and the book button and reads the pressed fill), `tests/e2e/editors/editor-detail-header-states.e2e.js` (Persona, prompt and agent rows and detail header buttons)

## Status-page action exclusions

- **Rule:** Exclude `.sb-status-page__action` from generic button rules inside `:where()`, as in `.menu_button:where(:not(.sb-status-page__action))`. Keep the shared component selector more specific than surface button rules.
- **Why:** Each plain `:not()` adds a class of specificity. The base rule then beats later `display: none` and 44px touch rules, and shell buttons shrink to 38px.
- **Guard:** partial: `tests/e2e/settings/shell-panel-button-sizes.e2e.js` (44px targets in shell panels on a coarse pointer), `tests/e2e/editors/header-icon-button-parity.e2e.js`; no test reads the `:where()` form.

## Pressed fill after hover fill

- **Rule:** Declare `:active` after the equal-specificity `@media (hover: hover) { :hover }` rule. For a container that holds buttons, write `.card:has(.open-button:active)`, not `.card:active`.
- **Why:** Otherwise a mouse press shows the hover fill. `:active` also matches ancestors, so a pressed button fills its whole container.
- **Guard:** partial: `tests/e2e/home/home-press.e2e.js` (real `mouse.down` on Home tiles, footer buttons, menu buttons and Recent Chats rows) covers Home only.

## Selected fill on hover

- **Rule:** A selected row, sidebar item or shell button uses `--sb-flat-selected-bg` and keeps `--sb-flat-selected-hover-bg` on hover. Write that hover rule so it outranks the generic row hover.
- **Why:** The generic hover wins over the selected fill, and the selected row loses its mark under the pointer.
- **Guard:** partial: `tests/e2e/home/home-windows.e2e.js` (the selected Help sidebar row), `tests/e2e/settings/settings-style-guards.e2e.js` (the selected settings sidebar tab, computed); `tests/unit/settings/character-shell-tab-hover-css.test.js` matches CSS text of tabs that are never drawn.

## Global element rules beat a class

- **Rule:** In the mode, build a heading inside a surface that `sillybunny-theme.css` styles by element (`h3` outside `.popup`, `.sb-dialog`, `#chat`, `.sb-action-menu`) as a `div`. Name the group with `aria-labelledby`.
- **Why:** The `h3` rule draws a border, a radius and padding that a class selector does not beat, and the header looks boxed.
- **Guard:** none: the chooser builds `div`s (`emoji-chooser-view.js`), and no test checks the element name.

## Theme rules for bare headings in a window

- **Rule:** Give a heading of a SillyBunny window (`h1` to `h4`) a class rule that sets `border`, `padding`, `background` and `color`, as `.sbHelpPageTitle` and the release-notes headings do in `sillybunny-windows.css`.
- **Why:** Most bundled themes' custom CSS gives every `h3` a 5px bar and the accent colour, and the exemption in `sillybunny-theme.css` does not reach that CSS.
- **Guard:** partial: `tests/e2e/home/home-windows.e2e.js` (Help titles and sub-headings only)

## A rule scoped to a container that the element can leave

- **Rule:** When `SB_SETTINGS_SECTION_ORDER` can move a panel out of the container that a rule names (`#sb-settings-page #Backgrounds .menu_button`), give the element its own rule too, as `.bpt-animated-source-card > .menu_button { border: 0 }` does.
- **Why:** After the move the container rule stops matching and the element keeps the default border, at a time that depends on load.
- **Guard:** partial: `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (`saved source rows retain…`) places the panel where the order puts it. Other containers have no check.

## Floating entry titles in the mobile right panel

- **Rule:** A rule that sets `pointer-events: auto` on `label` in the open right panel (`#right-nav-panel.openDrawer`) excludes `.ds-row-entry__title`. Keep the `label:not(.ds-row-entry__title)` selector in `sillybunny-mobile-shell.css`.
- **Why:** The floating title of an entry row has `pointer-events: none` so that taps reach its field. A blanket `label` rule outranks it, and the title takes the taps meant for an empty field.
- **Guard:** `tests/e2e/mobile/mobile-character-toggle-and-panels.e2e.js` (`a tap on the title of an entry row reaches its field`, at 390px; the rows of the character editor only)

## Textarea sizing in dialog rows

- **Rule:** Scope textarea sizing to the rows that need it, such as `.sb-window-stacked-textarea`. Never size every textarea under `.sb-dialog`.
- **Why:** A broad descendant rule changes unrelated editors, for example it takes the in-chat Agents regex fields under their 160px minimum.
- **Guard:** partial: `tests/e2e/extensions/in-chat-agents-editor.e2e.js` (each textarea of the editor and of the regex dialog is at least 160px) covers those editors only.

## A query is not a builder

- **Rule:** A class, id or `data-` attribute is live only when a runtime file creates or sets it; a query (`getElementById`, `.matches()`) is no evidence; coverage cannot prove a rule dead. A name built from parts (`sb-dialog--${tier}` in `dialog.js`) is live: search with `git grep -F` over `public`, `tests` and `docs`. Library classes (`.select2-*`) stay.
- **Why:** A plain scan misses a built name and keeps a rule that only a query names.
- **Guard:** none: no test lists the classes that code builds.

## A dead id inside `:not()` still carries specificity

- **Rule:** Do not remove a dead id from a `:not()` (as in `:not(#bg_selection_mode_button)` in `sillybunny-theme.css`) before you compare computed styles with the sheet served both ways (`page.route`). A dead alternative inside `:is()` can go when the rest of the selector still outranks every competitor.
- **Why:** The id raises the selector's specificity, so removing it lets one-id rules that set `width` or `border-radius` win.
- **Guard:** none: no test covers it.

## Placeholder colour of `.text_pole`

- **Rule:** A surface sheet sets the placeholder colour of a `.text_pole` with its own `!important` rule (`color: var(--sb-input-placeholder) !important`).
- **Why:** Upstream sets `.text_pole::placeholder { color: var(--SmartThemeEmColor) !important }`, which beats every rule without `!important`.
- **Guard:** partial: `tests/unit/lists/characters-menu-contrast-css.test.js` (`migrated placeholders override the legacy important color`; it lists four sheets, so a new sheet is not covered)

## Upstream `display: contents` on a settings list

- **Rule:** Keep `#user-settings-block [name="MiscellaneousToggles"] { display: flex; flex-direction: column }` in `public/css/sillybunny-theme.css`. It has the specificity of the upstream `display: contents` rule in `public/style.css`.
- **Why:** A list with no box makes the settings inventory read every control in it as clipped.
- **Guard:** `tests/e2e/settings/settings-style-guards.e2e.js` (the group is a flex column on the Interface page at both widths)

## `#dialogue_popup_ok` needs two ids to win

- **Rule:** Write a sheet rule for the legacy OK button as `#dialogue_popup_controls > #dialogue_popup_ok` (two ids), as `public/css/sillybunny-theme.css` does.
- **Why:** `public/style.css` paints `#dialogue_popup_ok` crimson at one id, so a rule with one id loses and the suggested action reads as destructive. `callPopup` adds `is-destructive` only for the types that delete.
- **Guard:** partial: `tests/unit/settings/focus-contrast-css.test.js` checks the `:focus-visible` rule of this selector. Nothing checks the fill.

## A rule in a sheet that `style.css` imports

- **Rule:** `public/style.css` loads before the sheets that `public/index.html` links after it, such as `public/css/sillybunny-tabs.css`. A rule in a sheet that `style.css` imports (`public/css/data-maid.css`) loses to an equal-specificity shared rule in a later sheet. Give it more specificity, as `.sb-banner.dataMaidHeaderInfo > .sb-banner__title` has over the shared line clamp.
- **Why:** The element keeps the shared layout, so a grid of header cells shows as a stacked column.
- **Guard:** none: no test compares an imported sheet with the shared rules that it overrides.

## Formatted message text outside `.mes`

- **Rule:** A surface that shows the output of `messageFormatting()` outside `.mes` sets `content: ''` on `q::before` and `q::after`, as `.sb-conversation-message-text` does in `public/css/sillybunny-conversation.css`.
- **Why:** The formatter keeps the quote characters inside `<q>`, so the browser's own quote marks double them.
- **Guard:** partial: `tests/e2e/conversation/conversation-message-actions.e2e.js` covers the Conversation bubble; a new surface has no guard.

## Resetting `text-shadow` on a surface

- **Rule:** Reset `text-shadow: none` on a surface root and on its descendants (`#top-bar, #top-bar *`), never on the root alone. A new SillyBunny shell surface joins the list in `public/css/sillybunny-theme.css`.
- **Why:** Upstream's `* { text-shadow }` gives every element its own halo, so an inherited reset loses to it.
- **Guard:** partial: `tests/e2e/settings/shell-text-shadow.e2e.js` (Home, top bar title, toast); a new surface has no guard.

## The order of the parts is the order of the cascade

- **Rule:** Put a rule in the part of its concept, numbered after the rules it must beat. Before you move a rule to another part, compare the computed styles of the surfaces it styles.
- **Why:** The parts join in number order, and a rule of equal specificity wins by coming later, so a moved rule can win or lose against a rule it tied with.
- **Guard:** partial: `tests/unit/ci/compose-stylesheets.test.js` (the join keeps the order); no test compares computed styles.

## An upstream `<small>` that becomes shell text

- **Rule:** When an adapter gives an upstream `<small>` a shell text class or puts it inside a row caption, also reset its `opacity` to 1, and in a caption set `color: inherit`.
- **Why:** `style.css` draws every `small` in the body colour at 0.7 opacity, so the text is dimmed twice and falls under 4.5:1 in most themes.
- **Guard:** partial: `tests/unit/settings/adopted-small-text-contrast.test.js` (the provider note and help captions of Connections and the Fish Audio notes only)

## Classes of rendered message HTML

- **Rule:** The message sanitizer (`uponSanitizeAttribute` in `public/scripts/chats.js`) prefixes every class of message HTML with `custom-`. A rule for markup that a message renders selects the prefixed class; markup that the phone's streaming preview adds after its sanitizer pass keeps the bare one.
- **Why:** A rule on the bare class reaches no rendered message.
- **Guard:** partial: `tests/unit/chat/ooc-block-css.test.js` (the OOC block only)

## A scrollbar in a rounded corner

- **Rule:** Clip a scroller that fills a rounded corner on a box around it (`overflow: clip`). Where its scrollbar takes room, reset `scrollbar-width` and `scrollbar-color` to `auto`, and start `::-webkit-scrollbar-track` below the corner with a margin.
- **Why:** A radius does not clip the element's own scrollbar. A standard scrollbar property, which `style.css` sets on every element, turns the WebKit pseudo-elements off.
- **Guard:** none: Playwright hides the scrollbars of headless Chromium. `sillybunny-notification-centre.css` has the form.
