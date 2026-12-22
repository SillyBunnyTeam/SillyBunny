# Lists, row handlers and editors

**Read this when you change:** `public/scripts/sillybunny-editor/object-navigation.js`, `public/scripts/sillybunny-editor/navigation.js`, `public/scripts/sillybunny-editor/reorder-menu.js`, `public/scripts/sillybunny-editor/list-shell.js`, `public/scripts/sillybunny-editor/list-rows.js`, `public/scripts/sillybunny-editor/list-focus.js`, `public/scripts/sillybunny-editor/list-show-more.js`, `public/scripts/sillybunny-editor/selection-mode.js`, `public/scripts/sillybunny-character-list.js`, `public/scripts/sillybunny-editor/list-search.js`, `public/scripts/sillybunny-editor/rows.js`, `public/scripts/sillybunny-editor/list-header.js`, `public/scripts/sillybunny-character-editor.js`, `public/scripts/sillybunny-world-info-editor.js`, `public/scripts/sillybunny-world-info-entry.js`, `public/scripts/sillybunny-prompt-editor.js`, `public/scripts/sillybunny-tag-manager.js`, `public/scripts/sillybunny-folder-manager.js`, `tests/support/helpers/parity/`.

## Row-background click handlers

- **Rule:** A click handler on a row's background must return for every control the row holds: `event.target.closest(OWN_CONTROL_SELECTOR)` (exported by `rows.js`, `button, a, input, select, textarea, [role="button"], .menu_button, .right_menu_button`) and a handled (`defaultPrevented`) click. Use that list in a new row-background handler; do not write another.
- **Why:** Extension actions are often `div.menu_button`. A click on SpeechT5's delete opened its alert and then the picker, which took focus from Cancel.
- **Guard:** `tests/unit/extensions/extension-rest-adapters.test.js` (select row and TTS settings pass), `tests/unit/editors/sillybunny-editor-rows.test.js` (`a press on a div.menu_button in the suffix…`, and the same for `right_menu_button`)

## Re-render between mousedown and mouseup

- **Rule:** Write a row's text only when it differs (`renderFolderRow()` writes the count when `count.textContent !== label`). Do not replace a node that a press is on.
- **Why:** WebKit fires mousedown and mouseup but no click when the target's text node is replaced between them, as a blur render does.
- **Guard:** `tests/unit/lists/sillybunny-folder-manager-store.test.js` (`a redraw that changes no count leaves the text of the count as it is…`), `tests/e2e/conversation/conversation-folders.e2e.js` in the WebKit config

## Hidden content inside a closed expander

- **Rule:** Closed expander content is `hidden`. Code that walks ancestors for `hidden` must skip `.ds-row-expander-content[hidden]` (`CLOSED_CONTENT_SELECTOR` in `sillybunny-settings-search.js`).
- **Why:** Settings search reported a closed sampler's controls as unavailable.
- **Guard:** `tests/e2e/connections/sillybunny-backend-settings.e2e.js` (`Native sampler expanders reveal search results and preserve switch and counter interactions`: closes the expander, searches `sequence breakers`, expects it to open)

## Move items of a reorderable row

- **Rule:** Build the Move items of a row menu with `reorderMenuItems()`. Pass `filtered` while a search, filter or non-manual sort is active. Keep the data change and the save in the adopter's `move(to)`, and return `false` from it when nothing moved.
- **Why:** A hand-built Move section showed items that could not act, offered a move in a partly hidden order, or left the new position unannounced.
- **Guard:** partial: `tests/unit/lists/sillybunny-reorder-menu.test.js` (the helper only; no test checks that a new list uses it)

## Keyboard moves for upstream sortable lists

- **Rule:** Call `adoptUpstreamSortables()` before any listed list becomes sortable (`firstLoadInit` in `public/script.js`, after `batchSortableHandleClasses()`). Add each new upstream sortable to `UPSTREAM_SORTABLES`. Keep the helper in `reorder-menu.js`, because each separate startup module is one more request.
- **Why:** The helper wraps the widget's `_create`, so a list made earlier gets no Alt+Arrow moves.
- **Guard:** `tests/unit/lists/sillybunny-sortable-keys.test.js` (`attaches the helper to a listed list when its sortable is created…`; `script.js adopts the upstream sortables right after the handle classes are batched…`)

## A list attached while its page is hidden

- **Rule:** A helper that decides by what is visible (`isHidden()` in `reorder-menu.js`) looks again when the list comes into view: `attachSortableKeys()` watches the list with an `IntersectionObserver`. A new helper of that kind does the same.
- **Why:** Showing a page changes no row and fires no mutation. A list built while hidden (logit bias, regex scripts) had no focusable row until a row changed.
- **Guard:** `tests/e2e/lists/sortable-keys.e2e.js` (`a logit bias list built before its page was shown…`), `tests/unit/lists/sillybunny-sortable-keys.test.js` (`a list whose page is shown after the list was attached`)

## The click that ends a drag

- **Rule:** A list whose rows open on a click drags with `bindSortable()`, which arms `swallowDragEndClick()`. A list that calls `.sortable()` itself calls it in `start`.
- **Why:** Firefox sends the click after a drop to the common ancestor of the grip and the release point, the dragged row, and opens it. jQuery UI stops only a click with one target.
- **Guard:** `tests/e2e/extensions/in-chat-agents-list.e2e.js` (`a drop reorders and saves, and opens no row…`, Firefox), `tests/e2e/editors/world-info-grip-press.e2e.js` (`a drop that ends on a row`), `tests/unit/lists/sillybunny-list-rows.test.js` (`swallowDragEndClick`)

## Moves to the ends of a list

- **Rule:** `bindListKeyboard()` calls `onMove(row, direction)` with `-1`, `1`, `-Infinity` or `Infinity`. Insert the row at the clamped place; do not swap neighbours. The ends mean the whole list, past loaded batches. After the save, find the row by its key and focus it. A move that changes nothing is not announced.
- **Why:** A swap moves one place only, and a rebuild after the save loses focus.
- **Guard:** `tests/audit/list-reorder-keys.e2e.js` (prompt, World Info, Tag Manager and Folder Manager rows; order and focused key after Alt+End, Alt+Home and Alt+Arrow)

## Grips and row tab stops

- **Rule:** A grip that only a pointer uses is a plain handle: `title` only, no role, label or `tabindex`. A grip has a focus stop only with its own key handler. A row whose only control is a select button gets `not_focusable` (`swipe-picker.js`), so `keyboard.js` adds no `tabindex`.
- **Why:** A `role="button"` grip that Tab never reaches is announced as a control, and a focusable row beside its button is two stops.
- **Guard:** partial: `tests/audit/list-keyboard-followups.e2e.js` (`the grip is a pointer-only handle…`; `a row is one Tab stop at its select button…`); a grip with a key handler is untested

## Restoring a list search without `hidden`

- **Rule:** A list that sets `closeEmptyOnBlur` on `createListSearch` restores its saved query with `search.setQuery(query, { notify: false })` and its open or closed state with `search.open({ focus: false, animate: false })` or `search.close({ focus: false, animate: false })`. Never write `searchField.hidden` for that.
- **Why:** `animate: false` hides the field at once, so a blur-close cannot race the restore after a view switch.
- **Guard:** `tests/unit/lists/sillybunny-list-search-callers.test.js` (each list that sets `closeEmptyOnBlur` writes no `hidden` on its field after it creates the search), `tests/unit/lists/sillybunny-list-search.test.js` (`open and close can restore the field without moving the focus or playing motion`)

## List header controls and the search lifetime

- **Rule:** Put Sort, View Options and Filter in the list header. Pass search filters to `createListSearch` as `filters: { active, reset }` and open the field without focus when a filter becomes active. A sort or view stays when search ends.
- **Why:** A press on the header closes an empty search, so a filter picked from its menu could otherwise leave a closed search filtering rows.
- **Guard:** `tests/unit/lists/sillybunny-list-header.test.js`, `tests/support/helpers/list-search-dismiss.js` (World Info and Agents filter steps), `tests/e2e/lists/character-list.e2e.js`

## A filter reset that ends a search inside a click

- **Rule:** The `reset()` of a list's `filters` runs while the click that ended the search is still on its way, so it asks for a later redraw (`refreshSoon()`) and does not redraw at once.
- **Why:** A redraw that sets a header control from its saved value (the Agents On switch) overwrites the change that the same click made, and the press does nothing.
- **Guard:** `tests/e2e/extensions/in-chat-agents-list.e2e.js` (`the Agents On switch turns agents off and on at the first press…`)

## Header icon controls and the editors' button rules

- **Rule:** Give each editor header icon control (Back, item menu, Edit/Preview toggle) the classes `sb-editor-icon-button sb-header-icon-button`. A rule that restyles `.menu_button` inside an editor excludes it with `:not(.sb-header-icon-button)`.
- **Why:** Without the classes the editor's own `.menu_button` rules reset the shared header icon style, and the editors differ from each other.
- **Guard:** partial: `tests/e2e/editors/header-icon-button-parity.e2e.js` (the character editor's header icons equal the list's in colour, opacity, corners, hover and pressed fill; Persona and World Info list header buttons); `tests/e2e/editors/editor-detail-header-states.e2e.js` (the detail headers of World Info, Persona, prompt and agent: classes, colour, corners, hover, pressed fill; World Info's in every bundled theme)

## Class names that the parity audit reads as titles

- **Rule:** Do not put `name` or `title` in the class of a control that is not a title (for example a pencil called `…-rename-icon`). Use `sb-editor-pencil`.
- **Why:** The header and list parity parts (`tests/support/helpers/parity/header.js`, `list.js`) match `[class*="title" i]` and `[class*="name" i]`, so the audit measures the control as a title and reports a size mismatch.
- **Guard:** partial: the parity parts (`tests/support/helpers/parity/header.js`, `tests/support/helpers/parity/list.js`) exclude `subtitle` and `titles`, and no test checks other class names

## The old Prompt Manager list and the legacy Editor fields

- **Rule:** Keep the old Prompt Manager list built and hidden, with upstream's markup (every upstream id, class and `data-pm-*` attribute). Keep the legacy Editor fields (`#sysprompt_content`, `#InstructSequencesColumn`, `#context_story_string`) in the page, hidden.
- **Why:** The editor works through the `promptManager` object. `preset-manager.js` and extensions (Bunny Preset Tools, ChatCompletionTabs) read these nodes, and the old list is the fallback if the editor's sheet fails to load.
- **Guard:** partial: `tests/unit/editors/prompt-manager-lifecycle-rendering.test.js` (the rows' ids, classes and `data-pm-*` attributes; the legacy fields in `index.html`), `tests/e2e/connections/sillybunny-backend-settings.e2e.js` (the list and story string stay hidden); the other two fields are not asserted hidden

## Re-rendering the detail

- **Rule:** Call `chrome?.dispose()` before `mountEditorChrome` runs again, and keep what must outlive a render (the draft, the counted total, the dirty state) in variables outside the DOM.
- **Why:** The editor rebuilds its whole detail on each render (a mode change, Reset to Default, a live reload). An old chrome that is not disposed keeps its listeners, its resize observer and its open menu.
- **Guard:** partial: `tests/unit/editors/sillybunny-editor-chrome-navigation.test.js` (`dispose()` removes the control listeners and disconnects the resize observer), `tests/unit/editors/sillybunny-prompt-editor.test.js` (a re-rendered detail disposes the old chrome before it mounts the next); the other editors are not tested

## Focus after `selectItem()` of a list editor

- **Rule:** `createListEditor()` focuses what `focusTarget` returns, or the first enabled button where a touch device must not focus it. A null keeps the focus where it was, such as on the clicked row, so a caller that returns null in a collapsed layout places the focus itself.
- **Why:** A collapsed layout makes the sidebar inert while the detail is open, so the user cannot reach the focused row.
- **Guard:** partial: `tests/unit/lists/sillybunny-list-editor.test.js` (`focus on select`), `tests/e2e/home/home-windows.e2e.js` (a click in the sidebar keeps focus on its row); neither tests the touch fallback

## Document click listeners and controls that stop their click

- **Rule:** A document listener that must see the click of a control that calls `stopPropagation()` (the settings tabs do) listens in the capture phase. Ask `isLeaveGuarded(event)` first, because the unsaved-changes guard holds a dirty click back and replays it after the user chose.
- **Why:** A bubble listener never sees a stopped click. A capture listener that skips the question acts on a click that Cancel then cancels.
- **Guard:** `tests/unit/editors/sillybunny-object-navigation.test.js` (stopped click, held click, `isLeaveGuarded`) and `tests/e2e/lists/characters-navigation.e2e.js`.

## Key guards of a list that has selection mode

- **Rule:** A `keydown` handler that moves focus by rows (`bindListFocus()`, `attachSortableKeys()`, a windowed list) does not return on `shiftKey`. A handler that takes the key in the capture phase sits inside the `root` of the mode, where the mode reads the key first.
- **Why:** Selection mode reads a range from the `focusin` that the move causes, so a guard or an earlier handler that hides the key leaves the range out.
- **Guard:** `tests/e2e/lists/selection-mode-modifiers.e2e.js` (Persona, World Info, and the windowed lists of World Info and Characters), `tests/unit/lists/sillybunny-list-focus.test.js`, `tests/unit/lists/sillybunny-sortable-keys.test.js`

## Show More and the Tab stop of `bindListFocus()`

- **Rule:** A list whose Show More draws the new rows within its click focuses the first added row itself: a capture click listener on the Show More element notes `detail === 0`, then `focusRow()` (`createBatchedList()`). A row that is a native button carries a `tabindex` attribute.
- **Why:** The observer records the new rows between the two click listeners, so its own growth focus never fires, and `bindListFocus()` moves only `tabindex` attributes.
- **Guard:** `tests/e2e/extensions/tts-voices-dialog.e2e.js`

## A field set again after a save

- **Rule:** A field whose `setValue()` runs after each save, Cancel or reload keeps its rows when the value is unchanged. A rebuild reopens the open items and puts the focus back on the same control by item key, as `createCharacterFilter()` in `public/scripts/sillybunny-world-info-entry.js` does.
- **Why:** `restoreSnapshot()` sets every field after a save, and a rebuild closes the open items and drops the focus to the page.
- **Guard:** partial: `tests/unit/editors/sillybunny-world-info-entry.test.js`, `tests/e2e/editors/world-info-editor.e2e.js` (Ctrl+S and Save); a field of another editor has no test.
