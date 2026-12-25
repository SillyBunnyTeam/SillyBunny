# Testing: audit specs, the surface registry and accessibility probes

**Read this when you change:** `tests/support/helpers/surfaces/**`, `tests/audit/**`, `tests/playwright.audit.config.js`, `tests/support/helpers/capture-page.js`, `tests/support/helpers/dialog-accessibility.js`, `tests/support/helpers/surfaces/list-steps.js`, `tests/support/helpers/dialog-entry-parity.js`, `tests/support/helpers/settings-phone-pane.js`.

## The audit specs are opt-in

- **Rule:** After you change the markup, copy or settings controls of a registered surface, run its audit spec from `tests/`: `SILLYBUNNY_TEST_SERVERS=<n> npx playwright test --config playwright.audit.config.js audit/surface-audit.e2e.js`, narrowed with `SURFACE_ID`. For a settings control, run `audit/settings-inventory.e2e.js` too.
- **Why:** No other config, workflow or npm script runs `tests/audit/`, so its baselines drift without a CI failure.
- **Guard:** partial: `tests/unit/ci/surface-registry.test.js` (the audit config picks up the audit specs); nothing runs them.

## A fixture update run judges one check

- **Rule:** A run with `SURFACE_AXE_UPDATE=1` or `SURFACE_COPY_UPDATE=1` runs only that check, and `SURFACE_KEYBOARD_UPDATE=1` only writes the keyboard fixture. After an update, run the whole audit config once.
- **Why:** The other checks (smoke, parity, copy, the settings inventory) are not run by an update, and drift in them goes unseen until the next full run.
- **Guard:** none: no gate runs the audit config.

## A surface must prove that it opened

- **Rule:** The `ready` of a surface or state names elements that exist only once it is open. Never repeat the selector that the entry step clicks. An element at `opacity: 0` or a disabled control still counts as visible.
- **Why:** A state whose `ready` repeats its entry passes the smoke check without opening, and the baseline records the wrong page.
- **Guard:** partial: `tests/unit/ci/surface-registry.test.js` (checks the shape of `ready` only, not what it names)

## A state that closes its content hides it from the checks

- **Rule:** A surface state that shows collapsed content opens it in its `open` step and waits for an element inside it, as `dialog.window.data-maid` does for the first category (`tests/support/helpers/surfaces/dialog-window.js`). After a change that collapses content by default, compare the removals of a copy update with the strings that still exist.
- **Why:** The axe and copy checks then see none of the closed rows, and a copy update deletes their records.
- **Guard:** none: no test fails when a state leaves its content closed.

## Registry roots in Playwright selector syntax

- **Rule:** A registry `root` may use `:visible` or `:has-text()`. Code that queries a root inside the page resolves it through a locator first, as `settle()` in `tests/support/helpers/surfaces/settle.js` does.
- **Why:** `document.querySelector` throws on Playwright-only syntax, so a helper that queries the root in the page fails for those surfaces only.
- **Guard:** none: `settle()` handles it; no test passes such a root to another helper.

## A boot writes nothing to the shared server

- **Rule:** When a surface writes to the server by itself (a debounced `/api/files/upload`), answer that write inside `bootSurfaceApp()` (`tests/support/helpers/surfaces/boot.js`), as `keepArchiveOrganizationOffServer()` does. Server git state and config.yaml reads get fixed answers (`server-admin-fixed.js`).
- **Why:** Boots of one run share a server, so one surface's write changes what every later boot loads.
- **Guard:** partial: `tests/audit/boot-isolation.e2e.js` (the archive search only; opt-in)

## Playwright `click()` scrolls the page behind a dialog

- **Rule:** An open step that must not move the page behind a dialog opens the page with a DOM click or a helper such as `openExtensionsList()`, not a Playwright `click()` on a covered control.
- **Why:** The scroll-into-view moves the clipped page behind the dialog sideways, so a capture that includes that page differs between runs.
- **Guard:** none: `openPage()` opens with a DOM click, and a step that clicks a covered control itself is not caught.

## Audit steps for the list

- **Rule:** Give the audit page its own folders with `showAuditConversationFolders()`, where `page.route()` answers `/folders/get`. A step that looks at the list reads `data-sb-conversation-layout`, not a visible toggle. Seed the data of a new visible state in the audit thread, such as `conversation_pinned_at`.
- **Why:** A folder on the server shows in every other surface. A guessed layout stalls, and an audit skips a state that the seed lacks.
- **Guard:** none: no test covers it.

## Focus ring of an entry row or spin row

- **Rule:** Read the ring of an entry input or a spin input from its row: `window.sbA11y.focusState(selector)` in `tests/support/helpers/dialog-accessibility.js` takes the row.
- **Why:** The input draws no ring of its own, so a read from the focused element finds none.
- **Guard:** none: a spec that reads the input directly fails only on its own assertion.

## Hit area drawn by a pseudo-element

- **Rule:** Check a hit area that a `::before` or `::after` provides with `document.elementFromPoint`, not with the box size.
- **Why:** A pseudo-element adds no size to its element, so a size test passes for a target that is too small.
- **Guard:** none: no test covers it.

## Search bar open state

- **Rule:** Read the open state of a list search bar from `data-state`, not `isVisible()`. Wait for the exit animation before a toggle click (`openSearch()`, `clearSearch()` in `tests/support/helpers/surfaces/list-steps.js`). Open Sort from the header or its overflow menu without opening Search.
- **Why:** A closing field keeps a small box, so a visible check passes and the toggle click opens it again.
- **Guard:** `tests/support/helpers/surfaces/list-steps.js`, `tests/support/helpers/capture-page.js` (the helpers themselves)

## Frame search and `blur()`

- **Rule:** In a spec, do not call `blur()` on the field of a frame search that sets `closeEmptyOnBlur`; move focus to a sibling button, as `tests/support/helpers/dialog-entry-parity.js` does.
- **Why:** A `blur()` on that field closes the search.
- **Guard:** none: `tests/support/helpers/dialog-entry-parity.js` focuses a sibling button, but a spec that calls `blur()` itself is not caught

## An ellipsised word reads as a broken word

- **Rule:** When the accessibility probe reports that a word "breaks across lines", check for a label cut by an ellipsis. `brokenWords` in `tests/support/helpers/dialog-accessibility.js` reports a word whose text range has two client rects, and an ellipsised word has two.
- **Why:** The message can mean a cut label, not a wrapped one, and you look for the wrong fault.
- **Guard:** none: the helper has an `ellipsizing` option but no test of this reading.

## Pressing Back on the phone settings page

- **Rule:** Press Back only while the page is showing. Use `showSettingsSidebar()` from `tests/support/helpers/settings-phone-pane.js`, which tests the class `sb-settings-page--content`. Do not test with `isVisible()`.
- **Why:** `isVisible()` is true for a button that is laid out off screen, so the spec presses a control the user cannot reach.
- **Guard:** `tests/e2e/settings/sillybunny-settings-pane-focus.e2e.js` (`the audit helper does not press the Back button that is off screen`)

## Bracketed option labels in a picker

- **Rule:** The select row and its picker show an option whose whole text is in brackets (`[ None ]`, `[Currently selected]`) without the brackets (`optionLabel()` in `select-row.js`). A harness that picks an option by its native text applies the same rule, as `shownLabel()` in `tests/support/helpers/settings-inventory-steps.js` does.
- **Why:** The picker finds no option with the bracketed text, so the select reads as not restored.
- **Guard:** none: no test names the rule. The settings inventory audit (`tests/audit/settings-inventory.e2e.js`, run by hand) reports the symptom.

## Groups without a heading

- **Rule:** A helper that lists settings groups reads the heading, or the `aria-label` of the `[role="group"]` box when the group has no heading, as `groupNames()` in `tests/e2e/connections/sillybunny-backend-settings.e2e.js` does.
- **Why:** The two groups of Character Names Behavior and Continue Postfix have no visible heading (`createGroup({ headless: true })`), so a locator by heading misses them.
- **Guard:** none: a new helper that lists groups by heading fails only when it meets a headless group.

## An audit step ends before the page has stopped changing

- **Rule:** A step that opens a surface waits until the page holds still (`waitForQuietRows` in `tests/support/helpers/surfaces/list-steps.js` for a searched list), and a key probe stops what its own keys start: `holdSwipeKeys` in `tests/support/helpers/keyboard-probe.js` keeps ArrowLeft and ArrowRight from swiping the last message.
- **Why:** A late redraw leaves the nodes of the first reading behind and makes records that differ from one run to the next on a loaded machine.
- **Guard:** partial: `tests/unit/settings/keyboard-probe.test.js`; only three identical runs of `tests/audit/surface-keyboard.e2e.js` (opt-in) show the rest.
