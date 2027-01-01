# Adapters for upstream controls and extensions

**Read this when you change:** `public/scripts/sillybunny-settings-presentation.js`, `public/scripts/sillybunny-appearance.js`, `public/scripts/group-chats.js`, `public/scripts/sillybunny-backend-pages.js`, `public/scripts/sillybunny-tabs/backend-panels.js`, `public/scripts/sillybunny-editor/select-row.js`, `public/scripts/sillybunny-editor/rows.js`, `public/scripts/sillybunny-editor/tooltip-text.js`, `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`, `public/scripts/sillybunny-editor/adapters/data-bank-dialog.js`, `public/scripts/sillybunny-preset-autosave.js`, `public/scripts/sillybunny-editor/tag-filter-menu.js`, `public/scripts/extensions/quick-image-gen/index.js`, `public/scripts/extensions/quick-image-gen/style.css`, `public/scripts/extensions/expressions/chat-style-sprites.js`, `public/scripts/extensions/in-chat-agents/agent-store.js`, `public/scripts/extensions/in-chat-agents/agent-runner.js`.

## Upstream elements that extensions append to

- **Rule:** When a change removes an upstream element that extensions append to (`#CustomCSS-block > h4`, `#GroupFavDelOkBack`), keep a hidden or box-less element that the same selector finds, and move what extensions append to it, also later, into the new surface.
- **Why:** An extension that finds no anchor throws or skips at start-up, and what it appends to a retired block is hidden with the block.
- **Guard:** partial: `tests/e2e/dialogs/custom-css-window.e2e.js` (a button appended to the heading reaches the Window header), `tests/e2e/lists/group-editor-member-lists.e2e.js` (a button prepended to the slot is a toolbar button); `#UI-presets-block > h4`, which `presentTheme` retires, has no test.

## Upstream slash commands and the explicit-save editor draft

- **Rule:** An upstream slash command that changes a group (`/member-up`, `/member-remove`) acts on `selected_group`, writes the live group and saves it, as `runGroupMemberCommand` does. It never targets the draft, `openGroupId` or the editor's member actions; an editor that owns the group adopts the saved change.
- **Why:** The draft changes nothing until the user saves it. `openGroupId` is null after a list click, and after a group switch it names the other group.
- **Guard:** partial: `tests/unit/chat/group-member-draft-ownership.test.js` (list click, editor-owned group, cross-group), `tests/e2e/lists/group-editor-member-lists.e2e.js` (a saved reorder); the other group commands have no test.

## Wrappers that Backend source rules show and hide

- **Rule:** When an adapter replaces an upstream row, pass `keepWrapper: true` to `adoptFieldRow()` for a node that carries an id, a `data-` attribute or an inline style. When the wrapper is replaced, copy its state with `carryVisibility(row, wrapper)`.
- **Why:** The Backend source switch (`[data-source]`, jQuery `.toggle()`) and `data-cc-null` act on that node. Without it a row stays visible or hidden for the wrong backend.
- **Guard:** partial: `tests/unit/editors/sillybunny-adopt-field-row.test.js` (`keepWrapper`), `tests/e2e/connections/sillybunny-backend-settings.e2e.js` checks the rows of each backend; no test names `carryVisibility`.

## Controls that an extension shows and hides itself

- **Rule:** When an extension calls `.toggle()` on a control that the adapter turns into a row, build a select row with `createSelectRow({ followsHidden: true })` and list the select's id in `SB_EXTENSION_TOGGLED_SELECTS`. A button row follows its button's inline `display` (`adoptWrappedButtonRows()`).
- **Why:** The adopted select is a hidden source of truth, so the row stays on screen with its title while the extension thinks the control is hidden.
- **Guard:** partial: `tests/unit/extensions/sillybunny-extension-settings.test.js` covers `deepl_api_endpoint` and the Translate buttons; an unlisted select has no test.

## Emptied upstream nodes

- **Rule:** Hide an upstream node that an adapter emptied with `retire(node)`. It sets `hidden` and `data-sb-emptied-by-order`, and `#sb-settings-page [data-sb-emptied-by-order]` hides the node. Code that moves nodes between boxes (`move`, `movePromptingNode`, `startReplyWith`) skips a node with that marker.
- **Why:** An emptied flex item takes one gap above the first group, and the next backend change moves a retired node back into its box.
- **Guard:** partial: `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (`keeps the one page frame`) finds the offset at the top of a page; nothing tests the skip in the move functions.

## Pending preset edits and untrusted clicks

- **Rule:** Add every control that writes or replaces a preset to `FLUSH_CONTROL_SELECTOR` in `public/scripts/sillybunny-preset-autosave.js`. A menu that clicks hidden original buttons sends untrusted events, so the press on its own row (`[data-sb-preset-row]`) must be in that list.
- **Why:** The autosave listener saves a pending edit only for a trusted press of a listed control. Otherwise Delete… or Rename… starts while the edit is still pending.
- **Guard:** partial: `tests/e2e/editors/sillybunny-preset-autosave.e2e.js` (`pressing the Preset Menu saves a pending edit before an action can run`) covers the Preset Menu only.

## Hash-only links under `<base href="/">`

- **Rule:** A link such as `href="#id"` resolves to `/#id`, because `public/index.html` sets `<base href="/">`. jQuery UI tabs on such anchors need `aria-controls` on each tab and `beforeLoad: event => event.preventDefault()`, as `initBackgrounds()` does. A handler on `href="#"` calls `preventDefault`.
- **Why:** With a query string in the page URL, jQuery UI counts the tab as remote and loads the whole app into a new panel. A second `#sheld` then breaks Home.
- **Guard:** partial: `tests/e2e/settings/backgrounds-tabs-query.e2e.js` covers the Backgrounds tabs, with and without a query; no test covers an `href="#"` handler.

## Hover text of upstream controls

- **Rule:** Read the tooltip text of an upstream control through `getTooltipText()`, `getTitleAttributeText()` or `getActionLabel()` from `public/scripts/sillybunny-editor/tooltip-text.js`, never from `.title`. A settings row reads only `title` and `data-sttt--title` (`TITLE_SELECTOR`), not `data-tooltip`.
- **Why:** Tooltip extensions such as SillyTavern-Tooltips move `title` to `data-sttt--title`. Menu items then show blank or `[title]…` labels, and rows lose their subtitles.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-tooltip-text.test.js`, `tests/unit/extensions/extension-row-adapters.test.js`, `tests/unit/extensions/extension-rest-adapters.test.js` cover the listed adapters; a new adapter has no test.

## Adopting an upstream control into a row

- **Rule:** A row that adopts an upstream control (`adoptEditorFields`, `adoptTagField`) keeps its id, name, classes and listeners, and gives the id of each node it removes (`#first_message_div`) to the replacement. Call upstream's own handler. Read late-bound values (`getContext()`) when used, and catch the error.
- **Why:** Extensions read the original node and anchor to its ids. A copy goes out of step, and a throw at mount leaves the editor half built.
- **Guard:** partial: `tests/unit/editors/sillybunny-editor-rows.test.js` (ids and listeners kept; a removed header's id moves), `tests/unit/lists/sillybunny-tag-filter-menu.test.js` (a throwing `getContext()` leaves the row mounted), `tests/e2e/editors/character-editor-rendering.e2e.js` (both header ids exist)

## Fields that upstream keeps as textareas

- **Rule:** Keep Created by and Character Version as textareas in their entry rows: name them in `entryTextAreas` of `adoptEditorFields`. Scope the row's `min-height` rule by id, because `#form_create textarea` has `min-height: 20dvh` below 1000px.
- **Why:** A card can hold a line break in these fields, and an `<input>` drops it on display and on save.
- **Guard:** `tests/e2e/editors/character-editor-rendering.e2e.js` (both fields are textareas in entry rows, a line break stays, the row grows; row height equals the Nickname row), `tests/unit/editors/sillybunny-editor-rows.test.js`. They cover these two fields only.

## Wrapper of an adopted field

- **Rule:** Keep the `.ds-field` class and the id on the wrapper of an adopted field. Add no marker class to it.
- **Why:** `mountEditorPreviews` finds the field with `textarea.closest('.ds-field')`. The axe baseline keys each record by a selector built from the element's classes, so a new class re-keys every record under it.
- **Guard:** partial: the axe audit (`tests/support/helpers/axe-scan.js`, `tests/support/helpers/axe-baseline.js`) reports re-keyed records as new violations; no test checks the wrapper itself

## A field with an Expand button listens through jQuery

- **Rule:** Bind the textarea of a field that has an Expand button with `$(textarea).on('input', …)`, not `addEventListener`.
- **Why:** The expanded editor writes back with jQuery `.trigger('input')`, which a native listener never hears, so the draft and the dirty mark stay stale.
- **Guard:** `tests/unit/editors/sillybunny-prompt-editor.test.js` (`a jQuery input event on the content…`), `tests/unit/editors/sillybunny-prompt-editor-templates.test.js` (`a change that the expanded editor writes back (a jQuery input event)…`)

## Template rows that match a row selector

- **Rule:** Upstream keeps hidden row templates in the document (`.tag_view_item`, `.attachmentListItemTemplate .attachmentListItem`). Select real rows by a key attribute (`[data-sb-list-key]`) or by their list (`.attachmentsList .attachmentListItem`), in code and in specs.
- **Why:** A selector that matches the template counts it as a row: Select All checked 29 of 28 attachments.
- **Guard:** partial: `tests/unit/dialogs/data-bank-dialog-adapter.test.js` (`enters the shared selection mode…`: Select All leaves a template row's checkbox unchecked); `tests/audit/list-reorder-keys.e2e.js` (uses `[data-sb-list-key]`); no test for a new list

## Character-scoped keys in Quick Image Gen

- **Rule:** Name each character-scoped reference key in all five of `cloneCharScopedState()`, `applyCharScopedStateToGenerationSettings()`, `clearCharacterReferenceSettings()`, `applyCharScopedState()` and `getGlobalConfigurationSettings()`. During an override `getGlobalConfigurationSettings()` reads the key from `charSettingsBaseState`, outside one from the live settings.
- **Why:** A key that one of them misses goes into a saved configuration with the character's value, and `loadConfiguration()` then stores that value as the global base.
- **Guard:** `tests/unit/extensions/quick-image-gen-character-keys.test.js` (the five functions name the keys of `cloneCharScopedState()`, read from the syntax tree), `tests/unit/conversation/sillybunny-extension-media-integration.test.js` (a saved configuration holds the global references during an override; the base state keeps them across a load; live references outside an override; `naiPreciseReference` only)

## Shared rows inside a legacy extension container

- **Rule:** When you mount shared `.ds-*` rows inside `#qig-settings`, keep them out of QIG's blanket element rules (`:not(.nai-precise-reference *)` in `quick-image-gen/style.css`). Do not build the rows with `replaceChildren()` on every refresh: reconcile them in place.
- **Why:** The rules `#qig-settings label`, `small`, `input:not([type="checkbox"])` break switches, segmented toggles and the touch size of sliders, and a full rebuild drops focus to `<body>`.
- **Guard:** partial: `tests/e2e/connections/novelai-precise-reference-editor.e2e.js` (touch targets of the expander, remove button, segments and ranges are 44px or more), `tests/unit/connections/novelai-precise-reference-editor.test.js` (focus stays or moves to a named control); no test covers the label, small and input rules one by one

## Expression sprites in a chat style

- **Rule:** `chat-style-sprites.js` sets only `data-sb-expression` and `--sb-message-expression`. It never calls `validateImages()` or `drawSpritesList()`.
- **Why:** The two calls redraw the sprite list of the settings page, which is not part of a message.
- **Guard:** `tests/unit/extensions/chat-style-sprites.test.js` (the module names neither call), `tests/e2e/extensions/chat-style-expressions.e2e.js` (sprite shown, streamed reply, no request under the default style).

## An upstream label that acts as a button

- **Rule:** Do not keep a `<label>` as a button that script gives the focus to. Replace it with a `div` or a `button` that clicks the hidden control (`bulkToggle` in `data-bank-dialog.js`).
- **Why:** WebKit forwards `focus()` on a label to its control, or ignores it, while a stylesheet is loading. The control is hidden, so the focus is lost.
- **Guard:** `tests/unit/dialogs/data-bank-dialog-adapter.test.js` (the toggle is no label), `tests/e2e/dialogs/window-dialogs.e2e.js` (`the Data Bank Bulk Edit button takes Enter and Space…`)

## One writer of the in-chat agent settings

- **Rule:** Write `extension_settings.inChatAgents` only in `public/scripts/extensions/in-chat-agents/agent-store.js`. Other code reads it or calls the store.
- **Why:** A second writer keeps its own copy of `globalSettings` or `autoSeededTemplateIds`, and the next `persistAgentGlobalSettings()` overwrites it.
- **Guard:** partial: `tests/unit/extensions/in-chat-agents-store.test.js` parses `public/script.js` and `public/scripts/**` for writes, `delete`, `Object.assign()` and array mutators, also through a variable, bracket access or `getContext().extensionSettings`. It does not follow an object passed to another function, a write of the whole settings object, or a key imported from another file.

## An extension that restores its own drawer state

- **Rule:** Code that sets the open state of an extension's drawer from the extension's saved state skips a drawer with `data-sb-detail-opened="true"`. The Extensions page opens such a drawer as the body of its subpage and hides its header.
- **Why:** The saved state shuts the drawer on the next settings event, and nothing on the page can open it again.
- **Guard:** partial: `tests/unit/extensions/bpt-bootstrap-observer.test.js` (Bunny Preset Tools only; another extension that keeps a state of its own is not covered).

## A swipe record that is made on demand

- **Rule:** Read a message's stored data before you ask for its swipe record, or start the record with the data of the message, as `getShownSwipe()` in `in-chat-agents/agent-runner.js` does. `ensureSwipes()` makes a record with an empty `extra`.
- **Why:** The reader prefers the record, so what an older chat keeps in `message.extra` only is out of reach, and the next write loses it.
- **Guard:** partial: `tests/unit/extensions/in-chat-agents-runner.test.js` (companions' notes only).

## A heading over a run of extension settings

- **Rule:** An adapter turns a heading and its description in an extension card into a `createPrefGroup()` section that holds the rows under them. `boxCardBody()` keeps such a section as a group of its own, and the heading pass skips a heading in `.ds-pref-group-header`.
- **Why:** Left as children of the card, the heading and description are boxed with the rows, as two rows of the list.
- **Guard:** `tests/e2e/extensions/extension-settings-rows.e2e.js` (Image Generation's two headed groups), `tests/unit/extensions/extension-rest-adapters.test.js`
