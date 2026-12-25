# Accessible names, roles and descriptions

**Read this when you change:** `public/scripts/sillybunny-editor/rows.js`, `public/scripts/sillybunny-editor/entity-row.js`, `public/scripts/sillybunny-editor/folder-row.js`, `public/scripts/sillybunny-editor/list-header.js`, `public/scripts/sillybunny-tabs.js`, `public/scripts/sillybunny-tabs/backend-row.js`, `public/scripts/sillybunny-conversation/details/**`, `public/scripts/sillybunny-home/tiles-view.js`, `public/scripts/chats.js`.

## Accessible name holds the visible text

- **Rule:** Name a control that shows its value with `nameByValue(control, label, value)`, and call it again when the value changes. A folder row has no `aria-label`: `entity-row.js` writes one on every `update({ label })`, so the folder row removes it after each update. A header toggle takes its visible word as name (`createProxyButton`), and its tooltip is the description.
- **Why:** The name lacks the visible text, and axe reports `label-content-name-mismatch` (WCAG 2.5.3).
- **Guard:** partial: `tests/unit/lists/sillybunny-folder-row.test.js` (the name is the visible name and count), `tests/e2e/dialogs/dialogs-accessibility.e2e.js` (`structure: … (Label in Name)`); the editors' detail pages are not scanned

## A row that shows its label is named by its content

- **Rule:** A row that shows its label beside its value, as the Backend row of Sampling and Presets does, has no `aria-label`. Its content names it, so the name follows the value.
- **Why:** axe joins the row's spans with no space between them, so no `<label>: <value>` name holds that text, and `label-content-name-mismatch` fails.
- **Guard:** `tests/unit/settings/backend-section-header.test.js` (no `aria-label`), `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (`Sampling Backend row follows the active backend for every backend`)

## Names of title buttons and choice buttons

- **Rule:** Name a button that shows a title or a choice with that text first. `nameTitleButton()` in `list-header.js` gives `<title> <subtitle>, <label>`. The prompt editor names a template property `Position: <choice>`.
- **Why:** The axe rule `label-content-name-mismatch` (Label in Name) fails a button whose name lacks its visible text.
- **Guard:** `tests/unit/lists/sillybunny-list-header.test.js` (`aria-label` of the title button), `tests/e2e/editors/world-info-editor.e2e.js` (name and visible text of the book switcher), `tests/unit/editors/sillybunny-prompt-editor-templates.test.js` (`Position: …` names)

## A badge needs a name that holds its digits

- **Rule:** Name the button by its count (`Chat Mode: Roleplay (Ctrl+M), 3 Unread` in `aria-label` and `title`), and set the badge `aria-hidden` there. On a menu item the badge is `role="img"` with the name as its label.
- **Why:** An `aria-label` replaces the content, and a name that lacks the visible digits fails axe `label-content-name-mismatch`.
- **Guard:** partial: `tests/e2e/conversation/conversation-mode-badge.e2e.js` (button and menu item are found by name with the count); axe is not run in it.

## Role of a row that holds controls

- **Rule:** A row that holds a control is a `listitem`, never `role="button"` over a nested control. `createEntityRow` gives a `navigate` row `role="listitem"` and `tabIndex=0`; callers set neither. A list has `role="list"` only while it has rows.
- **Why:** axe reports `nested-interactive`, `aria-required-children` and `label-content-name-mismatch`.
- **Guard:** partial: `tests/audit/surface-audit.e2e.js` runs axe on every registered surface and fails on a violation that `tests/support/fixtures/axe-baseline.json` does not hold; an unregistered list is not scanned

## Entity rows need a list parent

- **Rule:** An entity row has `role="listitem"`. Put it inside a `role="list"` element, as `page-kit.js`, `pages/general.js` and `pages/shared.js` do. Media cells are `listitem` wrappers around their buttons. Headings in the window are `h3` under the dialog's `h2`.
- **Why:** The axe check reports `aria-required-parent` (critical) for a row with no list around it.
- **Guard:** partial: the surface audit `chat.conversation.details` (`tests/support/helpers/surfaces/chat.js`) runs axe. It is not a unit test.

## Hidden element in a description

- **Rule:** When a display mode hides text that an `aria-describedby` or `aria-labelledby` names, rebuild the attribute. `describeTiles()` in `public/scripts/sillybunny-home/tiles-view.js` does this for Home tiles.
- **Why:** Name and description computation includes a hidden element that the attribute names directly, so the hidden line stays in the description.
- **Guard:** partial: `tests/e2e/home/home-layout.e2e.js` (accessible description of each tile in Full and Compact) covers Home tiles only.

## Name of an expanded editor

- **Rule:** A field with an `.editor_maximize` button needs a title source: a `label[for]`, an `h4` or `.ds-field-header` around the button, or a `.ds-pref-group-heading` in its `.ds-pref-group-header`. The handler in `public/scripts/chats.js` uses it as the Window title and as the text area's `aria-label`.
- **Why:** Without a source, the expanded Window has no title and the text area has no accessible name.
- **Guard:** partial: `tests/e2e/dialogs/window-content-dialogs.e2e.js` (the description text area is named like the Window title); axe runs on the `field-expanded` states of the registered editors (`tests/support/helpers/surfaces/editor.js`).
