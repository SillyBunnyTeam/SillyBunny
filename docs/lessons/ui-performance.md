# UI hot paths, long lists and containment

**Read this when you change:** `public/scripts/sillybunny-motion.js`, `public/scripts/sillybunny-sheet.js`, `public/scripts/browser-fixes.js`, `public/scripts/sillybunny-editor/session.js`, `public/scripts/sillybunny-message-actions.js`, `public/scripts/sillybunny-editor/list-shell.js`, `public/scripts/sillybunny-editor/picker.js`, `public/scripts/sillybunny-editor/lazy-image.js`, `public/scripts/sillybunny-editor/page-motion.js`, `public/scripts/sillybunny-extension-actions.js`, `public/scripts/sillybunny-home/assistant-picker.js`, `public/css/**`, `public/style.css`.

## Layout reads in hot paths

- **Rule:** In a `MutationObserver` callback, a resize tick, a `focusout` handler or a transition frame, do not call `getComputedStyle()`, append a probe element or rewrite an empty inline style. Read cached metrics (`resolveCssLengthPx()`), batch reads before writes (`finishClose()` in `sillybunny-sheet.js`), and reconcile class changes on the next frame.
- **Why:** Each call forces a style and layout flush on every tick, and a phone drops frames.
- **Guard:** partial: `tests/unit/mobile/side-panel-dock-smoothness.test.js` (`resolveCssLengthPx()`, dock resize ticks), `tests/unit/lists/sillybunny-roving-focus.test.js` (no `getComputedStyle()` in the mutation sync), `tests/unit/mobile/browser-fixes-viewport.test.js` (`focusout` leaves empty inline styles alone)

## A layout read between a write and its undo

- **Rule:** Do the layout reads of a pass before writes that the pass later undoes. `layoutExpandedRows()` in `public/scripts/sillybunny-message-actions.js` reads which actions show before it removes and re-adds the dividers.
- **Why:** A read between them lays out the half-done state. If that state is shorter at the bottom of a scroller, the browser lowers `scrollTop` and keeps it lower after the undo, so the content jumps.
- **Guard:** partial: `tests/foundation/message-actions.e2e.js` (`a pointer that enters a message keeps the chat at its bottom while Expand Message Actions is on`) covers the action row only.

## Animation that does not change layout

- **Rule:** Animate drawers, expanders, trays and sheets with `transform` and `opacity`, not `height`. Set `will-change` only for the length of a transition, through `promoteTransitionClass()` in `sillybunny-motion.js`. Keep `.ds-select-row__native` at `contain: strict; content-visibility: hidden` so that hundreds of hidden `<option>` nodes are not restyled on each tap.
- **Why:** An animated height forces layout on each frame, and a stalled picker or sheet drops to a few FPS under CPU throttling.
- **Guard:** partial: `tests/unit/settings/sillybunny-motion.test.js` (`promoteTransitionClass()`), `scripts/check-frontend-budgets.js` (counts `will-change` and `backdrop-filter`); `tests/e2e/home/welcome-transitions.e2e.js` (the surface animates only its clip and edge strips); `tests/foundation/shared-ui.e2e.js` (the native select rule); other animations are untested

## A size container whose width animates

- **Rule:** An element whose width animates is no size container (`container-type`) while it moves, and each rule that queries it has a twin for that time. In the list shell, `data-sliding` turns the sidebar's container off and the twins on.
- **Why:** Firefox restyles every descendant of a size container in each frame in which its width changes, queried or not, so a long list drops frames. Without a twin, narrow rows wrap.
- **Guard:** partial: `tests/unit/lists/list-sidebar-slide-rules.test.js` (a twin for each sidebar rule), `tests/e2e/lists/list-editor-slide-work.e2e.js` (container and row form), `tests/unit/lists/sillybunny-list-editor.test.js` (`sliding mark`); no test finds another container whose width animates.

## No permanent pollers

- **Rule:** Do not start a `setInterval` poller. Use lifecycle events, or a one-shot or scoped `MutationObserver` that disconnects when its targets exist. Re-read settings on the app events (`SETTINGS_UPDATED`, `SETTINGS_LOADED`, `EXTENSION_SETTINGS_LOADED`, `OAI_PRESET_CHANGED_AFTER`, `CHAT_CHANGED`) and not on a timer.
- **Why:** A timer wakes an idle page, and on a phone it keeps the CPU busy behind open Settings.
- **Guard:** partial: `tests/unit/extensions/interval-pollers-removed.test.js` ("zero setInterval pollers remain"; BunnyPresetTools, ChatCompletionTabs and the `extensions.js` menu watcher only), `tests/e2e/settings/frontend-performance.e2e.js` (idle recalculation and DOM mutations behind Settings)

## Draft backups follow edits

- **Rule:** An editor edit path reports its edit through `session.changed()` in `public/scripts/sillybunny-editor/session.js`. The session arms a one-shot draft timer only then. An edit path that skips `changed()` is backed up only on `pagehide` or when the page is hidden.
- **Why:** A session with no edits must schedule no timer, and an edit that is never reported is backed up late.
- **Guard:** partial: `tests/unit/editors/editor-session-draft-timers.test.js` ("session.js schedules zero intervals when clean"), `tests/unit/editors/character-editor-draft-persistence.test.js`; no test checks that each editor calls `changed()`

## Observers that write what they observe

- **Rule:** A `MutationObserver` callback that writes the classes or styles its own observer watches writes only when the value changes, reuses measured widths, and calls `takeRecords()` after the pass. `updateRowBatch()` in `public/scripts/sillybunny-extension-actions.js` does this.
- **Why:** Hiding a crowded action changes its measured width to zero. Repeated writes then loop on their own mutations and block the main thread.
- **Guard:** partial: `tests/unit/extensions/sillybunny-extension-actions.test.js` (one pass wakes the observer once, which `takeRecords()` secures), `tests/e2e/extensions/extensions-row-actions.e2e.js` (the row layout); a write of an unchanged value is not checked.

## No DOM writes while pages slide

- **Rule:** Code that belongs to a dialog page, such as the art player, makes no DOM insertion, inline style write or `hidden` change while the surface has `is-paging`. Test `isPageMotionRunning()`, defer the write with `afterPageMotion()` (`page-motion.js`), and read layout before you write.
- **Why:** Where a `:has()` rule reaches the document, each such write restyles the whole document and the slide drops frames.
- **Guard:** partial: `tests/e2e/home/welcome-slide-restyles.e2e.js` (a `MutationObserver` over four Welcome slides), `tests/unit/dialogs/sillybunny-page-motion.test.js`; no other dialog is watched.

## `:has()` rooted at the document

- **Rule:** Do not root a `:has()` rule at `body`, `html` or `:root`, and do not match a button through an attribute selector inside one. Use a sibling `~` selector from a body-level node, or a marker that script sets (`markButtons()` in `sillybunny-toast-form.js` does).
- **Why:** Each DOM insertion or attribute write then restyles the whole document, and streaming in a long chat slows to seconds per round.
- **Guard:** partial: `tests/unit/settings/css-has-scope.test.js` (the stylesheets and the strings of every script; allows no document-wide rule), `tests/e2e/settings/has-scope.e2e.js`, `tests/unit/dialogs/toast-sheet-css.test.js` (no toast rule matches a button through `:has()`)

## Render skipping on the chat column

- **Rule:** Never set `content-visibility: hidden` on `#sheld`, `#chat`, `html`, `body` or `#sb-settings-page`. Do not use `contain: layout` on `#sheld` either, because it makes `#sheld` the containing block of its fixed descendants, such as the conversation drag ghost.
- **Why:** Chromium keeps `content-visibility: hidden` in the computed style after the rule stops matching, so the chat stays frozen or blank after the settings page closes.
- **Guard:** `tests/unit/settings/css-diet.test.js` (the subject of each selector, at any depth), `tests/e2e/chat/chat-scroll-regressions.e2e.js` (`chat under the settings page`)

## A scroll anchor on a message that is skipped

- **Rule:** Take a scroll anchor with `captureVisibleMessageAnchor()` in `public/scripts/chat-render-lifecycle/anchor.js`, which passes over a message whose content `content-visibility: auto` skips. Do not pick the first message whose box meets the viewport.
- **Why:** Safari and Firefox render a skipped message once it is inside the viewport, at a new height. Holding its own top still compensates nothing, so the message being read jumps by the growth.
- **Guard:** `tests/unit/chat/chat-render-lifecycle-anchor.test.js`, `tests/e2e/chat/chat-scroll-regressions.e2e.js`

## Containment on an ancestor of fixed sheets

- **Rule:** Give `#form_sheld`, or any ancestor of a fixed menu sheet, a `container` or `contain: layout` only while `data-sb-mobile-ui-mode` is not `mobile`. The rule at `public/css/sillybunny-tabs.css` for `container: sb-composer / inline-size` states that condition.
- **Why:** Layout containment makes the ancestor the containing block of its fixed descendants, so the menu sheets stop sticking to the viewport.
- **Guard:** `tests/e2e/mobile/mobile-shell-smoke.e2e.js` (`the composer is no container and has no layout containment, so a fixed menu sheet keeps the viewport`, in Chromium; WebKit unchecked). A containment on an ancestor of the composer is not checked.

## Containment above a sortable list

- **Rule:** A jQuery UI sortable list inside a box with `contain: layout` (`.ds-pref-group`) is `position: relative`, as `.ds-pref-group .ui-sortable` in `public/css/sillybunny-tabs.css` makes it. Add no other layout-contained box between a sortable list and its positioned ancestor.
- **Why:** jQuery UI places the lifted row from the nearest positioned ancestor, but the contained box is the containing block, so the row is drawn away from the pointer by the distance between the two.
- **Guard:** `tests/e2e/lists/sortable-keys.e2e.js` (`a dragged sampler order row at …`, `a dragged logit bias row at …`: the lifted row's distance from the pointer, in Chromium, WebKit and Firefox)

## Writes inside a long list

- **Rule:** In a list with hundreds of rows, hide rows with a class (`setHidden()` in `picker.js`) and write an existing text node's `data`. Do not insert nodes, set `hidden` or an inline `display`, or set `textContent` per row. Write the scroll position before rows change.
- **Why:** The app has hundreds of `:has()` rules, so each such write restyles the document and a keystroke stalls the page.
- **Guard:** partial: `tests/unit/dialogs/sillybunny-picker-scale.test.js` (`filtering and clearing the search change attributes and no node of the tree`), for the picker only; `tests/e2e/conversation/conversation-picker-scale.e2e.js` (rows and elements inserted, style recalculations and layouts of each step; times only with `SILLYBUNNY_PICKER_BUDGETS=1`)

## Detached avatar images

- **Rule:** Build a list avatar with `createLazyImage()`, which sets `loading`, then `decoding`, then `src`. Use the small thumbnail (`getMobileThumbnailUrl('avatar', file)`) for a 28 px picture.
- **Why:** A detached `img` that gets `src` first is fetched at once: a rebuild of a long picker requested every card.
- **Guard:** partial: `tests/unit/editors/sillybunny-lazy-image.test.js` (`every picker and avatar helper that builds a detached image uses it` lists the files; a new file is not found)

## Lazy lists are read from data, not from the DOM

- **Rule:** Code that needs the backgrounds (`/bg`, its enum, Auto-select, the replacement after a delete) reads `getBackgroundTargets()` or the cached server list. It never reads `.bg_example` nodes or `#background_template`.
- **Why:** A closed folder builds no thumbnails, so a DOM read returns an incomplete list or the template.
- **Guard:** none: no test runs those commands with a closed folder

## Long boxed lists

- **Rule:** Build a boxed list of hundreds of rows in growing chunks, as `assistant-picker.js` does: the first rows, and those down to the selected one, before the window opens, then one growing chunk per frame, never above the focused row. Filter late rows against the search.
- **Why:** Each append restyles and lays out the rows already in the list, so one large insertion blocks the first paint.
- **Guard:** partial: `tests/unit/home/sillybunny-assistant-picker.test.js` (`a library with many characters`: order, few frames, a cap per frame, search over unbuilt rows) covers that picker only.

## The size estimate of a skipped row

- **Rule:** Give each kind of row that `content-visibility: auto` skips its own `contain-intrinsic-size`, equal to its content box when drawn, as `.sb-character-list__rows` does for characters and for groups.
- **Why:** WebKit and Firefox have no scroll anchoring, so a row drawn at another height moves the content below it, even between the press and the release of a click.
- **Guard:** partial: `tests/e2e/lists/character-list.e2e.js` (`shared lists activate chats and pencil/Back preserves the origin`, in WebKit), for the group rows only
