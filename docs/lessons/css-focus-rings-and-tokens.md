# CSS focus rings, forced colours and tokens

**Read this when you change:** `public/css/**`, `public/style.css`, `public/scripts/dynamic-styles.js`, `public/css/sillybunny-theme.css`, `public/css/sillybunny-tabs.css`, `public/css/sillybunny-editor-shell.css`, `public/css/sillybunny-conversation.css`, `tests/support/helpers/parity/dialog.js`, `tests/support/helpers/parity/settings.js`, `tests/unit/settings/density-tokens-css.test.js`.

## Generated focus mirror of hover rules

- **Rule:** `dynamic-styles.js` copies each `:hover` rule onto `:focus-visible` unless a focus rule with the same base selector exists. Give a hover rule that sets `box-shadow: none` its own `:focus-visible` rule in the same `@media (hover: hover)` block. A rule that draws its own outline also sets `box-shadow: none`.
- **Why:** The copy erases the inset ring, so keyboard focus shows none. Without the reset, a control shows two rings.
- **Guard:** partial: `tests/e2e/dialogs/dialogs-accessibility.e2e.js` (every Tab stop of a registered surface shows one indicator; `the Editor Presets button shows one ring`), `tests/e2e/extensions/sillybunny-chats-archive.e2e.js` (`the drawer button shows one focus ring`).

## A comma inside a `:hover` selector

- **Rule:** In `public/style.css`, write the branches of a `:hover` rule as separate selectors, not as one `:is(a, b)` or `:not(a, b)`. `dynamic-styles.js` splits a selector at every comma, also inside brackets. A hover rule elsewhere that needs a list has its own `:focus-visible` rule.
- **Why:** The halves have unbalanced brackets, so the parser drops or revives other generated copies, and a focused button takes a hover effect that nobody wrote for it.
- **Guard:** none: no test checks which generated copies the parser keeps.

## Focus ring under forced colours

- **Rule:** Never draw a focus ring only as `box-shadow`. Write `outline: 2px solid transparent !important`, not `outline: none !important`. Give a control filled with `Highlight` a `HighlightText` focus outline.
- **Why:** Forced colours remove shadows and repaint a transparent outline. `outline: none` erases the ring, and a `Highlight` ring on a `Highlight` fill is invisible.
- **Guard:** partial: `tests/e2e/dialogs/dialogs-accessibility.e2e.js` (`forced colours: buttons, switches and the focus ring stay visible`; `focusProblems()` flags a missing ring or one that matches its fill) for registered surfaces.

## Forced colours: edges and rings

- **Rule:** In forced colours, give each flat button a 1px `ButtonBorder` outline and each link an underline. A `.ds-row` may rely on its boxed list's outline. A checked switch draws a `CanvasText` ring 2px outside its track.
- **Why:** A control with no edge, or a ring of the colour of what lies behind it, is invisible.
- **Guard:** partial: the same forced-colours test, through `sbA11y.forcedColours()` and `outlineOnBackdrop` in `tests/support/helpers/dialog-accessibility.js`; `surface.flatControls` lists the controls it excuses.

## Input inside a wrapper that draws the field

- **Rule:** When a wrapper draws the field (`.sb-search-entry`, `.ds-row-entry--floating`), the wrapper draws the border and the focus ring (`:focus-within`, or `:has(.ds-row-entry__field > input:focus)`). The inner input's rule names the same `:focus:not([disabled]):not([readonly])` form, outranks the shell rule (0,5,1), and sets no border, fill or shadow.
- **Why:** A bare input takes the shell's focus border and ring, so a second ring appears inside the wrapper's.
- **Guard:** partial: `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (`an entry row on a settings page draws one ring round the row, none on its text, and no fill`), `tests/e2e/settings/settings-style-guards.e2e.js` (the sidebar search entry)

## A ring on a control and on the wrapper that holds it

- **Rule:** One ring per stop. A reset with `box-shadow: none` under an id (`#sb-settings-page .sb-persona-entry .menu_button`) beats the focus rule: repeat the focus rule with that id. A wrapper that rings (`:has(...:focus-visible)`) names the one control that sets it off, and that control draws none.
- **Why:** The reset hides a button's ring, and a wrapper that rings for any focused child draws a second one.
- **Guard:** partial: `tests/e2e/settings/focus-ring-composer.e2e.js`, `tests/e2e/settings/focus-ring-one-per-stop.e2e.js`, `tests/audit/focus-ring-one-per-stop.e2e.js` (the listed controls only; the audit spec runs with the audit config, not in CI, and holds the editors and lists)

## Focus rule beside a reset with a long `:not()` chain

- **Rule:** A `:focus-visible` rule for a control whose reset has a long `:not()` chain carries the same chain. `.sb-header-icon-button` in `sillybunny-editor-shell.css` does this.
- **Why:** The reset (0,6,0) sets `box-shadow: none` and beats a bare focus rule (0,2,0). On a coarse pointer no `(hover: hover)` rule draws the ring, so the control shows none.
- **Guard:** partial: `tests/e2e/dialogs/focus-rings-dialog-order.e2e.js` (`header icon buttons of the persona list draw the ring` at 1440x900 with a fine pointer, and at 768x1024 and the phone size with a coarse one, from `tests/support/helpers/surface-matrix.js`)

## A settings-page row rule that outranks the shared focus ring

- **Rule:** For a button row inside a settings page, add a `:focus-visible` rule that matches the page selector (`#sb-settings-page .sb-connections-panel .ds-row.ds-button-row:focus-visible`), because `#sb-settings-page .sb-settings-mounted-shell :is(.ds-pref-group, .sb-settings-flat-section) > .ds-row` sets `box-shadow: none` and outranks `.ds-row.ds-button-row:focus-visible`.
- **Why:** The button row shows no focus ring.
- **Guard:** partial: `tests/e2e/connections/sillybunny-connections-layout.e2e.js` (`CC and TC Authorize match the General button row`) covers Connections. Other settings pages with button rows rely on rules of their own.

## Focus ring inside one component

- **Rule:** `--sb-focus-ring-inset` is resolved at `:root`. Setting `--sb-focus-ring-color` on a component does not change it. Write the component's own `box-shadow` ring, as the toolbar does with `--sb-osd-focus-ring`.
- **Why:** The ring keeps the theme colour and does not show on the OSD fill.
- **Guard:** partial: `tests/unit/settings/focus-contrast-css.test.js` (the Conversation toolbar and the enlarged avatar's Close); no test checks other components.

## A row takes its metrics from tokens

- **Rule:** A `.ds-row` reads `--sb-density-row-min-height`, `--sb-density-row-padding-*`, `--sb-density-row-gap` and `--sb-density-row-text-gap`; a settings page reads `--sb-settings-group-gap`, `--sb-settings-heading-gap` and `--sb-settings-inset*`. An older rule with a literal `min-height`, `padding` or `gap` at higher specificity excludes `.ds-row` (`:not(.ds-row)`) or reads the token.
- **Why:** A literal in a more specific rule hides the token, so one surface has the wrong row height or gap.
- **Guard:** partial: `tests/e2e/connections/sillybunny-backend-settings.e2e.js` (`expectSwitchGeometry`), `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (`readBackendCategorySpacing`: the boundaries and gaps of the Backend categories), the `row` part of the parity helpers in `tests/support/helpers/parity/` (opt-in audit)

## Finding who set a row metric

- **Rule:** Read what a row got with `getComputedStyle`, then walk `document.styleSheets` for rules that match the element and set `min-height`, `padding` or `gap`. Run the parity spec of every surface that a change touches, not only the one the task names.
- **Why:** A rule far from the row sets the value, and reading the rule you edited does not show it.
- **Guard:** none: no test covers it.

## A token that shared sheets read is declared at the root

- **Rule:** Declare a `--sb-*` token that two or more shared sheets read without a fallback in a `:root` block of `style.css`, `sillybunny-theme.css` or `sillybunny-tabs.css`. When you rewrite the `:root` density block, keep every token it held.
- **Why:** Where no ancestor declares it, the property falls back to its initial value, and an undeclared radius draws square corners.
- **Guard:** partial: `tests/unit/settings/density-tokens-css.test.js` (the eight sheets in its `SHEETS` list only)

## Body text reads the line-height token

- **Rule:** Every rule that sets the line height of Body text reads `var(--sb-line-body)`; it does not write the number. Monospace and log text keeps its own value (`.sb-server-config-editor`, `.ica-transform-diff`, `.pf--retrieval-log-output, .pf--diagnostics-output`).
- **Why:** A literal drifts from the Body value when the token changes.
- **Guard:** partial: `tests/unit/settings/body-line-height-token.test.js` fails on a rule that writes 1.55; another literal, such as 1.4, passes.

## A theme's focus shadow on a standalone field

- **Rule:** Standalone fields use the shared `--sb-entry-focus-ring` outline with `outline-offset: -2px` and `box-shadow: none`. The outline adds `1px` inside the `1px` focus border. When a wrapper draws the ring, reset the input's outline too.
- **Why:** A theme's `input:focus, textarea:focus { box-shadow: … !important }` replaces an inset shadow but leaves the outline intact.
- **Guard:** partial: `tests/unit/dialogs/additional-parameters-focus-ring.test.js` (shared rules and bundled themes), `tests/foundation/shared-ui.e2e.js` (text area and search entry)
