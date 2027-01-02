# Upstream Touch Ledger

This ledger records every change that SillyBunny made to a file that comes from upstream SillyTavern. At an upstream sync, an entry says what must survive in each file, why, and which tests prove it.

To find the entries for a file, search this document for its path. Every entry names its upstream files in the File field.

## Rules

- Add or update an entry whenever an upstream-origin file changes for SillyBunny behaviour, and mark the change in the file with a `SillyBunny:` comment.
- Fill in every field when you write the entry. A person or an agent writes the Divergence reason, the Rollback path and the Owner from the change itself: the `SillyBunny:` comment, the difference from upstream and the tests. Do not leave a placeholder.
- An entry says what must survive a merge. It does not explain how a feature works inside SillyBunny's own modules.
- Validation and Last reviewed hold the latest state only. Git keeps the history.
- Do not use the ledger to justify broad inline fork logic. Move the behaviour behind a SillyBunny module, and keep the upstream-origin file as a thin adapter.
- When a seam takes over a divergence, update the entry. Do not leave stale notes.
- Every named path must exist. A file that SillyBunny removed says "deleted" in its bracket.
- `tests/unit/ci/upstream-touch-ledger-format.test.js` checks the fields, their order, the word limits and the paths.

## Entry Template

| Field | Value |
| --- | --- |
| File | Every upstream-origin file that the entry changes, as a path, with the function, selector or block that carries the change in brackets. |
| Area | The part of the product. At most 15 words. |
| Divergence reason | Why SillyBunny must differ from upstream here. At most 50 words. |
| Target seam | The SillyBunny modules that own the behaviour; `planned:` and the module in words for a module a planned change creates (a path only once it exists); `none: permanent hook` and the reason in brackets for a hook that stays in the upstream file; or `none yet` with the open question. At most 40 words. |
| Adapter shape | What is in each upstream file because of this entry, so that a person can restore it after a conflict. At most 100 words, and 20 more for each upstream file after the fifth. |
| Protecting tests | The tests that fail when the divergence is lost: at most ten paths, with a few words each. At most 80 words. |
| Validation | The latest validation: its date and its commands or checks. At most 30 words. |
| Rollback path | How to take the divergence out safely. At most 50 words. |
| Last reviewed | One date and one reference. At most 12 words. |
| Owner | The person or role that keeps the entry current. |

An entry may go over a limit only when a person at a sync needs the detail. `tests/support/fixtures/upstream-touch-ledger-long-cells.json` lists those cells, and a listed cell may shrink but not grow.

## Active Entries

### `public/script.js` - reasoning token metadata and agent-change control

| Field | Value |
| --- | --- |
| File | `public/script.js` [import of `updateReasoningTokenDisplay()`; `updateMessageMetaBadges()` calls it] |
| Area | Roleplay message reasoning token count and agent-change button. |
| Divergence reason | The message renderer is upstream-owned, so it delegates this SillyBunny display to a SillyBunny module; SillyBunny replaces the decorative v1.x token pill and the undersized agent-change button with the chat shell's flat styling. |
| Target seam | `public/scripts/reasoning-token-accounting.js` (`updateReasoningTokenDisplay`); `public/css/sillybunny-theme/150-bubbles-and-reasoning.css`; `public/css/sillybunny-chat-styles.css` (metadata lists of Echo, Whisper, Hush and Tide). |
| Adapter shape | `script.js` imports `updateReasoningTokenDisplay()` with the other accounting helpers and calls it in `updateMessageMetaBadges()`. Theme part 150 styles the count, the agent-change button and the reasoning chevron states. |
| Protecting tests | `tests/unit/chat/reasoning-token-display.test.js` (placement, name and tooltip, shown swipe, long counts, stream updates); `tests/e2e/chat/reasoning-token-count.e2e.js` (a six-digit count shows whole in its column in every chat style at 1440 and 390); `tests/e2e/extensions/in-chat-agents-windows.e2e.js` (the button opens its window). |
| Validation | 2026-12-22: lint, cache keys, budgets, design rules, contracts, copy placeholders, 25 related unit suites, and reasoning, metadata, chat-style and agent-window e2e specs. |
| Rollback path | Remove the marked import and call in `script.js`, and remove `updateReasoningTokenDisplay()`, its rules in theme part 150 and `sillybunny-chat-styles.css`, its tests and this entry. |
| Last reviewed | 2026-12-22, PR #1200 review. |
| Owner | UI shell and message rendering integrator. |

### `src/endpoints/image-metadata.js` - atomic index replacement on Windows

| Field | Value |
| --- | --- |
| File | `src/endpoints/image-metadata.js` [`writeMetadataIndex()`] |
| Area | Background image metadata and folder assignments. |
| Divergence reason | On Windows, a rename cannot replace a file that another handle holds open. The index's readers take no lock, and a scanner can also hold the file. The background queue has already removed the batch, so a failed replacement loses its hashes until another listing. |
| Target seam | `withWindowsRenameRetry()` in `src/import-partial-files.js`. |
| Adapter shape | Wrap only `writeFileAtomic()` inside the index lock. Each retry uses the same serialised index without decoding images again. Propagate the last error. |
| Protecting tests | `tests/unit/data/image-metadata-windows-retry.test.js` (a rename refused once and every time; on Windows, a real reader that holds the index); `tests/unit/data/import-partial-files.test.js` (`withWindowsRenameRetry()`: Windows only, rename errors and errors without a `syscall`, four attempts). |
| Validation | 2026-12-19: `image-metadata-windows-retry`, `import-partial-files` and `users-backup-zip-failures` unit tests on Windows and Linux; Windows-only cases run in CI's Windows unit job; a router stress run on Bun and Node.js. |
| Rollback path | Restore the direct atomic write and remove the retry import. Keep the index lock and the ZIP import retries. No data migration is needed. |
| Last reviewed | 2026-12-19, PR #1182. |
| Owner | Chat and media integrator. |

### `public/script.js`, `public/scripts/reasoning.js`, and `public/index.html` - mobile inline message edit framing and Android Back dismissal

| Field | Value |
| --- | --- |
| File | `public/script.js` [`applyChatMessageResizeAction`; `messageEdit`, `messageEditCancel`, `messageEditDone`; `Escape` keydown focus guard]; `public/scripts/reasoning.js` [`.mes_reasoning_edit`, `.mes_reasoning_edit_done`, `.mes_reasoning_edit_cancel`, `.mes_reasoning_delete` handlers]; `public/index.html` [cache key of `sillybunny-mobile-navigation.css`] |
| Area | Mobile inline message editing, keyboard scroll framing and Android Back dismissal. |
| Divergence reason | On mobile, the keyboard and the composer hide the textarea of an inline edit, and upstream's scroll restore undoes any framing. SillyBunny hides the composer during an edit, frames the editor across keyboard resizes and dismisses it on Android Back. Desktop is unchanged. |
| Target seam | `public/scripts/sillybunny-mobile-message-edit.js` (`beginInlineMessageEdit`, `endInlineMessageEdit`, `shouldFrameInlineMessageEditor`); `public/scripts/sillybunny-android-bridge.js` (`resolveTopmostBackTarget`, `INLINE_EDIT_BACK_DISMISS_SYMBOL`). |
| Adapter shape | `script.js` and `reasoning.js` import `sillybunny-mobile-message-edit.js`. `applyChatMessageResizeAction` skips anchor restoration for the edited block on mobile. `messageEdit` calls `beginInlineMessageEdit(...)` in place of the mobile `restoreChatScroll()`; cancel and done call `endInlineMessageEdit('roleplay')`. The `Escape` refocus of `#send_textarea` sits behind `!avoidsAutoTextFocus()`. `reasoning.js` repeats the begin and end calls around `.reasoning_edit_textarea`. |
| Protecting tests | `tests/unit/mobile/sillybunny-mobile-message-edit.test.js` (seam logic); `tests/unit/android/android-host-bridge.test.js` (Back dismissal); `tests/e2e/mobile/mobile-message-edit.e2e.js` (framing, composer hidden); `tests/e2e/chat/chat-scroll-regressions.e2e.js` (scroll anchors); `tests/unit/ci/mobile-css-budgets.test.js` (mobile CSS limits); `tests/unit/ci/audit-design-rules.test.js`; `tests/unit/settings/css-has-scope.test.js` (`:has()` scope). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked imports and calls in `script.js` and `reasoning.js` (`restoreChatScroll()` and the unguarded `Escape` focus return). Remove the editor wiring in `sillybunny-conversation/generation.js`, the `inline-message-edit` priority in `sillybunny-android-bridge.js`, the mobile edit rules in `sillybunny-mobile-navigation.css` and `sillybunny-conversation.css`, the seam file and its tests. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and mobile integrator. |

### `public/script.js`, `public/scripts/popup.js`, `public/scripts/PromptManager.js`, `public/scripts/swipe-picker.js`, `public/scripts/power-user.js`, and `public/scripts/system-messages.js` - coarse-pointer manual text focus

| Field | Value |
| --- | --- |
| File | `public/script.js` [`getChat`, `getTemporaryChat`, `displayPastChats`, `callPopup`, `initCharacterSearch` (`focusForTyping`), composer action click handler, `focusUiSurface`, `select_selected_character`, `select_rm_create`, `getChatResult`, `userFocusedFieldDuringLoad`]; `public/scripts/popup.js` [custom input `[autofocus]`, `show()`, `closeListener`, `setAutoFocus`, `popup.lastFocus` restore]; `public/scripts/PromptManager.js` [delayed textarea focus]; `public/scripts/swipe-picker.js` [`swipeIdInput` focus and `[autofocus]`]; `public/scripts/power-user.js` [`#custom_css_ai_instruction` focus]; `public/scripts/system-messages.js` [slash-command and macro browser search focus] |
| Area | Mobile virtual-keyboard focus during screen, tab, dialog and chat transitions. |
| Divergence reason | Upstream focuses text inputs and sets `autofocus` when it opens dialogs, chats and search panes, which opens the virtual keyboard on coarse-pointer devices. SillyBunny skips automatic text focus there, keeps desktop auto-focus, focuses when the tap asks to type, and leaves a field the user focused during a chat load. |
| Target seam | `public/scripts/sillybunny-editor/touch-focus.js` (`avoidsAutoTextFocus`, `isCoarseTouchDevice`, `shouldSkipAutoFocus`, `showModalWithoutTextAutoFocus`, `blurActiveTextEntry`, `focusForTyping`, `focusOnlyTextEntry`, `createFieldFocusWatch`). |
| Adapter shape | Each focus site imports a guard from `touch-focus.js` and skips automatic text focus when `avoidsAutoTextFocus()` is true (unlocking after a physical key press while no on-screen keyboard is open, reverting on touch). `popup.js` runs `showModalWithoutTextAutoFocus` in `show()` and `closeListener`, and `focusOnlyTextEntry` for `POPUP_TYPE.INPUT`. `initCharacterSearch` calls `focusForTyping`. `focusUiSurface` takes `endOfLoad`, passed from `getChatResult` and `getTemporaryChat` through `select_selected_character` and `select_rm_create`. The delayed autofocus of `getChat` and `getTemporaryChat` reads the lock at load and again when its timer fires, so a physical key pressed during the wait does not pull the focus to the message box. Every hunk carries a `SillyBunny:` marker. |
| Protecting tests | `tests/unit/mobile/sillybunny-touch-focus.test.js` (guards); `tests/e2e/mobile/mobile-touch-autofocus.e2e.js` (no auto focus on touch); `tests/e2e/mobile/mobile-intent-focus.e2e.js` (tap-to-type focus, focus kept during a chat load); `tests/unit/chat/temporary-chat-navigation.test.js`; `tests/unit/chat/temporary-chat-seams.test.js`; `tests/e2e/lists/character-folders.e2e.js`; `tests/e2e/dialogs/swipe-picker.e2e.js`; `tests/unit/dialogs/sillybunny-dialog.test.js`; `tests/e2e/dialogs/colour-picker-dismissal.e2e.js`; `tests/e2e/chat/roleplay-composer-visibility.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked guards and imports in the six files; direct `showModal()`, `autofocus` and `.focus()` calls return. Revert the touch-focus assertions in `tests/unit/chat/temporary-chat-navigation.test.js` and `tests/e2e/lists/character-folders.e2e.js`; delete `tests/e2e/mobile/mobile-touch-autofocus.e2e.js`. Tap-to-type alone: restore `if (newVisibility && !avoidsAutoTextFocus()) searchInput.trigger('focus');` in `initCharacterSearch`; delete the `focusOnlyTextEntry` line in `Popup#show()`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and mobile integrator. |

### `public/script.js` - the editor of a selected character keeps its fields

| Field | Value |
| --- | --- |
| File | `public/script.js` [`select_selected_character()` passes `resetForm: false`; `select_rm_create()`: `resetForm` option, its two guards and the early return; `getCharacters({ preserveEditor })`; `switchMenu` of `getChat()` and `getChatResult()`] |
| Area | Character editor: opening the editor of a selected character. |
| Divergence reason | Upstream's `select_selected_character()` runs all of `select_rm_create()`, which writes the empty create defaults into the editor fields. In SillyBunny that left the definitions of a selected character empty (#423). A library refresh after a save must not reopen the card over values the user still edits. |
| Target seam | `none: permanent hook` (an option of an upstream function). |
| Adapter shape | `select_rm_create()` takes `resetForm` (default `true`). With `false` it sets no create menu type, loads no create avatar and writes no create defaults: it hides the create-only controls, moves the focus to the right panel with `focusUiSurface()` and returns. `select_selected_character()` calls it with `resetForm: false`. A `SillyBunny:` line in the JSDoc of each function states the divergence. `getCharacters({ preserveEditor: true })` does not reselect the card after a receipt-owned creation. `getChat()` passes the caller's `switchMenu` through `getChatResult()` to `select_selected_character()`. |
| Protecting tests | `tests/unit/lists/sillybunny-character-list-script.test.js` (a library refresh keeps the editor only when asked); `tests/unit/settings/sillybunny-character-shell-performance.test.js` (`switchMenu`); no test checks that selecting a character keeps its fields; `tests/e2e/editors/character-editor-rendering.e2e.js` opens the editor through `select_selected_character()` and checks its previews. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Drop the `resetForm` option, its guards and the early return from `select_rm_create()`, call it with `{ switchMenu }` in `select_selected_character()`, and remove the two `SillyBunny:` JSDoc lines. Drop `preserveEditor` and the `switchMenu` pass-through. Selected characters then show empty definitions again. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js` - character source link handling

| Field | Value |
| --- | --- |
| File | `public/script.js` [`character_source` menu case] |
| Area | Open Source action in the character editor. |
| Divergence reason | SillyBunny keeps its translated Open button label in the upstream confirmation popup. |
| Target seam | `character_source` menu case in `public/script.js` (upstream hook). |
| Adapter shape | Open Source accepts only HTTP and HTTPS URLs and escapes the host and href in popup HTML. The translated affirmative label stays under a `SillyBunny:` marker. |
| Protecting tests | `tests/e2e/editors/character-source.e2e.js` (scheme, popup text and open URL). |
| Validation | 2026-12-21: character-source browser spec, root and tests lint, frontend budgets and server types passed. |
| Rollback path | Restore source interpolation and remove the scheme, popup text and open URL assertions. No stored data changes. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.1 security fixes |
| Owner | UI shell and security integrator. |

### `public/script.js` and `public/scripts/group-chats.js` - a failed chat open closes the chat without a page reload

| Field | Value |
| --- | --- |
| File | `public/script.js` [`getChat()` (both failure paths, `undefined` from every stale exit), `closeChatAfterLoadError()`, `beginChatName()`, `endChatName()` and `restoreChatNameAfterFailedOpen()` in `openCharacterChat()` and `doNewChat()`]; `public/scripts/group-chats.js` [`closeChatAfterLoadError` import; `getGroupChat()` failure path]; `public/scripts/welcome-screen.js` [`openRecentCharacterChat()`, `openRecentGroupChat()`] |
| Area | Opening a chat whose file cannot be read, or that a newer open overtakes. |
| Divergence reason | Upstream's `reloadAfterChatLoadError()` shows a modal and reloads the page, and its promise never settles. Then `selectCharacterById()` and `openGroupById()` never return, and the Characters list cannot reopen. SillyBunny shows a toast, closes the chat and returns `false`. A load that a newer one overtook returns `undefined`, so its caller restores nothing. |
| Target seam | `none: permanent hook` (the failure branches of the upstream load functions). |
| Adapter shape | A current failed load in `getChat()` and `getGroupChat()` returns `closeChatAfterLoadError(error)`; `getGroupChat()` calls `resetSelectedGroup()` first. It toasts, deselects the character before `clearChat({ clearData: true })`, keeps `isChatLoading` true and emits `CHAT_CHANGED`. `reloadAfterChatLoadError()` stays for the chat-list failure and `newChat` refusals. A stale load returns `undefined`. `openCharacterChat()` and `doNewChat()` give the earlier chat name back only on `false`, and only while the card still names that chat (`restoreChatNameAfterFailedOpen()`). `beginChatName()` keeps the name before an open in progress. Home warns about a false open only while the open chat is unchanged. |
| Protecting tests | `tests/unit/chat/chat-integrity-save-queue.test.js` (failed open: false, nothing selected, saves refused); `tests/unit/chat/chat-open-overtaken.test.js` (an overtaken open, also of the same chat, keeps the newer chat name and records it once; a failed open restores); `tests/unit/chat/group-chats-failure-guards.test.js` (failed group open); `tests/e2e/lists/character-list.e2e.js` (failed loading keeps the list open; delayed failure keeps newer navigation); `tests/e2e/extensions/sillybunny-chats-archive.e2e.js` (Open chat failure). |
| Validation | 2026-12-22: root and tests lint; `unit/chat`, `unit/conversation`; a throwaway browser spec of an overtaken open; `e2e/chat` open and switch specs. |
| Rollback path | Call `reloadAfterChatLoadError(error)` again in the three failure branches and remove `closeChatAfterLoadError()` and its import. The Characters list then stays closed after a failed open, until the page reloads. Removing `restoreChatNameAfterFailedOpen()` lets an overtaken open name the wrong chat file. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync review |
| Owner | Chat and media integrator. |

### `public/script.js` - the focus step of a surface waits for an inert ancestor

| Field | Value |
| --- | --- |
| File | `public/script.js` [`focusUiSurface` (the `focusWhenNotInert` call), `focusWhenNotInert`] |
| Area | Keyboard focus into the character and group editor of the settings page. |
| Divergence reason | The settings body is inert while its stylesheet loads, and an inert ancestor refuses `focus()`. Upstream has no such hold, so its single focus step never meets one. |
| Target seam | None. The helper is local to `focusUiSurface` and has no other caller. |
| Adapter shape | `focusUiSurface` reads the active element, calls `focus()`, then calls `focusWhenNotInert(target, origin)`. The helper watches the `inert` attribute of the ancestor that refused, and focuses the target again once no ancestor is inert, if the focus is still on the origin or the page body. |
| Protecting tests | `tests/e2e/mobile/expanded-editor-touch.e2e.js` (WebKit, touch); `tests/e2e/dialogs/window-content-dialogs.e2e.js` (the maximized editor and Creator's Notes, in WebKit). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete `focusWhenNotInert` and its call in `focusUiSurface`; the focus step then runs once and an inert settings body drops it. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and mobile integrator. |

### `public/script.js` - Send keeps the keyboard on touch, and plain keyboard hints for key fields

| Field | Value |
| --- | --- |
| File | `public/script.js` [`mousedown` listener on `#send_but` calling `keepTextareaFocusOnPress`; `initKeyboardHints` import and call after `adoptUpstreamSortables()`] |
| Area | Composer focus and on-screen keyboard behaviour on touch devices. |
| Divergence reason | `#send_but` cannot take focus, so on Android a tap blurs the composer and closes the keyboard after each message. Upstream key, URL and code inputs carry only `autocomplete="off"`, so a phone keyboard capitalises them, suggests words and may learn an API key. |
| Target seam | `keepTextareaFocusOnPress` in `public/scripts/mobile-send-button.js`; `isCoarseTouchDevice` in `public/scripts/sillybunny-editor/touch-focus.js`; `public/scripts/sillybunny-keyboard-hints.js`. |
| Adapter shape | One marked `mousedown` listener on `#send_but` (passing `{ isTouchDevice: isCoarseTouchDevice }`), and one marked import with one `initKeyboardHints()` call. The logic lives in the SillyBunny modules. |
| Protecting tests | `tests/unit/mobile/mobile-send-button.test.js` (Send focus handling); `tests/unit/settings/sillybunny-keyboard-hints.test.js` (key field hints); `tests/e2e/mobile/mobile-intent-focus.e2e.js`; `tests/e2e/chat/roleplay-composer-visibility.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the `mousedown` listener, the `initKeyboardHints` import and its call in `public/script.js`. Remove `keepTextareaFocusOnPress` from `mobile-send-button.js` and its use in `public/scripts/sillybunny-conversation/chrome.js`. Delete `sillybunny-keyboard-hints.js` and its test. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and mobile integrator. |

### `public/style.css`, `public/css/streaming-display.css`, `public/scripts/dynamic-styles.js`, `public/scripts/power-user.js` and `public/index.html` - Settings style-recalc diet, idle theme blur and batched dynamic focus styles

| Field | Value |
| --- | --- |
| File | `public/style.css` [`:root` `interpolate-size` rule removed; `body.sb-drawer-maximized #top-settings-holder` and `body.sb-drawer-open #top-settings-holder` replace two `body:has(.drawer-content...)` selectors; `streaming-display.css` `@import` cache key; `body.sb-theme-blur` rule of the blur variables]; `public/scripts/power-user.js` [`sb-theme-blur` class in `applyBlurStrength()`]; `public/css/streaming-display.css` [`backdrop-filter` and `-webkit-backdrop-filter` blur removed on floating streaming panel]; `public/scripts/dynamic-styles.js` [deferred initial scan, batched `<style>` `textContent` flush, skip of hover-free icon and webfont sheets, `<head>` observer with `subtree: false`]; `public/index.html` [cache keys of modified stylesheets] |
| Area | Settings style recalculation, streaming panel and theme blur repaints, and batched dynamic `:focus-visible` styles. |
| Divergence reason | Document-wide `body:has(...)` selectors, `:root { interpolate-size }`, and `backdrop-filter` blur on the streaming panel or at strength 0 trigger expensive style recalculation and per-frame repaints, while `dynamic-styles.js` scans every stylesheet at boot with per-rule `insertRule()`. SillyBunny uses body classes, removes the panel blur, and defers focus-style generation. |
| Target seam | `bindBodyStateClassObservers()` in `public/scripts/sillybunny-tabs.js` (owns `body.sb-drawer-maximized`, `body.sb-drawer-open`, `body.sb-slide-toggle-shown`); the batched `:focus-visible` writer in `public/scripts/dynamic-styles.js`. |
| Adapter shape | Two marked rules in `style.css`; no `interpolate-size` rule; `streaming-display.css` omits `backdrop-filter` blur on the floating streaming panel. `style.css` sets the blur variables only under `body.sb-theme-blur`, which `applyBlurStrength()` sets while Blur Strength is above 0. The deferred, batched flush pipeline in `dynamic-styles.js` keeps `initDynamicStyles()`, `loadStylesheetAsync()`, `prefetchAsset()`, the `data-sb-source-href` handling, and the `#dynamic-styles` and `#dynamic-extension-styles` `<style>` outputs. |
| Protecting tests | `tests/unit/settings/css-has-scope.test.js` (no document-wide `:has()`); `tests/unit/settings/css-diet.test.js`; `tests/unit/settings/shell-boot-diet-and-chat-list-cache.test.js`; `tests/e2e/connections/sillybunny-backend-settings.e2e.js`; `tests/unit/chat/core-message-transparency.test.js` (`sb-theme-blur` class). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the two `body:has(...)` rules and `:root { interpolate-size: allow-keywords }` in `style.css`, restore `-webkit-backdrop-filter` and `backdrop-filter` blur in `streaming-display.css`, and revert the marked blocks in `dynamic-styles.js`. Remove the `sb-theme-blur` rule and toggle. Relax `DOCUMENT_WIDE_HAS_ALLOWED` in `tests/unit/settings/css-has-scope.test.js` and remove `tests/unit/settings/css-diet.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and performance integrator. |

### `public/script.js` and `public/scripts/bookmarks.js` - shared chat-list cache invalidation signal

| Field | Value |
| --- | --- |
| File | `public/script.js` [`importCharacterChat`]; `public/scripts/bookmarks.js` [`createBranch`, `createNewBookmark`] |
| Area | Chat-file list cache invalidation for the Recent Chats sidebar and the bottom chat picker. |
| Divergence reason | These three paths write chat files without `CHAT_CREATED` or a chat switch. SillyBunny caches chat file lists in `sillybunny-tabs.js` to avoid repeated `/api/chats` requests, so each path emits `sb:chat-list-mutated` to clear the cache. |
| Target seam | `bindChatFilesCacheInvalidation()` and `sbChatFilesCache` in `public/scripts/sillybunny-tabs.js`. |
| Adapter shape | One marked `CustomEvent('sb:chat-list-mutated')` dispatch on `window` after each of the three paths writes a chat file. Upstream return values and `eventSource` events are unchanged. |
| Protecting tests | `tests/unit/settings/shell-boot-diet-and-chat-list-cache.test.js` (cache invalidation signal). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the three marked `window.dispatchEvent(new CustomEvent('sb:chat-list-mutated', ...))` calls in `script.js` and `bookmarks.js` and the listeners in `sillybunny-tabs.js` and `sillybunny-mobile-bottom-bar.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and performance integrator. |

### Shared `ViewportCoordinator` subscription in `browser-fixes.js` and `power-user.js`

| Field | Value |
| --- | --- |
| File | `public/scripts/browser-fixes.js` [import of `subscribeViewport`; viewport and orientation listeners]; `public/scripts/power-user.js` [`$(window).on('resize', ...)` in MovingUI replaced by `subscribeMovingUIViewport()`] |
| Area | Viewport resize, `visualViewport` scroll and resize, and orientation change on mobile and desktop. |
| Divergence reason | Upstream registers separate `window` and `visualViewport` listeners in several modules, which repeats layout reads on each viewport event. SillyBunny runs them through one `ViewportCoordinator` that batches them in one animation frame, so the `position = 'fixed'` re-layout of `browser-fixes.js` runs one frame later. |
| Target seam | `public/scripts/viewport-coordinator.js` (`subscribeViewport`); `public/scripts/moving-ui-viewport.js` (`subscribeMovingUIViewport`). |
| Adapter shape | `browser-fixes.js` routes its viewport and orientation listeners through `subscribeViewport()`; the fixed-position re-layout and its edit-focus guard are unchanged, and a rotation still forces it. `power-user.js` calls `subscribeMovingUIViewport()` in place of the `resize` handler. Both are marked `SillyBunny:`. |
| Protecting tests | `tests/unit/mobile/viewport-coordinator-and-tabs-split.test.js`; `tests/unit/mobile/browser-fixes-viewport.test.js`; `tests/unit/mobile/mobile-shell-lifecycle-document-panning.test.js`; `tests/unit/mobile/mobile-keyboard-focused-input-scroll.test.js`; `tests/unit/mobile/mobile-shell-lifecycle-viewport-sync.test.js`; `tests/unit/mobile/moving-ui-viewport.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `subscribeViewport` and `subscribeMovingUIViewport` hunks in `browser-fixes.js` and `power-user.js`. Remove the subscribers in `mobile-shell-lifecycle`, `chat-render-lifecycle/mobile-viewport.js`, `moving-ui-viewport.js` and `sillybunny-tabs.js`, then `viewport-coordinator.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and performance integrator. |

### `public/scripts/backgrounds.js` - O(1) background indexes and keyed thumbnail reconciliation

| Field | Value |
| --- | --- |
| File | `public/scripts/backgrounds.js` [`Map` indexes `systemBackgroundsByFilename`, `systemBackgroundsByUrl`, `thumbnailsByUrl`; thumbnail reconciliation with `DocumentFragment`; `getImageMap` and `getImageByUrl` gallery hooks] |
| Area | Background gallery lookup, highlight tracking, folder thumbnails and re-sort rendering. |
| Divergence reason | Upstream rebuilds every background tile with jQuery `.clone()` and scans the image array linearly on each lookup, which janks with large libraries. SillyBunny keeps O(1) `Map` indexes and reconciles existing tiles in place with `DocumentFragment` batching. |
| Target seam | `public/scripts/sillybunny-background-gallery.js` (`buildBackgroundImageMap`, `reconcileBackgroundGrid`). |
| Adapter shape | The `Map` indexes; flat thumbnail lists reconcile by filename through a `DocumentFragment`, without `.clone()` or full DOM teardown; `getImageMap` and `getImageByUrl` hooks for the gallery. Each hunk is marked `SillyBunny:`. |
| Protecting tests | `tests/unit/lists/large-lists-virtualization.test.js` (indexes and reconciliation); `tests/unit/lists/sillybunny-background-sections.test.js` (gallery sections). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `Map` index and keyed reconciliation hunks in `backgrounds.js` and the gallery hook consumers in `sillybunny-background-gallery.js`. The indexes live in memory only; no background file or metadata changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and performance integrator. |

### Extension row action overflow adapter

| Field | Value |
| --- | --- |
| File | `public/css/extensions-panel.css` [rules that keep action controls trailing, limit title width and hide transport buttons; `.sb-assets-section #assets-connect-button.redOverlayGlow` rule] |
| Area | Extensions manager row layout and action overflow. |
| Divergence reason | Upstream renders every extension action as an inline button, so rows with many actions crowd out the title on narrow screens. SillyBunny keeps the actions at the row end and moves those that do not fit into one overflow menu. |
| Target seam | `public/scripts/sillybunny-extension-actions.js`. |
| Adapter shape | Upstream action buttons and delegated handlers stay in the row. The adapter measures the row, hides crowded inline controls and exposes their clicks through one action menu. One marked rule gives the assets connect glyph the `--sb-warning-fg` ink at full opacity. |
| Protecting tests | `tests/e2e/extensions/extensions-row-actions.e2e.js` (overflow menu); `tests/unit/extensions/extensions-discover.test.js`; `tests/unit/extensions/extensions-disable.test.js`; `tests/unit/extensions/extensions-bundled-third-party.test.js`; `tests/audit/surface-audit.e2e.js` (`settings.customize.extensions` surface). |
| Validation | 2026-10-24: root and `tests/` lint, extension unit specs, `git diff --check`, Chromium e2e at 1440×900 and 390×844. |
| Rollback path | Delete the marked rules in `extensions-panel.css` that keep actions trailing, limit title width and hide the transport buttons. Remove `import './sillybunny-extension-actions.js'` from `public/scripts/sillybunny-tabs.js`. Drop `tests/e2e/extensions/extensions-row-actions.e2e.js`. No data changes. |
| Last reviewed | 2026-11-17, UI polish sweep (task 10.2). |
| Owner | UI overhaul integrator. |

### Extensions manager Window adapter

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js` [Extensions manager popup: dynamic import of `extensions-manager-dialog.js`, `adaptExtensionsManager()` call, `tier: 'window'` and `size: 'fill'` options]; `public/css/extensions-panel.css` [marked manager rules: header actions, boxed list of extension cards] |
| Area | Extensions manager Window header, preference groups and extension rows. |
| Divergence reason | Upstream shows the Extensions manager as a full-screen popup with a sticky toolbar of loose buttons. SillyBunny shows it in the shared Window, with the toolbar actions in header menus and each extension as a preference row, so it scrolls and fits phones like every other pop-out. |
| Target seam | `public/scripts/sillybunny-editor/adapters/extensions-manager-dialog.js` (`adaptExtensionsManager`); `public/css/sillybunny-extensions-manager.css`. |
| Adapter shape | The upstream update, sort, bulk-toggle, restore, row and status handlers stay. `extensions.js` loads the adapter when the Window opens; it moves the existing controls into shared header menus and group suffixes without replacing source nodes, and releases row observers when the Window closes. |
| Protecting tests | `tests/e2e/dialogs/window-tools-dialogs.e2e.js` (manager cases); `tests/e2e/extensions/extensions-row-actions.e2e.js`; `tests/unit/extensions/extensions-discover.test.js`; `tests/unit/extensions/extensions-disable.test.js`; `tests/unit/extensions/extensions-bundled-third-party.test.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `extensions.js`, remove the dynamic import, the `adaptExtensionsManager()` call and the `tier: 'window'` and `size: 'fill'` options. Restore the `extensions_toolbar` block and the `sb-popup-fullscreen` class from `git show db00f583e:public/scripts/extensions.js`. Delete `sillybunny-extensions-manager.css`, the marked manager rules in `extensions-panel.css`, `extensions-manager-dialog.js` and the manager cases in `tests/e2e/dialogs/window-tools-dialogs.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/power-user.js` and `public/index.html` - character editor Quick Edit and Spoiler Free Mode

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`applyCharacterEditorQuickEdit` and `applyCharacterEditorSpoilerFree`, one class each on `#form_create`; the `#spoiler_free_mode` handler writes only `power_user.spoiler_free_mode`; migration from `spoiler_free_mode` into `characterEditorQuickEdit` removed]; `public/index.html` [reveal row `#sb_character_spoiler_reveal` in the character editor, with its written subtitle] |
| Area | Character editor Quick Edit view and Spoiler Free Mode. |
| Divergence reason | Quick Edit (the beginner's view) and Spoiler Free Mode (upstream's `spoiler_free_mode` key) are separate settings that each only add a class to the character sheet, so the sets they hide combine. Spoiler Free Mode hides the definitions until the user reveals them for the open character. |
| Target seam | `public/css/sillybunny-character-editor.css` (hidden sets of the two classes); `createDefinitionsReveal()` in `public/scripts/sillybunny-editor/rows.js`; `public/scripts/sillybunny-character-editor.js` (toolbar toggle, reveal reset). |
| Adapter shape | Two class toggles and the checkbox handler in `power-user.js`, and one marked reveal row in `index.html` with subtitle "Definitions are hidden until Show Definitions is chosen". Upstream's `spoiler_free_mode` key keeps its meaning; no new stored key. |
| Protecting tests | `tests/unit/editors/character-editor-quick-edit.test.js` (the two classes); `tests/unit/editors/sillybunny-definitions-reveal.test.js` (reveal row); `tests/e2e/editors/character-editor-modes.e2e.js` (both modes); `tests/e2e/settings/frontend-performance.e2e.js` (startup module count). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's `switchSpoilerMode()`, `peekSpoilerMode()` and the `#spoiler_free_desc_button` handler from `refs/remotes/upstream/release`. Delete the two `applyCharacterEditor…` functions with their setters, the `characterEditorQuickEdit` default, the reveal row and the hidden sets in `sillybunny-character-editor.css`. `spoiler_free_mode` stays readable. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - character editor Group-only greetings expander

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#sb_character_group_greetings` expander block] |
| Area | Character editor, the Group-only greetings expander. |
| Divergence reason | The Group-only greetings expander uses the shared expander row, as the other expanders of the rebuilt character editor do, so toggle, arrow and hidden content behave alike. `adoptExpanderRow` wires it. Upstream release has no such block. |
| Target seam | `adoptExpanderRow` in `public/scripts/sillybunny-editor/rows.js` (called from `_bindGreetingExpanders` in `public/scripts/sillybunny-character-editor.js`); the `.ds-row-expander*` rules in `public/css/sillybunny-tabs.css`. |
| Adapter shape | `#sb_character_group_greetings` is the shared expander row markup: a header row with a toggle button, an arrow, and subtitle "Greetings used only in group chats", and content that is `hidden` while closed. Upstream's character editor has no group-only greetings block, only `.open_alternate_greetings`. Its id, count badge and greeting list stay under a `SillyBunny:` comment. |
| Protecting tests | `tests/unit/editors/sillybunny-editor-rows.test.js` (expander row); `tests/foundation/shared-ui.e2e.js`; `tests/e2e/editors/character-editor-rendering.e2e.js`; `tests/support/helpers/surfaces/editor.js` (group greetings state). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the marked block in `index.html`, the group expander's `adoptExpanderRow` call in `_bindGreetingExpanders()` and the count badge code in `sillybunny-character-editor.js`. This removes the editor for group-only greetings, which upstream release lacks. Stored `group_only_greetings` data stays. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - group editor section descriptions and row subtitles

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#sb_group_editor_content`: section descriptions, join field caption, row subtitles, and `id="group_join_templates"` moved onto the enclosing `.ds-field`] |
| Area | Group editor section descriptions, join field caption, and row subtitles. |
| Divergence reason | Upstream's group editor uses checkboxes and icon buttons with tooltips and no section descriptions, field captions or row subtitles. SillyBunny formats group editor sections as settings pages and moves `#group_join_templates` onto the `.ds-field` wrapper so `toggleHiddenControls()` hides the join caption with its fields. |
| Target seam | `public/scripts/sillybunny-group-editor.js` (editor shell); `toggleHiddenControls()` in `public/scripts/group-chats.js` (join fields visibility). |
| Adapter shape | Each written line uses `p.ds-pref-group-subtitle`, `small.ds-field-subtitle` or `small.ds-row-subtitle` under a `SillyBunny:` marker with its `group_*_subtitle` `data-i18n` key. Sections whose titles explain their content omit descriptions and leave a `SillyBunny:` comment. `group-chats.js` still toggles `#group_join_templates`. |
| Protecting tests | `tests/e2e/lists/group-editor-member-lists.e2e.js` (join fields follow generation mode through `#group_join_templates`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked description, caption and subtitle elements in `public/index.html` and move `id="group_join_templates"` back to `.ds-inline-controls`. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Feature maintainer. |

### `public/script.js` - safe model icon paths

| Field | Value |
| --- | --- |
| File | `public/script.js` [`createModelIcon()` resolved icon path] |
| Area | Icons shown beside chat messages. |
| Divergence reason | LinkAPI chooses an icon from its model name, so validation must check the inferred name and keep valid provider inference. |
| Target seam | `createModelIcon()` in `public/script.js` (upstream hook). |
| Adapter shape | `src` is set only when the resolved icon name matches the word-and-hyphen pattern; LinkAPI model-name inference remains intact. |
| Protecting tests | `tests/unit/chat/message-model-icon-label.test.js` (path guard and LinkAPI inference). |
| Validation | 2026-12-21: model-icon unit test, root and tests lint, frontend budgets and server types passed. |
| Rollback path | Restore direct icon path assignment and remove the path assertions. No stored data changes. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.1 security fixes |
| Owner | UI shell and security integrator. |

### `public/script.js` - keyboard moves for upstream sortable lists

| Field | Value |
| --- | --- |
| File | `public/script.js` [import of `reorder-menu.js` and `adoptUpstreamSortables()` call after `batchSortableHandleClasses()` in `firstLoadInit`] |
| Area | Keyboard moves for the jQuery UI sortable lists of upstream code. |
| Divergence reason | Upstream's jQuery UI sortable lists (Regex scripts, Quick Reply sets and others) move by mouse drag only. SillyBunny adds Alt+Arrow moves so a keyboard user can reorder them. Each list's own `stop` handler still saves. |
| Target seam | `public/scripts/sillybunny-editor/reorder-menu.js` (`adoptUpstreamSortables`, `attachSortableKeys`). |
| Adapter shape | One import and one `adoptUpstreamSortables()` call after `batchSortableHandleClasses()` in `firstLoadInit`, both marked `SillyBunny:`. The seam wraps the sortable widget's `_create` and attaches Alt+Arrow moves to the lists named in `UPSTREAM_SORTABLES`. Each list's own `stop` handler saves, so no list file changes. |
| Protecting tests | `tests/unit/lists/sillybunny-sortable-keys.test.js` (key moves); `tests/e2e/lists/sortable-keys.e2e.js` (Alt+Arrow on the lists); `tests/e2e/settings/frontend-performance.e2e.js` (startup module count). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the marked import and the `adoptUpstreamSortables()` call in `script.js`; lists are drag-only again. Remove `adoptUpstreamSortables` and `UPSTREAM_SORTABLES` from `reorder-menu.js` and delete `tests/e2e/lists/sortable-keys.e2e.js`. `attachSortableKeys` stays, because SillyBunny lists use it. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Shared header icon-button markup

| Field | Value |
| --- | --- |
| File | `public/index.html` [character and group editor headers: Back, item menu (⋮), Cancel, title spans, pencil, group Members heading help link and pop-out button] |
| Area | Character and group editor header controls. |
| Divergence reason | Upstream editor header controls carry their own hover and pressed styling, so they differ from the list and settings headers. SillyBunny adds one shared class so every visible header icon button looks and responds the same. |
| Target seam | `public/css/sillybunny-editor-shell.css` (shared header-icon-button class); `public/scripts/sillybunny-editor/chrome.js` (Back and ⋮ tooltips). |
| Adapter shape | Existing IDs, handlers, transport nodes and icon geometry stay. Visible editor header controls carry `sb-header-icon-button`. Order: Back (chevron; a `SillyBunny:` comment marks the character one), item menu (⋮) before Cancel, Cancel as an icon with `.sb-editor-action__label`. Back and ⋮ have no `title`. The menu's accessible name is "Character Actions" or "Group Actions". Title spans carry `sb-dialog__title`, the pencil `sb-editor-pencil`, and the Members help link and pop-out button `sb-header-icon-button`. |
| Protecting tests | `tests/e2e/editors/header-icon-button-parity.e2e.js` (parity); `tests/e2e/lists/character-list.e2e.js`; `tests/e2e/editors/world-info-editor.e2e.js`; `tests/unit/editors/sillybunny-editor-chrome-navigation.test.js`; `tests/e2e/editors/character-editor-rendering.e2e.js`; `tests/audit/surface-audit.e2e.js` (`header.editor.*`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `sb-header-icon-button` from the character and group editor header controls in `index.html`. Keep its rules in `sillybunny-editor-shell.css`; list and settings headers use them. IDs, handlers and icons do not change. Drop `tests/e2e/editors/header-icon-button-parity.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Dialog frame surface and layer adjustments

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [maximized text editor: `sb-document` class]; `public/scripts/extensions/regex/index.js` [expanded Regex output: `sb-document` class]; `public/scripts/extensions/stable-diffusion/index.js` [ComfyUI workflow editor: `sb-document` class]; `public/scripts/extensions/expressions/index.js` [`visualNovelUpdateLayers()`: sprite `z-index` from `--sb-z-sprites`] |
| Area | View-surface document windows and Visual Novel sprite layering. |
| Divergence reason | A maximized text editor, the expanded Regex output and the ComfyUI workflow are documents, so their Window body needs the View surface, not the form surface. Upstream gives Visual Novel sprites a bare layer index as `z-index`, which hides them behind the chat under the shared layer ladder. |
| Target seam | The `sb-document` surface check in `public/scripts/sillybunny-editor/popup-frame.js`; the `--sb-z-sprites` token in `public/css/sillybunny-theme.css`. |
| Adapter shape | The maximized editor, the expanded Regex output and the ComfyUI workflow editor carry `sb-document`; source controls and handlers stay. Expression sprites take `calc(var(--sb-z-sprites, 100) + layerIndex)` as `z-index`, so they stay above chat and below zoomed avatars. |
| Protecting tests | `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/window-media-dialogs.e2e.js`; `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/unit/settings/libadwaita-surface-layers-css.test.js` (layer ladder). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `sb-document` additions in `chats.js`, `regex/index.js` and `stable-diffusion/index.js`; those windows use the default form surface. In `visualNovelUpdateLayers()` restore `element.css('z-index', layerIndex)`. The layer token can stay in the theme. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Account windows and profile presentation

| Field | Value |
| --- | --- |
| File | `public/scripts/user.js` [`accountProfileOptions()`, `adminPanelOptions()`, `snapshotsOptions()` spreads; `renderUsers()` and `renderSnapshots()` before `callGenericPopup()`; `loadAdminPanelStyles()` in the `Promise.all` of `openAdminPanel()`]; `public/scripts/templates/userProfile.html` [layout; the two popup buttons removed]; `public/scripts/templates/admin.html` [marked hunks]; `public/scripts/templates/snapshotsView.html` [marked hunks]; `public/css/accounts.css` [boxed-list rules] |
| Area | Account profile, administrator user list and settings snapshots. |
| Divergence reason | Upstream shows the account profile, administrator panel and settings snapshots as loose popup markup with buttons in a row. SillyBunny shows the profile in a content-sized Dialog and the user and snapshot lists as shared Window rows, so the actions fit on phones and match the other windows. |
| Target seam | `public/scripts/sillybunny-editor/adapters/window-content-dialogs.js` (`accountProfileOptions`, `adminPanelOptions`, `snapshotsOptions`, `loadAdminPanelStyles`). |
| Adapter shape | Source nodes, IDs, classes, request handlers and confirmation results stay. `user.js` loads `window-content-dialogs.js` lazily on open, spreads the three option helpers into the popups (profile in a content-sized Dialog; user and snapshot lists as Window rows with the existing admin actions in the row overflow menu), and renders lists before `callGenericPopup()`. `openAdminPanel()` waits for `loadAdminPanelStyles()`; a failed load still opens the Window. A failed adapter load goes through `importOrReport()` and the dialog does not open. |
| Protecting tests | `tests/unit/dialogs/window-content-dialogs.test.js` (account cases); `tests/unit/server/admin-panel-styles.test.js`; `tests/e2e/dialogs/window-content-dialogs.e2e.js`; `tests/e2e/dialogs/dialog-opening-layout.e2e.js` (Account, Admin, Snapshots); `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `user.js`, remove the three option spreads and `tier: 'window'`, move `renderUsers()` and `renderSnapshots()` back after `callGenericPopup()`, drop `loadAdminPanelStyles()`. Revert the marked hunks in `admin.html`, `snapshotsView.html`, `accounts.css` and the `userProfile.html` layout; keep its two popup buttons removed (the Data Export entry needs that). |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Swipe Selection Window

| Field | Value |
| --- | --- |
| File | `public/scripts/swipe-picker.js` [`Popup` options `tier`, `title`, `customButtons`; delete confirmation through `openAlert()`; `onOpening`; `scrollToSelectedSwipe()` scale division; row markup; `bindListFocus()` import and call] |
| Area | Swipe selection and swipe actions. |
| Divergence reason | Upstream builds its own header and restyles the close button inside the popup, which does not resize or scroll well on phones. SillyBunny hands the title, Close and the mobile sheet to the shared Window, and confirms swipe deletion with the shared Cancel-first Alert. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js`; `public/scripts/sillybunny-editor/dialog.js` (shared destructive Alert); `public/scripts/sillybunny-editor/list-focus.js` (`bindListFocus`). |
| Adapter shape | Swipe data, IDs, selection, branch, copy and delete handlers, preview expansion and result semantics stay. The popup asks for the Window tier; the preference-gated delete confirmation uses `openAlert()`. `onOpening` sets the footer label and index field, calls `contentChanged()`, and scrolls to the current swipe with the distance divided by the opening scale. Each row is a shared entity row (`ds-entity-row`, `not_focusable`) with a `button.swipe_picker_select` as its one Tab stop, a ⋮ menu button, and the four upstream controls in a hidden store (`data-sb-forwarded`) that the menu clicks. Rows keep `file_name`, `data-swipe-id`, ids; `bindListFocus()` gives arrow keys. |
| Protecting tests | `tests/e2e/dialogs/swipe-picker.e2e.js` (opening, rows, menu, motion); `tests/unit/settings/libadwaita-swipe-styling.test.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/sillybunny-overlays.e2e.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`; `tests/e2e/lists/list-keyboard.e2e.js` (arrow keys); `tests/audit/list-keyboard.e2e.js`; `tests/audit/list-keyboard-followups.e2e.js`. |
| Validation | 2026-11-04: `tests/e2e/dialogs/swipe-picker.e2e.js`, with the `with motion on` opening check, in Chromium at 1440×900 and 390×844. |
| Rollback path | In `swipe-picker.js`, restore the in-body `Swipe Selection` header, the restyled close button and the `okButton` that shows Go only when `canJumpToSwipe`; drop `tier`, `title`, `customButtons`. Restore the `callGenericPopup()` delete confirmation for `openAlert()`. Rename `onOpening` to `onOpen`; remove `contentChanged()`, the `scale` division, the row roles and key handlers. |
| Last reviewed | 2026-11-19, UI polish sweep (tasks 14.6p and 14.6r). |
| Owner | UI overhaul integrator. |

### The remaining built-in extensions - settings rows, the Quick Reply set controls and the regex editor

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/regex/index.js` [editor adapter loads on editor open]; `public/scripts/extensions/regex/dropdown.html` [Presets bar gap]; `public/scripts/extensions/regex/style.css` [toolbar label-only buttons]; `public/scripts/extensions/quick-reply/src/QuickReply.js` [quick replies as entity rows: `adoptQuickReplyRow()` import and call]; `public/scripts/extensions/quick-reply/src/QuickReplySet.js` [list roles]; `public/scripts/extensions/quick-reply/src/QuickReplySetLink.js` [set links as entity rows: `adoptQuickReplySetLink()` import and call; `ds-row` classes]; `public/scripts/extensions/quick-reply/src/ui/SettingsUi.js` [set select's six actions in one ⋮ menu that runs the hidden buttons]; `public/scripts/extensions/quick-reply/style.css` [set link, entity-row and set-picker rules]; `public/scripts/extensions/quick-reply/html/settings.html` [list roles]; `public/scripts/extensions/memory/index.js` [Summarize sliders and Prompt builder toggle row]; `public/scripts/extensions/stable-diffusion/index.js` [swap button as a button row; style select titled Preset]; `public/scripts/extensions/stable-diffusion/style.css`; `public/scripts/extensions/tts/style.css`; `public/css/extensions-panel.css` [nested-row geometry; `.failure` warning ink, scoped to the Extensions page]; `public/index.html` [cache key only] |
| Area | Built-in extension settings, the Quick Reply set controls and the Regex editor body. |
| Divergence reason | Upstream's extension settings use their own markup, which does not match the rows and boxed groups of SillyBunny's settings pages. SillyBunny moves the extension's nodes into shared rows and keeps every id and handler, so extension settings look and act like the rest of Settings. |
| Target seam | `public/scripts/sillybunny-settings-presentation.js` (extension pass); `adoptSummarizeSettings`, `adoptQuickReplyRow`, `adoptImageGenerationSettings` in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`; `adaptRegexEditor` in `public/scripts/extensions/regex/sillybunny-editor.js`; `optionLabel()` in `public/scripts/sillybunny-editor/select-row.js`. |
| Adapter shape | The adapters move upstream nodes into shared rows and boxed groups and keep every id and handler. The regex editor keeps Cancel and Save in its header. The files above carry marked one-line calls and rules. |
| Protecting tests | `tests/unit/extensions/extension-rest-adapters.test.js`; `tests/unit/extensions/sillybunny-extension-settings.test.js`; `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/audit/settings-inventory.e2e.js` (`qr_container`, `sd_container` and other extension sections); `tests/audit/surface-audit.e2e.js` (`list.quick-replies`, `list.regex-scripts`, `editor.regex`, `editor.quick-reply`, `settings.customize.extensions`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked imports and calls: `adoptSummarizeSettings`, `adoptImageGenerationSettings`, `adoptQuickReplyRow`, `adoptQuickReplySetLink`, `adoptQuickReplySetPicker` and the `adaptRegexEditor` import in `regex/index.js`. Restore the listed stylesheets and templates from `refs/remotes/upstream/release`. Delete `regex/sillybunny-editor.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### The Regex, Quick Reply, Summarize and Vector Storage extensions - settings rows and script rows

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/regex/index.js` [`loadRegexScripts` hands each script row to `adoptRegexScriptRow`; one import, two calls: `adoptRegexScriptRow`, `adoptRegexScriptList`]; `public/scripts/extensions/regex/style.css` [script row styling deleted; marked overrides]; `public/scripts/extensions/regex/editor.html` [checkbox labels in sentence case; `data-i18n` keys unchanged]; `public/scripts/extensions/quick-reply/html/qrEditor.html` [row titles in header capitalisation; keys unchanged]; `public/scripts/extensions/memory/index.js` [`adoptSummarizeSettings()` call, which adopts the `memory_position` radios]; `public/scripts/extensions/vectors/index.js` [two `adoptPositionRadios()` calls]; `public/scripts/extensions/vectors/settings.html` [`vectors_score_threshold` label]; `public/index.html` [cache key only] |
| Area | Regex script rows, Quick Reply's apply-at-once options, and the Summarize and Vector Storage injection positions. |
| Divergence reason | Upstream draws Regex script rows, Quick Reply options and the injection-position radios in its own markup. SillyBunny adopts them as shared entity rows and select rows, so each list and setting looks and moves like the others. The Vector Storage score field gets a label of its own. |
| Target seam | Entity-row and position-radio adapters in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`; `public/scripts/sillybunny-settings-presentation.js` (skips `.regex-script-label`; a trailing `small` in a title becomes the subtitle); `public/scripts/sillybunny-editor/reorder-menu.js` (one tab stop per sortable list). |
| Adapter shape | A Regex script row is a shared entity row (grip, name, switch, ⋮ menu whose items click the template's hidden buttons), so every id and handler runs. The injection-position radios are select rows whose radios stay hidden as the saved state; depth and role are rows of their own. |
| Protecting tests | `tests/unit/extensions/extension-row-adapters.test.js`; `tests/unit/extensions/quick-reply-editor.test.js`; `tests/e2e/lists/sortable-keys.e2e.js`; `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/audit/surface-audit.e2e.js` (`list.regex-scripts`, `list.quick-replies`, `editor.quick-reply`, `editor.regex`); `tests/audit/settings-inventory.e2e.js` (`qr_container`, `summarize_container`, `vectors_container`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked `adoptRegexScriptRow` and `adoptRegexScriptList` import and calls in `regex/index.js`, the `adoptSummarizeSettings` call in `memory/index.js` and the two `adoptPositionRadios` calls in `vectors/index.js`. Restore the regex stylesheet, `editor.html`, `qrEditor.html` and the `vectors_score_threshold` label from `refs/remotes/upstream/release`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - section markers of the Characters window

| Field | Value |
| --- | --- |
| File | `public/index.html` [`.sb-character-shell-nav-markers` in `#right-nav-panel`] |
| Area | Sections of the Characters window: Characters, Groups, Personas, Editor, World Info, Import. |
| Divergence reason | Upstream has one panel with a character list and an editor. SillyBunny splits it into sections, and lists personas beside characters and groups. |
| Target seam | `SB_CHARACTER_PANEL_TABS` in `public/scripts/sillybunny-settings-subpage-descriptors.js` (names and order); `public/scripts/sillybunny-tabs/character-panel.js` (pages); `public/scripts/sillybunny-persona-list.js` and `public/scripts/sillybunny-persona-editor.js` (persona pages). |
| Adapter shape | One hidden button for each section, in the order and with the names of `SB_CHARACTER_PANEL_TABS`. The code finds a button by its `data-sb-character-tab`. |
| Protecting tests | `tests/unit/settings/sillybunny-settings-descriptors.test.js` (names, order and markers); `tests/unit/settings/sillybunny-tabs-character-panel.test.js`; `tests/unit/editors/sillybunny-persona-tab-mount.test.js`. |
| Validation | 2026-12-27: lint, full unit suite and the persona e2e specs. |
| Rollback path | Put the persona button back between World Info and Import, and change the descriptor in the same way. |
| Last reviewed | 2026-12-27, personas list rework. |
| Owner | UI shell integrator. |

### `public/index.html` - Settings Back label

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#sb-settings-back` accessible-name seed] |
| Area | Back control in the mobile Settings content header. |
| Divergence reason | The Settings page is SillyBunny-owned. Its Back control names the active section so the accessible name and tooltip identify the destination. |
| Target seam | `buildSettingsPageFor()` in `public/scripts/sillybunny-tabs.js`. |
| Adapter shape | The marked button keeps a static Backend accessible-name seed; `buildSettingsPageFor()` sets both `aria-label` and `title` to the translated section name. |
| Protecting tests | `tests/foundation/shell-navigation.e2e.js` (Backend, Customize and Characters labels). |
| Validation | 2026-12-30: root and tests lint, CSS cache keys, ledger and lexicon tests, and the foundation navigation and mobile swipe-back e2e specs. |
| Rollback path | Restore the old Settings Navigation label and remove the `buildSettingsPageFor()` assignments. No stored data changes. |
| Last reviewed | 2026-12-30, mobile Back navigation. |
| Owner | UI shell integrator. |

### `public/scripts/tags.js` and `public/scripts/personas.js` - favorites and tags of personas

| Field | Value |
| --- | --- |
| File | `public/scripts/tags.js` [`getTag` in the export list; `refreshTagManagementFilters()` (`sb:tags-changed` dispatch); `onTagsPruneClick()`, `removeTagById()`, `onTagDeleteClick()` and `onTagRestoreFileSelect()` read live persona tags and refresh filters]; `public/scripts/personas.js` [`updatePersonaDescriptors()`; `duplicatePersona()` copies `fav` and `tags`] |
| Area | Favorites and shared tags in the list of personas. |
| Divergence reason | Upstream tags characters and groups only, and Prune deletes the assignments of every other key. Personas keep `fav` and `tags` in their own record, so the code that deletes, merges, prunes and restores tags has to read those records too. |
| Target seam | `public/scripts/sillybunny-persona-labels.js` (reads, writes and draws them); `public/scripts/sillybunny-persona-filters.js` (filter row). |
| Adapter shape | Three marked loops in `tags.js` go over `power_user.persona_descriptions`: Prune counts tag ids on live `power_user.personas` as used, a deleted tag leaves them or gives way to the tag it is merged into, and a restored tag with a new id replaces the old id. `refreshTagManagementFilters()` redraws filter transports and dispatches `sb:tags-changed` after restore, prune and delete. `updatePersonaDescriptors()` changes records, saves, and emits `PERSONA_UPDATED`. |
| Protecting tests | `tests/unit/lists/sillybunny-tag-manager.test.js` (upstream bridge; Restore over a tag); `tests/unit/lists/sillybunny-persona-labels.test.js`; `tests/unit/editors/sillybunny-persona-model.test.js` (duplication); `tests/e2e/lists/persona-list.e2e.js`. |
| Validation | 2026-12-27: lint, the related unit suites and the personas list e2e spec. |
| Rollback path | Take the marked lines out of both files and remove the two modules with their calls. Saved `fav` and `tags` keys are ignored by upstream. |
| Last reviewed | 2026-12-27, personas list rework. |
| Owner | Persona and tag integrator. |

### `public/scripts/personas.js` - chat persona memory

| Field | Value |
| --- | --- |
| File | `public/scripts/personas.js` [top-level `sillybunny-persona-memory.js` import, `initPersonaMemory()`, and `personaLoadGeneration`; `setUserAvatar()` (`autoLock`, `refreshGreeting`, `fromChatLoad`, `toastTemporaryLock`); `selectCurrentPersona()` (`autoLock`, `toastTemporaryLock`); `loadPersonaForCurrentChat()`; `getPersonaTemporaryLockInfo()`; `getPersonasOfCurrentChat()`; `PERSONA_CHANGED` and `CHAT_CHANGED` listeners in `initPersonas()`] |
| Area | Which persona a chat opens with; the auto-lock; the temporary persona notice; Conversation-mode isolation. |
| Divergence reason | A chat opens as the persona that last wrote in it, and a switch in Conversation mode does not reach the Roleplay chat behind it. |
| Target seam | `public/scripts/sillybunny-persona-memory.js`, which `personas.js` hands what it needs of the app when it loads. |
| Adapter shape | Top-level `initPersonaMemory()` wires host callbacks into `sillybunny-persona-memory.js`. `setUserAvatar()` gates greeting refresh on `!isRoleplayPersonaKept()`, passes `autoLock && !isRoleplayPersonaHeld()` and `toastTemporaryLock` to `selectCurrentPersona()`, and bumps `personaLoadGeneration` unless `fromChatLoad` is true. While `isRoleplayPersonaKept()` is true, `loadPersonaForCurrentChat()` checks `getUserAvatars()` and silently falls back to `userAvatars[0]` if `user_avatar` disappeared; otherwise it pre-applies chat locks or last writers silently, aborts stale loads, falls back silently to `personaBefore`, and checks last writer before connections. `getPersonaTemporaryLockInfo()` suppresses default-mismatch notices with memory on and chat-lock notices while held; `getPersonasOfCurrentChat()` parses thumbnails; `initPersonas()` wires `PERSONA_CHANGED` and guards `CHAT_CHANGED` on `!isRoleplayPersonaKept()`. |
| Protecting tests | `tests/unit/editors/sillybunny-persona-memory.test.js`; `tests/e2e/chat/persona-chat-memory.e2e.js`. |
| Validation | 2026-12-27: both suites passed, and the browser suite failed without the change. |
| Rollback path | Take the marked lines out of `personas.js` and remove the memory module, its calls in `sillybunny-conversation/` and the switch in `sillybunny-persona-settings.js`. |
| Last reviewed | 2026-12-27, persona chat memory PR. |
| Owner | Persona and Conversation integrator. |

### `public/script.js` and `public/style.css` - toasts

| Field | Value |
| --- | --- |
| File | `public/script.js` [`toastr.options`: `timeOut` and `extendedTimeOut` 5000, fades of 300ms; `toastr.subscribe` handler holds a toast while pressed on touch and restarts its timer when focus leaves, through toastr's own hover handlers]; `public/style.css` [unused toast tokens and per-type fills deleted; the `#toast-container` toast rule keeps only `opacity`, `filter` and `font-size`] |
| Area | Toasts. |
| Divergence reason | SillyBunny's toasts follow libadwaita: a 5 second hold, 300ms motion, and a fill and ink from the theme, so upstream's per-type colours go. A toast also holds while it is pressed on touch and restarts its timer when focus leaves, which toastr alone does not do. |
| Target seam | Toast rules in `public/css/sillybunny-theme.css`, keyed on `#toast-container > .sb-form-notification` and `#sb-toast-overlay > .sb-form-toast`; behaviour in `public/scripts/sillybunny-toast-motion.js`, `sillybunny-toast-notification.js`, `sillybunny-toast-placement.js` and `sillybunny-toast-form.js`. `public/scripts/sillybunny-notification-centre.js` shows the notifications whose banner is over. |
| Adapter shape | Marked option values and handler lines in `script.js`, and one marked rule in `style.css`. The upstream rules for `#toast-container` in `style.css` and `public/css/popup.css` stay. `sillybunny-theme.css` overrides a focused Dismiss (upstream dims it to 70% on `:focus`) and an anchor with no href (upstream gives it the link colour). |
| Protecting tests | `tests/e2e/dialogs/toast-surface.e2e.js` (surfaces); `tests/e2e/dialogs/toast-notification-layout.e2e.js`; `tests/e2e/dialogs/toast-form-layout.e2e.js`; `tests/unit/dialogs/sillybunny-toast-notification.test.js`; `tests/unit/dialogs/sillybunny-toast-placement.test.js`; `tests/unit/dialogs/toast-sheet-css.test.js`; `tests/e2e/connections/request-errors.e2e.js`; `tests/unit/dialogs/sillybunny-notification-queue.test.js`; `tests/unit/dialogs/sillybunny-notification-store.test.js`; `tests/e2e/dialogs/notification-centre.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `script.js`, restore upstream's `toastr.options` timings (250ms fades, `timeOut` 4000, `extendedTimeOut` 10000) and delete the `holdToast` and `releaseToast` lines in the `toastr.subscribe` handler. Restore upstream's toast tokens and per-type fills in `style.css`. Toasts then lose the theme fill unless `sillybunny-theme.css` stays. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | The toast and notification forms work. |

### `public/script.js`, `public/scripts/popup.js`, `public/scripts/power-user.js`, `public/scripts/a11y.js` and `public/index.html` - toast overlay and notification position

| Field | Value |
| --- | --- |
| File | `public/script.js` [click-away handler of the drawers: `#sb-toast-overlay` in the targets that do not close a drawer]; `public/scripts/popup.js` [`fixToastrForDialogs()` also calls `placeToastContainers()`; the class of a container it makes or moves back to the body is `getNotificationPosition()`; a container that is in the body already is not moved]; `public/scripts/power-user.js` [`applyToastrPosition()` also calls `setNotificationPosition()`]; `public/scripts/a11y.js` [toast `role="status"` rule matches every child of `#toast-container` and `#sb-toast-overlay` except the `.sb-toast-measure` clone]; `public/index.html` [cache keys of `sillybunny-theme.css` and `sillybunny-tabs.css` only] |
| Area | Toasts and in-app notifications. |
| Divergence reason | SillyBunny shows a toast in its own container, `#sb-toast-overlay`, and a structured message as an in-app notification in toastr's `#toast-container`. The overlay must follow the open dialog, a toast needs its accessible role, and the notification position must come from the setting, not from `toastr.options.positionClass`. |
| Target seam | `placeToastContainers()`, `setNotificationPosition()` and `getNotificationPosition()` in `public/scripts/sillybunny-toast-motion.js`; the classification in `public/scripts/sillybunny-toast-form.js`. |
| Adapter shape | One import and one call each in `popup.js` and `power-user.js`, two uses of `getNotificationPosition()` and one condition in `popup.js`, one selector in `a11y.js`, and one entry in the target list of `script.js`, each marked `SillyBunny:`. |
| Protecting tests | `tests/unit/dialogs/sillybunny-toast-queue.test.js` (overlay, dialogs, positions); `tests/e2e/dialogs/toast-over-dialog.e2e.js` (overlay above every dialog kind); `tests/unit/dialogs/sillybunny-toast-queue-fallback.test.js`; `tests/e2e/dialogs/toast-forms.e2e.js`; `tests/e2e/dialogs/toast-queue.e2e.js`; `tests/e2e/dialogs/toast-surface.e2e.js`; `tests/e2e/dialogs/toast-notification-layout.e2e.js`; `tests/unit/dialogs/toast-sheet-css.test.js`; `tests/unit/settings/focus-contrast-css.test.js`; `tests/e2e/dialogs/dialogs-accessibility.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `popup.js`, remove the `sillybunny-toast-motion.js` import and the `placeToastContainers()` call; put `toastr.options.positionClass` back where `getNotificationPosition()` is. In `power-user.js`, remove the import and the `setNotificationPosition()` call. In `a11y.js`, restore the selector `#toast-container .toast`. In `script.js`, remove the `#sb-toast-overlay` target. Remove the overlay from `sillybunny-toast-motion.js` in the same change. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | The toast and notification forms work. |

### `public/scripts/power-user.js`, `public/scripts/tool-calling.js`, `public/scripts/tags.js`, `public/scripts/slash-commands.js` and `public/scripts/extensions/shared.js` - what a message is about

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [reload request of the Experimental Macro Engine]; `public/scripts/tool-calling.js` [`showToolCallError()`]; `public/scripts/tags.js` [warnings of `onTagRestoreFileSelect()`]; `public/scripts/slash-commands.js` [execution and parser errors in `executeSlashCommandsOnChatInput()` and `executeSlashCommandsWithOptions()`]; `public/scripts/extensions/shared.js` [the WebLLM extension notice in `isWebLlmSupported()`] |
| Area | Messages with a click action that the app raises again. |
| Divergence reason | The notification centre keeps a message with an action, and a repeat of it is an entry of its own, because its words do not say what the action is about. A script that fails on every message would fill the list. |
| Target seam | The option `about` of a `toastr` call, read in `public/scripts/sillybunny-toast-notification.js` (`docs/DIALOGS.md` § The Notification Centre). |
| Adapter shape | One option for each call, marked `SillyBunny:`. The key holds the details that the click shows, so two different errors stay two. The reload request calls `reloadSafely()`, which asks first about work that is not saved. |
| Protecting tests | `tests/e2e/dialogs/notification-centre.e2e.js` (`a failure of the app that offers its details…`); `tests/unit/settings/macro-engine-reload.test.js`. |
| Validation | 2026-12-29: root and tests lint; the spec above; unit suite. |
| Rollback path | Remove the `about` lines, and restore `window.location.reload()` for the reload request. |
| Last reviewed | 2026-12-30, notification centre, phase 4 |
| Owner | The toast and notification forms work. |

### `public/script.js`, `public/scripts/user.js`, `public/scripts/chats.js`, `public/scripts/personas.js`, `public/scripts/power-user.js`, `public/scripts/slash-commands.js`, `public/scripts/tags.js`, `public/scripts/tool-calling.js`, `public/scripts/extensions.js`, `public/scripts/extensions/shared.js`, `public/scripts/extensions/regex/index.js`, `public/scripts/extensions/expressions/index.js` and `public/scripts/extensions/vectors/index.js` - what a load of the page leaves of a message

| Field | Value |
| --- | --- |
| File | `public/script.js` [`getClientVersion()`; `firstLoadInit()`: the start-up error; `promptSettingsConflictReload()`; `createOrEditCharacter()`: a refused save]; `public/scripts/user.js` [`extendUserSession()`; `deleteUser()`]; `public/scripts/chats.js` [the external media warning]; `public/scripts/personas.js` [the message of a temporary persona]; `public/scripts/power-user.js` [reload request of the Experimental Macro Engine]; `public/scripts/slash-commands.js` [`keptDetailsOf()` and its three calls; `askSelectedCharacter()`]; `public/scripts/tags.js` [`onTagRestoreFileSelect()`]; `public/scripts/tool-calling.js` [`showToolCallError()`]; `public/scripts/extensions.js` [`showExtensionsDetails()` is exported; `checkForExtensionUpdates()`]; `public/scripts/extensions/shared.js` [`openWebLlmInstaller()`]; `public/scripts/extensions/regex/index.js` [`notifyReloadCurrentChat()`]; `public/scripts/extensions/expressions/index.js` [`onClickGenerateMissingSprites()`]; `public/scripts/extensions/vectors/index.js` [`onVectorizeAllClick()`, the files job] |
| Area | Notification centre: the list after a reload. |
| Divergence reason | The notification centre keeps its entries through a load of the page, in the browser's storage, until the server starts again. A function cannot be stored, and a message such as "reload the page" is over after a load. |
| Target seam | The option `kept` of a `toastr` call (`docs/DIALOGS.md` § The Notification Centre); `public/scripts/sillybunny-notification-storage.js`; `ACTIONS` in `public/scripts/sillybunny-notification-kept.js`; `followServerRun()` in `public/scripts/csrf-token-refresh.js`. |
| Adapter shape | One option for each call, marked `SillyBunny:`: `kept: false`, or the name and the values of what its click does. `getClientVersion()` passes the server's `serverBootId` on, and the session ping passes `X-Server-Run` on, for a page that is open while the server starts again. Deleting an account takes its entries out of this browser. |
| Protecting tests | `tests/unit/dialogs/sillybunny-kept-notifications.test.js`; `tests/unit/dialogs/sillybunny-notification-kept.test.js` (the callers); `tests/unit/server/sillybunny-page-headers.test.js`; `tests/e2e/dialogs/notification-reload.e2e.js`. |
| Validation | 2026-12-30: root and tests lint, server types, full unit suite, related e2e specs, real restarts under Bun and Node.js. |
| Rollback path | Remove the `kept` options, `keptDetailsOf()`, the calls of `noteServerRun()` and `forgetNotificationsOf()`, and the two modules of the seam. The list then lasts as long as the page. |
| Last reviewed | 2026-12-30, notification centre, phase 5 |
| Owner | The toast and notification forms work. |

### `public/script.js`, `public/scripts/custom-request.js`, `public/scripts/data-maid.js`, `public/scripts/group-chats.js`, `public/scripts/openai.js`, `public/scripts/textgen-settings.js`, `public/scripts/personas.js`, `public/scripts/world-info.js`, `public/scripts/slash-commands.js`, `public/scripts/BulkEditOverlay.js`, `public/scripts/extensions/connection-manager/index.js`, `public/scripts/extensions/quick-reply/index.js`, `public/scripts/extensions/tts/index.js` and `public/scripts/extensions/stable-diffusion/index.js` - what a failed action says

| Field | Value |
| --- | --- |
| File | `public/script.js` [`autoNameChats()` and its helpers; `createOrEditCharacter()`; `importCharacter()`; `runCharacterImport()`; `deleteCharacter()`; `duplicateCharacter()`; the thrown provider errors of `Generate()`]; `public/scripts/custom-request.js` [`throw` of a provider error, twice]; `public/scripts/data-maid.js` [opening Clean-Up]; `public/scripts/group-chats.js` [`runGroupEditorAction()` and its callers]; `public/scripts/openai.js` [`tryParseStreamingError()`]; `public/scripts/textgen-settings.js` [`tryParseStreamingError()`]; `public/scripts/personas.js` [`uploadUserAvatar()`; `deletePersona()`; `duplicatePersona()`]; `public/scripts/world-info.js` [`showCreatedWorldInfo()`; the three save errors]; `public/scripts/slash-commands.js` [`duplicateCharacterCallback()`: a copy that is not in the list]; `public/scripts/BulkEditOverlay.js` [three calls of `getCharacters()`]; `public/scripts/extensions/connection-manager/index.js` [`saveError()`; the failed load]; `public/scripts/extensions/quick-reply/index.js` [the failed start]; `public/scripts/extensions/tts/index.js` [`reportNarrationFailure()` and its two calls; the provider that did not load]; `public/scripts/extensions/stable-diffusion/index.js` [`loadModels()`] |
| Area | Messages about actions that failed. |
| Divergence reason | Upstream shows the text of the error, such as "Failed to fetch", and does not name the action. SillyBunny names it and says what the user can do. A failed redraw after a save must not read as a failed save. |
| Target seam | `reportFailure()`, `describeFailure()`, `runAfterSave()`, `StatedError`, `createAnswerError()` and `createFailedResponseError()` in `public/scripts/sillybunny-request-errors.js`. |
| Adapter shape | Each catch calls `reportFailure(title, error)` in place of `toastr.error(String(error))`. Words that a server or provider sent are thrown through `createAnswerError()`, `createFailedResponseError()` or `StatedError`, because any other message counts as technical and goes to the console only. A redraw that follows a save runs in `runAfterSave()`. The three save errors of `world-info.js` pass their error to `noteUnsavedLorebook()`, which names the server connection when the server could not be reached, and the entries otherwise. The rest of upstream's own messages stay as they are. |
| Protecting tests | `tests/unit/connections/sillybunny-request-failures.test.js`; `tests/unit/ci/raw-error-messages.test.js` (SillyBunny's own files); `tests/unit/data/account-action-notices.test.js`; `tests/unit/lists/sillybunny-group-list-adapters.test.js`; `tests/unit/data/character-import-operation.test.js`; `tests/unit/editors/world-info-save.test.js` (the save errors). |
| Validation | 2027-01-02: root and tests lint; full unit suite. |
| Rollback path | Put `toastr.error(String(error))` back in each catch, and throw a plain `Error` again. |
| Last reviewed | 2027-01-02, notification centre, phase 13 |
| Owner | The toast and notification forms work. |

### `public/scripts/backgrounds.js`, `public/scripts/chats.js`, `public/scripts/extensions.js`, `public/scripts/openai.js`, `public/scripts/power-user.js`, `public/scripts/slash-commands.js`, `public/scripts/textgen-models.js`, `public/scripts/textgen-settings.js`, `public/scripts/extensions/connection-manager/index.js`, `public/scripts/extensions/gallery/index.js`, `public/scripts/extensions/memory/index.js`, `public/scripts/extensions/regex/index.js`, `public/scripts/extensions/stable-diffusion/index.js` and `public/scripts/extensions/vectors/index.js` - messages with SillyBunny's words or form

| Field | Value |
| --- | --- |
| File | `public/scripts/backgrounds.js` [the video upload]; `public/scripts/chats.js` [`allowExternalMedia()`; `getMediaOwner()` and its two callers; the blocked media message; the empty Data Bank download]; `public/scripts/extensions.js` [the toast of an installation; `autoUpdateExtensions()`]; `public/scripts/openai.js` [the moderation message]; `public/scripts/power-user.js` [the imported theme]; `public/scripts/slash-commands.js` [`/sysgen`; the unknown Vertex AI region]; `public/scripts/textgen-models.js` [`DOWNLOAD_NOTICE`]; `public/scripts/textgen-settings.js` [the changed context size]; `public/scripts/extensions/connection-manager/index.js` [the included settings]; `public/scripts/extensions/gallery/index.js` [the first opening]; `public/scripts/extensions/memory/index.js` [`skipReasons`; no messages to summarize]; `public/scripts/extensions/regex/index.js` [`notifyReloadCurrentChat()`]; `public/scripts/extensions/stable-diffusion/index.js` [the Anlas balance; `onModelChange()`; `updateExtrasRemoteModel()`]; `public/scripts/extensions/vectors/index.js` [the stopped Vectorize All] |
| Area | Texts of toasts and notifications. |
| Divergence reason | A toast shows its text without its title, so upstream's "Please wait..." or a theme's bare name says nothing. A message that the user has to act on is a warning here, because the notification centre keeps warnings and drops plain information. |
| Target seam | `public/scripts/sillybunny-blocked-media.js`; `public/scripts/sillybunny-toast-form.js` (which form a message takes); `ACTIONS` in `public/scripts/sillybunny-notification-kept.js`. |
| Adapter shape | Calls of `toastr` with title and text exchanged, another type or other words, each marked `SillyBunny:`. Upstream's keys stay where its words stay. `chats.js` exports `allowExternalMedia()` for the button Allow, and imports the message on first use. `onModelChange()` reports a loaded model only when the two update functions answer true, and reports a change that failed on the Extras server, also when its request did not arrive. `updateExtrasRemoteModel()` sends the JSON `Content-Type`, without which that server refuses every change. `skipReasons` in the memory extension holds why a run did not start. `getMediaOwner()` gives a message of Conversation mode the media rule of its own character. |
| Protecting tests | `tests/unit/extensions/job-kept-notices.test.js`; `tests/unit/extensions/regex-preset-reload-guard.test.js`; `tests/unit/chat/sillybunny-blocked-media.test.js`; `tests/unit/dialogs/sillybunny-notification-kept.test.js`; `tests/unit/connections/image-model-selection.test.js` (the Extras server). |
| Validation | 2027-01-02: root and tests lint; full unit suite. |
| Rollback path | Take upstream's calls back, and delete `public/scripts/sillybunny-blocked-media.js` with its action `allow-media`. On a sync, the header in `updateExtrasRemoteModel()` can go when SillyTavern sends it itself. |
| Last reviewed | 2027-01-02, notification centre, phase 13 |
| Owner | The toast and notification forms work. |

### `public/scripts/action-loader.js`, `public/scripts/action-loader-slashcommands.js`, `public/scripts/slash-commands.js`, `public/scripts/backgrounds.js`, `public/scripts/extensions.js`, `public/scripts/power-user.js`, `public/scripts/extensions/expressions/index.js`, `public/scripts/extensions/memory/index.js`, `public/scripts/extensions/stable-diffusion/index.js`, `public/scripts/extensions/translate/index.js`, `public/scripts/extensions/vectors/index.js`, `public/scripts/scrapers.js` and `public/scripts/textgen-models.js` - what runs, and how far it is

| Field | Value |
| --- | --- |
| File | `public/scripts/action-loader.js` [`canDismiss`, `from` and `update()` of `ActionLoaderHandle`; `#createToast()`]; `public/scripts/action-loader-slashcommands.js` [`/loader-show`]; `public/scripts/slash-commands.js` [`echoCallback()`]; `public/scripts/backgrounds.js` [`convertFileIfVideo()`]; `public/scripts/extensions.js` [`autoUpdateExtensions()`]; `public/scripts/power-user.js` [the Custom CSS wand]; `public/scripts/extensions/expressions/index.js` [removing, cleaning, splitting and generating sprites; `generateOneExpressionSprite()` and the automatic sprite; the stop before the upload in `generateAndUploadExpressionSprite()`]; `public/scripts/extensions/memory/index.js` [`forceSummarizeChat()`]; `public/scripts/extensions/stable-diffusion/index.js` [`generateMediaSwipe()`; `sendGenerationRequest()`; `generatePrompt()`; `generateMultimodalPrompt()`; `onModelChange()`; `isVideoModel()` and its calls]; `public/scripts/extensions/translate/index.js` [`onTranslateInputMessageClick()`; `onTranslateChatClick()`]; `public/scripts/extensions/vectors/index.js` [`syncVectorizingWork()` and its calls in `onVectorizeAllClick()`]; `public/scripts/scrapers.js` [`runDataBankScraper()`; `showWork()` in four scrapers]; `public/scripts/textgen-models.js` [`downloadOllamaModel()`; `downloadTabbyModel()`] |
| Area | Info messages with a `timeOut` of 0, which stand for running work. |
| Divergence reason | The notification centre keeps such a card until its caller ends it, on every path. A covering loader and a lasting `/echo` are no work, and a script can forget its loader. Three titles said "Please wait", and Vectorize All showed its progress on its settings page only. |
| Target seam | The options `stays`, `canDismiss` and `from` of a `toastr` call, `data-sb-progress` on its card (`docs/DIALOGS.md` § The Notification Centre), and `syncWork()` in `public/scripts/sillybunny-running-work.js`. |
| Adapter shape | One option or one line for each call, marked `SillyBunny:`. The title and the text of the three messages change places. Two lines of `expressions/index.js` move above the message, and `loaderHandle.hide()` is the first line of its `finally`. `update()` changes the text and the share of a loader, for Quick Image Gen. The messages of Translate, the Data Bank, the model downloads and Image Generation's prompt, caption and remote model were timed; they have a `timeOut` of 0 now and go in a `finally`. One sprite runs inside `withSpriteWork()` of `expressions-agent.js`, which took the place of a spinner on the sprite, and its Stop has one message. A stopped picture of a Conversation says nothing in `sendGenerationRequest()`, because the Conversation does. The loader's Stop is a button with the word, so `public/css/loader.css` has no rules for its icon. |
| Protecting tests | `tests/unit/dialogs/sillybunny-running-work.test.js`; `tests/unit/dialogs/notification-sources.test.js`; `tests/unit/extensions/job-kept-notices.test.js`; `tests/e2e/extensions/image-work.e2e.js` (`update()`, one message for Stop); `tests/e2e/extensions/extension-work.e2e.js` (`work that a message stands for`); `tests/unit/extensions/work-messages.test.js`. |
| Validation | 2027-01-01: root and tests lint; unit suite; the image spec with a stand-in server. No run with a real image server. |
| Rollback path | Remove the options, the lines and `syncVectorizingWork()`, and restore the order of the moved lines and texts. |
| Last reviewed | 2027-01-01, notification centre, phase 10 |
| Owner | The toast and notification forms work. |

### `public/scripts/extensions/caption/index.js`, `public/scripts/extensions/vectors/index.js` and `public/scripts/extensions/assets/index.js` - a caption, the files of a run and a failed download

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/caption/index.js` [`withCaptionWork()`; its calls in `doCaptionRequest()` and `captionMultimodal()`]; `public/scripts/extensions/vectors/index.js` [`trackFiles()` around three loops; `showFileProgress()` and its calls in `vectorizeFile()`]; `public/scripts/extensions/assets/index.js` [`reportFailedDownload()` and its two calls] |
| Area | Work and a failure that showed nothing, or one message for each file. |
| Divergence reason | A caption showed an hourglass in the closed extensions menu only. Vector Storage raised a message for each file, and did not say how many there are. An asset that could not be downloaded left a line in the console, and its button looked as before. |
| Target seam | `showRunningWork()` and `withRunningWork()` in `public/scripts/sillybunny-request-errors.js`, which load `sillybunny-running-work.js` with the first work. |
| Adapter shape | The row of a caption stands for the request, and not for the question about the prompt before it. `trackFiles()` is a generator around the files of a loop, so the row also goes after an error or a `return`. The row comes with the first file that is not ready, because most runs before a reply find nothing to do. The ring shows only when the user pressed Vectorize All. |
| Protecting tests | `tests/e2e/extensions/extension-work.e2e.js` (`work and failures that had no row and no message`); `tests/unit/extensions/work-messages.test.js` (`the files that Vector Storage prepares`). |
| Validation | 2027-01-01: root and tests lint; unit suite; the browser spec with answers of the test. No run with a real captioning or embedding model. |
| Rollback path | Take the two wrappers away and restore the message in `vectorizeFile()`. |
| Last reviewed | 2027-01-01, notification centre, phase 10 |
| Owner | The toast and notification forms work. |

### `public/scripts/power-user.js` and `public/index.html` - Toasts position setting

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [one import; `toast_position` in the `power_user` defaults; `applyPositionsEarly()` right after the saved settings are assigned in `loadPowerUserSettings()`, before its first await; `applyToastPosition()` at the end of `loadPowerUserSettings()`; `bindToastPositionSelect()` after the `#toastr_position` handler]; `public/index.html` [subtitle of the Notifications row; new Toasts row with the select `#toast_position`] |
| Area | Customize ▸ Bars & Panels ▸ Notifications: where toasts and in-app notifications show. |
| Divergence reason | Toasts and in-app notifications are two forms of message with a position each. Upstream's `toastr_position` stays the position of in-app notifications, and `toast_position` is the position of toasts. The Notifications subtitle names the form that its position moves. |
| Target seam | `public/scripts/sillybunny-toast-position.js` (default, validation, apply, select binding); `setToastPosition()` in `public/scripts/sillybunny-toast-motion.js`. |
| Adapter shape | One import, one default, two calls at load (the early one moves the overlay and the notification container as soon as `power_user` is assigned; the later one also shows the position in the select) and one call that binds the select, each marked `SillyBunny:`; plus the markup of the row. `toast_position` is a global `power_user` key; absent means `toast-bottom-center`; no theme carries it. |
| Protecting tests | `tests/unit/dialogs/sillybunny-toast-position.test.js`; `tests/e2e/dialogs/toast-position-setting.e2e.js`; `tests/audit/settings-inventory.e2e.js` (Bars & Panels section; `tests/support/fixtures/settings-inventory.json`); `tests/unit/ci/sillybunny-lexicon-coverage.test.js` (entry for both controls). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `power-user.js`, remove the import, the `toast_position` default and the three calls. In `index.html`, remove the Toasts row and restore the earlier Notifications subtitle. `sillybunny-toast-position.js` can stay; nothing else imports it. A saved `toast_position` is ignored once nothing reads it. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | The toast and notification forms work. |

### `public/script.js` and `public/scripts/group-chats.js` - a chat that is not saved

| Field | Value |
| --- | --- |
| File | `public/script.js` [`saveChatImmediately()`: a save, the refusal and the general failure; the `beforeunload` handler; the end of `flushPendingChatSavesForNavigation()`]; `public/scripts/group-chats.js` [`saveGroupChatImmediately()`: a save, no answer, and a refused save] |
| Area | Failed saves of a Roleplay chat. |
| Divergence reason | Upstream's message asks for a reload, which loses the messages that are not saved yet, and a group says nothing when the server does not answer. SillyBunny's message stays on screen until that chat file is saved, and leaving the page or the chat asks first. |
| Target seam | `reportUnsavedChat()`, `reportSavedChat()` and `leaveChat()` in `public/scripts/chat-save-guard.js`; `raiseNotice()` and `isWorkHeld()` in `public/scripts/sillybunny-request-errors.js`. |
| Adapter shape | Each save builds a `saveTarget` (owner and file). Each `toastr.error()` about a failed save is one marked `reportUnsavedChat(saveTarget)` call, with `{ wouldShrink: true }` where the server answers `destructive`. A flag keeps the `catch` from reporting that refusal again. A save that worked calls `reportSavedChat(saveTarget)`, also for a branch or a checkpoint. The group save catches a request without an answer, reports it and throws it on. `beforeunload` also asks while `isWorkHeld()`. `flushPendingChatSavesForNavigation()` ends in `leaveChat()`, which saves an unsaved chat once more, then asks. `reloadSafely()` passes `{ asks: false }`, because it asks itself. |
| Protecting tests | `tests/unit/chat/unsaved-chat-notice.test.js`; `tests/unit/chat/unsaved-group-chat-notice.test.js`; `tests/e2e/dialogs/notification-events.e2e.js` (the message leaves after a save, and Reload asks). Leaving a chat: the last group of the first file. |
| Validation | 2026-12-30: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Restore upstream's `toastr.error()` calls, with their texts in the locale files. Remove the `saveTarget` lines, the `.catch()` of the group request, the `isWorkHeld()` condition, the functions of the seam and their tests. |
| Last reviewed | 2026-12-30, notification centre, phase 4. |
| Owner | The toast and notification forms work. |

### `public/script.js` and `public/scripts/personas.js` - what `saveSettings()` answers after a failure

| Field | Value |
| --- | --- |
| File | `public/script.js` [`saveSettings()` with `onFailureShown`; `saveSettingsInner()`]; `public/scripts/personas.js` [`savePersonaSettingsNow()` with `onFailureShown`; the message of a restore that skipped a part] |
| Area | Failed saves of the settings and of personas. |
| Divergence reason | A persona is saved with the settings, whose failure already has a message. The persona editor must know that the user has been told, so that one failure does not raise two. A restore that skipped a part is a warning, which the notification centre keeps. |
| Target seam | The save of the persona editor in `public/scripts/sillybunny-persona-detail.js`. |
| Adapter shape | `saveSettingsInner()` answers `null` for a failure that has been shown. `saveSettings()` turns it into upstream's `false` and calls `onFailureShown`. `savePersonaSettingsNow()` passes that callback on and still answers true or false. The restore uses `toastr.warning()`. |
| Protecting tests | `tests/unit/settings/settings-save-queue.test.js`; `tests/unit/editors/sillybunny-persona-detail.test.js`; `tests/unit/data/account-action-notices.test.js` (the restore). |
| Validation | 2026-12-29: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Return `false` for each failure in `saveSettingsInner()`, remove `onFailureShown` from both functions and restore `toastr.success()`. The persona editor then shows its message beside that of the settings. |
| Last reviewed | 2026-12-29, notification centre, phase 3. |
| Owner | The toast and notification forms work. |

### `public/script.js` and `public/scripts/utils.js` - the reason of a refused import

| Field | Value |
| --- | --- |
| File | `public/script.js` [`importCharacter()`]; `public/scripts/utils.js` [`importFromExternalUrl()`] |
| Area | Imports of a character file and from a link. |
| Divergence reason | Upstream blames the file for each refusal, also when the disk is full, and shows a failed import from a link as information, which the notification centre does not keep. |
| Target seam | none: permanent hook (each is the message of an upstream request). |
| Adapter shape | The character import shows the reason in the server's answer. An answer that starts with `<` is a page of a proxy, and its status text shows instead. The import from a link uses `toastr.error()`. |
| Protecting tests | `tests/unit/data/account-action-notices.test.js` (`an import that the server refuses`); `tests/e2e/dialogs/notification-events.e2e.js`. |
| Validation | 2026-12-29: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Restore upstream's text in `importCharacter()` and `toastr.info()` in `importFromExternalUrl()`. |
| Last reviewed | 2026-12-29, notification centre, phase 3. |
| Owner | The toast and notification forms work. |

### `public/script.js` - a Continue that added nothing

| Field | Value |
| --- | --- |
| File | `public/script.js` [handler of `#option_continue`] |
| Area | Continue from the composer menu. |
| Divergence reason | A model can end a Continue without a word. The reply then looks as if nothing had run, and upstream says nothing. |
| Target seam | `runContinue()` in `public/scripts/sillybunny-request-errors.js`. |
| Adapter shape | The handler runs `Generate('continue')` through `runContinue()`, which compares the last message before and after. A slash command, and the automatic Continue with its `generationOptions`, call `Generate()` directly. |
| Protecting tests | `tests/unit/dialogs/page-notices.test.js` (`a Continue that the user pressed`); `tests/unit/chat/auto-continue-gates.test.js`. |
| Validation | 2026-12-29: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Call `Generate('continue', buildOrFillAdditionalArgs())` directly, and remove `runContinue()` with its tests. |
| Last reviewed | 2026-12-29, notification centre, phase 3. |
| Owner | The toast and notification forms work. |

### `public/scripts/openai.js` - messages about prompts, presets and a replaced model

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`prepareOpenAIMessages()`: prompts and agents that are too long; `getStatusOpen()`: the model list; `saveOpenAIPreset()`; `onPresetImportFileChange()`] |
| Area | Chat Completion messages that stay in the notification centre. |
| Divergence reason | Upstream's toasts do not say that no reply is coming or which preset failed, also show when tokens are only counted, and miss a server that does not answer. Nothing says that a list without the chosen model selected another one. |
| Target seam | `raiseNotice()` and `withdrawNotice()` in `public/scripts/sillybunny-request-errors.js`; `reportReplacedModel()`, `reportUnsavedPreset()` and `reportSavedPreset()` in `public/scripts/sillybunny-model-options.js`. |
| Adapter shape | `prepareOpenAIMessages()` makes `isUserReply` and one key for each preset at its start. Two marked `raiseNotice()` calls take the place of `toastr.error()`, and `withdrawNotice()` runs where a prompt fits, all behind `isUserReply`. Both preset requests turn a missing answer into a failure and call `reportUnsavedPreset()` or `reportSavedPreset()`. The status check compares the model before and after its list is filled. |
| Protecting tests | `tests/unit/connections/openai-kept-notices.test.js`. |
| Validation | 2026-12-29: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Restore upstream's three `toastr.error()` calls, and remove `isUserReply`, the two keys, both `.catch(() => null)`, the calls of the seam and the two imports. |
| Last reviewed | 2026-12-29, notification centre, phase 3. |
| Owner | The toast and notification forms work. |

### `public/scripts/extensions.js` - messages about failed, updated and outdated extensions

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js` [`activateExtensions()` collects the names that did not load; `updateExtension()`; `switchExtensionBranch()`; `checkForExtensionUpdates()`] |
| Area | Extension messages that stay in the notification centre. |
| Divergence reason | Upstream marks a failed extension only on the Manage Extensions button, and its messages about a reload or an available update leave after a few seconds, during the start, with nothing to press. A failed update without an answer says nothing. |
| Target seam | `reportFailedExtensions()` and `raiseReloadNotice()` in `public/scripts/extension-load-errors.js`; `reloadSafely()` in `public/scripts/sillybunny-safe-reload.js`; `raiseNotice()` in `public/scripts/sillybunny-request-errors.js`. |
| Adapter shape | `failedExtensionNames` is filled beside each load error and reported once at the end of the activation. `raiseReloadNotice()` gives an update and a branch switch a Reload button. The list of available updates opens the extension list on a click. An update that the user started reports a failed request, and a quiet one does not. |
| Protecting tests | `tests/unit/extensions/extension-kept-notices.test.js`; `tests/unit/extensions/extension-load-errors.test.js`; `tests/unit/dialogs/safe-reload.test.js`. |
| Validation | 2026-12-29: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Restore upstream's `toastr` calls, and remove `failedExtensionNames`, the calls of the seam and the marked imports. |
| Last reviewed | 2026-12-29, notification centre, phase 3. |
| Owner | The toast and notification forms work. |

### `public/scripts/user.js` - messages about a backup and settings snapshots

| Field | Value |
| --- | --- |
| File | `public/scripts/user.js` [`backupUserData()`; `restoreSnapshot()`; `makeSnapshot()`] |
| Area | Backup export and settings snapshots. |
| Divergence reason | Upstream reads each error answer as JSON, but the server sends plain text for most failures, so the page shows nothing. A failed export of several minutes was a short toast. Cancel in the restore dialog counted as an error. |
| Target seam | `raiseNotice()` and `withdrawNotice()` in `public/scripts/sillybunny-request-errors.js`. |
| Adapter shape | Each function writes the server's reason to the console and raises one message with one text in its `catch`. The backup, the new snapshot and the restore have one key each, which a success withdraws. The restore returns on Cancel. |
| Protecting tests | `tests/unit/data/account-action-notices.test.js`; `tests/e2e/data/backup-export-failure.e2e.js`; `tests/e2e/dialogs/notification-events.e2e.js`. |
| Validation | 2026-12-29: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Restore upstream's `toastr.error()` calls beside the `response.json()` reads, and remove the three keys and the import. |
| Last reviewed | 2026-12-29, notification centre, phase 3. |
| Owner | The toast and notification forms work. |

### The Summarize, Vector Storage and Character Expressions extensions - the end of a long job

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/memory/index.js` [`forceSummarizeChat()`, `summarizeChat()` and its three sources, `onChatEvent()`]; `public/scripts/extensions/vectors/index.js` [`onVectorizeAllClick()`, `synchronizeChat()`, the files job]; `public/scripts/extensions/expressions/index.js` [`onClickGenerateMissingSprites()`, `onClickExpressionUploadPackButton()`] |
| Area | Results of long extension jobs in the notification centre. |
| Divergence reason | A failed summary left its progress message for good, a vectorization that stopped looked like one that ended, a second press ended the progress of the first run, and a sprite pack without images said nothing. The result of a job of several minutes left after a few seconds. |
| Target seam | `raiseNotice()` and `noteAutomaticSummary()` in `public/scripts/sillybunny-request-errors.js`; `openExtensionSettings()` in `public/scripts/sillybunny-home/shell-targets.js`; `describeOpenChat()` in `public/scripts/server-generations.js`. |
| Adapter shape | The sources of a summary return it, throw `EmptySummaryError` on an empty one, and return `null` after Stop or another chat and `undefined` when nothing was done, which `forceSummarizeChat()` reports. That throws a failed request on. `synchronizeChat()` answers `undefined`, not `-1`, when another process blocks it or its chat is no longer open. Results of the vectors and sprites jobs open the extension's settings on a click. `isVectorizingAll` keeps a second press from starting. Each job reads the key and the name of its chat before it starts. A pack of 0 images is a warning. |
| Protecting tests | `tests/unit/extensions/job-kept-notices.test.js`; `tests/unit/conversation/conversation-mode-scoped-profile.test.js` (Conversation mode's summaries). |
| Validation | 2026-12-29: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Restore upstream's `toastr` calls, the `-1` of a blocked `synchronizeChat()`, and the warnings with an empty `return` in the three sources of a summary, and remove `isVectorizingAll` and the marked imports. |
| Last reviewed | 2026-12-30, notification centre, phase 4. |
| Owner | The toast and notification forms work. |

### `public/scripts/chats.js` and `public/scripts/extensions/shared.js` - warnings without a `timeOut` of 0

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [the external media warning]; `public/scripts/extensions/shared.js` [the WebGPU and WebLLM warnings] |
| Area | Warnings that upstream keeps on screen. |
| Divergence reason | In SillyBunny, an error or a warning with a `timeOut` of 0 is critical and holds back the banners behind it. These three lose no work, so they leave the screen and stay in the notification centre. |
| Target seam | The timing rule in `public/scripts/sillybunny-toast-motion.js`. |
| Adapter shape | The three `toastr.warning()` calls have no `timeOut` and no `extendedTimeOut`. Their other options and texts are upstream's. |
| Protecting tests | `tests/unit/dialogs/kept-warnings.test.js` (no call outside `public/script.js` has a `timeOut` of 0 of its own). |
| Validation | 2026-12-29: root and tests lint, frontend budgets, full unit suite; related e2e specs. |
| Rollback path | Put `timeOut: 0` and, in `shared.js`, `extendedTimeOut: 0` back into the three calls. |
| Last reviewed | 2026-12-29, notification centre, phase 3. |
| Owner | The toast and notification forms work. |

### Confirm response labels

| Field | Value |
| --- | --- |
| File | `public/script.js` [`callPopup` marks `#dialogue_popup_ok` `is-destructive` for the types that delete; confirm verbs]; `public/scripts/popup.js` [`cancelButtonProvided` argument to `framePopup()`; default captions keep their template key as `data-i18n`]; `public/scripts/sysprompt.js` [passes the template name; confirm verbs]; `public/scripts/templates/themeImportWarning.html` and `public/scripts/templates/migrateInstructPrompt.html` [bodies no longer name the buttons]; confirm verbs (an `okButton` string or a `confirmVerb` spread) in `public/scripts/PromptManager.js`, `public/scripts/backgrounds.js`, `public/scripts/chat-backups.js`, `public/scripts/chats.js`, `public/scripts/data-maid-dialog.js`, `public/scripts/extensions/regex/index.js`, `public/scripts/group-chats.js`, `public/scripts/preset-manager.js`, `public/scripts/reasoning.js`, `public/scripts/secrets.js`, `public/scripts/world-info.js`, `public/scripts/BulkEditOverlay.js`, `public/scripts/RossAscends-mods.js`, `public/scripts/bookmarks.js`, `public/scripts/extensions.js`, `public/scripts/macros/engine/MacroDiagnostics.js`, `public/scripts/openai.js`, `public/scripts/personas.js`, `public/scripts/power-user.js`, `public/scripts/slash-commands.js`, `public/scripts/tags.js`, `public/scripts/utils.js`, `public/scripts/welcome-screen.js`, `public/scripts/extensions/quick-reply/src/QuickReply.js`, `public/scripts/extensions/quick-reply/src/ui/SettingsUi.js`, `public/scripts/extensions/tts/volcengine.js`, `public/scripts/extensions/assets/index.js`, `public/scripts/extensions/connection-manager/index.js`, `public/scripts/extensions/expressions/index.js`, `public/scripts/extensions/gallery/index.js` and `public/scripts/extensions/translate/index.js` |
| Area | Confirmation response labels and destructive confirmation defaults. |
| Divergence reason | Upstream confirmations use the generic OK or Yes button, and the default result is the affirmative one. SillyBunny names the affirmative response with the action's own verb and labels the default negative response Cancel, so a destructive confirmation does not default to the affirmative. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js` (`replaceDefaultNegativeLabel()`); `public/scripts/sillybunny-delete-confirm.js` (`confirmVerb`). |
| Adapter shape | Upstream handlers and result values stay. Each upstream confirm sets an `okButton` verb or spreads ``confirmVerb(t`Verb`, { destructive, negative })`` from `sillybunny-delete-confirm.js` under a `SillyBunny:` marker: `negative` passes `cancelButton`, so the frame keeps a negative that is not a cancel; `destructive` sets the negative default and the destructive class. Destructive confirms add `is-destructive` to `popup.okButton` in `onOpening`. Third-party confirms keep the frame's default Yes. `popup.js` keeps each default caption's template key as `data-i18n` (`popup-button-yes`, `-no`, `-save`, `-crop`, `popup-button-cancel`). `sysprompt.js` passes the template name. |
| Protecting tests | `tests/unit/dialogs/popup-contract.test.js`; `tests/unit/dialogs/sillybunny-popup-frame.test.js`; `tests/unit/dialogs/confirm-verbs.test.js` (every upstream confirm sets a verb); `tests/unit/dialogs/popup-default-captions.test.js`; `tests/e2e/dialogs/destructive-first-paint.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/editors/world-info-editor.e2e.js`; `tests/e2e/dialogs/native-dialog-replacements.e2e.js`; `tests/e2e/lists/character-list.e2e.js`; `tests/e2e/lists/tag-manager.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In each listed file, remove the `okButton` verb strings, `confirmVerb` spreads and `defaultResult: POPUP_RESULT.NEGATIVE` options under a `SillyBunny:` marker. In `popup.js`, remove the `cancelButtonProvided` argument to `framePopup()`. In `popup-frame.js`, remove `replaceDefaultNegativeLabel()`. Update `tests/unit/dialogs/popup-contract.test.js` and `tests/unit/dialogs/sillybunny-popup-frame.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Native browser dialog replacements

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/vectors/index.js` [vector index purge confirmation: `openAlert()` and its import]; `public/scripts/extensions/tts/speecht5.js` [speaker deletion confirmation: `openAlert()` and its import] |
| Area | Vector index purge and SpeechT5 speaker deletion confirmations. |
| Divergence reason | Upstream calls the browser's native confirm box for these destructive actions. That box cannot be themed or focus Cancel, and Return can confirm it. SillyBunny awaits the shared Alert instead, which puts Cancel first and focuses it. |
| Target seam | `public/scripts/sillybunny-editor/dialog.js` (`openAlert`). |
| Adapter shape | The action handlers and messages stay. Each confirmation awaits `openAlert()` with Cancel first and focused, a destructive verb response (`Purge Vectors`, `Delete`) and no confirm on Return. |
| Protecting tests | `tests/unit/dialogs/native-dialog-replacements.test.js`; `tests/unit/dialogs/sillybunny-dialog.test.js`; `tests/unit/extensions/tts-voices-dialog.test.js`; `tests/e2e/dialogs/native-dialog-replacements.e2e.js`; `tests/e2e/connections/sillybunny-backend-settings.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Replace each `await openAlert(...)` under a `SillyBunny:` marker with the native call: `confirm('Are you sure you want to delete this speaker?')` in `speecht5.js`, `confirm('Are you sure?')` in `vectors/index.js`. Remove the `openAlert` imports. Drop the matching cases in `tests/unit/dialogs/native-dialog-replacements.test.js`, `tests/unit/extensions/tts-voices-dialog.test.js` and `tests/e2e/dialogs/native-dialog-replacements.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Chat History Window and saved-chat deletion

| Field | Value |
| --- | --- |
| File | `public/script.js` [awaited `openChatHistoryDialog({ select })` call; `.PastChat_cross` handler with `openAlert()`; handlers of the label tools]; `public/index.html` [`#chat_management_tools` with the label tools]; `public/style.css` [`#shadow_select_chat_popup.sb-chat-history-compat-open` rule; header and label tools of `#select_chat_popup`]; `public/css/mobile-styles.css` [`#select_chat_popup` mobile sizing removed]; `public/css/popup-safari-fix.css` [`#select_chat_popup` sizing removed]; `public/css/chat-backups.css` [marker comment]; `public/scripts/group-chats.js` [`toastFailure` option of `deleteGroupChatByName()`] |
| Area | Chat History and saved-chat deletion. |
| Divergence reason | Upstream shows Chat History as a legacy popup with a fixed mobile size. SillyBunny moves the same nodes into the shared Window, so the list scrolls, and adds Selection Mode, which reports failed deletes once. Deleting a saved chat uses a Cancel-first destructive Alert. |
| Target seam | `public/scripts/sillybunny-chat-dialogs.js` (`openChatHistoryDialog`); `public/scripts/sillybunny-chat-history-selection.js`; `public/scripts/sillybunny-editor/dialog.js`. |
| Adapter shape | The Chat History nodes move into the shared Window, frame-search changes go to the existing input handler, and every source node is restored on close. The wrapper keeps its legacy display state. Each row is a shared entity row with one menu (Select, Rename, Export, Delete) that clicks the hidden upstream action nodes in `.sb-chat-history-legacy-actions`. `openChatHistoryDialog()` is async, waits for the entity list sheet and the Selection Mode module, and takes `select` from the `selectChats` data of the `#option_select_chat` click; a failed load still opens the Window. Selection Mode passes `toastFailure: false` to `deleteGroupChatByName()`, which then shows no toast for a refused delete. `.PastChat_cross` uses a Cancel-first destructive Alert. |
| Protecting tests | `tests/unit/dialogs/sillybunny-chat-dialogs.test.js` (including the sheet wait); `tests/unit/lists/sillybunny-chat-history-selection.test.js`; `tests/unit/lists/sillybunny-chat-history-owner.test.js` (groups, a changed owner); `tests/unit/chat/group-chats-failure-guards.test.js` (`toastFailure`); `tests/e2e/lists/chat-history-selection.e2e.js`; `tests/e2e/dialogs/sillybunny-overlays.e2e.js` (rows, menu, fills); `tests/e2e/mobile/mobile-shell-smoke.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/unit/data/chat-backups.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `script.js`, remove the `openChatHistoryDialog` import and call and restore the upstream popup flow; put the `Popup` confirmation back in the `.PastChat_cross` handler in place of `openAlert()`. Restore the `#select_chat_popup` sizing in `mobile-styles.css` and `popup-safari-fix.css`. Delete the `.sb-chat-history-compat-open` rule in `style.css` and the marker in `chat-backups.css`. Drop `toastFailure`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Bulk Tag Editor Dialog

| Field | Value |
| --- | --- |
| File | `public/scripts/BulkEditOverlay.js` [`show()` and `hide()`; `#dialog` field; `openDialog` import; `sb-dialog__entry` on `#bulkTagInput`]; `public/css/character-group-overlay.css` [marked rules: the legacy bulk editor as a transparent child of the Dialog] |
| Area | Bulk character and group tag editing. |
| Divergence reason | Upstream appends the bulk tag editor to the page as a custom overlay with its own heading and close control. SillyBunny moves the same markup into the shared Dialog, so it gets the standard title, Close action and phone sheet, and the tag search input matches the other framed searches. |
| Target seam | `public/scripts/sillybunny-editor/dialog.js` (`openDialog`). |
| Adapter shape | The existing bulk-tag markup is parsed into a fragment, its wrapper moves into a Dialog that supplies the title and Close action, and the action controls and IDs stay. The tag search input carries the shared `sb-dialog__entry` class; its handlers are unchanged. |
| Protecting tests | `tests/unit/lists/bulk-edit-overlay.test.js`; `tests/e2e/dialogs/sillybunny-overlays.e2e.js`; `tests/e2e/lists/character-list.e2e.js`. |
| Validation | 2026-10-23: root lint, `git diff --check`, frontend budgets, full Jest, Chromium e2e of overlays, character list, mobile shell smoke, dialog tiers, popup scroll. |
| Rollback path | In `BulkEditOverlay.js`, restore `document.body.insertAdjacentHTML('beforeend', this.#getHtml())` in `show()` and `document.body.removeChild()` in `hide()`; remove the `openDialog` import, the `#dialog` field and `sb-dialog__entry`. Revert the marked rules in `character-group-overlay.css`. Update the bulk-tag cases in the three tests. |
| Last reviewed | 2026-10-27, PR #870. |
| Owner | UI overhaul integrator. |

### Side-panel engine and MovingUI seam

| Field | Value |
| --- | --- |
| File | `public/scripts/RossAscends-mods.js` [three `.sb-side-panel` early returns in `dragElement()`; `closeTopmostSidePanelOnEscape` call in the Escape handler]; `public/scripts/power-user.js` [`side-panel.js` import; `configureMovingUIState()`, `resetSidePanelSides()` calls; `applyMovingUIState()` guards] |
| Area | MovingUI and side-panel layout. |
| Divergence reason | Upstream MovingUI lets any floating panel be dragged anywhere, including over the chat. SillyBunny docks registered panels in the gaps beside the chat, so MovingUI must skip them and save only the side each panel sits on. |
| Target seam | `public/scripts/sillybunny-editor/side-panel.js`. |
| Adapter shape | MovingUI calls stay compatible while registered panel descendants are guarded. Existing state entries go through the side controller, and only `{ left, right }` is saved. Reset and MovingUI off restore the declared defaults. |
| Protecting tests | `tests/unit/mobile/side-panel.test.js`; `tests/e2e/mobile/side-panel-engine.e2e.js`; `tests/e2e/mobile/mobile-shell-smoke.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `RossAscends-mods.js`, remove the three `.sb-side-panel` early returns in `dragElement()` and the `closeTopmostSidePanelOnEscape` call. In `power-user.js`, remove the `side-panel.js` import, the `configureMovingUIState()` and `resetSidePanelSides()` calls and the `applyMovingUIState()` guards; panels fall back to free dragging. Drop `tests/unit/mobile/side-panel.test.js` and `tests/e2e/mobile/side-panel-engine.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Side-panel adapters

| Field | Value |
| --- | --- |
| File | `public/scripts/authors-note.js` [import of `side-panels.js`; `registerAuthorsNotePanel`, `toggleAuthorsNotePanel`, `closeAuthorsNotePanel`, `refreshAuthorsNotePanel` calls]; `public/scripts/cfg-scale.js` [`registerCfgPanel`, `toggleCfgPanel`, `closeCfgPanel` calls]; `public/scripts/logprobs.js` [`registerTokenProbabilitiesPanel`, `toggleTokenProbabilitiesPanel`, `closeTokenProbabilitiesPanel` calls; its view render passed as `onOpen`]; `public/scripts/extensions/expressions/index.js` [`sb:side-panel-layout` listener] |
| Area | Author's Note, CFG and Token Probabilities presentation. |
| Divergence reason | Upstream shows Author's Note, CFG and Token Probabilities as free-floating panels that can cover the chat. SillyBunny docks them beside the chat, or in a bottom sheet on phones, so they stay usable while the chat stays readable. Visual Novel sprites follow the docked canvas width. |
| Target seam | `public/scripts/sillybunny-editor/adapters/side-panels.js`; `public/scripts/sillybunny-editor/side-panel.js`. |
| Adapter shape | Source inputs, IDs, names, values, events and save handlers stay. Controls become preference rows; existing triggers and Escape close targets go through the dock controller; the logprob token DOM and keyboard handlers stay. `logprobs.js` passes its view render to `registerSidePanel` as `onOpen` (the render skips a hidden view) and does not render the hidden panel itself. Recent Chats uses the same controller from `sillybunny-tabs.js`. Visual Novel sprites follow the docked canvas geometry. |
| Protecting tests | `tests/unit/mobile/side-panel-adapters.test.js`; `tests/e2e/mobile/side-panel-adapters.e2e.js` (docked panels; Token Probabilities render on open); `tests/e2e/mobile/side-panel-engine.e2e.js`; `tests/e2e/mobile/mobile-shell-smoke.e2e.js`; `tests/unit/editors/authors-note-chat-metadata.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `authors-note.js`, `cfg-scale.js` and `logprobs.js`, remove the `side-panels.js` imports and the `register...Panel()`, `toggle...Panel()` and `close...Panel()` calls, and restore the upstream show and hide code. In `expressions/index.js`, remove the `sb:side-panel-layout` listener. Drop `tests/unit/mobile/side-panel-adapters.test.js` and `tests/e2e/mobile/side-panel-adapters.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Window-tier tools

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/token-counter/index.js` [`tokenCounterOptions()` spread]; `public/scripts/extensions/token-counter/style.css` [marked rules]; `public/scripts/samplerSelect.js` [`adaptSamplerSelectList()` call]; `public/scripts/power-user.js` [`adaptDebugMenu()` lazy import and call]; `public/scripts/data-maid-dialog.js` [Data Maid dialog code split out of upstream's `data-maid.js`; port upstream changes to that dialog here]; `public/scripts/templates/dataMaidCategory.html` [category as an expander row, with no upstream drawer classes and no `Show or Hide Files` label]; `public/scripts/templates/dataMaidDialog.html` [marked hunks]; `public/css/data-maid.css` [marked rules]; `public/style.css` [`data-maid.css` import cache key]; `public/index.html` [stylesheet keys, see the "stylesheet cache keys" entry] |
| Area | Token Counter, sampler visibility, Data Maid and viewer, Debug Menu. |
| Divergence reason | Upstream opens these tools as popups with loose checkboxes and buttons. SillyBunny presents them as Windows with shared rows, so long lists scroll, switches sit at the row end and destructive Data Maid actions default to Cancel. |
| Target seam | `public/scripts/sillybunny-editor/adapters/window-tools-dialogs.js` (`tokenCounterOptions`, `adaptSamplerSelectList`, `adaptDebugMenu`); shared Popup frame and row factories. |
| Adapter shape | Token Counter, sampler visibility, debug actions and Data Maid results keep their sources of truth. The adapter adopts sampler checkboxes and delegated debug action nodes and sets explicit Window tiers; the Popup frame pushes nested Window and Dialog pages. Data Maid keeps its `dataMaid*` classes, action nodes and translation keys; delete confirmations default to Cancel. The results list is one boxed list (`.dataMaidResultsList.ds-pref-group`). Each category is a closed expander row (`.ds-row-expander`, bound by `adoptExpanderRow()` from `sillybunny-editor/rows.js`), and its toggle holds the name, the description and the totals. A refused delete keeps the rows and shows the error toast. A delete that succeeds updates the totals, releases row ids (`releaseRowIds()`) and moves focus to a neighbouring row, else to Scan. The category template has no upstream drawer classes, so the global `.inline-drawer-toggle` handler does not reach it. `setupDialogUI()` builds a banner with `createBanner()` from the two warning lines and removes the template header. `frameHeader()` puts Scan in `.sb-dialog__header-end` before Close and the banner under the header bar. `open()` awaits `loadBannerStyles()`. Scan is disabled while a report loads. The warning's English text is newer than its translation keys, which stay. The Extensions manager keeps its Window tier and row identities. |
| Protecting tests | `tests/unit/dialogs/window-tools-dialogs.test.js`; `tests/unit/data/data-maid-dialog-rows.test.js` (expander rows, focus, refused delete); `tests/e2e/dialogs/window-tools-dialogs.e2e.js` (Scan in the header bar, banner outside the body, toggle name; destructive actions intercepted); `tests/unit/dialogs/sillybunny-dialog-responses.test.js` (delete confirmations default to Cancel); `tests/e2e/dialogs/dialog-opening-layout.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/connections/sillybunny-backend-settings.e2e.js`; `tests/e2e/settings/startup-on-demand.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `tokenCounterOptions()` spread, the `adaptSamplerSelectList()` call and the `adaptDebugMenu()` call. Revert the marked hunks in `data-maid-dialog.js`, the two Data Maid templates and `data-maid.css`, and run `npm run stamp:css`. Delete the Token Counter rules and the added tests. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Window-tier account, override, editor and prompt adapters

| Field | Value |
| --- | --- |
| File | `public/script.js` [`scenarioOverrideOptions()` spread in the character override editor]; `public/scripts/chats.js` [maximized editor and Creator's Notes: `tier: 'window'` and title]; `public/scripts/itemized-prompts.js` [`tier: 'window'` on the itemization and raw prompt popups]; `public/scripts/openai.js` [`customEndpointParametersOptions()` spread] |
| Area | Character overrides, maximized editor, prompt itemization, Custom Endpoint parameters. |
| Divergence reason | Upstream shows these editors and viewers as plain popups that do not fit small screens. SillyBunny presents them in the shared Window with shared rows, so they scroll, fit phones and keep the on-screen keyboard clear of the text. |
| Target seam | `public/scripts/sillybunny-editor/adapters/window-content-dialogs.js`; shared Popup frame, rows and `bindKeyboardInset()`. |
| Adapter shape | `script.js` and `openai.js` load `window-content-dialogs.js` lazily on open, through `importOrReport()`, so a failed load shows one toast and the dialog does not open. Scenario and YAML controls move into Window content with their IDs and attributes. Expanded text and itemization popups pass Window tiers and reuse `bindKeyboardInset()`. The maximized editor title (source label, `h4` or `.ds-field-header`, then group heading) also sets `aria-label`. |
| Protecting tests | `tests/unit/dialogs/window-content-dialogs.test.js`; `tests/e2e/dialogs/window-content-dialogs.e2e.js` (snapshot restore and account writes intercepted); `tests/e2e/mobile/expanded-editor-touch.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/e2e/dialogs/misc-form-dialogs.e2e.js`; `tests/e2e/editors/character-editor-rendering.e2e.js`; `tests/e2e/editors/prompt-manager-characterization.e2e.js`; `tests/e2e/connections/sillybunny-backend-settings.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `scenarioOverrideOptions()` spread in `script.js`, and the `customEndpointParametersOptions()` spread in `openai.js`. Remove the `tier: 'window'` options and titles under a `SillyBunny:` marker in `itemized-prompts.js` and `chats.js`. Drop `tests/unit/dialogs/window-content-dialogs.test.js` and `tests/e2e/dialogs/window-content-dialogs.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Window-tier media adapters

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/assets/index.js` [`callGenericPopup()` of the character browser: `tier: 'window'`, `title`]; `public/scripts/extensions/assets/style.css` [marked rules: asset card titles]; `public/scripts/extensions/stable-diffusion/index.js` [`Popup` of the ComfyUI workflow editor: `tier: 'window'`, `title`; the custom placeholder remove control is a button and removes only its own placeholder]; `public/scripts/extensions/stable-diffusion/comfyWorkflowEditor.html` [the Add placeholder control is a button]; `public/scripts/extensions/stable-diffusion/style.css` [marked rules: workflow editor] |
| Area | Assets character browser and ComfyUI workflow editor. |
| Divergence reason | Upstream opens the asset browser and the ComfyUI workflow editor as popups sized for desktop. SillyBunny gives them explicit Window tiers, so their long content scrolls in the shared frame and fits phones. |
| Target seam | Shared Popup frame (`public/scripts/sillybunny-editor/popup-frame.js`) plus the feature-local editor styles. |
| Adapter shape | Window tiers are set without replacing source content or changing results. The existing Characters title is reused, asset card titles are constrained within their cards, ComfyUI workflow saves stay on the existing route, and the JSON textarea stays the editor scroller. |
| Protecting tests | `tests/e2e/dialogs/window-media-dialogs.e2e.js` (asset downloads and workflow reads and saves intercepted); `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/data/character-import.e2e.js`; `tests/e2e/dialogs/utility-dialogs.e2e.js`; `tests/e2e/mobile/mobile-shell-smoke.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `tier: 'window'` and `title` options from the `callGenericPopup()` call in `assets/index.js` and the `Popup` call in `stable-diffusion/index.js`; remove the `interactable` class, `role` and `aria-label` of the two placeholder controls in `stable-diffusion/index.js` and `comfyWorkflowEditor.html`. Delete the marked rules in `assets/style.css` and `stable-diffusion/style.css`. Drop `tests/e2e/dialogs/window-media-dialogs.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Quick Reply editor window

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/quick-reply/src/QuickReply.js` [`adaptQuickReplyEditor(dom)` call; Window and title options]; `public/scripts/extensions/quick-reply/src/ui/SettingsUi.js` [`.qr--setListEmpty` empty line takes the row inset]; `public/scripts/extensions/quick-reply/style.css` [QR-only layout and minimized-debugger rules; `.qr--labels` row rule skips floating rows; `.qr--inputGroup` rules removed; group box takes the boxed-list group] |
| Area | Quick Reply editor, context-set rows, execution debugger and minimized debugger. |
| Divergence reason | Upstream lays the Quick Reply editor out for desktop only. SillyBunny shows it in the shared Window with shared rows, so it scrolls and fits phones, and the execution debugger stacks on narrow screens. |
| Target seam | `public/scripts/extensions/quick-reply/src/sillybunny-editor.js` (`adaptQuickReplyEditor`); shared rows; `public/scripts/sillybunny-editor/popup-frame.js`. |
| Adapter shape | The template, control identities, IDs, input, change and click listeners, live persistence, parser, debug controller, Popup callbacks and results stay. `QuickReply.js` passes Window and title options and uses shared select, switch, entry and spin rows; Title, Label and Automation ID are floating entry rows in template order. The icon picker stacks in the existing Popup frame. Feature CSS loads from the Quick Reply manifest; QR-only layout stays in `style.css`. |
| Protecting tests | `tests/unit/extensions/quick-reply-editor.test.js`; `tests/e2e/extensions/quick-reply-editor.e2e.js` (live fields, debugger split and stack); `tests/e2e/dialogs/utility-dialogs.e2e.js`; `tests/e2e/extensions/quick-reply-bar-layout.e2e.js`; `tests/e2e/mobile/mobile-shell-smoke.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `adaptQuickReplyEditor()` call and the Window and title options in `QuickReply.js`. Delete the marked rules in `quick-reply/style.css`. Drop `tests/unit/extensions/quick-reply-editor.test.js` and `tests/e2e/extensions/quick-reply-editor.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Window-tier Data Bank, Regex and API Keys adapters

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [Data Bank manager, attachment viewer and notepad: `tier: 'window'` and `title`]; `public/scripts/scrapers.js` [scraper notepad: `tier: 'window'` and `title`]; `public/scripts/extensions/regex/index.js` [editor, `Step-By-Step Transformation` and `Final Output` popups: `tier: 'window'` and `title`]; `public/scripts/extensions/regex/debugger.css` [Run Test row `min-height: 44px` removed; marked rules]; `public/scripts/extensions/regex/debugger.html` [marked hunks] |
| Area | Data Bank, notepads, Regex editor and debugger. |
| Divergence reason | Upstream opens these as desktop-sized popups. SillyBunny gives them explicit Window tiers and titles and lets nested pages stack in one frame, so each one scrolls, fits phones and keeps one Back path. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js`; `public/scripts/sillybunny-editor/dialog.js`; feature-local frame CSS. |
| Adapter shape | Popup content, IDs, listeners, drop target, result values and persistence stay. Explicit Window tiers and titles are passed; nested Dialog and Window popups use the existing page presentation; expanded Regex navigation goes to the frame body; the debugger's result lists stay internal. Scope headings stay shared group headings outside each boxed sortable list, and every rule keeps its upstream identity and handlers. Notepads keep the Cancel and Save header. |
| Protecting tests | `tests/e2e/dialogs/window-dialogs.e2e.js` with `tests/support/helpers/window-dialogs.js` (Data Bank, Regex, API Keys surfaces); `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/utility-dialogs.e2e.js`; `tests/unit/dialogs/popup-contract.test.js`; `tests/unit/dialogs/sillybunny-popup-frame.test.js`; `tests/unit/connections/secrets.test.js`; `tests/unit/connections/secret-inputs.test.js`; `tests/e2e/extensions/sillybunny-debugger.e2e.js`; `tests/e2e/editors/sillybunny-editor-rows-layout.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `tier: 'window'` and `title` options at the marked `callGenericPopup()` and `Popup` calls in `chats.js`, `scrapers.js` and `regex/index.js`. Revert the marked hunks in `regex/debugger.css` and `regex/debugger.html`. Drop `tests/e2e/dialogs/window-dialogs.e2e.js` and `tests/support/helpers/window-dialogs.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Dialog action rows

| Field | Value |
| --- | --- |
| File | `public/scripts/personas.js` [persona selection popup: `tier: 'dialog'`]; `public/scripts/tags.js` [tag deletion `openAlert()` with destructive response]; `public/scripts/slash-commands.js` [`/buttons` popup: `tier: 'dialog'`] |
| Area | Persona and tag actions and slash-command buttons. |
| Divergence reason | Upstream shows persona choices, tag actions and `/buttons` results as Alerts full of loose buttons. SillyBunny puts them in the Dialog tier as shared action rows, so long lists scroll and the actions line up. |
| Target seam | Shared Popup frame; `public/scripts/sillybunny-editor/rows.js`. |
| Adapter shape | Persona and tag data and slash-command result mapping stay. Only the presentation is adopted: explicit Dialog and destructive options. |
| Protecting tests | `tests/e2e/lists/tag-manager.e2e.js`; `tests/e2e/editors/persona-editor.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/unit/editors/sillybunny-editor-rows.test.js`. No test covers the `/buttons` Dialog. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `tier` and destructive options under a `SillyBunny:` marker in `personas.js`, `tags.js` and `slash-commands.js`; these popups return to the default Alert presentation. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.0 sync (TTS voices moved out) |
| Owner | UI overhaul integrator. |

### TTS Available Voices window

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/tts/index.js` [`onTtsVoicesClick`: hands the provider's voices, the error text and `tts_preview` to `openTtsVoicesDialog()`, loaded with `import()` on first use; the upstream `popup.js` import and the HTML string of rows are gone; `ttsVoicesLoading` ignores a press while the voices load] |
| Area | TTS extension settings, the Available voices button (`#tts_voices`). |
| Divergence reason | Upstream builds a row for every voice at once in a generic popup, with no search; with thousands of voices it opens slowly. SillyBunny opens a content-sized Window with the header search (name, ID, language) and builds rows 50 at a time behind Show More. |
| Target seam | `public/scripts/sillybunny-editor/adapters/tts-voices-dialog.js` (`openTtsVoicesDialog`), on `openDialog` (`sillybunny-editor/dialog.js`), `createListShowMore`, `bindListFocus` and the shared rows. |
| Adapter shape | `fetchTtsVoiceObjects()`, the error string, `tts_preview(voice_id)` and the upstream row classes (`voice_preview`, `voice_lang`, `voice_name`) and preview `<audio id="voice_id">` stay. The window stops every built row's sample when it closes. A press while the voices load does nothing, so one press opens one window. |
| Protecting tests | `tests/e2e/extensions/tts-voices-dialog.e2e.js`; `tests/unit/extensions/tts-voices-window.test.js`; `tests/unit/extensions/tts-voices-dialog.test.js`; `tests/unit/extensions/tts-voices-press.test.js`; `tests/e2e/dialogs/dialog-initial-focus.e2e.js` (`dialog.window.tts-voices`). |
| Validation | 2026-12-22: root and tests lint; the voices unit suites; the voices browser spec (2,000 voices); captures at 1280 and 390 px. |
| Rollback path | Restore upstream's `onTtsVoicesClick` and its `popup.js` import in `tts/index.js`, without `ttsVoicesLoading`; delete `sillybunny-editor/adapters/tts-voices-dialog.js`, its unit tests (`tts-voices-window`, `tts-voices-dialog`, `tts-voices-press`) and browser spec, and its source in `tests/support/helpers/surfaces/dialog-extensions.js`; put the `rows.js` mock back in `tests/support/util/tts-module-harness.js` in place of the adapter's. |
| Last reviewed | 2026-12-22, PR #1196 review fixes |
| Owner | UI overhaul integrator. |

### Tag Manager deletion alert and member callbacks

| Field | Value |
| --- | --- |
| File | `public/scripts/tags.js` [`onTagDeleteClick` (`openAlert`, held `mergeSelect`, `createSelectRow`); `removeTagById`, `deleteTagsById`; `onViewTagsListClick` (`getAvatar`, `getGroupAvatar`, `addMember`, `removeMember`, `actions.deleteMany`)] |
| Area | Tag Manager deletion confirmation and member page data. |
| Divergence reason | Upstream confirms tag deletion with a generic Popup where Return can confirm. SillyBunny uses the shared destructive Alert with Cancel focused and keeps the merge-target control in it. The Tag Manager needs avatar and member callbacks from this file for its member pages. |
| Target seam | `public/scripts/sillybunny-editor/dialog.js` (`openAlert`); `public/scripts/sillybunny-editor/select-row.js` (`createSelectRow`); `public/scripts/sillybunny-tag-manager.js` (`openTagManager`). |
| Adapter shape | Only the confirmation surface and response IDs change; the merge control and deletion persistence stay upstream. The merge select is read through a held reference (`mergeSelect`, a top-level template node that `find()` cannot reach) and adopted into a select row. `openTagManager()` gets the avatar getters and add/remove member callbacks. The removal loop is `removeTagById(id, mergeTagId)`, shared with the bulk Delete (`deleteTagsById` as `actions.deleteMany`), with an `index >= 0` guard before `splice`. |
| Protecting tests | `tests/e2e/lists/tag-manager.e2e.js` (merge target select row; bulk Delete); `tests/unit/dialogs/sillybunny-dialog.test.js`; `tests/unit/lists/sillybunny-tag-manager.test.js` (bulk Delete). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `tags.js`, replace the `openAlert()` call in `onTagDeleteClick` with `callGenericPopup(popupContent, POPUP_TYPE.CONFIRM)` and the `POPUP_RESULT.AFFIRMATIVE` check, and remove the `openAlert` import. Remove the four callbacks from the `openTagManager()` call and their imports. Update the delete case in `tests/e2e/lists/tag-manager.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Tag filter chip expansion

| Field | Value |
| --- | --- |
| File | `public/scripts/tags.js` [`showHiddenTags` in `printTagList()`: `if (!empty)` block that removes the expander and the chips of its own print] |
| Area | Expander chip of a tag filter list that `printTagFilters()` prints without emptying it (#945). |
| Divergence reason | `printTagFilters()` prints with `empty: false`, so upstream's repeat print keeps the expander chip and adds the skipped tags after it, out of sort order. SillyBunny's tag filter picker reads these chips and clicks the expander on open, so it needs a list without the expander, in sort order. |
| Target seam | `public/scripts/sillybunny-editor/tag-filter-menu.js` (`TAG_SELECTOR` skips `.placeholder-expander`; `open()` clicks the expander before it reads the chips). |
| Adapter shape | One block gated by `!empty`. Before the repeat print, `showHiddenTags` removes the direct `.tag` children whose ID is the expander's or belongs to a tag of its own print. Chips that other prints added (the action chips of `printTagFilters()`) stay. Tag data, filter state, `expanded_tags_cache` and the `tags-expanded` class are unchanged. |
| Protecting tests | `tests/unit/lists/sillybunny-tag-filter-expander.test.js` (real `printTagList()` and menu); `tests/unit/lists/sillybunny-tag-filter-menu.test.js`; `tests/unit/lists/sillybunny-character-list-state.test.js` (50-chip limit); `tests/e2e/lists/character-list.e2e.js` (tag filter picker lists every tag past the limit, in order). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `tags.js`, remove the `if (!empty)` block under the `SillyBunny:` marker in `showHiddenTags`. No saved data changes. Remove the expander and order cases of `tests/unit/lists/sillybunny-tag-filter-expander.test.js` and the `tests/e2e/lists/character-list.e2e.js` case. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Utility dialogs - shared content rows

| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js` [Recent Chats settings, `clearContent`]; `public/scripts/personas.js` [persona creation, `clearContent`]; `public/scripts/scrapers.js` [web, wiki and transcript scrapers]; `public/scripts/utils.js` [icon picker]; `public/scripts/extensions/regex/index.js` [import target]; `public/scripts/extensions/quick-reply/src/QuickReplySet.js` [transfer and copy]; `public/scripts/extensions/quick-reply/style.css` [marked rules]; `public/scripts/extensions/stable-diffusion/index.js` [image prompt review]. Templates are unchanged. |
| Area | Utility forms: Recent Chats, persona, regex import, Quick Reply, scrapers, icon picker. |
| Divergence reason | Upstream builds these small forms as popups with loose labels, checkboxes and numeric inputs that overflow on phones. SillyBunny adopts the same inputs into shared rows, so each form scrolls in one body and keeps its IDs, values and validation. |
| Target seam | `public/scripts/sillybunny-editor/adapters/utility-dialogs.js` (`utilityFormOptions`, `regexImportOptions`, `quickReplyTransferOptions`, `scraperDialogOptions`, `iconPickerOptions`). |
| Adapter shape | Each caller spreads an adapter options helper into its Popup and calls cleanup `onClose`; `QuickReplySet.js` loads `utility-dialogs.js` lazily. Source controls, IDs, native handlers, `mainInput`/`inputResults` and upstream validation stay. Quick Reply Copy appends after Transfer, so Transfer stays default. Icon search stays in the body. `clearContent` keeps its Alert heading. YouTube's post-close listener timing stays. |
| Protecting tests | `tests/unit/dialogs/utility-dialogs.test.js`; `tests/e2e/dialogs/utility-dialogs.e2e.js`; `tests/e2e/dialogs/dialog-opening-layout.e2e.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/misc-form-dialogs.e2e.js`; `tests/e2e/editors/persona-editor.e2e.js`; `tests/e2e/lists/character-list.e2e.js`; `tests/e2e/extensions/quick-reply-bar-layout.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `utilityFormOptions()`, `regexImportOptions()`, `quickReplyTransferOptions()`, `scraperDialogOptions()` and `iconPickerOptions()` spreads and their `onClose` calls in the listed files. Delete the marked rules in `quick-reply/style.css`. Drop `tests/unit/dialogs/utility-dialogs.test.js` and `tests/e2e/dialogs/utility-dialogs.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Miscellaneous form dialogs - shared content rows

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [Creator Notes CSS scope, external media]; `public/scripts/power-user.js` [AI Custom CSS; its progress message is cleared by its own element]; `public/script.js` [`promptForMessageScreenshotRange`]; `public/scripts/extensions.js` [extension install, branch switch]; `public/scripts/user.js` [account forms, reset and delete confirmations]. Templates are unchanged. |
| Area | Creator Notes CSS, external media, AI Custom CSS, screenshot range, extension install, account forms. |
| Divergence reason | Upstream builds these forms as popups with raw radios and inputs. SillyBunny adopts the same controls into shared rows, so they fit phones and scroll in one body while keeping their IDs, values and native events. |
| Target seam | `public/scripts/sillybunny-editor/adapters/misc-dialogs.js` (`creatorStylesPreferenceOptions`, `externalMediaOptions`, `customCssAiOptions`, `messageScreenshotOptions`, `installExtensionOptions`, `switchBranchOptions`, `accountFormOptions`). |
| Adapter shape | Callers load `misc-dialogs.js` lazily on open and spread its options into Popup. Source inputs, native events, IDs, password types and autocomplete stay; radios are adopted, not mirrored. URL/branch and screenshot inputs move into the body; `mainInput` and `inputResults` stay. Screenshot rows keep `parseInt` semantics with no new clamping. Reset and delete affirmatives default to Cancel. `script.js` composes `onOpening` with start-field focus and waits for the prior screenshot dialog's `show()` before building the next (fixed IDs would exist twice). A failed load goes through `importOrReport()` and the dialog does not open. |
| Protecting tests | `tests/unit/dialogs/misc-dialogs.test.js`; `tests/e2e/dialogs/misc-form-dialogs.e2e.js`; `tests/e2e/chat/message-screenshot.e2e.js` (no two screenshot forms when reopened while closing); `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`; `tests/unit/dialogs/popup-contract.test.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/preset-lorebook-dialogs.e2e.js`; `tests/e2e/connections/connection-manager-dialogs.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the seven `*Options()` spreads in `chats.js`, `power-user.js`, `script.js`, `extensions.js` and `user.js`. Remove the Cancel defaults on the reset and delete confirmations. Drop `tests/unit/dialogs/misc-dialogs.test.js` and `tests/e2e/dialogs/misc-form-dialogs.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Preset and lorebook dialogs - shared content rows

| Field | Value |
| --- | --- |
| File | `public/scripts/preset-manager.js` [master settings import/export]; `public/scripts/world-info.js` [embedded lorebook import, sorting, assignment]; `public/scripts/personas.js` [persona lorebook assignment]; `public/script.js` [character lorebook dialog]; `public/index.html` [two hunks: the `data-preset-manager-delete-all` buttons of the Chat Completion and Text Completion preset rows are removed, because Manage Presets deletes in bulk, and the markers that give the Chat Completion select an accessible name and put the class order of the other preset buttons on the Text Completion delete button]. Templates are unchanged. |
| Area | Master settings import and export; lorebook import, sorting and assignment. |
| Divergence reason | Upstream shows these choices as popups with raw checkboxes and selects. SillyBunny builds shared rows from the same controls, with Select All only for long lists, so they fit phones while writes and persistence stay upstream. |
| Target seam | `public/scripts/sillybunny-editor/adapters/preset-lorebook-dialogs.js` (`presetChoicesOptions`, `embeddedLorebookOptions`, `lorebookSortingOptions`, `lorebookSelectOptions`). |
| Adapter shape | Callers load `preset-lorebook-dialogs.js` lazily on open and spread its options into Popup. Native choices prepare before Popup construction; Select All shows above five candidates and is excluded from preset results. Sorting inputs move in `onOpening` without changing `inputResults`. Lorebook selects mirror; desktop Select2 stays. `script.js` binds the two select handlers in `onOpening` and sets up Select2 in `onOpen`; the row hides its container. Writes, sorting, imports and persistence stay upstream. A failed load goes through `importOrReport()` and the dialog does not open. |
| Protecting tests | `tests/unit/dialogs/preset-lorebook-dialogs.test.js`; `tests/unit/editors/sillybunny-editor-rows.test.js`; `tests/unit/dialogs/popup-contract.test.js`; `tests/e2e/dialogs/preset-lorebook-dialogs.e2e.js`; `tests/e2e/editors/world-info-sorting.e2e.js`; `tests/e2e/editors/world-info-editor.e2e.js`; `tests/e2e/editors/persona-editor.e2e.js`; `tests/e2e/dialogs/popup-opening-listeners.e2e.js`; `tests/e2e/dialogs/dialog-opening-layout.e2e.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `presetChoicesOptions()` spread in `preset-manager.js`, the `embeddedLorebookOptions()` and `lorebookSortingOptions()` calls in `world-info.js`, and the `lorebookSelectOptions()` calls in `script.js`, `personas.js` and `world-info.js`. Drop the accessible name, the class order and their markers in `index.html`. Drop `tests/unit/dialogs/preset-lorebook-dialogs.test.js` and `tests/e2e/dialogs/preset-lorebook-dialogs.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Preset manager - the list changes after the server has answered

| Field | Value |
| --- | --- |
| File | `public/scripts/preset-manager.js` [`deletePreset()`]. |
| Area | Deleting a preset, with its own Delete or in Manage Presets. |
| Divergence reason | Upstream's `deletePreset()` changes the list before the server answers, so a refused delete hides a preset that still exists. For a name that the list does not hold, its `splice(-1)` drops the last preset from memory, and the next save of that preset writes the values of another one. |
| Target seam | None: the method belongs to upstream's `PresetManager`. The batch loop of Manage Presets is in `public/scripts/sillybunny-manage/adapters/presets.js`. |
| Adapter shape | `deletePreset()` returns `false` for a name that the list does not hold, sends the request first, and changes the option, the entry and the choice only after the server has deleted the file. Manage Presets calls it once for each name. |
| Protecting tests | `tests/unit/editors/preset-manager-delete.test.js`; `tests/unit/editors/sillybunny-manage-presets.test.js`; `tests/e2e/editors/preset-manage.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's `deletePreset()`. Manage Presets must then call it without a name for the chosen preset, because upstream's call with a name moves the select on without a change event. Drop `tests/unit/editors/preset-manager-delete.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Regex scripts and presets - Selection Mode and Manage Regex Presets

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/regex/index.js` [`armRegexSelection` import and call in `init()`; `sb:regex-scripts-rendered` dispatch in `loadRegexScripts()`; counted bulk delete confirm; `sb:regex-presets-changed` listener in `init()`]; `public/scripts/extensions/regex/dropdown.html` [`#regex_presets` Manage marks]; `public/scripts/extensions/regex/style.css` [hidden Bulk Edit label, sticky header]; `public/scripts/extensions/regex/engine.js` [`sb:regex-scripts-saved` event in `saveScriptsByType()`] |
| Area | Regex script lists, their bulk actions, and the Regex Presets drop-down. |
| Divergence reason | Upstream's Bulk Edit shows checkboxes and a row of buttons, and its bulk delete asks without a count. Presets are deleted one at a time. SillyBunny gives the script lists the shared Selection Mode and the presets a Manage window, and runs upstream's handlers for every action. |
| Target seam | `public/scripts/extensions/regex/sillybunny-selection.js` (Selection Mode); `armRegexSelection` in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`; `public/scripts/sillybunny-manage/adapters/regex-presets.js` (Manage window adapter). |
| Adapter shape | `init()` calls `armRegexSelection()` after the template is drawn: the Bulk Edit label is hidden, not removed, and its checkboxes and `#bulk_*` buttons stay. An action marks the hidden checkboxes and runs the button's handler. `loadRegexScripts()` dispatches `sb:regex-scripts-rendered` last, and `saveScriptsByType()` dispatches `sb:regex-scripts-saved` after a save, so a failed action can go back to the saved lists. The bulk delete confirms through `confirmDestructiveAction` with a counted text. A listener in `init()` redraws the select after `sb:regex-presets-changed` and applies a preset that took the selection. `#regex_presets` carries `data-sb-manage`, `data-sb-manage-label` and its `data-i18n` key. |
| Protecting tests | `tests/e2e/extensions/regex-selection.e2e.js` (mode, actions, presets window); `tests/unit/extensions/sillybunny-regex-selection.test.js`; `tests/unit/extensions/regex-scripts-saved-event.test.js`; `tests/unit/extensions/sillybunny-manage-regex-presets.test.js`; `tests/unit/dialogs/confirm-verbs.test.js`; `tests/unit/ci/upstream-markers.test.js`; `tests/audit/settings-inventory.e2e.js` (`extension:regex_container`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked import, call, event dispatch, listener and counted confirm in `regex/index.js`, the event in `engine.js`, the Manage marks in `dropdown.html` and the marked rules in `style.css`. The Bulk Edit label returns by removing its `hidden` attribute. Delete `sillybunny-selection.js` and `regex-presets.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/extensions/connection-manager/index.js` and `style.css` - profile dialog rows

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [`profileDialogOptions`, `adaptProfileFolders`, `adaptProfileDetails` calls; tier, title, `defaultResult` options]; `public/scripts/extensions/connection-manager/style.css` [marked rules that scope adapter content]. Templates are unchanged. |
| Area | Connection profile create, edit, folder and detail dialogs. |
| Divergence reason | Upstream shows these popups with raw checkboxes and lists that overflow on phones. SillyBunny builds shared rows from the same template nodes, so they scroll and fit phones. |
| Target seam | `public/scripts/extensions/connection-manager/sillybunny-dialogs.js`; shared row and Popup-frame modules. |
| Adapter shape | Template rows are prepared before Popup construction; tier, title, `defaultResult` and lifecycle options are forwarded. Save and Update stays a neutral footer response. Exclusion events, folder-item ancestry, profile saving and results stay upstream. Row IDs are released on refresh and close. |
| Protecting tests | `tests/unit/connections/connection-manager-dialogs.test.js`; `tests/unit/editors/sillybunny-editor-rows.test.js`; `tests/e2e/connections/connection-manager-dialogs.e2e.js`; `tests/e2e/connections/connection-profile-change-notice.e2e.js`; `tests/e2e/connections/sillybunny-connections-layout.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`; `tests/e2e/dialogs/destructive-first-paint.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `index.js`, remove the imports and calls of the three adapter functions and the tier, title and `defaultResult` options that go with them. Delete the marked rules in `style.css`. Saved profiles are not touched. Drop `tests/unit/connections/connection-manager-dialogs.test.js` and `tests/e2e/connections/connection-manager-dialogs.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/extensions/connection-manager/index.js` and `settings.html` - the Manage window for connection profiles

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [`moveProfileToFolder()` exported; `sb:connection-profiles-changed` listener in `init()`; the Delete All picker, function and handler removed]; `public/scripts/extensions/connection-manager/settings.html` [the `#delete_all_connection_profiles` button removed]. |
| Area | Deleting and moving several connection profiles. |
| Divergence reason | Several profiles are deleted and moved in the shared Manage window, not in a picker of checkboxes, so SillyBunny drops Delete All. The window changes the saved profiles from outside the extension and needs the drop-down and details to redraw. |
| Target seam | `public/scripts/sillybunny-manage/adapters/connection-profiles.js` (Delete, Move to Folder, Open). |
| Adapter shape | `index.js` exports `moveProfileToFolder()` unchanged. A document listener in `init()` redraws the profile select, the details and the buttons, and emits `CONNECTION_PROFILE_LOADED(NONE)` when the event says the selected profile was cleared. Delete All has no button, handler or function. |
| Protecting tests | `tests/unit/connections/connection-manager-profile-races.test.js` (the listener); `tests/unit/connections/sillybunny-manage-connection-profiles.test.js`; `tests/e2e/chat/profile-qr-manage.e2e.js`; `tests/e2e/connections/sillybunny-connections-layout.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `export` of `moveProfileToFolder()` and the listener. Remove `adapters/connection-profiles.js` and the Manage item of the profile drop-down with them, because both need the two hunks. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/popup.js` and `public/css/popup.css` - shared dialog frame hook

| Field | Value |
| --- | --- |
| File | `public/scripts/popup.js` [`framePopup` import; `tier`, `title`, `size`, `onOpening` options; `this.sbFrame` with `opened()` after `showModal()`, `closing()`, `dispose()`]; `public/css/popup.css` [marked cascade overrides for sizing and hidden overflow; `@import` keys, see the "stylesheet cache keys" entry]; `public/css/popup-safari-fix.css` [Chat History height rules only] |
| Area | Popup lifecycle and dialog presentation. |
| Divergence reason | Upstream Popup clips content with fixed heights and hidden overflow, so long dialogs cannot scroll. SillyBunny frames each Popup as an Alert, Dialog or Window through one small hook, with one scrolling body and a sheet on phones. The Popup API and results stay the same. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js` (`framePopup`, `runOpening`); `public/scripts/sillybunny-editor/page-chain.js`; `public/scripts/sillybunny-editor/dialog.js`; tier CSS in `public/css/sillybunny-theme.css`. |
| Adapter shape | `popup.js` imports `framePopup`, forwards `tier`/`title`/`size`, calls `opened()` after `showModal()`, `closing()` when hiding and `dispose()` after removal. All response buttons stay descendants of `buttonControls`. `popup.js` stores the `onOpening` option; `opened()` runs it in the same task as `showModal()` through `runOpening()` (a throw is logged and the dialog still opens). `onOpen` keeps its upstream timing. `popup.css` overrides correct upstream sizing, including Safari. `framePopup` wraps `complete` on the instance, not in `popup.js`. |
| Protecting tests | `tests/unit/dialogs/popup-contract.test.js`; `tests/unit/dialogs/sillybunny-popup-frame.test.js`; `tests/unit/dialogs/sillybunny-dialog.test.js`; `tests/unit/dialogs/sillybunny-page-chain.test.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-frame.e2e.js` (page chains); `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/e2e/dialogs/dialog-opening-layout.e2e.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js` (also in the WebKit config). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `popup.js`, remove the `framePopup` import, the `tier`, `title`, `size` and `onOpening` options with typedefs, the `this.sbFrame = framePopup(...)` call and the `opened()`, `closing()`, `dispose()` calls; rename `onOpening` to `onOpen` in callers. Delete `popup-frame.js` and `page-chain.js` after every adapter is gone; drop `tests/unit/dialogs/sillybunny-popup-frame.test.js` and `tests/e2e/dialogs/sillybunny-dialog-frame.e2e.js`; update `tests/unit/dialogs/popup-contract.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js` and `public/scripts/user.js` - destructive Popup defaults

| Field | Value |
| --- | --- |
| File | `public/script.js` [character deletion confirmation; new-chat confirmation]; `public/scripts/user.js` [user deletion confirmation] |
| Area | Character and user deletion confirmations; the new-chat confirmation. |
| Divergence reason | Upstream confirms character and user deletion with the affirmative response as the default. SillyBunny makes Cancel the default and marks the delete button destructive, so a stray Return cannot delete. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js`. |
| Adapter shape | The marked confirmations pass `defaultResult: POPUP_RESULT.NEGATIVE` and an `onOpening` that adds `is-destructive` to `okButton`. The new-chat confirmation does it in `onOpening` while its checkbox is ticked. |
| Protecting tests | `tests/unit/dialogs/popup-contract.test.js`; `tests/unit/dialogs/sillybunny-popup-frame.test.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/destructive-first-paint.e2e.js`; `tests/e2e/dialogs/popup-opening-listeners.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `defaultResult: POPUP_RESULT.NEGATIVE` option and the `is-destructive` `onOpening` callback from the marked confirmations. Update the destructive-default cases in `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js` and `tests/unit/dialogs/popup-contract.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js` and `public/style.css` - chat render lifecycle

| Field | Value |
| --- | --- |
| File | `public/script.js` [exported compatibility functions that delegate to the lifecycle module; the Show More and Show Newer buttons in a `role="article"` host (`ensureChatHistoryWindowControl`, `removeChatHistoryWindowControl`, `showMoreMessages`, `showNewerMessages`); `scrollChatElementToBottom` (`shouldHoldChatAtTop()` early return); `chatRenderLifecycleRolloutCache` and `globalThis.__sbResetChatRenderLifecycleRolloutCache`; `chatScroll`; the readers and writers of upstream's `scrollLock`: `StreamingProcessor` stream start (`chatScroll.streamStarted()`) and stream progress (`chatScroll.streamProgress()`, called at the start of `onProgressStreaming`, and the function that it returns, called at its end); the init `chatScroll.attach()` call; `clearChat` (`chatCleared()`); the `pagehide` `chatScroll.dispose()`]; `public/style.css` [`content-visibility: auto` on laid-out history] |
| Area | Chat lifecycle. |
| Divergence reason | SillyBunny adds mobile batching, bottom pinning, manual-scroll suppression, long-chat anchoring, streaming DOM throttles, `#167` scroll stability and `#911` off-screen message skipping (`content-visibility`; swipe refreshes that touch only changed buttons). |
| Target seam | `public/scripts/chat-render-lifecycle/`; `public/scripts/sillybunny-home/greeting-art-opening.js` (`shouldHoldChatAtTop`) for the greeting picture's opening hold. |
| Adapter shape | `script.js` keeps the exported compatibility functions and delegates initial-load bottom landing, scroll decisions, scheduling, scroll intent and state, anchoring, off-screen tracking and update batching to the lifecycle module. `scrollChatElementToBottom` returns early while `shouldHoldChatAtTop()` holds a greeting-only Reisen or Tewi chat at its top; `force` does not skip it. `script.js` creates the rollout cache (`isChatRenderLifecycleRolloutEnabled`, the global reset), `chatScroll` (`createChatScrollGuard()`: the scroll flags, upstream's `scrollLock` among them, the load lock, manual-scroll suppression and the pins), which also binds the `#chat` and shell wheel listeners and owns the scroll handler. |
| Protecting tests | `tests/unit/chat/chat-render-lifecycle-message-rendering.test.js` (delegation, unload; the Show More button stands in an article); `tests/unit/chat/chat-render-lifecycle-mobile-scroll.test.js` (touch window, pins); `tests/unit/chat/chat-render-lifecycle-load-lock.test.js` (load lock, scroll lock); `tests/unit/chat/chat-render-lifecycle-wheel-routing.test.js` (listener order, wheel, viewport); `tests/unit/chat/chat-render-lifecycle-rollout-switch.test.js` (rollout switch); `tests/unit/chat/chat-render-lifecycle-keyboard-viewport.test.js` (keyboard open); `tests/unit/chat/chat-render-lifecycle-tap-grace.test.js` (tap grace); `tests/unit/chat/chat-render-lifecycle-stream-progress.test.js` (chunk follow); `tests/unit/chat/chat-render-lifecycle-stream-start.test.js` (stream start); `tests/unit/art/sillybunny-greeting-art-opening.test.js` (opening hold). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Disable affected lifecycle routes with the permanent device-local kill switch while the routed implementation is corrected. Reverting `chatScroll` itself requires restoring the inline scroll flags and `#chat` listeners in `public/script.js` from git. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator. |

### `public/scripts/RossAscends-mods.js` - chat resize scroll guard

| Field | Value |
| --- | --- |
| File | `public/scripts/RossAscends-mods.js` [`chatBlockResizeObserver` keeps `wasScrollAtBottom` pinning alongside upstream's `isScrollAtBottom` guard and skips resize compensation on mobile or while `shouldHoldChatAtTop()` is true] |
| Area | Chat resize scroll compensation. |
| Divergence reason | A greeting-only Reisen or Tewi chat held at its top has no bottom distance to keep, and shrinking or growing `#chat` for an on-screen keyboard must leave the newest message pinned at the bottom without shifting scroll upward. |
| Target seam | `public/scripts/sillybunny-home/greeting-art-opening.js` (`shouldHoldChatAtTop`); none: permanent hook (resize guard in `chatBlockResizeObserver`). |
| Adapter shape | `chatBlockResizeObserver` in `RossAscends-mods.js` pins `#chat` to the bottom when `wasScrollAtBottom` is true and `!shouldHoldChatAtTop()`, and keeps upstream's `!isScrollAtBottom` check together with `!isMobile()` and `!shouldHoldChatAtTop()` before adjusting `scrollTop` by `deltaHeight`. |
| Protecting tests | `tests/unit/art/sillybunny-greeting-art-opening.test.js` (opening hold); `tests/e2e/mobile/mobile-keyboard-visible-viewport.e2e.js` (phone keyboard open); `tests/e2e/mobile/wide-keyboard-viewport.e2e.js` (tablet keyboard close). |
| Validation | 2026-12-27: root and tests lint, focused unit tests and wide keyboard E2E spec verified. |
| Rollback path | Remove the `wasScrollAtBottom` branch, `!isMobile()` and `!shouldHoldChatAtTop()` guards from `chatBlockResizeObserver` in `public/scripts/RossAscends-mods.js`, leaving upstream's `isScrollAtBottom` check. |
| Last reviewed | 2026-12-27, PR #1238 |
| Owner | UI shell and mobile integrator. |

### `public/script.js` - generation lifecycle

| Field | Value |
| --- | --- |
| File | `public/script.js` [exported generation functions delegating to the lifecycle module; `Generate()` (`shouldBufferMainGenerationOutput`, `applyMainGenerationOutputInterceptors`, `if (!isContinue)` chunk re-read after interception)] |
| Area | Generation lifecycle. |
| Divergence reason | SillyBunny's generation flow needs explicit UI lock, stop, agent-generation and unblock decisions. Provider calls, prompt assembly, token accounting and persistence stay in the existing generation path. |
| Target seam | `public/scripts/generation-lifecycle/`. |
| Adapter shape | `script.js` keeps the exported generation functions and delegates send-button lock state, stop request state and unblock cleanup to the lifecycle module. `Generate()` asks the module whether to buffer and intercept the main output (`resolveGenerationOutputBufferState()`). After interception it re-reads `messageChunk` from the intercepted text only for a reply that is not a continuation (`if (!isContinue)`), so auto-continue stops on a continuation that adds no text. |
| Protecting tests | `tests/unit/chat/generation-lifecycle.test.js`; `tests/unit/chat/generation-lifecycle-stop-and-intercept.test.js`; `tests/unit/extensions/in-chat-agents-generation-ui.test.js`; `tests/unit/chat/story-mode-request-controls.test.js` (auto-continue; chunk after interceptor rewrite). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the lifecycle calls in `script.js`; keep the provider and prompt paths. For the chunk, remove the two `if (!isContinue)` conditions after the `applyMainGenerationOutputInterceptors()` calls; auto-continue then repeats a continuation that adds no text until Stop. No cleanup needed. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator. |

### `public/script.js` and `public/scripts/openai.js` - Send and Connect feedback without a connection

| Field | Value |
| --- | --- |
| File | `public/script.js` [`sendTextareaMessage`; Send button handler]; `public/scripts/openai.js` [`onConnectButtonClick`] |
| Area | Generation lifecycle and API connection: Send with no connection, Connect with an empty key. |
| Divergence reason | SillyBunny says why Send and Connect do nothing without a connection, and keeps the draft. Upstream posts the message with no reply and no explanation, and Connect with an empty key field does nothing visible. |
| Target seam | `public/scripts/sillybunny-connection-notices.js` (`notifyNotConnected`, `flagMissingKey`). |
| Adapter shape | `script.js`: one import. `sendTextareaMessage` returns before any chat change when `online_status` is `no_connection` or unknown and the draft is not a slash command, and calls `notifyNotConnected()`. The Send button handler calls it where it already refused offline activation; it is Send's only binding and calls upstream's `sendChatInput()`, so upstream's separate click handler stays out. `openai.js`: `onConnectButtonClick` calls `flagMissingKey(...)` on a user's press (`e.originalEvent` present) with an empty key field. |
| Protecting tests | `tests/unit/connections/sillybunny-connection-notices.test.js`; `tests/e2e/connections/connection-notices.e2e.js`; `tests/e2e/chat/roleplay-composer-visibility.e2e.js`; `tests/e2e/conversation/conversation-composer-connection.e2e.js`; `tests/unit/conversation/sillybunny-conversation-core-roleplay-queue.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `notifyNotConnected` import and its two calls in `script.js`, and the `flagMissingKey` import and call in `onConnectButtonClick`. Enter with no connection then posts with no reply again. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Generation lifecycle owner. |

### `public/script.js`, `public/scripts/group-chats.js`, `public/scripts/reasoning.js`, and `src/endpoints/chats.js` - server-owned chat generations

| Field | Value |
| --- | --- |
| File | `public/script.js` [`Generate()`; `StreamingProcessor.onStartStreaming`, `finalizeIntermediaryMessage`, `finalizeStoppedMessage`; `pagehide` and `beforeunload` handlers; `generateRaw()`, `generateRawData()` `commit` option; `updateChatRecords()`/`trySaveChat()`]; `public/scripts/group-chats.js` [`generateGroupWrapper`, `getGroupRoundRemaining`, `findGroupSpeakers`, `resumeGroupRound`]; `public/scripts/reasoning.js` [`parseAutoReasoningFromString`]; `src/endpoints/chats.js` [`trySaveChat` `integrity` option] |
| Area | Generation lifecycle and chat persistence. |
| Divergence reason | The server finishes a chat reply when the page that asked for it goes away, because phones freeze and close background tabs. `Generate()` sends a commit plan, marks its streaming message, and skips its own save when the server kept its copy. Stop and hand-off run on `pagehide`. A group reply carries the rest of its round. The server saves with the same locking, integrity and backup handling. |
| Target seam | `public/scripts/server-generations.js`; `public/scripts/resumable-generation.js`; `public/scripts/generation-commit-plan.js`; `src/generation-commit.js`; conversation replies: `public/scripts/conversation-commit-plan.js`, `src/conversation-generation-commit.js`, and `reply-commit-plan.js`, `reply-steps.js`, `reply-finalizer.js`, `reply-finalizer-browser.js`, `rounds.js`, `round-resume.js`, `round-resume-browser.js`, `reply-events.js`, `reply-events-browser.js` in `public/scripts/sillybunny-conversation/`. |
| Adapter shape | `Generate()` calls `registerGenerationCommitPlan()` before each committable request and awaits `settleGenerationCommit()` before saving; on `committed` it unblocks and calls `reloadServerCommittedReply()` instead of saving. `onStartStreaming()` sets `extra[GENERATION_PLACEHOLDER_KEY]`; the two finalize methods delete it. `pagehide` stops the stream unless the page enters the back/forward cache; `beforeunload` no longer stops it. `generateGroupWrapper()` records `groupRoundRemaining`; `getGroupRoundRemaining()` reads it and `resumeGroupRound()` runs it. `parseAutoReasoningFromString()` exposes the live reasoning parse. `generateRaw()` and `generateRawData()` take `commit: { plan, state, onSent }`: `generateRawData()` registers `plan` and `onSent` on its abort signal and sets `state` from `settleGenerationCommit()`. Only `generateConversationRaw()` passes it. `updateChatRecords()` saves through `trySaveChat()` with its `integrity` option. |
| Protecting tests | `tests/unit/chat/story-mode-request-controls.test.js`; `tests/unit/chat/resumable-generation-frontend.test.js`; `tests/unit/chat/server-generations-frontend.test.js`; `tests/unit/chat/server-generation-commit.test.js`; `tests/e2e/chat/server-generation-commit.e2e.js`; `tests/unit/extensions/pathfinder-streaming-origin.test.js`; `tests/unit/chat/chat-render-lifecycle-message-rendering.test.js`; `tests/unit/conversation/conversation-reply-script-seam.test.js` (`generateRaw` seam); `tests/unit/conversation/sillybunny-conversation-core-generation-regressions.test.js`; `tests/e2e/conversation/conversation-server-replies.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `registerGenerationCommitPlan()` and `settleGenerationCommit()` calls, the `GENERATION_PLACEHOLDER_KEY` lines and the `pagehide` handler; put `streamingProcessor.onStopStreaming()` back in `beforeunload`. The server then never writes replies. `getGroupRoundRemaining()`, `resumeGroupRound()` and `parseAutoReasoningFromString()` go with `server-generations.js` and `generation-commit.js`; `updateChatRecords()` stays while conversation storage does. Conversation seam only: remove the `commit` option of `generateRaw()` and `generateRawData()` with its two calls; a reply through `generateRaw()` then loses its commit when the page closes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Generation lifecycle owner. |

### `public/script.js` - stopped streaming replies

| Field | Value |
| --- | --- |
| File | `public/script.js` [`stopGeneration()`; `StreamingProcessor.finalizeStoppedMessage()`, `#applyArrivedText()`, `onStopStreaming()` and `onErrorStreaming()`; `#isOriginMessage()` split from `#isCurrent()`; the `#isCurrent()` guard in the `generate()` loop; `pagehide` handler; `runTools()`, `followUpToolCalls()` and `finally` in `Generate()`] |
| Area | Generation lifecycle, send controls and chat persistence. |
| Divergence reason | Stop clears the stream before normal completion. The reply must not stay on Thinking, disappear on reload, or lack its last text. The model needs results even for skipped calls. A chat switch must not leave Send locked or let the old run write to the new chat. |
| Target seam | `none: permanent hook` (private stream state and the active run in `Generate()`). `public/scripts/generation-lifecycle/` keeps the stop decision. |
| Adapter shape | `#applyArrivedText()` puts text that no screen update has shown into the message. `stopGeneration()` calls `finalizeStoppedMessage()` after `onStopStreaming()` without awaiting it. It removes `extra[GENERATION_PLACEHOLDER_KEY]`, finishes reasoning, syncs the swipe, renders and saves without `MESSAGE_RECEIVED`. `#isOriginMessage()` guards that save. The stream loop checks `#isCurrent()`. `pagehide` calls only `onStopStreaming()`. After Stop, `runTools()` checks the chat ID, chat generation and active run instead of the aborted request. `followUpToolCalls()` saves only in the original chat. Only the active run can unlock Send in `finally`. After a chat switch it calls `activateSendButtons()` without `GENERATION_ENDED` or chat cleanup. |
| Protecting tests | `tests/frontend/ToolCallSwipe.e2e.js`; `tests/frontend/SwipeChatChange.e2e.js`; `tests/unit/chat/story-mode-request-controls.test.js` (Stop during reasoning or a non-streamed tool run; chat change after Stop); `tests/e2e/chat/server-generation-commit.e2e.js` (Stop during reasoning); `tests/unit/chat/generation-lifecycle-stop-and-intercept.test.js`; `tests/unit/extensions/pathfinder-streaming-origin.test.js`; `tests/unit/chat/resumable-generation-frontend.test.js`; `tests/e2e/chat/typed-reload-commands.e2e.js`. |
| Validation | 2027-01-02: root lint, generation unit tests, `typed-reload-commands` in Chromium, Firefox and WebKit. |
| Rollback path | Removing `finalizeStoppedMessage()` and its call loses interrupted replies. Removing the `followUpToolCalls()` guard risks writes to another chat. Restoring `isCurrent` alone discards stopped calls. Removing the send reset leaves Send locked after a chat switch. No data migration. |
| Last reviewed | 2027-01-02, lost data faults |
| Owner | Generation lifecycle owner. |

### `public/script.js` - a press on Send while the last reply is still being saved

| Field | Value |
| --- | --- |
| File | `public/script.js` [`sendTextareaMessage()`; `sendChatInput()`; `heldSend`; `stopGeneration()`] |
| Area | Generation lifecycle, send controls. |
| Divergence reason | After a streamed reply, Send shows again before the chat is saved and the swipe or the group round has ended. Upstream ignores a press in that gap without a word, and in a group Enter starts a second reply of the last speaker. |
| Target seam | `createHeldSend()` in `public/scripts/generation-lifecycle/index.js`. |
| Adapter shape | In `sendTextareaMessage()`, `heldSend.waitUntil(isLastReplyOver)` takes the place of upstream's `if (swipeState !== SWIPE_STATE.NONE) return;`. It is awaited only when a swipe or a group round is still open, so any other send starts in the same task as before. `sendChatInput()` calls `sendTextareaMessage()` past the busy mutex when `activeGenerationRun.terminal` is set and Send shows, not Stop. `stopGeneration()` drops the waiting press. |
| Protecting tests | `tests/unit/chat/generation-lifecycle-held-send.test.js`; `tests/e2e/chat/send-after-reply.e2e.js` (swipe, normal reply, group, dropped press, agent at work); `tests/frontend/ToolCallSwipe.e2e.js` (a send during the slide of a swipe). |
| Validation | 2026-12-23: root and tests lint; focused unit tests; the three browser specs, `SwipeChatChange` and `roleplay-composer-visibility` in Chromium. |
| Rollback path | Restore upstream's `swipeState` check, and remove `heldSend`, its `drop()` in `stopGeneration()` and the branch in `sendChatInput()`. Send then ignores presses in the gap again. No saved data changes. |
| Last reviewed | 2026-12-23, Send right after a streamed reply |
| Owner | Generation lifecycle owner. |

### `public/script.js` - Stop during the final token count of a streamed reply

| Field | Value |
| --- | --- |
| File | `public/script.js` [`updateMessageTokenAccounting()` `countTokens` option; final tick of `StreamingProcessor.onProgressStreaming()`] |
| Area | Generation lifecycle and message token counts. |
| Divergence reason | SillyBunny counts output and reasoning tokens apart through `updateMessageTokenAccounting()`, so upstream's `#getTokenCount()` (Stop ends a pending count) is passed in as its counter. Without it, Stop during a pending count left `Generate()` unsettled and the Send mutex busy. |
| Target seam | `public/scripts/reasoning-token-accounting.js` (the accounting); `none: permanent hook` (the private counter of `StreamingProcessor`). |
| Adapter shape | `updateMessageTokenAccounting()` takes an optional `countTokens`, defaulting to `getTokenCountAsync(text, 0)`. The final tick of `onProgressStreaming()` passes `text => this.#getTokenCount(text)`, which gives 0 when the abort signal fires while a count is pending. |
| Protecting tests | `tests/unit/chat/streaming-final-token-count-stop.test.js` (Stop settles `Generate()`; a normal reply keeps its count); `tests/unit/chat/reasoning-token-accounting.test.js`. |
| Validation | 2026-12-22: root and tests lint; `unit/chat`. |
| Rollback path | Drop the `countTokens` argument of the final tick. Stop then cannot end a reply whose final count hangs. No stored data changes. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync review |
| Owner | Generation lifecycle owner. |

### `public/script.js` - temporary response lengths

| Field | Value |
| --- | --- |
| File | `public/script.js` [`TempResponseLength`; `generateQuietPrompt()`; `generateRawData()`; `saveSettingsInner()` call to `restore(null)`] |
| Area | Generation lifecycle and settings. |
| Divergence reason | Overlapping requests with their own `responseLength` (group DM replies, In-Chat Agents, Summarize, Conversation Mode) must not leave a temporary length in `amount_gen` or `oai_settings.openai_max_tokens`. Each call removes only its own change, in any order. Upstream keeps one saved value. |
| Target seam | `public/scripts/generation-response-length-overrides.js` (`createResponseLengthOverrides`). |
| Adapter shape | `TempResponseLength` keeps its name and holds one `createResponseLengthOverrides()` object over `oai_settings.openai_max_tokens` and `amount_gen`. `save()` returns the call's override. `generateQuietPrompt()` and `generateRawData()` keep it in `responseLengthOverride`, pass it to `restore()` and `setupEventHook()`, and restore it in `finally`. `restore(null)` removes every override. `setupEventHook()` registers one listener each for `CHAT_COMPLETION_SETTINGS_READY` and `GENERATE_AFTER_DATA`. `removeEventHook()` and the `eventHook` variables are gone. |
| Protecting tests | `tests/unit/chat/generation-response-length-overrides.test.js`; `tests/unit/chat/story-mode-request-controls.test.js` (`overlapping temporary response lengths`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore SillyTavern's `TempResponseLength` class and its calls in `generateQuietPrompt()` and `generateRawData()`; remove the import; delete the module and its test. In `tests/unit/chat/story-mode-request-controls.test.js`, remove the module import, the `createResponseLengthOverrides` context line and the `overlapping temporary response lengths` block. No persistent data. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Generation lifecycle owner. |

### `public/script.js`, `src/endpoints/backends/chat-completions.js`, and `src/prompt-converters.js` - Gemini replies that end early

| Field | Value |
| --- | --- |
| File | `public/script.js` [`StreamingProcessor.providerLengthFinish` set first in `#applyProseLimit()`; `warnsOnGenerationLengthFinish()` branch before each reasoning-only toast in `Generate()`]; `src/endpoints/backends/chat-completions.js` [`timeout: 0` on generateContent and Interactions fetches; `sendMakerSuiteRequest()` length finish and empty-reply error for `MAX_TOKENS` and `CONTINUATION`; `INTERACTION_CUT_OFF_STATUSES` in `transformInteractionToChatCompletion()`; `finishStream()` in `forwardInteractionStream()`]; `src/prompt-converters.js` [`getGemini3ThinkingLevel()`: `xhigh` and `max` send `high` on Gemini 4] |
| Area | Generation lifecycle: Gemini finish reporting, fetch idle timeout, thinking levels. |
| Divergence reason | SillyBunny tells the user when a Gemini reply stops at a token limit, because thinking counts against the output limit and a stopped reply looks finished or is saved blank. It keeps long thinking from hitting Bun's fetch idle timeout, and sends `high` for `xhigh` and `max` on Gemini 4. |
| Target seam | `public/scripts/generation-request-controls.js` (finish checks). The server changes are `none: permanent hook` (a fetch option, finish-status checks and one thinking-level branch in upstream backend functions). |
| Adapter shape | See File: the `providerLengthFinish` field and `warnsOnGenerationLengthFinish()` branches in `script.js`; the two `timeout: 0` options, the length finish and empty-reply error, `INTERACTION_CUT_OFF_STATUSES` and the final length chunk in `chat-completions.js`; the Gemini 4 branch in `getGemini3ThinkingLevel()`. |
| Protecting tests | `tests/unit/chat/story-mode-request-controls.test.js`; `tests/unit/connections/google-model-request.test.js`; `tests/unit/connections/gemini-interactions.test.js`; `tests/unit/connections/prompt-converters.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the two `warnsOnGenerationLengthFinish()` branches, `providerLengthFinish`, the cut-off handling in `chat-completions.js`, the two `timeout: 0` options and the Gemini 4 branch in `getGemini3ThinkingLevel()`. No persistent data. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Generation lifecycle owner. |

### `src/endpoints/backends/chat-completions.js` - Gemini long decode

| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/chat-completions.js` [`sendMakerSuiteRequest()`: `sendRequest()`, `capFirstGenerateContentBody()`, `continueGenerateContentStream()`, `collectGenerateContentHops()`, `mergeGenerateContentHops()`, `getGenerateContentText()`, `getVertexApiVersion()`; `sendGeminiInteractionsRequest()`: `continueInteractionStream()`, `collectInteractionHops()`, `mergeInteractionHops()`; `sendHop()` calls `extendLifetime()`] |
| Area | Generation lifecycle: Gemini replies across several requests. |
| Divergence reason | Gemini 4 can write one reply over several requests, and a single request stops at its per-request cap. SillyBunny continues the reply until it finishes, so the client sees one reply, streamed or not. |
| Target seam | `src/gemini-long-decode.js` (continuation loop, stream stitching, request rules); `src/resumable-generations.js` (`extendLifetime`). |
| Adapter shape | `sendMakerSuiteRequest()`: `sendRequest()` around the fetch; `capFirstGenerateContentBody()` on the first request; `continueGenerateContentStream()` around the response that `forwardFetchResponse()` receives; the collect, merge and text helpers on the non-streaming path; `getVertexApiVersion()` in the Vertex URLs. `sendGeminiInteractionsRequest()`: `continueInteractionStream()` around the response that `forwardInteractionStream()` receives; collect and merge helpers on the non-streaming path. `sendHop()` calls `extendLifetime()` before each later request. No per-request output cap on the request body in `sendMakerSuiteRequest()`: upstream's Gemini 4 Carbon / Argon `gemini4UnaryLimit` block stays out, with a marked comment, because `capFirstGenerateContentBody()` caps only the first request. |
| Protecting tests | `tests/unit/connections/gemini-long-decode.test.js`; `tests/unit/connections/google-model-request.test.js`; `tests/unit/connections/gemini-interactions.test.js`; `tests/unit/chat/resumable-generations.test.js`. |
| Validation | 2026-12-20: root and tests lint; unit/connections and unit/server suites pass; server type check 534; browser tests pending. |
| Rollback path | Restore upstream's `gemini4UnaryLimit` block in `sendMakerSuiteRequest()`. Restore the direct `fetch()` calls, `generateResponse.json()` results and the text expression in the two handlers; restore `v1` in the Vertex URLs; delete `src/gemini-long-decode.js`; remove `extendLifetime()` from `src/resumable-generations.js`. No persistent data. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Generation lifecycle owner. |

### `src/endpoints/chats.js` - chat save, load, search, and recent fast paths

| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` [`backupChat()` (backup mtimes and pruning), `removeOldRegularChatBackups()`, `getChatInfo()` (cached `isEmpty`), `getChatData()` (missing file), `sendChatLoadResponse`, re-exported `CHAT_BACKUPS_PREFIX`, the re-export block of helper-module names, `Set` pinned sorting in `/recent`, bounded cache invalidation on save, rename, delete and import routes, all-chat search with a positive `max` limit and match metadata, `is_empty` and `token_estimate` chat metadata, and the calls into the fast-path writers, snapshot checks, caches and the three helper modules; each marked `SillyBunny:`]; `src/endpoints/backups.js` [`CHAT_BACKUPS_PREFIX` import]; `src/endpoints/data-maid.js` [`CHAT_BACKUPS_PREFIX` import] |
| Area | Chat persistence: fast paths, backup deduplication and pruning, search, recent chats. |
| Divergence reason | Upstream re-reads, re-parses and re-hashes the whole JSONL file several times per save, issues seven `fsync` barriers with full-file pre-write copies, and rescans buffers in O(M^2) during search. SillyBunny uses stat-tuple caches, row diffs, hard-linked backups, raw-row loads and incremental search, and keeps every crash-recovery and zero-data-loss rule. |
| Target seam | `src/chat-io-fastpath.js` (caches, snapshot validation, in-place writer, hard-linked backups, mtime bumps, pruning, backup hashing); `src/chat-save-comparison.js`; `src/chat-backup-store.js`; `src/chat-search-matcher.js`; `src/chat-recovery.js` (`writeLatestChatSnapshotTrusted`). |
| Adapter shape | `chats.js` keeps raw-row `/api/chats/get` assembly (`sendChatLoadResponse`), O(1) pinned sorting in `/recent`, `bigint` stat and cache reads in `getChatInfo()` (cache keeps `isEmpty`), `getChatData()` silent on a missing file, `backupChat()` with duplicate skipping, the fork-only `removeOldRegularChatBackups()`, and cache invalidation on save, rename, delete and import. Row comparison is in `chat-save-comparison.js`; pre-write backups, duplicate checks and deferred sequences in `chat-backup-store.js`; after each backup write, `backupChat()` and `backupChatPreWrite()` call `ensureBackupMtimeAfterSync()`, and every prune passes `preserveFilePath`; the fragment matcher in `chat-search-matcher.js`. Caches, in-place Barriers #1 to #3, hard-linking, mtime bumps, pruning and backup hashing are in `chat-io-fastpath.js`; recovery snapshots in `chat-recovery.js`. |
| Protecting tests | `tests/unit/chat/chat-save-fastpath-differential.test.js`; `tests/unit/data/chat-backup-ring-prune.test.js`; `tests/unit/chat/chat-recovery.test.js`; `tests/unit/chat/chat-recovery-endpoints.test.js`; `tests/unit/chat/chat-integrity-rotation.test.js`; `tests/unit/chat/chat-save-destructive-write.test.js`; `tests/unit/data/chat-backups.test.js`; `tests/unit/data/chat-backup-sequence.test.js`; `tests/unit/chat/chat-info.test.js`; `tests/unit/chat/reload-current-chat-data-preservation.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Roll back the "chat OOM guards" entry first. Revert the marked hunks in `chats.js` (with the `trySaveChatLocked()` pre-write calls), `backups.js`, `data-maid.js` and `writeLatestChatSnapshotTrusted()` in `chat-recovery.js`; delete `src/chat-io-fastpath.js`, `src/chat-save-comparison.js`, `src/chat-backup-store.js`, `src/chat-search-matcher.js`, `tests/unit/chat/chat-save-fastpath-differential.test.js` and `tests/unit/data/chat-backup-ring-prune.test.js`. Chat, `.latest.jsonl` and backup formats match upstream: no migration. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/chats.js` - a missing group chat opens empty

| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` [`sendChatLoadResponse()` (`allowMissing`, `nothingToRestore`); `POST /group/get`] |
| Area | Opening a group whose active chat file is missing. |
| Divergence reason | SillyBunny's load answers a missing chat file with 404 unless the client asks to create it. A failed group open closes the group, so a group whose active file was removed could not open, and its member editor could not either. Upstream answers an empty chat. |
| Target seam | `sendChatLoadResponse()` in `src/endpoints/chats.js`. |
| Adapter shape | Two marked hunks. `POST /group/get` passes `allowMissing` when sanitising left the id unchanged; `sendChatLoadResponse()` honours it only when nothing can restore the chat (no backups, recovery reason `no-snapshot` or `tombstoned`). Then a missing file answers `[]` and no file is written; an unreadable snapshot and any other id still answer 404. The client seeds the greetings and saves with `new_chat`, which refuses to replace a file that has messages. Character chats and unreadable files keep their answers. |
| Protecting tests | `tests/unit/chat/group-stale-chat-recovery.test.js` (a missing active file answers an empty chat and creates no file; an unreadable snapshot answers 404 and stays; a deleted chat opens empty); `tests/unit/server/hostile-file-names-chats.test.js` (hostile ids are refused); `tests/e2e/lists/group-editor-member-lists.e2e.js`. |
| Validation | 2026-12-22: `group-stale-chat-recovery` unit test, also against the old route; the route on Bun and Node.js scratch servers with an unreadable snapshot and without one. |
| Rollback path | Remove `allowMissing` from `POST /group/get` and `nothingToRestore` from `sendChatLoadResponse()`. A group whose active file is missing then fails to open, and its member editor stays closed. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/chats.js` - a chat file whose metadata changed while its content stayed

| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` [`trySaveChatLocked()` calls `readChatFileSnapshot()` and checks an unchanged save with `assertChatFileSnapshotCurrent()` or `assertChatFileStatTupleCurrent()`] |
| Area | Chat saves and loads while another program changes the metadata of the file. |
| Divergence reason | Upstream compares inode, size and modification time around its header read. SillyBunny's save replaces that code and also compared the change time, so antivirus software or file sync that changes only metadata refused saves, and a chat could fail to open. |
| Target seam | `readChatFileSnapshot()`, `assertChatFileSnapshotCurrent()`, `assertChatFileStatTupleCurrent()`, `statTuplesEqualExceptCtime()`, `confirmFileContentSync()` and `writeChatFileInPlaceFast()` in `src/chat-io-fastpath.js`; `readRegularFile()` in `src/chat-recovery.js`. |
| Adapter shape | `trySaveChatLocked()` keeps none of upstream's `checkChatIntegrity()` race check, so a change to it does not merge here and must be ported. When only the change time differs during a snapshot read or from the checked tuple, the content is compared by hash before proceeding, writing or reporting an unchanged chat. A load does the same when the change time moves during its read. Another inode, size, modification time or content still refuses. |
| Protecting tests | `tests/unit/chat/chat-save-metadata-changes.test.js` (saves and loads with a new change time at every look; other content, an append and a repair by another program during the check are not overwritten). |
| Validation | 2026-12-29: the unit test, also with each check changed; saves on Bun and Node.js with real metadata changes, which v2.0.0 refuses. |
| Rollback path | Compare whole tuples with `statTuplesEqual()` again in `readChatFileSnapshot()`, `assertChatFileStatTupleCurrent()`, `writeChatFileInPlaceFast()` and `confirmFileContentSync()` in `chat-io-fastpath.js`, in the check of an unchanged save in `trySaveChatLocked()` in `chats.js` and in `readRegularFile()`, and remove the test. Files that change only their metadata then refuse saves again. |
| Last reviewed | 2026-12-29, SillyTavern 1.20.2 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/chats.js`, `public/script.js`, `public/scripts/group-chats.js`, and `public/scripts/extensions.js` - chat save integrity

| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` [`trySaveChat()` rotates the integrity token; normal and group save routes return it]; `public/script.js` [`applyQueuedChatIntegrity`, `rememberQueuedChatIntegrity`: store the returned token after saves; `enqueueChatSave` import; `saveChat()`, `saveChatImmediately()`, `saveChatConditional()`; `getChatResult({ emitCreated })`; `updateRemoteChatName()` in `replaceCurrentChat()`]; `public/scripts/group-chats.js` [`applyQueuedGroupChatIntegrity`; `enqueueChatSave` import; `saveGroupChat()`, `saveGroupChatImmediately()`]; `public/scripts/extensions.js` [debounced metadata save checks `getChatGeneration()`] |
| Area | Chat persistence and data-loss prevention. |
| Divergence reason | SillyBunny rejects stale cross-device chat saves instead of last-write-wins overwrites that destroy newer messages. The serial save queue must not wait on a save that never settles, and a queued save takes its snapshot when it is called. A load never writes an empty chat over another file. |
| Target seam | `enqueueChatSave()` in `public/scripts/chat-save-guard.js`: a queue slot with upstream's hard timeout and an abort signal. Client token queues in `script.js` and `group-chats.js`: `none yet`. Token rotation in `trySaveChat()`: `none: permanent hook` (one step in the upstream save function). |
| Adapter shape | `trySaveChat()` rotates chat metadata integrity; normal and group save routes return the new token; the client stores it after a successful save; debounced metadata saves are bound to the active chat generation. `saveChat()` and `saveGroupChat()` take an `enqueueChatSave()` slot, which also releases `isChatSaving`. The immediate saves check its `signal` after the response, so an abandoned save writes no token; after the integrity popup, an abandoned save reloads (group: `isChatChanged()`). `saveChatConditional()` does not wait for `!isChatSaving`. `getChatResult()` saves an empty chat, and emits `CHAT_CREATED`, only when the load created the file. `replaceCurrentChat()` names the next chat through `updateRemoteChatName()`. |
| Protecting tests | `tests/unit/chat/chat-integrity-rotation.test.js`; `tests/unit/chat/chat-integrity-save-queue.test.js` (hung and late saves); `tests/unit/chat/chat-integrity-group-save-queue.test.js`; `tests/unit/chat/story-mode-request-controls.test.js` (conditional save without a wait); `tests/unit/chat/chat-files-hardening.test.js` (`getChat()` creates only a chat the server resolved as created); manual two-instance stale-save smoke before release. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the integrity rotation response contract and the client adoption to the earlier per-load integrity behaviour. Restore upstream's unconditional save in `getChatResult()` and `saveCharacterDebounced()` in `replaceCurrentChat()`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Bugfix integrator. |

### `src/endpoints/files.js`, `src/endpoints/chats.js`, `src/endpoints/groups.js`, `src/endpoints/vectors.js`, and `src/endpoints/assets.js` - user folder paths and route errors

| Field | Value |
| --- | --- |
| File | `src/endpoints/files.js` [`/delete`, `/verify`]; `src/endpoints/chats.js` [`getGroupChatPath()`; `/search`, `/recent`; `/export`; `getChatInfo()`]; `src/endpoints/groups.js` [`hasValidChatIds()`; `/create`, `/edit`, `/delete`]; `src/endpoints/vectors.js` [`getIndex()`, `InvalidVectorFolderError`, `regenerateCorruptedIndexErrorHandler()`, `/purge`]; `src/endpoints/assets.js` [`validateAssetFileName()`; `/download`, `/delete`, `/character`] |
| Area | Data Bank files, group chats, chat export, vector indexes, assets. |
| Divergence reason | SillyBunny keeps user-supplied file, group chat, vector and asset paths inside their folders and answers bad input from the route itself. Upstream checks with a string prefix that accepts sibling folders, or not at all, and a throw in a stream or readline event crashes the server. |
| Target seam | `none: permanent hook` (path checks and 400 answers inside route handlers). |
| Adapter shape | `files.js`: `/delete` and `/verify` use `isPathUnderParent()` instead of `startsWith()`. `chats.js`: `getGroupChatPath()` returns a path inside the group chats folder or null; `/search` and `/recent` skip a refused ID; `/export` runs in one `try`, answers 400 for a bad `file`, and awaits a promise that the read stream and readline settle, with `error` listeners on both; `getChatInfo()` reads `mes` only when it is a string. `groups.js`: `hasValidChatIds()` gives 400 on `/create` and `/edit`; `/delete` gives 400 for an `id` that is not a string or number. `vectors.js`: `getIndex()` throws `InvalidVectorFolderError` for an empty sanitised name; the error handler answers 400 and catches its own regeneration errors; `/purge` answers 400. `assets.js`: `validateAssetFileName()` refuses non-strings; the category is compared with `===`; `/character` answers 400 for a non-string `name`; `/download` uses `pipeline()` and its catch answers only when `response.headersSent` is false. |
| Protecting tests | `tests/unit/server/route-guards-scenarios.test.js`; `tests/unit/server/route-guards-rows.test.js` (rows use the hostile file name harness in `tests/support/util/hostile-file-names-*.js`); `tests/unit/data/base64-atomic-writes.test.js` (its `util.js` mock must export `isPathUnderParent`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the hunks in the five files. Delete `tests/unit/server/route-guards-scenarios.test.js` and `tests/unit/server/route-guards-rows.test.js`. Remove `isPathUnderParent` from the `util.js` mock in `tests/unit/data/base64-atomic-writes.test.js`. No stored data or settings change. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `public/index.html`, `public/style.css`, `public/css/mobile-styles.css`, `public/script.js`, and `public/scripts/group-chats.js` - group chat branch creation

| Field | Value |
| --- | --- |
| File | `public/script.js` [`doNewChat()` passes `chatAlreadyPrepared`]; `public/scripts/group-chats.js` [`createNewGroupChat(groupId, { chatAlreadyPrepared })`; `getGroupChat(..., { newlyCreated })`; fresh-chat detection and `groupSpeakerControls.seedFreshGreeting(group)` call]; `public/index.html` [`#group_add_greeting` in `#group_speaker_controls`]; `public/style.css` [`.group_speaker_controls` rule for `#group_add_greeting`]; `public/css/mobile-styles.css` [`#group_add_greeting` mobile rules] |
| Area | Chat lifecycle and mobile shell. |
| Divergence reason | The Start new chat menu already flushes saves and clears the chat, so the group branch creator must not run a second navigation-save guard that can abort and repaint the chat. New group branches need fresh integrity metadata, a member greeting before the first save, and a greeting action beside Speak Now. |
| Target seam | `public/scripts/group-turn-routing.js` (`createGroupSpeakerControls` owns greeting seeding and `#group_add_greeting`). The `chatAlreadyPrepared` and `newlyCreated` options are `none: permanent hook` (options on upstream functions). |
| Adapter shape | `doNewChat()` stays the stock menu adapter and passes `chatAlreadyPrepared`; standalone group creation stays guarded. `getGroupChat()` gets `newlyCreated` so validation trusts the active empty branch until its JSONL exists. Empty, untainted group chats call `groupSpeakerControls.seedFreshGreeting(group)` before the first save, abort when `freshGreeting.aborted` is true, and call `freshGreeting.emitEvents()` after `GROUP_CHAT_CREATED`. `createGroupSpeakerControls` owns member order, `CHARACTER_FIRST_MESSAGE_SELECTED` overrides, regex formatting, stale-load abort, and `#group_add_greeting`. |
| Protecting tests | `tests/unit/chat/group-chat-greetings-qol.test.js`; `tests/unit/chat/group-turn-routing.test.js`; `tests/unit/chat/group-chat-info.test.js`; `tests/unit/chat/chat-integrity-rotation.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the fresh-chat detection, option plumbing, `newlyCreated` hint, and `seedFreshGreeting` call in `group-chats.js`, and remove greeting seeding from `group-turn-routing.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Bugfix integrator. |

### `public/scripts/sillybunny-tabs.js` - shell chat controls, menu layout and character drawer (fork seam reference)

| Field | Value |
| --- | --- |
| File | `public/scripts/sillybunny-tabs.js` [`resolveTopbarFit()`, `fitTopbar()`, `observeTopbarFit()`; `SB_TOPBAR_GROUP_ORDER`; `syncSettingsPageActiveButton()`, `syncHomeButtonState()`; `buildTopBar()`, `stopProxyPointerPropagation()`, `syncCharacterShellTabs()`, `syncCharacterDrawerStateFromDom()`, `setActiveTab()`, `updateTopBarBrand()`, `updateShortcutButton()`, `initAll()` (calls `initRetiredKeys(...)`)]; `public/scripts/sillybunny-tabs/interface-settings-ui.js` [`createTopbarIconsOnlyRow()`]; `public/index.html` [`<script type="module" src="scripts/sillybunny-tabs.js">` and its `modulepreload` link] |
| Area | Mobile shell, top bar, chat navigation, Character Menu, preset/API sync. |
| Divergence reason | The SillyBunny shell owns top and bottom navigation, chat controls, drawers and mirrored connection-profile controls. The top bar keeps every control clear at any width, with at most one active destination. Character Menu controls route through the canonical drawer. Retired rail storage keys stay for older builds and extensions. |
| Target seam | `public/scripts/chat-render-lifecycle/` (chat scroll requests); `public/scripts/mobile-shell-lifecycle/` (drawer, nav, viewport); `public/scripts/preset-api-sync-lifecycle/` (active API and connection-profile mirror). No seam yet for Character Menu tab copy and canonical DOM targeting. |
| Adapter shape | Shell code keeps DOM wiring and asks the lifecycle helpers for drawer bounds, viewport sync, overlay exclusivity, modal inert policy, search shortcut focus and connection-profile binding. The top-bar fit stays in `resolveTopbarFit()`, `fitTopbar()` and `observeTopbarFit()`; the child order in `SB_TOPBAR_GROUP_ORDER`; the Icons Only switch in `createTopbarIconsOnlyRow()`; the active destination in `syncSettingsPageActiveButton()` and `syncHomeButtonState()`. The Characters anchor opens the Characters settings page in every top-bar mode. `initAll()` calls `initRetiredKeys(...)`. The Interface drawer holds Splash Character, Background Visibility and Bottom Bar Size. |
| Protecting tests | `tests/unit/mobile/mobile-shell-lifecycle.test.js`; `tests/unit/mobile/mobile-shell-lifecycle-viewport-sync.test.js`; `tests/unit/mobile/mobile-shell-lifecycle-overlay-exclusion.test.js`; `tests/unit/mobile/mobile-shell-lifecycle-inline-drawers.test.js`; `tests/unit/mobile/mobile-shell-lifecycle-document-panning.test.js`; `tests/e2e/mobile/mobile-shell-smoke.e2e.js`; `tests/unit/settings/topbar-label-tap-cycle.test.js`; `tests/e2e/settings/topbar-layout.e2e.js`; `tests/unit/editors/preset-api-sync-lifecycle.test.js`; `tests/unit/editors/preset-api-sync-lifecycle-connections-panel.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Keep shell calls narrow, so a bad adapter route can be reverted without removing shell UI. Revert the nav default, the rail action filtering and the Character panel helper calls independently of the shell lifecycle helpers. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and mobile shell owner. |

### `public/scripts/browser-fixes.js` - mobile viewport reset guard

| Field | Value |
| --- | --- |
| File | `public/scripts/browser-fixes.js` [`blockMultiTouchZoom`, `blockDocumentPanFromShellGaps` listeners; `createMobileDocumentPanTouchStart` import; reset scheduling, scroll restoration, reapply suppression; `orientationchange` handler] |
| Area | Mobile shell. |
| Divergence reason | SillyBunny restores scroll and avoids re-pinning the root while mobile keyboard close and reset events settle. |
| Target seam | `public/scripts/mobile-shell-lifecycle/index.js` (`createMobileDocumentPanTouchStart`, `shouldBlockMobileDocumentPan`). |
| Adapter shape | Reset scheduling, transient fixed-position cleanup, scroll restoration and reapply suppression stay in `browser-fixes.js`. `blockMultiTouchZoom` and `blockDocumentPanFromShellGaps` stay `{ passive: false }` listeners on `document` for every mobile browser; listeners that never cancel stay passive. The pan guard reads the scroll ancestry once on `touchstart`. `orientationchange` pins the root with `position: fixed` on every platform, also while a field has focus. |
| Protecting tests | `tests/unit/mobile/mobile-shell-lifecycle-document-panning.test.js`; `tests/unit/mobile/browser-fixes-touch-guards.test.js`; `tests/unit/mobile/browser-fixes-ios-position-fix.test.js`; `tests/unit/settings/compositor-scroll-and-deferred-css.test.js`. |
| Validation | 2026-11-27: lint, `tests/` lint, the four suites; real touch events in Chromium with Pixel 7 emulation. |
| Rollback path | Restore the earlier reset timeout and remove scroll restoration and reapply suppression if mobile viewport behaviour regresses. |
| Last reviewed | 2026-11-27, PR #1033. |
| Owner | Refactor integrator and mobile shell owner. |

### `public/index.html` and `public/script.js` - message actions

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#message_template`: `.extraMesButtons` menu sections, Delete, Copy, Edit, `.extraMesButtonsHint` (`fa-ellipsis-vertical`), edit row Cancel then Confirm]; `public/script.js` [`deleteMessage()` calls `confirmMessageDeletion()`; `.mes_edit_delete` confirms unless `fromSlashCommand`] |
| Area | Chat message actions. |
| Divergence reason | `docs/DESIGN.md` "Chat Transcript": a labelled message menu replaces upstream's inline `.extraMesButtons` expansion, and deleting a message always confirms with Cancel focused. |
| Target seam | `public/scripts/sillybunny-message-actions.js`; `public/scripts/sillybunny-action-menu.js`; `public/scripts/sillybunny-delete-confirm.js`. |
| Adapter shape | `#message_template`: `.extraMesButtons` reordered into menu sections with Checkpoint, Delete and Add Swipe moved in; Delete, Copy, Edit and `.extraMesButtonsHint` follow in the row; the edit row starts Cancel, Confirm. `script.js`: `deleteMessage()` calls `confirmMessageDeletion()`. Upstream's `.extraMesButtonsHint` click handler stays and is pre-empted in the capture phase. |
| Protecting tests | `tests/foundation/message-actions.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the upstream template block and the `deleteMessage()` popup call; the SillyBunny modules then only add the menu on top. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js` and `public/index.html` - tool recursion limit setting

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`tool_call_recurse_limit` in the settings map and defaults; `applyToolCallRecurseLimit()`; `#tool_call_recurse_limit` input handler; assigns `ToolManager.RECURSE_LIMIT`]; `public/index.html` [`#tool_call_recurse_limit` and `#tool_call_recurse_limit_counter` default values] |
| Area | Settings and tool calling. |
| Divergence reason | SillyBunny exposes a tool-call recursion limit control that persists and drives the runtime cap, instead of showing the browser range midpoint. |
| Target seam | `public/scripts/tool-call-recurse-limit.js` (`TOOL_CALL_RECURSE_LIMIT_DEFAULT`, `normalizeToolCallRecurseLimit`). |
| Adapter shape | `openai.js` holds only the settings map and default wiring, load and change synchronisation, and the assignment of `ToolManager.RECURSE_LIMIT`. `index.html` default values match the runtime default. |
| Protecting tests | `tests/unit/chat/tool-call-recurse-limit.test.js`; `tests/unit/chat/tool-call-recurse-limit-controls.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the settings map and default entry and the input handler; `ToolManager.RECURSE_LIMIT` stays at its static default. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Bugfix integrator. |

### `public/scripts/mobile-streaming.js` - platform streaming policy (fork seam reference)

| Field | Value |
| --- | --- |
| File | `public/scripts/mobile-streaming.js` [pure policy helpers for smooth streaming, reduced DOM work, update intervals]; `public/script.js` [imports and calls: `formatMobileStreamingPreview()`, `isAndroidStreamingPlatform()`, `getStreamingUpdateInterval()`, `shouldReduceStreamingDomWork()`]; `public/scripts/sse-stream.js` [`getEventSourceStream()`: `isSmoothStreamingEffectivelyEnabled()`]; `public/scripts/logprobs.js` [`isSmoothStreamingEffectivelyEnabled()` for `usingSmoothStreaming`]; `public/scripts/reasoning.js` [`ReasoningHandler.updateDom()`: `shouldRenderLiveReasoningContent()`, `getStreamingReasoningRenderInterval()`]; `public/scripts/power-user.js` [`ANDROID_STREAMING_SETTING_DEFAULTS` spread; `initializeAndroidStreamingSettings()` call in `loadPowerUserSettings()`] |
| Area | Mobile streaming. |
| Divergence reason | SillyBunny needs conservative streaming on iOS WebKit and an optional bypass of smooth streaming. |
| Target seam | `public/scripts/chat-render-lifecycle/` consumes this policy; this file does not own DOM orchestration. |
| Adapter shape | The file exports pure policy helpers for effective smooth streaming, reduced DOM work and update intervals. The five upstream files import them and pass the `power_user` flags (`ios_webkit_*`, `android_*`) as arguments. |
| Protecting tests | `tests/unit/mobile/mobile-streaming.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Disable the conservative policy flags and keep the base streaming path. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator. |

### `public/scripts/extensions.js` - extension boot lifecycle

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js` [helper calls for manifest registration, dedupe keys, activation ordering and eligibility] |
| Area | Extension boot. |
| Divergence reason | SillyBunny extension boot needs duplicate manifest protection, deterministic activation order, dependency and module gating, disabled-dependency handling and client-version checks, while the extension runtime loading hooks stay. |
| Target seam | `public/scripts/extension-boot-lifecycle/`. |
| Adapter shape | The runtime keeps fetch, script, style and hook behaviour. It delegates manifest registration, dedupe keys, activation ordering and activation eligibility to the lifecycle module. |
| Protecting tests | `tests/unit/extensions/extension-boot-lifecycle.test.js`; `tests/unit/extensions/extension-boot-lifecycle-activation.test.js`; `tests/unit/extensions/extensions-disable.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the helper calls in `extensions.js`; extension settings and runtime load paths stay unchanged. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and extension runtime owner. |

### `public/scripts/extensions.js` - extension module URLs

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js` [`addExtensionScript()`, `callExtensionHook()` (`buildExtensionModuleUrl()`); `getExtensionAssetUrl()` (`buildExtensionAssetUrl()`); `prefetchExtensionAsset()`] |
| Area | Extension boot, cache and module identity. |
| Divergence reason | A query on an extension's entry module makes the extension's own imports load a second copy of the module, so state such as the TTS provider settings splits over two instances. SillyBunny loads entry modules by their bare URL, as upstream's path does. |
| Target seam | `buildExtensionModuleUrl()` and `buildExtensionAssetUrl()` in `public/scripts/extension-boot-lifecycle/index.js`. |
| Adapter shape | `addExtensionScript()` and `callExtensionHook()` load the entry module through `buildExtensionModuleUrl()`, a URL with no query, as upstream's bare path. `getExtensionAssetUrl()` calls `buildExtensionAssetUrl()` and keeps `?v=` for templates, stylesheets, manifests and locale files. `prefetchExtensionAsset()` hints a script by its module URL. |
| Protecting tests | `tests/unit/extensions/extension-boot-lifecycle.test.js` (URL choice); `tests/unit/extensions/extension-boot-lifecycle-activation.test.js` (loader call sites); `tests/e2e/extensions/extension-module-identity.e2e.js` (`tts/index.js` loads once; no module under two URLs). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Replace the marked `buildExtensionModuleUrl()` calls in `addExtensionScript()`, `callExtensionHook()` and `prefetchExtensionAsset()` with upstream's `/scripts/extensions/${name}/${manifest.js}` form and drop the import. Modules then load under two URLs again. Delete `tests/e2e/extensions/extension-module-identity.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and extension runtime owner. |

### `public/scripts/extensions/quick-reply/` - active set canonicalization

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/quick-reply/index.js`; `public/scripts/extensions/quick-reply/api/QuickReplyApi.js`; `public/scripts/extensions/quick-reply/src/AutoExecuteHandler.js`; `public/scripts/extensions/quick-reply/src/QuickReplyConfig.js`; `public/scripts/extensions/quick-reply/src/QuickReply.js`; `public/scripts/extensions/quick-reply/src/QuickReplySet.js`; `public/scripts/extensions/quick-reply/src/QuickReplySetLink.js` [each imports `quick-reply-set-list.js`] |
| Area | Quick Reply sets, settings and automation. |
| Divergence reason | Duplicate Quick Reply set names in saved or imported data must resolve to one canonical active set, so buttons, auto-execute, API lookup, settings selectors and chat and character links do not duplicate or disappear. |
| Target seam | `public/scripts/extensions/quick-reply/src/quick-reply-set-list.js`. |
| Adapter shape | Call sites use the normalised set and link helpers for load, render, API, auto-execute and settings traversal. |
| Protecting tests | `tests/unit/extensions/quick-reply-set-list.test.js`; `tests/unit/extensions/quick-reply-config.test.js`; `tests/unit/extensions/quick-reply-button-ui.test.js`; `tests/unit/extensions/quick-reply-auto-execute.test.js`; `tests/unit/extensions/quick-reply-api.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the helper calls and return to exact-name set and link traversal if canonicalisation regresses saved Quick Reply data. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and extension runtime owner. |

### `public/scripts/ooc-blocks.js` - prompt context retention (fork seam reference)

| Field | Value |
| --- | --- |
| File | `public/scripts/ooc-blocks.js` [retention-depth normalisation, message-depth checks and markup/code-aware OOC scan]; `public/index.html` [`#ooc_context_depth` settings copy]; `public/script.js` [`messageFormatting()` and the prompt assembly in `Generate()`: `extractOocBlocksForDisplay()`, `restoreOocBlocksForDisplay()`, `shouldRetainContextAtDepth()`, `stripOocBlocksFromContext()`]; `public/scripts/power-user.js` [`ooc_context_depth` default; `#ooc_context_depth` and `#html_context_depth` handlers: `normalizeContextRetentionDepth()`]; `public/scripts/openai.js` [`setOpenAIMessages()`: retention checks]; `public/scripts/util/stream-fadein.js` [`splitStreamingBlocks()`: `getOocLineDepths()`; `hasCrossBlockTextHazard()`: `hasUnclosedOocBlock()`, `autoFixMarkdown()`, `findFencedCodeRanges()`, `extractOocBlocksForDisplay()`] |
| Area | Prompt context and settings. |
| Divergence reason | SillyBunny exposes OOC and raw HTML retention depth, where `0` keeps the active turn and strips older context messages. |
| Target seam | `public/scripts/ooc-blocks.js`; `public/scripts/auto-fix-markdown.js`. |
| Adapter shape | Retention-depth normalisation and message-depth checks stay in `ooc-blocks.js`; the four JavaScript callers import them. The settings copy in `index.html` matches the behaviour. The linear OOC scan uses `parseCommonMarkFenceLine()` inline and skips style blocks, comments, tags and Markdown code so `((` in CSS or code starts no note; `stream-fadein.js` reuses `getOocLineDepths()`, `hasUnclosedOocBlock()`, `autoFixMarkdown()` and `findFencedCodeRanges()` to keep prefix reuse accurate on closed style and code blocks. |
| Protecting tests | `tests/unit/chat/ooc-blocks.test.js`; `tests/unit/chat/streaming-block-format.test.js`; `tests/unit/chat/smooth-streaming-and-observer-firewalls.test.js`. |
| Validation | 2026-12-29: root and tests lint, focused and full unit suites, frontend budgets, related e2e specs; Deus Ex Machina V5 compared with SillyTavern 1.20.2. |
| Rollback path | Revert the retention-depth comparison and settings copy to the earlier strip-at-zero behaviour; remove the markup/code skip and `getOocLineDepths()`/`hasUnclosedOocBlock()` hooks in `ooc-blocks.js`, `auto-fix-markdown.js` and `stream-fadein.js` to restore raw parenthesis scanning. |
| Last reviewed | 2026-12-29, fix of double parentheses in CSS and code |
| Owner | Refactor integrator. |

### `public/scripts/samplerSelect.js` - selected sampler storage

| Field | Value |
| --- | --- |
| File | `public/scripts/samplerSelect.js` [`loadStoredSelectedSamplers` import; save guard] |
| Area | Preset/API sync and sampler settings. |
| Divergence reason | SillyBunny persists text-generation sampler visibility and manual priority. It guards startup against slow IndexedDB reads that could overwrite saved selections with fallback state. |
| Target seam | `public/scripts/sampler-storage.js` (`loadStoredSelectedSamplers`). |
| Adapter shape | `samplerSelect.js` stays the DOM and settings adapter and delegates timeout-backed storage loading to `sampler-storage.js`. |
| Protecting tests | `tests/unit/connections/sampler-storage.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the storage helper import and save guard; load directly with `localforage.getItem('selectedSamplers')`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and preset/API sync owner. |

### `public/script.js`, `public/scripts/power-user.js`, `public/index.html`, `public/lib.js`, and `package.json` - markdown-it as the default Markdown engine

| Field | Value |
| --- | --- |
| File | `public/script.js` [`reloadMarkdownProcessor()` markdown-it block; `converter` binding unchanged]; `public/scripts/power-user.js` [`markdown_engine` default, load line, `#markdown_engine` `change` handler]; `public/index.html` [`#markdown_engine` select after Auto-fix Markdown]; `public/lib.js` [`markdown-it`, `markdown-it-emoji` `full`, `markdown-it-cjk-friendly` imports and exports]; `package.json` [the three packages, with `package-lock.json` and `bun.lock`] |
| Area | Chat message rendering and settings. |
| Divergence reason | SillyBunny renders chat Markdown with markdown-it by default and keeps Showdown as a user choice. Showdown 2.1.0 has had no release since April 2022 and renders nested emphasis, `#hashtag`, escaped underscores and unclosed code fences wrongly (issue `#955`). Upstream has only Showdown. |
| Target seam | `public/scripts/markdown-engine.js` (`createMarkdownItConverter`, `normalizeMarkdownEngine`, `MARKDOWN_ENGINES`); `public/scripts/sillybunny-markdown-engine-row.js` (`presentMarkdownEngineRow`); `public/scripts/sillybunny-settings-content.js` (`#markdown_engine` in `message-display` rows). |
| Adapter shape | `reloadMarkdownProcessor()` starts with a block: for every value except the exact `showdown` id, it sets `converter` to `createMarkdownItConverter({ markdownit, markdownItEmoji, markdownItCjkFriendly }, { getNonMarkdownStrings })` and returns it; Showdown runs the unchanged block. `power-user.js`: default `MARKDOWN_ENGINES.MARKDOWN_IT`; load sets `#markdown_engine` to the normalised value without writing it back and dispatches `input`; `change` stores the normalised value, calls `saveSettingsDebounced()` and `reloadMarkdownProcessor()`, then awaits `reloadCurrentChat()`. `index.html`: the labelled select, markdown-it first, with its written subtitle. `sillybunny-tabs.js` calls `presentMarkdownEngineRow()`, which wraps the hidden select in a toggle row. `lib.js` and `package.json` as in File. The markdown-it converter has the Showdown methods as no-ops that warn once each. |
| Protecting tests | `tests/unit/chat/markdown-engine.test.js`; `tests/unit/chat/markdown-engine-parity.test.js` (structure against Showdown); `tests/unit/chat/markdown-engine-setting.test.js` (adapter, `lib.js` exports, setting, select, save-then-reload order); `tests/unit/chat/markdown-engine-converter-api.test.js` (Showdown methods); `tests/unit/chat/sillybunny-markdown-engine-row.test.js`; `tests/unit/ci/script-export-surface.test.js`; `tests/e2e/chat/markdown-engine.e2e.js` (choice, save, reload, unknown value). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Showdown as default: `normalizeMarkdownEngine()` returns markdown-it only for the exact `markdown-it` id; the `markdown_engine` default becomes `MARKDOWN_ENGINES.SHOWDOWN`; Showdown first in the select. Profiles that saved while markdown-it was the default keep `markdown-it`. Remove markdown-it: delete the block in `reloadMarkdownProcessor()`, the `power-user.js` default, load line and handler, the `index.html` select, the `sillybunny-tabs.js` call and import, the `sillybunny-settings-content.js` row, `sillybunny-markdown-engine-row.js`, the `lib.js` entries; remove the packages and regenerate both lockfiles. A saved `markdown_engine` value stays unread. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Feature maintainer. |

### `public/index.html` - boot assets and settings copy

| Field | Value |
| --- | --- |
| File | `public/index.html` [`script.js` tag with no `?v=`; Adwaita Sans/Mono preload and stylesheet links; `<!-- SillyBunny: favicons -->` block of four `rel="icon"` links; stylesheet `?v=` keys (see the "stylesheet cache keys" entry); theme reset tooltip `Libadwaita Dark`; OOC retention settings copy; background transparency sliders (`#background_opacity`, `#background_blur`, `#sheld_blur_strength`)] |
| Area | Settings and frontend boot. |
| Divergence reason | `script.js` loads by its canonical URL: every module imports `../script.js` bare, so a `?v=` query would split the ES-module identity, evaluate it twice and register every delegated handler twice. SillyBunny also keeps the OOC retention copy true and exposes background transparency sliders without Moonlit Echoes. |
| Target seam | `public/scripts/ooc-blocks.js` (retention); `public/css/sillybunny-chat-styles.css` and `public/scripts/power-user.js` (core transparency); `src/middleware/frontend-assets.js` (JS served with `Cache-Control: no-cache`). |
| Adapter shape | Only static boot references and settings labels and tooltips change. `script.js` never carries `?v=`. Adwaita Sans and Mono links replace Figtree; saved `Figtree` values still load as a custom Google Font. Stylesheet `?v=` keys follow the "stylesheet cache keys" entry; `style.css` carries none. The favicon block links `img/sillybunny/logo-{16,32,48,64}.png`; the apple-touch links keep `img/apple-icon-*`. |
| Protecting tests | `tests/unit/server/script-module-identity.test.js`; `tests/unit/server/frontend-assets.test.js`; `tests/unit/chat/ooc-blocks.test.js`; `tests/unit/chat/core-message-transparency.test.js`; `tests/unit/ci/mobile-css-budgets.test.js`; `tests/e2e/editors/header-icon-button-parity.e2e.js`; `tests/e2e/extensions/in-chat-agents-list.e2e.js`; `tests/e2e/mobile/mobile-character-toggle-and-panels.e2e.js`; `tests/unit/conversation/sillybunny-conversation-favicon-badge.test.js` (badge starts from the 32 px link); `tests/unit/server/frontend-asset-middleware.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore versioned `script.js` references, the earlier settings copy, and remove the transparency slider markup if cache behaviour or settings meaning regresses. Chat transparency CSS loading rolls back through `public/scripts/power-user.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator. |

### `public/index.html` - Custom CSS block heading for extensions

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#CustomCSS-block`: the drawer in place of the upstream heading `h4.title_restorable`; the hidden `h4.sb-custom-css-compat-stub`, first child of the block] |
| Area | Customize > Appearance, the Custom CSS block. |
| Divergence reason | Upstream draws the Custom CSS title as `#CustomCSS-block > h4`, and extensions such as CSS Snippets append their button to it and throw when it is missing. SillyBunny draws the block as a drawer with no such heading, so a hidden one keeps the seam. |
| Target seam | `public/scripts/sillybunny-appearance.js` (`presentCustomCss` moves what extensions append to the stub into the header of the Custom CSS Window); `public/css/sillybunny-tabs.css` (hides the stub). |
| Adapter shape | The stub is the first child of `#CustomCSS-block`. It carries `hidden`, `aria-hidden="true"` and the class `sb-custom-css-compat-stub`, and it holds no text. It does not carry `title_restorable`, so upstream rules give it no `display`. The ids `#customCSS` and `#CustomCSS-textAreaBlock` stay. |
| Protecting tests | `tests/e2e/dialogs/custom-css-window.e2e.js` (a button appended to the stub reaches the Window header: before and after Appearance is shown, and while the Window is open; the stub stays hidden and the header keeps only its own two controls). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the stub, its rule in `sillybunny-tabs.css` and the stub observer in `presentCustomCss`. Extensions that append to `#CustomCSS-block > h4` then throw at start-up again. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - group editor toolbar slot for extension buttons

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#GroupFavDelOkBack`, first child of `#sb_group_editor_toolbar`: an empty `div.sb-group-toolbar-extension-slot`] |
| Area | The toolbar of the group editor. |
| Divergence reason | Upstream holds the group action buttons in `#GroupFavDelOkBack`, and extensions such as Character Creator prepend a button to it and skip it silently when it is missing. SillyBunny builds its own toolbar, so an empty slot keeps the seam. |
| Target seam | `public/css/sillybunny-character-editor.css` (the slot has `display: contents`, and its buttons take the flat toolbar button rules). |
| Adapter shape | An empty `div` with the id `GroupFavDelOkBack` and the class `sb-group-toolbar-extension-slot` sits before the favourite button in `#sb_group_editor_toolbar`. It holds nothing of its own. A button that an extension adds joins the toolbar row, and its place in the row is the first one, as in the character editor toolbar. |
| Protecting tests | `tests/e2e/lists/group-editor-member-lists.e2e.js` (a button prepended to the slot sits inside the toolbar, square, flat and unfilled, at 1440 and 390 px wide). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the slot, its rule in `sillybunny-character-editor.css` and the `#GroupFavDelOkBack` entries of the toolbar button rules. Character Creator then adds no button to the group editor again. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - Characters/Groups deferred stylesheet cache key

| Field | Value |
| --- | --- |
| File | `public/index.html` [`<link data-sb-deferred-style data-sb-panel-style data-sb-href="css/sillybunny-character-list.css?v=...">` placeholder] |
| Area | Characters and Groups list stylesheet boot. |
| Divergence reason | SillyBunny loads the Characters and Groups list stylesheet after startup, which upstream's static links do not. The placeholder and both loader URLs must carry the same cache key, or the browser keeps a stale stylesheet. |
| Target seam | `public/scripts/dynamic-styles.js`; `public/scripts/sillybunny-character-list.js`; `public/scripts/sillybunny-settings-subpage-descriptors.js`. |
| Adapter shape | The placeholder and both deferred loader URLs (`sillybunny-character-list.js`, `sillybunny-settings-subpage-descriptors.js`) carry the same cache version, so `loadStylesheetAsync` adopts the placeholder in place before `css/user.css`. |
| Protecting tests | `tests/e2e/lists/character-list.e2e.js` (first frames, header fit and Groups filter padding); `tests/unit/settings/compositor-scroll-and-deferred-css.test.js`; `tests/unit/server/stylesheet-cache-keys.test.js`. |
| Validation | 2026-12-22: focused unit tests, `npm run stamp:css -- --check`, frontend budgets and character-list E2E. |
| Rollback path | Remove the deferred `<link>` for `sillybunny-character-list.css` and its `SillyBunny:` comments from `index.html`. The stylesheet then loads only through the two loaders; `npm run stamp:css` keeps their keys equal. |
| Last reviewed | 2026-12-22, `fix/list-sort-in-header`. |
| Owner | UI overhaul integrator. |

### `public/index.html` - mobile stylesheet media gates

| Field | Value |
| --- | --- |
| File | `public/index.html` [`css/mobile-styles.css` and `css/sillybunny-mobile-shell.css` links with `media="(max-width: 768px)"`] |
| Area | Mobile shell and frontend boot. |
| Divergence reason | SillyBunny gates upstream `mobile-styles.css` and the fork mobile shell stylesheet to `max-width: 768px`, so compact desktop widths use desktop chrome while still receiving upstream 1000px layout rules. |
| Target seam | `none`: static boot markup. |
| Adapter shape | The two stylesheet links keep `media="(max-width: 768px)"` and load after upstream `style.css` and before `css/user.css`. |
| Protecting tests | `tests/unit/ci/mobile-css-budgets.test.js` (media gates; fork sheets load after upstream styles and before `user.css`); `tests/e2e/mobile/mobile-shell-smoke.e2e.js` (820x1180 compact desktop checkpoint). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the earlier stylesheet link gates and load order if compact desktop or mobile shell boot regresses. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and mobile shell owner. |

### `public/index.html` - Data Usage Stats row

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#user_stats_controls` row after `#account_controls`] |
| Area | Settings. |
| Divergence reason | Upstream puts the Usage Stats button in the Persona Management header, which SillyBunny's persona editor hides. SillyBunny shows Usage Stats as a row in Data, after Account. |
| Target seam | `public/scripts/sillybunny-settings-content.js` (`SB_DATA_SECURITY_SECTIONS`, `SB_DATA_SECURITY_REQUIRED_SECTIONS`, Data `general` category). |
| Adapter shape | One static `#user_stats_controls` row after `#account_controls`. Its button keeps the upstream `user_stats_button` class and `Usage Stats` i18n key, so the binding in `script.js` opens `userStatsHandler()`. The subtitle carries its own `data-i18n` key. |
| Protecting tests | `tests/unit/settings/sillybunny-settings-content.test.js`; `tests/e2e/settings/startup-on-demand.e2e.js` (Data opens Usage Stats). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `#user_stats_controls` row and its marker comment from `index.html`, and remove `#user_stats_controls` from `SB_DATA_SECURITY_SECTIONS`, `SB_DATA_SECURITY_REQUIRED_SECTIONS` and the `general` rows in `sillybunny-settings-content.js`. Usage Stats stays reachable from the persona list menu. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html`, `public/scripts/user.js`, and `public/scripts/templates/userProfile.html` - Data Export category

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#user_backup_controls`, `#settings_snapshots_controls` rows after `#user_stats_controls`]; `public/scripts/user.js` [ready block binds `#user_backup_button` to `backupUserData()` and `#settings_snapshots_button` to `viewSettingsSnapshots()`; `openUserProfile()` binds neither popup button; `backupUserData()` failure toast]; `public/scripts/templates/userProfile.html` [both popup buttons removed; `data-require-accounts` on Account Actions] |
| Area | Settings and accounts. |
| Divergence reason | Upstream reaches Download Backup and Settings Snapshots only from the Account popup. SillyBunny shows both as rows in a Data Export category after Import & Restore, and drops them from the popup. |
| Target seam | `public/scripts/sillybunny-settings-content.js` (`SB_DATA_SECURITY_SECTIONS`, `SB_DATA_SECURITY_REQUIRED_SECTIONS`, Data `export` category). |
| Adapter shape | Two static rows in `index.html` whose buttons reuse the upstream `Download Backup` and `Settings Snapshots` i18n keys; the section order places them in `export` after Import & Restore. The `user.js` ready block binds the two buttons; `openUserProfile()` does not bind the popup's. `backupUserData()` shows one toast for a failure that the server gave no message for, and the server's message when it gave one. `userProfile.html` has no backup or snapshot button, and Account Actions carries `data-require-accounts`, so it hides with Change Password when accounts are off. |
| Protecting tests | `tests/unit/settings/sillybunny-settings-content.test.js`; `tests/e2e/data/backup-export-failure.e2e.js`; `tests/e2e/settings/startup-on-demand.e2e.js` (Export downloads a backup; Download Backup re-enabled after a failed backup; Export opens Settings Snapshots; Account popup lacks both buttons). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the two rows from `index.html`, their entries in `SB_DATA_SECURITY_SECTIONS`, `SB_DATA_SECURITY_REQUIRED_SECTIONS` and the `export` category, and the two handlers in `user.js`. In `openUserProfile()`, bind both popup buttons again; restore them in `userProfile.html`; drop `data-require-accounts` from Account Actions. In `backupUserData()`, remove `reported` and the `catch` toast. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/css/backgrounds.css` - background image transparency

| Field | Value |
| --- | --- |
| File | `public/css/backgrounds.css` [`#bg1` and `#bg_custom` `opacity` rules; `body.sb-bg-blur #bg1, body.sb-bg-blur #bg_custom` `filter: blur(...)` rule] |
| Area | Settings and frontend boot. |
| Divergence reason | Background-image opacity and blur must work without the Moonlit Echoes extension enabled. |
| Target seam | `public/scripts/power-user.js` owns the persisted theme effect values; the CSS stays declarative. |
| Adapter shape | The background image elements consume `--customCSS-bg-opacity` and `--customCSS-bg-blur`. |
| Protecting tests | `tests/unit/chat/core-message-transparency.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the two CSS variable consumers. Leave the background image selection untouched. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator. |

### `public/css/backgrounds.css` - Backgrounds settings rows

| Field | Value |
| --- | --- |
| File | `public/css/backgrounds.css` [SillyBunny's `@media screen and (max-width: 620px)` block, which upstream lacks: no `.bg-header-row-1.ds-row` stacking, no wider `#background_fitting`] |
| Area | The Backgrounds settings page header rows (Background Fitting). |
| Divergence reason | SillyBunny's shared `.ds-row` wraps a row's control under its title only when both no longer fit. A narrow-width rule that stacks `.bg-header-row-1` or widens `#background_fitting` would fight that wrap, so the block has none. |
| Target seam | The shared `.ds-row` rules in `public/css/sillybunny-tabs.css`. A row's control moves under its title only when both do not fit (`--sb-row-title-min`). |
| Adapter shape | Upstream's `backgrounds.css` has no media block; this block is SillyBunny's. It wraps `.bg-header-row-2` and sets the thumbnail grid, but does not stack `.bg-header-row-1.ds-row` or widen `#background_fitting`, whose `max-width: 6em` stays in `mobile-styles.css`. A `SillyBunny:` comment marks the place. |
| Protecting tests | `tests/e2e/settings/sillybunny-settings-consistency.e2e.js`, `tests/e2e/connections/sillybunny-backend-settings.e2e.js` |
| Validation | 2026-11-13: root and `tests/` lint, the full unit run, the e2e specs that name the changed classes. |
| Rollback path | The `@media screen and (max-width: 620px)` block of `backgrounds.css` is SillyBunny's; upstream release has no such block. Delete the marker comment, remove the `.ds-row` wrap of the Background Fitting row in `sillybunny-tabs.css`, then add a rule that stacks `.bg-header-row-1` and widens `#background_fitting`. |
| Last reviewed | 2026-11-13, UI polish sweep (task 2.9). |
| Owner | UI overhaul integrator. |

### `public/scripts/textgen-models.js` - TabbyAPI model downloader fields

| Field | Value |
| --- | --- |
| File | `public/scripts/textgen-models.js` [`downloadTabbyModel()`: `tabbyDownloaderOptions()` spread into its `callGenericPopup()` options; import line] |
| Area | The TabbyAPI model downloader dialog. |
| Divergence reason | The TabbyAPI downloader's text inputs become shared entry rows in the Dialog tier, so the dialog takes the row metrics of SillyBunny's other dialogs. The template, the input names and the reads after the popup closes are upstream's. |
| Target seam | `tabbyDownloaderOptions()` in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`, which moves the template's text inputs into entry rows. |
| Adapter shape | One import and one spread. The template, the input names and ids, and the reads after the popup closes are unchanged. |
| Protecting tests | `tests/unit/dialogs/utility-dialogs.test.js`; `tests/e2e/dialogs/utility-dialogs.e2e.js` (Tabby downloader fields and POST body) |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the `tabbyDownloaderOptions` import and the `...tabbyDownloaderOptions(downloadHtml)` spread in `downloadTabbyModel()` in `textgen-models.js`. Remove `tabbyDownloaderOptions()` from `utility-dialogs.js` with its cases in `tests/unit/dialogs/utility-dialogs.test.js` and `tests/e2e/dialogs/utility-dialogs.e2e.js`. The popup then shows upstream's template. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js` - model ID search fields and favorites

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`openAIModelSearch` controller instance, its adapter calls, and `model_favorites` default], which upstream lacks; `public/index.html` [`#openai_model_id`, `#claude_model_id`, `#ai21_model_id`, `#makersuite_model_id`, `#vertexai_model_id`, `#perplexity_model_id`, `#cohere_model_id`, `#zai_model_id`, `#linkapi_model_id`, `#model_openai_favorite_toggle`] |
| Area | Connections: the model ID field of the OpenAI, Claude and other API forms. |
| Divergence reason | Upstream has a datalist model ID field for Custom only, and plain selects for the other APIs. SillyBunny gives each a model ID field that filters the select's options in a datalist, a Favorites group, and a star button with one favorites list per source, and per URL for Custom. |
| Target seam | `public/scripts/openai-preset-utils.js` (`createOpenAIModelSearchController`, `getModelFavoritesForSource`, `setModelFavoritesForSource`, `ensureModelFavoritesStore`). |
| Adapter shape | `openai.js` creates one `openAIModelSearch` controller with live `oai_settings` and `model_list` getters, `shouldUseNativeApiSelects`, and `getApiSelect2DropdownParent`, then calls its seven methods from `initOpenAI()`, `scheduleOpenAIUiRefresh()`, `saveModelList()`, `loadOpenAISettings()`, `onSettingsPresetChange()`, `onModelChange()`, `toggleChatCompletionForms()`, `setCustomEndpointPreset()`, and model-input handlers. All select rebuilding, datalist filtering, and favorite button state live in `openai-preset-utils.js`. |
| Protecting tests | `tests/unit/connections/openai-model-search.test.js`; `tests/unit/connections/openai-custom-favorites.test.js`; `tests/unit/connections/openai-preset-utils.test.js`; `tests/unit/connections/openai-status-reconnect.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `openAIModelSearch`, its calls, and the `model_favorites` default from `openai.js`, remove `createOpenAIModelSearchController` from `openai-preset-utils.js`, and remove the ten `index.html` elements (`custom_model_id` is upstream). Saved `model_favorites` stay in settings. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and settings owner. |

### `public/scripts/openai.js` and `public/scripts/textgen-models.js` - native API selects on phones and narrow windows

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`shouldUseNativeApiSelects()`, which upstream lacks; passed into `openAIModelSearch` and called in `initOpenAI()`, where it replaces upstream's `!isMobile()` before the Select2 setup]; `public/scripts/textgen-models.js` [`shouldUseNativeApiSelects()`; its call in `initTextGenModels()`, where it replaces upstream's `!isMobile()`] |
| Area | Connections: Select2 on the model and provider selects of the API forms. |
| Divergence reason | Select2's search field opens the soft keyboard on touch screens. Upstream drops Select2 only when `isMobile()` is true. SillyBunny also keeps the native selects in a window of 768px or less, where the select rows open the shared picker. |
| Target seam | `none: permanent hook` (a one-line test that both files need before their own Select2 setup). |
| Adapter shape | Each file holds a private `shouldUseNativeApiSelects()`, `isMobile() \|\| matchMedia('(max-width: 768px)').matches`, under a `SillyBunny:` marker. The Select2 setup of `initOpenAI()` and `initTextGenModels()` runs only when it is false, and `openAIModelSearch` receives it to skip Select2 on `#model_openai_select`. |
| Protecting tests | `tests/unit/connections/openai-model-search.test.js`; `tests/e2e/connections/openrouter-providers.e2e.js`; `tests/e2e/connections/nanogpt-controls.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In both files, delete `shouldUseNativeApiSelects()` and restore `!isMobile()` before the Select2 setup of `initOpenAI()` and `initTextGenModels()`, and pass `isMobile` to `openAIModelSearch`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and settings owner. |

### `public/scripts/openai.js`, `public/scripts/textgen-models.js`, and `public/scripts/horde.js` - model details for the Connections select rows

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js`, `public/scripts/textgen-models.js`, `public/scripts/horde.js` [each: import pair and one `registerOptionDetails({...})` call] |
| Area | Connections: the details line of a model row in the shared picker. |
| Divergence reason | The select rows that replace select2 on Connections must show the model details that the select2 templates showed, without parsing catalogue fields as HTML. |
| Target seam | `public/scripts/sillybunny-editor/option-details.js` (`registerOptionDetails`), with the describers in `public/scripts/sillybunny-model-details.js`. |
| Adapter shape | Per file: one import pair and one `registerOptionDetails({...})` call that maps a select id to a lookup in the module's own model list and a text-only describer. `openai.js` also passes the output of `getNanoGptModelTemplate` (text nodes) through the allow-list of `option-details.js`. The select2 templates and their call sites are unchanged. |
| Protecting tests | `tests/unit/editors/sillybunny-option-details.test.js`, `tests/unit/editors/sillybunny-model-details.test.js`, `tests/unit/editors/sillybunny-select-row.test.js`, `tests/unit/dialogs/sillybunny-picker.test.js`, `tests/e2e/connections/nanogpt-controls.e2e.js`, `tests/e2e/connections/horde-model-links.e2e.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the import pair and the `registerOptionDetails` block from each file. Model rows then show the name only. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js`, `public/scripts/textgen-models.js`, and `public/scripts/horde.js` - escaped fields in the select2 model templates

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`getOpenRouterModelTemplate`, `getElectronHubModelTemplate`, `getChutesModelTemplate`, `getAimlapiModelTemplate`]; `public/scripts/textgen-models.js` [`getMancerModelTemplate`, `getTogetherModelTemplate`, `getInfermaticAIModelTemplate`, `getDreamGenModelTemplate`, `getOpenRouterModelTemplate`, `getVllmModelTemplate`, `getAphroditeModelTemplate`]; `public/scripts/horde.js` [`getHordeModelTemplate`] |
| Area | Settings: the select2 model templates (`templateResult`) of the model drop-downs. |
| Divergence reason | Model catalogues are untrusted. SillyBunny escapes every catalogue field that a select2 model template interpolates, and reduces Horde fields to text, so a hostile name, description or link cannot inject markup. Upstream sanitises some fields with DOMPurify or interpolates them unescaped. |
| Target seam | `escapeHtml()` in `public/scripts/utils.js` and `plainText()` in `public/scripts/sillybunny-model-details.js`. No SillyBunny module owns the templates. |
| Adapter shape | Under a `// SillyBunny:` marker in each template, every interpolated catalogue field (names, ids, descriptions, prices, context sizes, worker figures, `title` and `href` attributes) goes through `escapeHtml()`, not `DOMPurify.sanitize()` or no escaping. `textgen-models.js` has no `DOMPurify` import. `horde.js` reduces each field with `plainText()` instead of the `innerHTML`-based `strip()`, escapes it where it is interpolated, and links only an `http(s)` address. `getNanoGptModelTemplate` builds text nodes and is unchanged. |
| Protecting tests | `tests/unit/connections/select2-model-templates.test.js` (every template, hostile fields, the Horde worker line escaped once); `tests/unit/connections/sillybunny-request-error-sites.test.js` (loads `horde.js`); `tests/e2e/connections/nanogpt-controls.e2e.js`, `tests/e2e/connections/horde-model-links.e2e.js`, `tests/e2e/connections/openrouter-providers.e2e.js` |
| Validation | 2026-12-22: root and tests lint; `unit/connections/`; `tests/e2e/connections/` in parts. |
| Rollback path | Restore the twelve templates of the three files from `refs/remotes/upstream/release`, with the imports they need, such as `DOMPurify` in `textgen-models.js` and `strip()` in `horde.js`. This reopens markup injection from catalogue fields. Delete `tests/unit/connections/select2-model-templates.test.js` with them. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js` - impersonate first-person defaults

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`getEffectiveImpersonationPrompt()`, `getEffectiveAssistantImpersonationPrefill()`, Claude `assistant_prefill` for `impersonate`, control-prompt guard `!promptManager.isPromptDisabledForActiveCharacter('impersonate')`] |
| Area | Generation lifecycle and settings. |
| Divergence reason | Impersonate generations on chat-completion backends need a first-person user-voice control prompt even when the editable impersonation fields are empty. The control prompt must also respect Prompt Manager disabling. |
| Target seam | `none: permanent hook` (two small fallback helpers and one guard). |
| Adapter shape | Fallback selection sits in two small helpers: the default impersonation prompt for empty system directives, and the default Claude user-speaker prefill for plain impersonate. The impersonate control prompt respects prompt-manager disabling. |
| Protecting tests | `tests/unit/connections/openai-impersonate-defaults.test.js`, `tests/unit/extensions/guided-generations-steering.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the empty-string behaviour of the impersonation prompt and prefill. Remove the prompt-manager guard. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Refactor integrator and settings owner. |

### `public/scripts/openai.js`, `public/index.html`, `default/content/settings.json`, `default/content/presets/openai/Default.json`, `src/endpoints/backends/text-completions.js`, and `public/scripts/textgen-settings.js` - Chat Completion and Text Completion context and response defaults

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`default_settings`: `openai_max_context` is `max_32k`, `openai_max_tokens` is 2048]; `public/index.html` [`#openai_max_context` and `#openai_max_context_counter` initial `max="32767"`]; `default/content/settings.json` [`oai_settings` 32767 and 2048; `max_context` 32768; `amount_gen` 2048; `horde_settings.auto_adjust_context_length` `true`; `power_user.context_size_derived` `true`, a key that upstream's file does not list]; `default/content/presets/openai/Default.json` [`openai_max_context` 32767, `openai_max_tokens` 2048]; `src/endpoints/backends/text-completions.js` [`/props` handler: `chat_template_hash` only when `chat_template` is a string]; `public/scripts/textgen-settings.js` [status check: `typeof chat_template === 'string'` guards]. The JSON files take no marker comment. |
| Area | Install defaults, preset and API sync. |
| Divergence reason | Upstream defaults to a context of 4095 and a response of 300 for Chat Completion, and 8192 and 350 for Text Completion. A reasoning model's hidden thinking counts against the response, so 300 can end a reply before any text. A 32768 context needs Horde auto-adjust and derived context size. |
| Target seam | None. The values are data in upstream's own defaults object and bundled files. Saved `horde_settings` and `power_user` load over the code defaults, so the seed alone sets a new install. |
| Adapter shape | Two values in `default_settings`, new `max="32767"` attributes on the two context inputs, the values in the two bundled JSON files, and `typeof chat_template === 'string'` guards in the two `chat_template` readers. The Chat Completion 32767 equals `max_32k`. The Text Completion 32768 is a power of two, like upstream's 8192. |
| Protecting tests | `tests/unit/connections/openai-static-models.test.js` (new install and Default preset share the Chat Completion defaults); `tests/unit/connections/new-install-text-completion-defaults.test.js`; `tests/unit/connections/provider-contract-text-completions.test.js` (`/props` without `chat_template`); `tests/unit/connections/sillybunny-koboldcpp-status-hook.test.js` (`n_ctx` without `chat_template`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore 4095 and 300 in `default_settings`, the two `max` attributes and both bundled JSON files. In `settings.json`, set `max_context` 8192, `amount_gen` 350 and `auto_adjust_context_length` `false`, and remove `context_size_derived`. Revert the `chat_template` guards. Update `tests/unit/connections/openai-static-models.test.js`; delete `tests/unit/connections/new-install-text-completion-defaults.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Defaults and release integrator. |

### `public/scripts/openai.js` and `public/scripts/extensions/connection-manager/index.js` - context cap after an unbound preset and for Gemini Interactions

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`contextCapState`, `deferUnboundPresetContextCapDepth`, `getContextCapState()`, `beginDeferUnboundPresetContextCap()` and `endDeferUnboundPresetContextCap()` beside `applyOpenAIContextMax()`; `#chat_completion_source` `change` clears `contextCapState`; `onModelChange()` and `applyConfigurableContextLimit()` record it; `onSettingsPresetChange()` caps an unbound preset; the Google branch of `onModelChange()` takes `GEMINI_INTERACTIONS`]; `public/scripts/extensions/connection-manager/index.js` [`applyConnectionProfile()`: defer and release around a `cc` profile that applies a model] |
| Area | Preset and API sync, and Connection Manager profile application. |
| Divergence reason | An unbound preset writes its context size without the cap of the selected model, so the budget can exceed the model's window. A connection profile runs `preset` before `model`, which would clamp to the outgoing model. Gemini Interactions had no cap branch, so its slider kept the previous source's maximum. |
| Target seam | `beginDeferUnboundPresetContextCap()` and `endDeferUnboundPresetContextCap()` in `public/scripts/openai.js`, called by `applyConnectionProfile()` in `public/scripts/extensions/connection-manager/index.js`. |
| Adapter shape | Two module state variables and three helpers beside `applyOpenAIContextMax()`; cap-state updates in `onModelChange()`, `applyConfigurableContextLimit()` and the `#chat_completion_source` `change` handler; one `else if` branch after the bound-preset block in `onSettingsPresetChange()`; one defer and release pair in `applyConnectionProfile()`, with the fallback cap in its `finally`; one source added to the Google branch. |
| Protecting tests | `tests/unit/connections/openai-static-models.test.js` (Gemini Interactions cap; unbound preset keeps the context inside the model cap; deferral during a profile switch); `tests/unit/connections/connection-manager-profile-save.test.js` (deferral until `/model` applies, fallback on failure, release on abort). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `else if` cap branch in `onSettingsPresetChange()`, `contextCapState`, the deferral depth and its helpers, and `GEMINI_INTERACTIONS` from the Google branch. Remove the defer calls and abort listener from `applyConnectionProfile()`. Drop the added tests and harness mocks. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and API compatibility integrator. |

### `public/script.js` - raw AI Horde requests ask for the workers' context and response caps

| Field | Value |
| --- | --- |
| File | `public/script.js` [`generateRawData()`: before `TempResponseLength.save()`, an awaited `adjustHordeGenerationParams()` call sets `rawMaxContext` and `rawMaxLength`; the `kobold` and `koboldhorde` case sends both in both request shapes] |
| Area | Generation lifecycle: raw requests to AI Horde. |
| Divergence reason | `Generate()` lowers the AI Horde context and response length to the selected workers' caps when auto-adjust is on, but upstream's `generateRawData()` sends `max_context` and `amount_gen` as they are. A Horde worker takes only requests whose limits fit, so a raw request could match no worker. |
| Target seam | `none: permanent hook` (one awaited call in `generateRawData()`). |
| Adapter shape | One awaited call in a `try` block before the temporary response length is saved, because `adjustHordeGenerationParams()` shows its response length argument in the Horde settings. Finite worker caps apply; the response length stays between `MIN_LENGTH` and `amount_gen`, or the explicit `responseLength` when response auto-adjust is on, and `TempResponseLength.save()` stores that length; configured values stay when the call throws. Both request shapes take the result. |
| Protecting tests | `tests/unit/chat/story-mode-request-controls.test.js` (`generateRaw` AI Horde cases: context, response length, `MIN_LENGTH` floor, unreadable workers, explicit `responseLength` with and without auto-adjust). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Send `amount_gen` and `max_context` in both request shapes again, and remove `rawMaxLength`, `rawMaxContext` and the `adjustHordeGenerationParams()` call. Drop the added Horde tests and the `hordeMocks` option of `makeRuntime()`. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Generation lifecycle owner. |

### `public/css/select2-overrides.css`, `public/css/sillybunny-tabs.css` and `public/css/sillybunny-mobile-shell.css` - menu polish assets

| Field | Value |
| --- | --- |
| File | `public/css/select2-overrides.css` [`.select2-container--open` z-index; `max-width` of the open dropdown in the Connections panel and the two drawers; `.select2-dropdown` critical `z-index`, backdrop filter token with its `-webkit-` companion, `-webkit-user-select` and `pointer-events`; `.select2-results__option` wrapping] |
| Area | Mobile shell, settings, cache and frontend boot. |
| Divergence reason | UI polish needs responsive Character Menu rail sizing, mobile inline picker styling and Select2 z-layer fixes. The icons-only top bar adds grouped page rails, mode-scoped shell-anchor hiding and mobile overflow handling. Mobile rules must not restore hidden Backend menu controls. |
| Target seam | `public/css/sillybunny-tabs.css` and `public/css/sillybunny-mobile-shell.css` (SillyBunny's own CSS). CSS stays declarative; asset and cache references stay in the existing boot files. |
| Adapter shape | CSS changes are scoped to SillyBunny shell, select and menu classes and mode attributes. `select2-overrides.css` gives an open Select2 container the critical layer and keeps its dropdown inside the viewport in the Connections panel and the two drawers. |
| Protecting tests | `tests/unit/server/frontend-assets.test.js`, `tests/unit/settings/topbar-label-tap-cycle.test.js`, `tests/unit/mobile/mobile-shell-lifecycle-document-panning.test.js`, the frontend asset budget check |
| Validation | `git diff --check`, `npm run test:unit --prefix tests -- topbar-label-tap-cycle.test.js mobile-shell-lifecycle-document-panning.test.js`, `npm run check:frontend-budgets`, browser smoke of wide, cramped and mobile icons-only layouts. |
| Rollback path | Revert the two Select2 rules and the SillyBunny-owned CSS blocks together. |
| Last reviewed | 2026-07-25, PR #685 (icons-only top bar). |
| Owner | Refactor integrator and mobile shell owner. |

### `public/scripts/PromptManager.js` - prompt manager lifecycle

| Field | Value |
| --- | --- |
| File | `public/scripts/PromptManager.js` [import of `resolvePromptManagerRenderState`, `resolvePromptManagerScrollRestore`, `getRenderedMarkerPrompt`, `reorderPromptOrder`, and `clearPromptSetVariables` from `./prompt-manager-lifecycle/index.js`] |
| Area | Prompt manager lifecycle, marker preview, order, and variable cleanup. |
| Divergence reason | The Prompt Manager needs render gating, dry-run or live selection, scroll restore, collapsed-marker reordering, marker previews, and variable cleanup in one eager module without multiplying startup fetches. |
| Target seam | `public/scripts/prompt-manager-lifecycle/index.js` (with `public/scripts/prompt-manager-order.js` shim for BunnyPresetTools). |
| Adapter shape | `PromptManager` keeps prompt assembly and DOM rendering. It imports render gating, scroll restore, marker preview, order reordering, and disabled-prompt variable cleanup from `prompt-manager-lifecycle/index.js`. |
| Protecting tests | `tests/unit/editors/prompt-manager-lifecycle.test.js`, `tests/unit/editors/prompt-manager-lifecycle-rendering.test.js`, `tests/unit/editors/prompt-manager-marker-preview.test.js`, `tests/unit/editors/prompt-manager-order.test.js`, `tests/unit/chat/prompt-variable-cleanup.test.js` |
| Validation | 2026-12-14: `npm run lint`, `npm run lint --prefix tests`, `npm run test:unit --prefix tests -- prompt-manager-lifecycle prompt-manager-marker-preview prompt-manager-order prompt-variable-cleanup`, `npm run check:frontend-budgets`, `startup-module-graph.test.js`. |
| Rollback path | Revert the `prompt-manager-lifecycle/index.js` import and calls in `PromptManager.js`. Leave prompt data and service settings untouched. |
| Last reviewed | 2026-12-14, startup module budget reclaim. |
| Owner | Refactor integrator and prompt manager owner. |

### `public/script.js`, `public/scripts/openai.js`, and `public/scripts/group-chats.js` - Companion retained prompt context

| Field | Value |
| --- | --- |
| File | `public/script.js` [`Generate()`: `GENERATION_HIDE_MESSAGES` request after the swipe pop, `companionCandidateMessages`, `selectCompanionChatHistory`, `consolidateCompanionChatHistory`]; `public/scripts/openai.js` [provider assembly: provenance transport, `trimOldestRetainedContribution`]; `public/scripts/group-chats.js` [`generateGroupWrapper()`: `companionHistoryTarget: undefined` on automatic continuation] |
| Area | Generation lifecycle, prompt context and In-Chat Agents. |
| Divergence reason | Opted-in Companion results must stay prompt-only assistant history across text and chat-completion providers, with stored chat text unchanged. Rewritten targets, hidden hosts, groups, tool recursion, prompt transforms and token limits must use the same selected retained context. |
| Target seam | `public/scripts/extensions/in-chat-agents/companion/companion-shared.js` (selection and consolidation); `public/scripts/in-chat-agent-inspection.js` (contribution trimming); `public/scripts/generation-hidden-messages.js` (the `GENERATION_HIDE_MESSAGES` request). Core projection orchestration has no narrower seam. |
| Adapter shape | `Generate()` awaits the hide request right after the swipe pop (skipped on dry runs), selects retained contributions from the visible lines and carries ephemeral provenance. Provider assembly transports the provenance and trims the oldest retained contributions first. Group generation only resets the explicit rewrite target for automatic continuation. |
| Protecting tests | `tests/unit/extensions/in-chat-agents-runner.test.js`, `tests/unit/extensions/in-chat-agents-store.test.js`, `tests/unit/extensions/in-chat-agents-generation-ui.test.js`, `tests/unit/extensions/guided-generations-correction-regeneration.test.js`, `tests/unit/chat/generation-hidden-messages.test.js`, `tests/unit/extensions/pathfinder-generation-flow.test.js` and `tests/unit/chat/story-mode-request-controls.test.js` (their `Generate()` harnesses stub the hide request), `tests/unit/extensions/in-chat-agent-inspection.test.js` (retained contributions) |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the retained-context projection, provenance transport, trim loops, rewrite-target plumbing and the hide request (`companionCandidateMessages` filters `coreChat` again). Stored Companion settings and results stay compatible. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | In-Chat Agents maintainer and generation/provider owner. |

### `public/script.js` - Continue on a hidden Companion host

| Field | Value |
| --- | --- |
| File | `public/script.js` [`Generate()`: the Continue guard after `coreChat`] |
| Area | Continue, hidden messages and In-Chat Agents Companion notes. |
| Divergence reason | Upstream refuses Continue when the last chat message is not the last prompt message. SillyBunny's `coreChat` also keeps a hidden message that hosts a kept Companion note, so the guard also refuses a hidden last message that is no tool message. |
| Target seam | `none: permanent hook` (the Continue guard inside `Generate()`). |
| Adapter shape | Beside upstream's `coreChat.at(-1) !== chat.at(-1)`, the guard refuses a last message with `is_system` and no `extra.tool_invocations`, with upstream's warning. |
| Protecting tests | `tests/unit/chat/continue-hidden-companion-host.test.js` (hidden host refused; visible host continues; a hidden tool message keeps upstream's path); `tests/frontend/ContinueHiddenMessage.e2e.js`. |
| Validation | 2026-12-22: root and tests lint; `unit/chat`; `ContinueHiddenMessage` in Chromium. |
| Rollback path | Remove `isHiddenLastMessage` from the guard. Continue then appends to a hidden Companion host. No stored data changes. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync review |
| Owner | In-Chat Agents maintainer and generation owner. |

### `public/script.js` and `public/scripts/group-chats.js` - group prompt and the options of a member generation

| Field | Value |
| --- | --- |
| File | `public/script.js` [`Generate()`: the options for `generateGroupWrapper()`, and the check after `unshallowCharacter()` in a dry run]; `public/scripts/group-chats.js` [`generateGroupWrapper()`: `mergedParams.quiet_prompt` and `mergedParams.quietToLoud`; `buildContextAwareGroupPrompt()`] |
| Area | Generation in group chats. |
| Divergence reason | SillyBunny adds a prompt that tells each member who speaks and who was addressed, and that prompt must be answered in the voice of the member. A run also carries options that upstream does not have. |
| Target seam | none: permanent hook (the options are arguments of upstream functions). |
| Adapter shape | `Generate()` passes upstream's options and also `cacheScope`, `preserveLastMessage`, `companionHistoryTarget` and the request controls. In a dry run it stops when the chat changed or a reply started while the forced member loaded. `generateGroupWrapper()` appends the group prompt to `quiet_prompt` and sets `quietToLoud` for non-quiet generations, leaving `quiet` generations with their caller's prompt and `quietToLoud` so upstream's `quietName` works. |
| Protecting tests | `tests/frontend/GroupGenerateOptions.e2e.js` (upstream's cases; the `quietName` case fails when `quietToLoud` is forced); `tests/unit/lists/group-speaker-selection-api.test.js`; `tests/unit/chat/story-mode-request-controls.test.js`. |
| Validation | 2026-12-28: the three cases of `GroupGenerateOptions.e2e.js`, also with `quietToLoud` forced. |
| Rollback path | Remove `buildContextAwareGroupPrompt()` and the `if (type !== 'quiet')` block that uses it, and the SillyBunny options. Upstream's options stay. |
| Last reviewed | 2026-12-28, SillyTavern 1.20.2 sync |
| Owner | Group chat maintainer and generation lifecycle owner. |

### `public/scripts/group-chats.js`, `public/script.js`, `public/scripts/st-context.js`, and `public/scripts/events.js` - group speaker control and extension turn routing

| Field | Value |
| --- | --- |
| File | `public/scripts/group-chats.js` [`generateGroupWrapper()` routing branch, `renameGroupMember()`; `groupSpeakerControls` and the `getSelectedGroupSpeakerAvatar()`, `setSelectedGroupSpeakerAvatar()`, and `updateGroupSpeakerControls()` wrappers]; `public/script.js` [`Generate()` and `StreamingProcessor` auto-swipe checks]; `public/scripts/st-context.js` [`getContext()` members]; `public/scripts/events.js` [`CHARACTER_RENAMED_IN_PAST_CHAT`, `GROUP_SPEAKER_SELECTION_CHANGED`] |
| Area | Group chat lifecycle, generation lifecycle and extension APIs. |
| Divergence reason | Extensions such as Group Chat Overhaul must read and set the speaker bar pick, plan who answers group messages, and keep per-chat data in step on a member rename. Upstream has no such hooks. The pick survives quiet generations, swipes, Continue and Impersonate. |
| Target seam | `public/scripts/group-turn-routing.js` (routing lease, turn lifecycle, plan validation, save/load/tool-calling checks, reply status, `getGroupEnabledMembers`, `createGroupSpeakerControls`). The rename hook is `none: permanent hook` (loop inside upstream `renameGroupMember()`). |
| Adapter shape | `generateGroupWrapper()` starts a routed turn for eligible sends, computes native activation, saves the user message, calls `turn.prepare()` and replaces native speakers with the plan. Replies call `startReply`/`finishReply` with `suppressAutoContinue` and `suppressAutoSwipe`, which `Generate()` and `StreamingProcessor` honour. `renameGroupMember()` emits `CHARACTER_RENAMED_IN_PAST_CHAT` and saves changed chats. `groupSpeakerControls`, created by `createGroupSpeakerControls()`, owns the pick, bar UI, typing indicator, and greeting seeding; `generateGroupWrapper()` calls `getSelectedChid(group)`, `setTyping()`, and `clearSelection()`. `getContext()` exposes `getSelectedGroupSpeakerAvatar`, `setSelectedGroupSpeakerAvatar`, and `groupTurnRouting`. |
| Protecting tests | `tests/unit/chat/group-turn-routing.test.js`, `tests/unit/lists/group-speaker-selection-api.test.js`, `tests/unit/chat/group-member-rename.test.js`, `tests/unit/chat/story-mode-request-controls.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Drop the routing branch, `prepare()` call, `suppressAutoSwipe` checks, rename broadcast, `groupSpeakerControls` wiring (updating `authors-note.js`), and the three `getContext()` members. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Group chat maintainer and generation lifecycle owner. |

### `public/script.js`, `public/scripts/openai.js`, `public/scripts/PromptManager.js`, and `public/css/promptmanager.css` - runtime In-Chat Agent prompt inspection

| Field | Value |
| --- | --- |
| File | `public/script.js` [`instrumentInChatAgentPromptValue` on In-Chat Agent extension prompts]; `public/scripts/openai.js` [`collectInChatAgentInspectionRecords` counting of detached records in `ChatCompletion`; contribution metadata in provider assembly]; `public/scripts/PromptManager.js` [Agents inspection row, `RUNTIME_AGENTS_IDENTIFIER`, `isPromptInspectionAllowed()`]; `public/css/promptmanager.css` [runtime inspection row rules] |
| Area | Prompt Manager and generation inspection. |
| Divergence reason | Upstream's Prompt Manager cannot identify exact post-macro In-Chat Agent prompts and retained notes after they merge into runtime messages. SillyBunny needs an inspection-only Agents row with roles and token counts that never enters presets or outbound API payloads. |
| Target seam | `public/scripts/in-chat-agent-inspection.js`. Prompt Manager is the DOM adapter; `ChatCompletion` is the detached token-counting adapter. |
| Adapter shape | In-Chat Agent extension prompts are instrumented through an optional callback. Ephemeral contribution metadata is attached during provider assembly. A detached collection is published only after complete token counting. One non-editable, non-draggable inspection row is rendered. |
| Protecting tests | `tests/unit/extensions/in-chat-agent-inspection.test.js`, `tests/unit/editors/prompt-display-names.test.js`, `tests/unit/editors/prompt-manager-lifecycle-rendering.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the callback instrumentation, ephemeral annotations, detached collection, synthetic row and scoped row styling. No persisted data cleanup is needed. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | In-Chat Agents maintainer and prompt manager owner. |

### `src/endpoints/backends/chat-completions.js`, `public/scripts/openai.js`, and `public/index.html` - claude-fable-5 request compatibility

| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/chat-completions.js` [`sendClaudeRequest`: `isFableModel` flag, gating regexes, `noSamplingModel`; error passthrough after the Claude error log]; `public/scripts/openai.js` [`applyClaudeModelParameterConstraints` call in `createGenerationParameters`; 1M-context regex; vision list entry `claude-fable`]; `public/index.html` [Claude model `<option>` entries `claude-fable-5` and `claude-fable-5-1`] |
| Area | Generation lifecycle and settings (Claude chat-completion request builders). |
| Divergence reason | `claude-fable-5` rejects `temperature`, `top_p` and `top_k`, explicit `thinking:{type:'disabled'}` and assistant prefill with HTTP 400. Upstream's Claude model gating, dropdown, 1M-context regex and vision list do not know the model. Real upstream error bodies reach the client on non-streaming failures. |
| Target seam | `public/scripts/openai-model-capabilities.js` for the client sampler constraints. The server flags have no seam; they follow upstream's per-model regex pattern. |
| Adapter shape | The `isFableModel` flag is OR'd into the existing gating regexes and `noSamplingModel` in `sendClaudeRequest`, next to upstream's `useNativeJsonOutput`. One `applyClaudeModelParameterConstraints` call in `createGenerationParameters`. Dropdown options for `claude-fable-5` and `claude-fable-5-1`, one regex alternation, one vision-list entry. The error passthrough is a separate hunk. |
| Protecting tests | `tests/unit/connections/claude-sonnet5.test.js`, `tests/unit/connections/openai-static-models.test.js`, `tests/unit/server/server-parity.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the fable regex alternations and remove the `applyClaudeModelParameterConstraints` call. Fable then returns 400 on samplers again. The error passthrough reverts on its own. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Bugfix integrator. |

### `public/index.html`, `public/scripts/extensions/caption/settings.html`, `public/scripts/openai.js`, `src/endpoints/backends/chat-completions.js`, and `src/prompt-converters.js` - Google model catalog

| Field | Value |
| --- | --- |
| File | `public/index.html` [AI Studio and Vertex AI model `<option>` entries and `(deprecated)` labels]; `public/scripts/extensions/caption/settings.html` [Google caption model list]; `public/scripts/openai.js` [`migrateChatCompletionSettings` AI Studio entries; context, vision, video and audio list entries]; `src/endpoints/backends/chat-completions.js` [`getGeminiBody` regexes]; `src/prompt-converters.js` [`convertGooglePrompt`, `calculateGoogleBudgetTokens` regexes and lists] |
| Area | Settings and generation lifecycle (Google model pickers and Gemini request builders). |
| Divergence reason | The newest Google models appear in the AI Studio, Vertex AI and caption pickers with the parameters they accept, ahead of upstream's catalogue. Models with an announced retirement date are labelled deprecated. Saved AI Studio IDs that AI Studio routes elsewhere move to the model that answers. |
| Target seam | `none: permanent hook` (entries in upstream's per-model option lists and regex patterns). |
| Adapter shape | Static `<option>` entries, `gemini-4-argon` among them, and `(deprecated)` labels in both pickers and the caption list. On Vertex AI, Argon has a group without `data-mode`, because upstream's Gemini 4 group shows only with a service account. Two AI Studio entries in `migrateChatCompletionSettings`. Context, vision, video and audio list entries in `openai.js`. Regex alternations and list entries in `getGeminiBody`, `convertGooglePrompt` and `calculateGoogleBudgetTokens`. |
| Protecting tests | `tests/unit/connections/openai-static-models.test.js`, `tests/unit/connections/google-model-request.test.js`, `tests/unit/connections/prompt-converters.test.js`, `tests/unit/chat/story-mode-request-controls.test.js` |
| Validation | 2026-12-22: focused unit tests run. |
| Rollback path | Revert the option entries, the two AI Studio migration entries and the regex alternations. No data cleanup is needed; a saved `gemini-3.8-flash` or `gemini-3.6-flash` selection stays valid. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync |
| Owner | Bugfix integrator. |

### `public/scripts/tool-calling.js` and `public/scripts/openai.js` - GPT-6 Sol and Luna reasoning off

| Field | Value |
| --- | --- |
| File | `public/scripts/tool-calling.js` [`isToolCallingSupported`: `gpt-6-(sol\|luna)` branch compares `settings.reasoning_effort` with `'none'`]; `public/scripts/openai.js` [`getReasoningEffort`: None case regex with `gpt-6-(?:sol\|luna)`] |
| Area | Generation lifecycle (OpenAI tool gate and reasoning effort). |
| Divergence reason | The Chat Completions tool gate must open for GPT-6 Sol and Luna when Reasoning Effort is None, and `none` must be sent to them. SillyBunny sends Min as `minimal`, so upstream's Min check would allow tools on a request that still reasons. |
| Target seam | `none: permanent hook` (two single conditions inside upstream functions). |
| Adapter shape | `isToolCallingSupported` compares `settings.reasoning_effort` with `'none'` where upstream compares it with `'min'`, under a `// SillyBunny:` marker. The None case of `getReasoningEffort` adds `gpt-6-(?:sol\|luna)` to its GPT-5.1 regex. |
| Protecting tests | `tests/unit/chat/reasoning-effort-none.test.js`, `tests/unit/connections/upstream-provider-parity.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore `'min'` in the tool gate and remove the Sol and Luna alternation. No data cleanup is needed. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Bugfix integrator. |

### `public/index.html` - in-chat agent message action buttons

| Field | Value |
| --- | --- |
| File | `public/index.html` [message template: hidden `div.mes_button` rows `mes_view_agent_changes`, `mes_fix_trackers`, `mes_run_companions`] |
| Area | Extension boot and chat message UI. |
| Divergence reason | The in-chat-agent actions sit in the static message template, so the buttons exist before the extension boots. |
| Target seam | `public/scripts/extensions/in-chat-agents/`: `companion/companion-ui.js` (`updateCompanionButtonVisibility()`) and `index.js` (button wiring). |
| Adapter shape | Hidden static `div.mes_button` rows only (`style="display: none"`). Logic, visibility toggling and handlers stay in the extension modules. |
| Protecting tests | `tests/unit/extensions/in-chat-agents-runner.test.js`, `tests/unit/extensions/in-chat-agents-companion.test.js`, `tests/unit/extensions/in-chat-agents-generation-ui.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the static divs. The extension degrades gracefully because `$('.mes_run_companions')` and the others match nothing. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Extension maintainer. |

### `src/server-main.js` - route errors and crash exit

| Field | Value |
| --- | --- |
| File | `src/server-main.js` [`forwardAsyncRouteErrors()` before `express()`; `app.use(handleRouteError)` after `apply404Middleware`; CSRF block `answerWithErrorMessage(csrfSyncProtection.invalidCsrfTokenError)`; `exitAfterCrash()` in the `uncaughtException` and `unhandledRejection` handlers] |
| Area | Server lifecycle and request error handling. |
| Divergence reason | A rejected async route must get a 500, because Express 4 ignores the rejected promise. A crash must exit with `SERVER_CRASH_EXIT_CODE`, so the supervisor relaunches the server. The CSRF refusal must carry its message, so the client refreshes its token. |
| Target seam | `src/route-errors.js` (route errors); `src/server-supervisor.js` (`SERVER_CRASH_EXIT_CODE`, crash relaunch). |
| Adapter shape | `forwardAsyncRouteErrors()` runs once before `express()`. The startup chain registers `handleRouteError` with `app.use()` right after `apply404Middleware`, before listen. The CSRF block sets the message of `csrfSyncProtection.invalidCsrfTokenError` and passes it to `answerWithErrorMessage()` (403, plain text). Both crash handlers call `exitAfterCrash()`: a `SUPERVISOR_FORCE_KILL_TIMEOUT_MS` timer exits with `SERVER_CRASH_EXIT_CODE`, and `exitProcess(SERVER_CRASH_EXIT_CODE)` runs. |
| Protecting tests | `tests/unit/server/route-errors.test.js`, `tests/unit/server/server-supervisor-crash-restart.test.js`, `tests/unit/server/csrf-refusal-retry.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `forwardAsyncRouteErrors()` call, the `handleRouteError` registration, the `answerWithErrorMessage()` call, `exitAfterCrash()` (handlers call `exitProcess()` again) and the `src/route-errors.js` import. Delete `src/route-errors.js`, `tests/unit/server/route-errors.test.js` and `tests/unit/server/csrf-refusal-retry.test.js`. To drop only the CSRF answer, remove the `answerWithErrorMessage()` call. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### `src/server-startup.js` - listen retry and port-conflict diagnostics

| Field | Value |
| --- | --- |
| File | `src/server-startup.js` [`#startHTTPorHTTPS()`, both create functions, `#handleServerListenFail()`, `#getAddressInUseMessage()`] |
| Area | Server lifecycle. |
| Divergence reason | The server must wait for a busy listen port instead of exiting on the first `EADDRINUSE`, because a relaunch can start before the previous process releases its socket. If the port stays busy, it prints which application holds it and how to fix that. |
| Target seam | `src/server-listen.js`. |
| Adapter shape | `#startHTTPorHTTPS()` runs the IPv6 and IPv4 binds together through `retryOnAddressInUse()` and calls `reportPortHolders()` on the first retry. Both create functions close a server that failed to bind and call `trackListeningServer()` once it listens. `#handleServerListenFail()` calls `reportPortHolders()` and prints `diagnosePortConflict()` through `formatPortConflictBanner()` before it exits. `#getAddressInUseMessage()` uses `APP_NAME` and adds the Bun socket-inheritance hint only when `hasBunSocketInheritBug()` is true. |
| Protecting tests | `tests/unit/server/server-listen.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Bind once again: remove `retryOnAddressInUse()` and the `reportPortHolders()` calls, the close of a failed server, the `trackListeningServer()` calls, and the banner and Bun hint in the failure messages. Remove the `closeListeningServers()` call in `src/server-main.js` before deleting `src/server-listen.js` and `tests/unit/server/server-listen.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### `src/express-common.js`, `src/middleware/whitelist.js`, `src/middleware/basicAuth.js` and `src/middleware/hostWhitelist.js` - client addresses and configured credentials

| Field | Value |
| --- | --- |
| File | `src/express-common.js` [`getForwardedIps()`, `readForwardedIps()` (`everyClient`), `getClaimedForwardedIp()`, re-exports of `compileIpPatterns()`, `isIpInPatterns()` and its alias `ipMatchesAny`, calls to `normalizeIpAddress()` and `isSamePatternList()`, `getTrustedProxies()`, `getIpAddress()`, `isTrustedProxy()`, `getRealOrForwardedIp()`]; `src/middleware/whitelist.js` [forwarded-address check; Docker host names resolved once: `resolveDockerHosts()`, `addDockerHostsToWhitelist()`]; `src/middleware/basicAuth.js` [`matchesConfiguredUser()`]; `src/middleware/hostWhitelist.js` [`hostWhitelist.enabled` read]; `default/config.yaml` [comments of `rateLimiting.preferRealIpHeader`, `forwardedHeaders`, `forwardedHeaders.xForwardedFor`] |
| Area | Access control: IP whitelist, rate-limit keys, basic auth and host whitelist. |
| Divergence reason | A forwarded client address counts only when it comes through a proxy listed in `forwardedHeaders.trustedProxies`; the IP whitelist is a separate access check, which rejects a request when any forwarded entry that is not a trusted proxy is unlisted, whoever sent it. Basic auth refuses empty or non-string configured credentials. |
| Target seam | `src/ip-patterns.js` (compiled matching and address normalisation). Forwarded headers: `none yet`. Should `getForwardedIps()`, `getTrustedProxies()` and `readForwardedIp()` in `src/express-common.js` move to their own module? Other guards: `none: permanent hook` (upstream middleware checks). |
| Adapter shape | `getTrustedProxies()` reads only `forwardedHeaders.trustedProxies` with loopback defaults. `isIpInPatterns()` uses the strict `normalizeIpAddress()`. `getIpAddress()` adds a forwarded address only when the socket is a trusted hop and every enabled header names the same valid address. `whitelist.js` blocks unless every claim of `getClaimedForwardedIp()` is listed: each enabled header and each X-Forwarded-For entry that is not a trusted proxy (`everyClient`). It resolves the Docker host names once per process (`addDockerHostsToWhitelist()`, upstream's function renamed). `basicAuth.js`: `matchesConfiguredUser()` refuses empty or non-string credentials and compares SHA-256 digests with `crypto.timingSafeEqual()`. `hostWhitelist.js` reads `hostWhitelist.enabled` with the `'boolean'` converter. `getRealOrForwardedIp()` hints only for an untrusted sender. |
| Protecting tests | `tests/unit/server/forwarded-client-address.test.js` (whitelisted proxies that are not trusted proxies), `tests/unit/server/middleware-whitelist.test.js` (Docker host names resolved once), `tests/unit/server/basic-auth-configured-credentials.test.js`, `tests/unit/server/host-whitelist-enabled-switch.test.js`, `tests/unit/server/require-https-client-address.test.js` (`src/middleware/requireHttps.js`, which uses `getTrustedProxies()` and `isIpInPatterns()`) |
| Validation | 2026-12-22: `forwarded-client-address` and the server unit tests; the whitelist cases on Node.js and Bun against a config from before SillyTavern 1.20. |
| Rollback path | Revert the commits `1b127a865` (whitelist), `06dc7a6e0` (rate-limit keys), `e059e5d23` (`requireHttps`), `0a836ed40` (basic auth), `30ecce06d` (host whitelist switch), the `everyClient` claims and the Docker host wrapper, or their hunks. `src/middleware/requireHttps.js` reverts with `getTrustedProxies()`. Restore the three `default/config.yaml` comments. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server runtime integrator. |

### `src/transformers.js` - caption image decoding

| Field | Value |
| --- | --- |
| File | `src/transformers.js` [`getRawImage()`: dynamic import of `./transformers-image.js`, `decodeRawImage(buffer)`] |
| Area | Image captioning (`POST /api/extra/caption`). |
| Divergence reason | Caption images must be decoded by SillyBunny and rejected when the bytes lack an image signature. `RawImage.fromBlob()` uses file-type 16, which loops forever on a crafted ASF header (GHSA-5v7r-6r5c-r473), and under Bun it needs a canvas that Bun lacks. |
| Target seam | `src/transformers-image.js`. |
| Adapter shape | `getRawImage()` decodes the base64 string into a `Buffer` and returns `decodeRawImage(buffer)`, or `null` when that throws. `decodeRawImage()` throws for bytes without a PNG, JPEG, GIF, BMP, TIFF, WebP or AVIF signature, decodes with the server's jimp (`src/jimp.js`), and returns a `JimpRawImage` (a `RawImage` subclass whose `resize()`, `crop()`, `center_crop()` and `pad()` use jimp or plain pixel copies, so no canvas is needed). |
| Protecting tests | `tests/unit/connections/transformers-image.test.js` (defines `self` before sillytavern-transformers loads, as under Bun) |
| Validation | 2026-12-09: `npm run test:unit --prefix tests -- transformers-image.test.js`, `npm run lint`. |
| Rollback path | Restore the upstream `getRawImage()` body (`RawImage.fromBlob()` on a `Blob` of the decoded bytes) and the `RawImage` import. Delete `src/transformers-image.js` and `tests/unit/connections/transformers-image.test.js`. The server hang on a malformed ASF header and the 400 for every image under Bun return. |
| Last reviewed | 2026-12-09, `d9fb3a8cb` (crop and pad without a canvas). |
| Owner | Server runtime integrator. |

### `src/endpoints/characters.js` - character file names

| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` [`getPngName()`; `writeCharacterData()`; `importFromJson()` V2/V3 branch; `getPreservedName()`; `POST /create`] |
| Area | Character import, create and rename file names. |
| Divergence reason | Character file names must be sanitised on every platform, keep SillyBunny's `_` replacements, and a card must be written only as a PNG directly inside the characters folder. A name that sanitises to nothing or loses its extension to the 255-byte cut would otherwise decide where the card is written. |
| Target seam | `none: permanent hook` (file name guards inside upstream character functions). |
| Adapter shape | `getPngName()` refuses a name whose stem is empty after the default sanitiser and the `.png` strip, as upstream refuses it; any other name is sanitised on every platform with `sanitizeSafeCharacterReplacements` (`_` for each character that a file name cannot hold), and a trailing `.png` is dropped. `writeCharacterData()` fails when `resolveCharacterAvatarPath()` rejects the target. The V2/V3 JSON branch of `importFromJson()` sanitises `data.name` and `name` before `readFromV2()`. `getPreservedName()` keeps `sanitiseFilenameForWindows()`. `POST /create` answers 400 when `sanitize()` turns a given `file_name` into an empty string. |
| Protecting tests | `tests/unit/server/security-path-and-auth-limits.test.js` (`getPngName()`: refused names, also before `.png`; `_` replacements); `tests/unit/data/character-card-metadata-preservation.test.js`, `tests/unit/data/entity-date-added-endpoints.test.js`, `tests/unit/chat/entity-last-chat-endpoints.test.js` (create, edit, rename through `getPngName()`, `writeCharacterData()`); `tests/unit/server/character-route-names.test.js` (empty-sanitised `file_name`) |
| Validation | 2026-12-22: `security-path-and-auth-limits` unit test, its new rows also against the code without the replacement. |
| Rollback path | Revert the `getPngName()`, `writeCharacterData()` and `importFromJson()` hunks and the `file_name` check in `POST /create`. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/characters.js` - archive card assets and import formats

| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` [`getCardAssetFolder()`, `isArchiveImage()`, `isImageFile` import, uses in `importFromCharX()` and `importFromByaf()`; `POST /import` format lookup `Object.hasOwn(formatImportFunctions, format)`] |
| Area | CHARX and BYAF asset storage, and the format lookup of `POST /import`. |
| Divergence reason | A CHARX or BYAF archive must not choose where its assets are stored or which file types are kept. Asset folders must be folders of their own, stored images must pass a signature check, and `POST /import` must run only import functions that exist for the format. |
| Target seam | `src/image-file-type.js` (image check). The asset folder check and the format lookup are `none: permanent hook` (security guards in importer functions). |
| Adapter shape | `getCardAssetFolder()` returns the sanitised card name or file name, or `null` when it is not a folder directly inside the characters and user images folders. `importFromCharX()` passes it to `persistCharXAssets()` and skips assets for `null`; `importFromByaf()` uses it for the alternate icon folder. `isArchiveImage()` calls `isImageFile()`; `importFromCharX()` filters auxiliary assets with it, and `importFromByaf()` filters chat backgrounds and alternate icons. `src/charx.js` and `src/byaf.js` stay as upstream. |
| Protecting tests | `tests/unit/data/character-archive-assets.test.js`, `tests/unit/server/character-route-names.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert `getCardAssetFolder()`, `isArchiveImage()`, the `isImageFile()` import, their uses in `importFromCharX()` and `importFromByaf()`, and the `Object.hasOwn()` lookup. `src/image-file-type.js` stays while `src/endpoints/sprites.js` uses it. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/characters.js` - route input types and errors

| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` [`POST /rename`, `POST /edit`, `POST /delete`, `POST /import` `preserved_name` recovery] |
| Area | Request checks and error handling of `POST /rename`, `POST /edit`, `POST /delete` and `POST /import`. |
| Divergence reason | A character route request with a wrong-typed field, or a file the route cannot recover or remove, gets a 400 or 500 instead of an escaped error. `sanitize()`, `path.parse()` and `path.join()` throw on a non-string, so the request otherwise gets no answer or a generic 500. |
| Target seam | `none: permanent hook` (input type guards inside upstream route handlers). |
| Adapter shape | `POST /rename` answers 400 when `avatar_url` or `new_name` is not a string, before `sanitize()` and `path.parse()`. `POST /edit` answers 400 when `avatar_url` is not a non-empty string, before `path.join()`, and runs `charaFormatData()`, the `chat` and `create_date` assignments and `JSON.stringify()` in a `try` that answers 400. `POST /delete` answers 400 when `delete_chats` is an object, before `delete_chats == true`, and calls `invalidateThumbnail()` in a `try` that logs. `POST /import` calls `recoverFileWriteSync()` for `preserved_name` in a `try` that answers 500. |
| Protecting tests | `tests/unit/server/character-route-inputs.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the type checks in `POST /rename`, `/edit` and `/delete`, and the `try` blocks around the formatting in `/edit`, `invalidateThumbnail()` in `/delete` and `recoverFileWriteSync()` in `/import`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/characters.js`, `src/endpoints/worldinfo.js`, `public/script.js`, `public/scripts/world-info.js`, `public/scripts/power-user.js`, `public/index.html`, and `default/config.yaml` - external media download on import

| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` [`localizeCharacterExternalMedia()` in `importFromYaml`, `importFromCharX`, `importFromByaf`, `importFromJson`, `importFromPng`; `restoreExternalMediaUrls()` in `POST /export` for `png` and `json`]; `src/endpoints/worldinfo.js` [`POST /import` (`async`, `localizeWorldInfoExternalMedia()`, returns `{ name, data }`); `POST /export` (`restoreExternalMediaUrls()`)]; `public/script.js` [`importCharacter()` `import_external_media` form field]; `public/scripts/world-info.js` [`importWorldInfo()` form field; `#world_popup_export` handler with `getWorldInfoExportText()`]; `public/scripts/power-user.js` [`power_user.import_external_media` binding]; `public/index.html` [`#import_external_media` checkbox]; `default/config.yaml` [`allowExternalMediaImport`] |
| Area | Character card and lorebook import and export, the config key `allowExternalMediaImport` and Character Handling settings. |
| Divergence reason | A user can save the external images that an imported card or lorebook links to the `user/images/<folder>/` folder, so they stay when the host removes them. A manifest keeps each original URL, so an exported card or lorebook carries its author's URLs and not paths of one install. |
| Target seam | `src/external-media-import.js` (download); `src/external-media-manifest.js` (manifest, export, Data Maid); `public/scripts/sillybunny-world-info-export.js` (lorebook export request). |
| Adapter shape | The five import functions in `characters.js` call `localizeCharacterExternalMedia()` before persisting the card (and before BYAF scenario chats). Lorebook `POST /import` calls `localizeWorldInfoExternalMedia()`, writes the updated JSON and returns `{ name, data }`; `importWorldInfo()` caches it. Both `POST /export` routes call `restoreExternalMediaUrls()` on the exported copy only; the lorebook route takes `{ data }`. `#world_popup_export` is `async` and uses `getWorldInfoExportText()`. `power_user.import_external_media` (default `false`) is bound in `index.html` and `power-user.js` and sent as `import_external_media` on both import forms. `allowExternalMediaImport` (default `true`) in `default/config.yaml`; `false` forbids the download; `addMissingConfigValues()` adds it. |
| Protecting tests | `tests/unit/data/external-media-import.test.js`, `tests/unit/editors/world-info-save.test.js`, `tests/unit/editors/world-info-export-media.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `localizeCharacterExternalMedia()` calls, the `localizeWorldInfoExternalMedia()` call, the `restoreExternalMediaUrls()` calls and imports in both `POST /export` routes, the `getWorldInfoExportText()` import and call, the `import_external_media` form fields and settings binding, and `allowExternalMediaImport`. Then remove `src/external-media-import.js`, `src/external-media-manifest.js` and `public/scripts/sillybunny-world-info-export.js` when no other entry names them. Stored files and local paths stay. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/data-maid.js` - external media that an import stored

| Field | Value |
| --- | --- |
| File | `src/endpoints/data-maid.js` [`#collectImages()`: `getKeptExternalMediaPaths()` import and call; `recordMessage()` in `#collectChatAndGroupReferences()`: names that `mes` and `swipes` hold] |
| Area | The loose image list of the Data Maid report. |
| Divergence reason | Data Maid treats a file under `user/images/` as known only when a chat message names it. A file stored by an external media import is named by a card or lorebook, so upstream's check would offer it for deletion while the card still points to it. |
| Target seam | `src/external-media-manifest.js`. |
| Adapter shape | `#collectImages()` calls `getKeptExternalMediaPaths()` once and skips each file of a subfolder that the result holds. The result holds each `.external-media.json` and each listed file whose local URL a card, a lorebook or a chat message (`mes`, `swipes`) names. When a card or lorebook cannot be read, it holds every listed file. |
| Protecting tests | `tests/unit/data/data-maid-external-media.test.js`, `tests/unit/data/data-maid-fonts.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the import, the `getKeptExternalMediaPaths()` call and its condition in `#collectImages()`, and the `mes` and `swipes` lines of `recordMessage()`. Data Maid then lists the stored files as loose again. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/users.js` - headers of the stored images route

| Field | Value |
| --- | --- |
| File | `src/users.js` [`setStoredMediaHeaders` import; `router.use('/user/images/*', ...)`] |
| Area | The route `/user/images/*` that serves a user's image folder. |
| Divergence reason | Express's file server has no content type for `.avif` and `.jfif`, and `X-Content-Type-Options` comes only from the global middleware. Files that an import stores come from outside, so the route sets both itself. |
| Target seam | `src/stored-media-headers.js`. |
| Adapter shape | `router.use('/user/images/*', ...)` runs `setStoredMediaHeaders()` before `createRouteHandler()`. It sets `X-Content-Type-Options: nosniff` and the types `image/avif` and `image/jpeg` for `.avif` and `.jfif`. It sets no `Content-Security-Policy`, because Chromium does not load directly opened audio or video when that header has `sandbox`. |
| Protecting tests | `tests/unit/data/user-images-route.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the import of `setStoredMediaHeaders()` and the middleware argument of the `/user/images/*` route. `.avif` and `.jfif` files are then served as `application/octet-stream`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/sprites.js` - sprite file types

| Field | Value |
| --- | --- |
| File | `src/endpoints/sprites.js` [`isImageFile`, `readImageSignature`, `getImageExtension` import; `/upload-zip` filter; `/upload` check] |
| Area | Sprite uploads (`POST /api/sprites/upload` and `POST /api/sprites/upload-zip`). |
| Divergence reason | A sprite is stored only when its bytes are an image of the type its extension names. Otherwise the upload and zip routes keep whatever extension the file carries. A failed upload answers 400 before it creates the sprite folder or replaces a sprite. |
| Target seam | `src/image-file-type.js`. |
| Adapter shape | `/upload-zip` keeps an entry of `getImageBuffers()` only when `isImageFile(path.extname(sanitize(filename)), buffer)` passes. `/upload` reads the leading bytes with `readImageSignature()`, keeps the uploaded extension when `isImageFile()` passes, else takes `getImageExtension()`, and sanitises the name. When the sanitised name fails `isImageFile()`, the route deletes the upload and answers 400 before it creates the sprite folder or deletes a sprite. |
| Protecting tests | `tests/unit/data/sprite-upload-images.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `/upload-zip` filter, the `/upload` check and the import. Keep `src/image-file-type.js`, which the character imports use. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/character-card-parser.js` - PNG chunk bounds

| Field | Value |
| --- | --- |
| File | `src/character-card-parser.js` [`import extract from './png/extract.js'`, used in `read()`, `write()` and `parse()`] |
| Area | Character card PNG parsing (`read()`, `write()` and `parse()`). |
| Divergence reason | A character card PNG whose chunk declares more data than the file holds is rejected before `png-chunks-extract` reads it. That library allocates, copies and checksums the declared length first, so a small crafted file can cost memory and time. |
| Target seam | `src/png/extract.js`. |
| Adapter shape | The module imports `extract` from `./png/extract.js` instead of `png-chunks-extract`. That `extract()` walks the chunk headers up to IEND and throws `PNG chunk at byte <n> runs past the end of the file` when a header or declared length does not fit, then returns the result of `png-chunks-extract`. Data without the PNG signature goes to `png-chunks-extract` unchecked. |
| Protecting tests | `tests/unit/data/png-chunk-bounds.test.js` |
| Validation | `npm run test:unit --prefix tests -- png-chunk-bounds.test.js`, `npm run lint`. |
| Rollback path | Import `extract` from `png-chunks-extract` again. Delete `src/png/extract.js` and `tests/unit/data/png-chunk-bounds.test.js`. |
| Last reviewed | 2026-11-05, PNG chunk bounds. |
| Owner | Server runtime integrator. |

### `src/server-main.js` - session auth routes

| Field | Value |
| --- | --- |
| File | `src/server-main.js` [`isSessionAuthEnabled()` block above basic auth: `registerSessionAuthRoutes(app, { whitelistMode: cliArgs.whitelistMode })`; import from `./middleware/sessionAuth.js`] |
| Area | Session auth login and logout routes. |
| Divergence reason | Session login and logout must sit behind the IP whitelist and the host whitelist, with their own login rate limit. Inline routes in `src/server-main.js` answer before those checks, so a blocked client could try passwords without a limit. |
| Target seam | `src/middleware/sessionAuth.js`. |
| Adapter shape | When `isSessionAuthEnabled()` is true, the block above basic auth calls `registerSessionAuthRoutes(app, { whitelistMode: cliArgs.whitelistMode })`. That function registers `POST /api/auth/login` and `POST /api/auth/logout` behind the IP whitelist middleware (when `whitelistMode` is on) and `hostWhitelistMiddleware`, and gives login its own rate limit. The file imports only `isSessionAuthEnabled` and `registerSessionAuthRoutes`. |
| Protecting tests | `tests/unit/server/session-auth-routes.test.js` |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Put the inline login and logout routes back in the block and import `createSession`, `destroySession` and `validateCredentials` again. Delete `registerSessionAuthRoutes()`, `handleLogin()`, `handleLogout()` and the login limiter from `src/middleware/sessionAuth.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### `src/users.js`, `src/endpoints/users-public.js`, `src/endpoints/users-private.js`, and `src/endpoints/users-admin.js` - account route guards

| Field | Value |
| --- | --- |
| File | `src/users.js` [`isUserRootInsideDataRoot()`; `setUserDataMiddleware()` `storage.getItem()` `try`]; `src/endpoints/users-public.js` [`/login` and handle checks]; `src/endpoints/users-private.js` [`passwordLimiter`, `checkAccountPassword()`, `/change-password`, `/reset-settings`, `/reset-step2`, `/delete`, `/backup`]; `src/endpoints/users-admin.js` [handle and field checks; `MAX_HANDLE_LENGTH` with its `getSettingsBackupFilePrefix` and `generateTimestamp` imports; `POST /create` `try` around the folder creation] |
| Area | Account routes: request fields, password attempts, user folders and the user lookup for a session. |
| Divergence reason | Account routes check request fields, handles and user folders before they act, and limit password attempts per account. `toKey()` reads an array as a handle and `getUserDirectories()` joins a handle into a path as it is, so a crafted request could reach a folder outside the data root. |
| Target seam | `none: permanent hook` (security guards inside upstream account routes). |
| Adapter shape | Each route checks that a handle is a non-empty string before `toKey()` or `getUserDirectories()`, and that password, new password and avatar fields are strings; `/login` hashes a missing password as empty. A successful login rewards one point, retaining earlier failures from its address. `/create` caps a slug at 255 less the settings backup name and undoes the account when the folder fails. `users-private.js` adds `passwordLimiter` (60 s, keyed by handle) and `checkAccountPassword()`; limits answer 429 with Retry-After. `isUserRootInsideDataRoot()` guards `/delete` with `purge` and `/backup`. Disabling ends sessions and revokes Bearer sessions, deletion revokes Bearer sessions, and role changes end none. |
| Protecting tests | `tests/unit/server/users-rate-limits.test.js` (failed login points survive success); `tests/unit/server/users-request-fields.test.js`, `tests/unit/server/users-password-attempts.test.js`, `tests/unit/server/users-folder-guards.test.js`, `tests/unit/server/users-session-read-failure.test.js`, `tests/unit/server/users-admin-routes.test.js`, `tests/unit/server/hostile-file-names-users.test.js` |
| Validation | 2026-12-21: user rate-limit unit test, root and tests lint, and server types passed. |
| Rollback path | Restore `loginLimiter.delete(ip)` and its SillyBunny comment to clear earlier failed login attempts. Revert the other marked hunks in the four files to remove `passwordLimiter`, `checkAccountPassword()`, `isUserRootInsideDataRoot()` and `MAX_HANDLE_LENGTH` with their calls. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.1 security fixes |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/characters.js` and `src/server-main.js` - character card index

| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` [`characterIndex` export in place of `DiskCache`; `readCharacterData()`; `writeCharacterData()`; `importFromPng()`; `POST /all` `characterIndex.pruneDirectory()`]; `src/server-main.js` [`characterIndex.prune()` in deferred startup tasks; `characterIndex.close()` on exit] |
| Area | Character card cache. |
| Divergence reason | Parsed character cards live in a SQLite index in place of upstream's node-persist disk cache. An entry counts only while its card file keeps the stored size and modification time, so card files stay the source of truth and the index can be deleted at any time. |
| Target seam | `src/character-index.js` (table, statements, staleness rule); `src/sqlite-cache.js` (driver switch, opening, rebuild, warnings, close), shared with other indexes. |
| Adapter shape | `characters.js` exports `characterIndex` in place of `DiskCache` and `diskCache`. `readCharacterData()` reads the card's stat once, checks the memory cache, then `characterIndex.get()`, and stores with `characterIndex.set()`. `writeCharacterData()` calls `characterIndex.delete()` where upstream queued a disk cache sync. `importFromPng()` calls `characterIndex.delete()` for the uploaded file after it reads it. `POST /all` calls `characterIndex.pruneDirectory()`. `server-main.js` calls `characterIndex.prune()` at deferred startup and `characterIndex.close()` on exit, where upstream calls `diskCache.verify()` and `diskCache.dispose()`. |
| Protecting tests | `tests/unit/data/character-index.test.js`, `tests/unit/data/sqlite-cache.test.js` (both also run under `bun test`), `tests/unit/ci/pr-checks-workflow.test.js` (Bun job runs both) |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Set `performance.useDiskCache: false` to turn the index off. For a full rollback, restore the node-persist `DiskCache` with the stale-entry cleanup from PR #937, its calls in both files and `tests/character-disk-cache.test.js`. `_cache/characters.sqlite` and its `-wal` and `-shm` files can be deleted. The Node.js minimum can then go back to 20. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `public/index.html`, `public/script.js`, `public/scripts/textgen-models.js`, `public/scripts/textgen-settings.js`, and `src/endpoints/backends/text-completions.js` - KoboldCpp model switcher

| Field | Value |
| --- | --- |
| File | `public/index.html` [KoboldCpp connection form block: `#koboldcpp_model_heading`, `#koboldcpp_model`, hidden `#koboldcpp_model_hint`]; `public/script.js` [`startStatusLoading()` calls `countStatusLoadingStart()`]; `public/scripts/textgen-models.js` [`initTextGenModels()`: `initKoboldCppModels()` and Select2 setup of `#koboldcpp_model`]; `public/scripts/textgen-settings.js` [`getStatusTextgen()`: `refreshKoboldCppModels()`]; `src/endpoints/backends/text-completions.js` [`koboldCppAdminRouter` import and `router.use('/koboldcpp', ...)`] |
| Area | API connection settings, the connection status loading state, and Text Completion backend routing. |
| Divergence reason | Users switch the loaded KoboldCpp model from the connection settings and with `/kcpp-model`. The switcher lists what KoboldCpp offers in admin mode, reloads it with the chosen entry, waits for the restarted worker and reconnects. |
| Target seam | `public/scripts/sillybunny-koboldcpp-models.js` (dropdown, switching, restart wait, `/kcpp-model`); `src/endpoints/backends/koboldcpp-admin.js` (KoboldCpp admin API requests). |
| Adapter shape | `index.html` adds one block to the KoboldCpp form: the `#koboldcpp_model_heading` heading, the `#koboldcpp_model` select (named by the heading, described by the hint) and the hidden `#koboldcpp_model_hint` row. `initTextGenModels()` calls `initKoboldCppModels()` and gives `#koboldcpp_model` the Select2 setup of the other model selects. `getStatusTextgen()` calls `refreshKoboldCppModels()` after each answered status check. `startStatusLoading()` calls `countStatusLoadingStart()`. `text-completions.js` mounts `koboldCppAdminRouter` at `/koboldcpp` (`/models`, `/load`, `/uptime`). |
| Protecting tests | `tests/unit/connections/koboldcpp-admin.test.js` (entry filtering, three routes, timeouts); `tests/unit/connections/sillybunny-koboldcpp-models.test.js` (switcher module, `getStatusTextgen()` hook); `tests/unit/connections/openai-status-reconnect.test.js` (`countStatusLoadingStart()` call); `tests/e2e/connections/koboldcpp-model-switcher.e2e.js` (index.html block, hooks, Connect and Cancel) |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `public/index.html` block and each `SillyBunny:`-marked hook with its import in the other four files. Delete the two modules, `tests/unit/connections/koboldcpp-admin.test.js`, `tests/unit/connections/sillybunny-koboldcpp-models.test.js` and `tests/e2e/connections/koboldcpp-model-switcher.e2e.js`. Remove the `startStatusLoading()` case from `tests/unit/connections/openai-status-reconnect.test.js`. No stored data. `/kcpp-model` then fails as unknown. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Feature maintainer. |

### `public/index.html`, `public/scripts/openai.js`, `public/scripts/custom-request.js`, `public/scripts/extensions/shared.js`, `public/scripts/reasoning.js`, `public/scripts/RossAscends-mods.js`, `public/scripts/secrets.js`, `public/scripts/server-history.js`, `public/scripts/slash-commands.js`, `public/scripts/tokenizers.js`, `public/scripts/tool-calling.js`, `src/constants.js`, and `src/endpoints/backends/chat-completions.js` - KoboldCpp Chat Completion source

| Field | Value |
| --- | --- |
| File | `public/index.html` [source option; `#koboldcpp_form`; effort hint; `api_key_koboldcpp` class on the Text Completion key input; `data-server-connect="koboldcpp"` on `#api_button_openai`; `koboldcpp` in the `data-source` lists, which carry no inline markers]; `public/scripts/openai.js` [source registration, `getStatusOpen()`, `createGenerationParameters()`, `applyConfigurableContextLimit()`, `toggleChatCompletionForms()`, `#koboldcpp_chat_model` Select2]; `public/scripts/custom-request.js` [URL field map, Additional Parameters]; `public/scripts/extensions/shared.js` [`koboldcpp_url` on direct profile requests, profile icons]; `public/scripts/reasoning.js` [`reasoning_content`]; `public/scripts/RossAscends-mods.js` [auto-connect]; `public/scripts/secrets.js` [key in both forms]; `public/scripts/server-history.js` [per-panel URL matching, `onServerConnectClick()` export]; `public/scripts/slash-commands.js` [`koboldcpp-chat`, `kcpp-chat`, `/api-url`]; `public/scripts/tokenizers.js` [token counts per loaded model]; `public/scripts/tool-calling.js` [tool-calling source list]; `src/constants.js` [`koboldcpp` source]; `src/endpoints/backends/chat-completions.js` [URL, headers, body, abort, `finalizeKoboldCppChatBody()`] |
| Area | Chat Completion source registration, connection settings and profiles, token counting, backend routing. |
| Divergence reason | KoboldCpp is a Chat Completion source that shares the Text Completion API key and URL history and shows the controls it supports (samplers, Reasoning Effort, function calling, image and audio input). The context slider is capped at the loaded context. Token counts come from KoboldCpp's tokenizer, cached per loaded model. |
| Target seam | `src/endpoints/backends/koboldcpp-chat.js` (URL, headers, request body, abort by generation key, final body); `public/scripts/sillybunny-koboldcpp-models.js` (loaded model, context size, media support, model switcher, token counts that leave out media parts). |
| Adapter shape | `constants.js` adds the `koboldcpp` source. `chat-completions.js` takes URL, headers and body for `/status` and generation from `koboldcpp-chat.js`, skips the missing-key check as Custom does, passes KoboldCpp's abort to `abortOnRequestClose()` and the streaming disconnect, disables the fetch idle timeout, and runs `finalizeKoboldCppChatBody()` after upstream's final `applyAdditionalBodyParameters()` pass, so a `request_controls` response limit caps the user's YAML. `openai.js` registers the source like each other source: enum, default settings, `settingsToUpdate` for `koboldcpp_url` and the three `koboldcpp_*` Additional Parameters fields, the loaded model as model name, KoboldCpp fields in `createGenerationParameters()`, an exclude list for the sampler policy, `request_controls` for response limits, reasoning, seed and `reasoning_content` lists, URL check and switcher refresh in exported `getStatusOpen()`, context cap in `applyConfigurableContextLimit()`, slider limits reset in `toggleChatCompletionForms()`, `#koboldcpp_chat_model` Select2. `index.html` adds the form and the `data-source` entries. `server-history.js` exports `onServerConnectClick()` for the switcher's own `#api_button_openai` handler. Each other file adds the hook named in File. |
| Protecting tests | `tests/unit/connections/koboldcpp-chat.test.js`, `tests/unit/connections/upstream-provider-parity.test.js`, `tests/unit/connections/koboldcpp-chat-token-count.test.js`, `tests/unit/connections/tokenizer-cache-priming.test.js`, `tests/unit/connections/tokenizers-openai-count-fallback.test.js`, `tests/unit/connections/connection-profile-request-fields.test.js`, `tests/unit/connections/koboldcpp-chat-api-names.test.js`, `tests/unit/connections/sillybunny-koboldcpp-models.test.js`, `tests/e2e/connections/koboldcpp-chat-controls.e2e.js`, `tests/e2e/connections/koboldcpp-model-switcher.e2e.js` (none covers the form, URL history panels or context cap) |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `public/index.html` additions (including `koboldcpp` in `data-source` lists) and each `SillyBunny:`-marked hook with its import in the other twelve files. Delete `src/endpoints/backends/koboldcpp-chat.js` and the `tests/*/connections/koboldcpp-chat*` files. Remove the KoboldCpp cases in shared tests and the Chat Completion cases in the switcher tests. Saved `koboldcpp_*` settings stay unused; `koboldcpp` sources and profiles need a new choice. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Feature maintainer. |

### `src/endpoints/speech.js`, `public/scripts/extensions/tts/index.js`, and `public/scripts/extensions/tts/pollinations.js` - Conversation TTS bridge and Pollinations audio path

| Field | Value |
| --- | --- |
| File | `src/endpoints/speech.js` [Pollinations route: `speechModel`, fetch of `https://gen.pollinations.ai/v1/audio/speech`]; `public/scripts/extensions/tts/index.js` [exported `narrateTtsMessage()`, registered as the `tts` capability beside `ensureReady`]; `public/scripts/extensions/tts/pollinations.js` [request body sends `text: chunk` without a prompt wrapper] |
| Area | Speech, extension runtime and TTS provider integration. |
| Divergence reason | Conversation Mode narrates DM messages through the existing TTS extension. Pollinations speech must use the provider's literal audio endpoint, not the chat-completions wrapper, so the speech matches the requested text. |
| Target seam | `public/scripts/sillybunny-conversation/tts.js` (Conversation integration); the existing TTS provider modules for backend specifics. |
| Adapter shape | `narrateTtsMessage()` and the provider-load helpers stay in the extension module. Pollinations request-shape changes stay minimal. `src/endpoints/speech.js` stays a thin relay to the provider audio endpoint. |
| Protecting tests | `tests/unit/conversation/conversation-mode-scoped-profile.test.js`, `tests/unit/conversation/sillybunny-conversation-notices.test.js` (Conversation narration paths) |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the Conversation TTS bridge export and the Pollinations endpoint changes independently. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Extension maintainer. |

### `public/scripts/extensions/quick-image-gen/` - Conversation selfie readiness guard (fork seam reference), unconfirmed sync id claim, and NovelAI Precise Reference

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/quick-image-gen/index.js` [`ensureQuickImageGenReady()` and the `ensureReady` member of `quickImageGenCapability`; `UNCONFIRMED_SYNC_CACHE_ID_KEY`, `getCurrentUserHandle`, `loadSettings()`, `scheduleDeferredInitialSync()`, `disposeDeferredInitialSyncListener()`, `removeUnconfirmedClaimWhenSaved()`, `initializeGalleryRepository()`; `naiPreciseReference` in `defaultSettings`, `PROVIDER_KEYS.novelai` and the character-scoped helpers, `getGlobalConfigurationSettings()`, `genNovelAI()`, `regenerateImage()`, `refreshNaiPreciseReferenceEditor()`, `createUI()` container `#qig-nai-precise-reference`]; `public/scripts/extensions/quick-image-gen/style.css` [`#qig-settings` rules that exclude `.nai-precise-reference *`]; `.../lib/client-orchestration.js` [character records keep the state]; `.../lib/generation-semantics.js` [regeneration keeps references only when on; `hasPreciseReferencePath()`]; `.../lib/settings-transfer.js` [`PRIVATE_FIELD` covers `PreciseReference`] |
| Area | Extension boot, image generation, settings sync cache id, NovelAI Precise Reference. |
| Divergence reason | Conversation selfie actions can fire before Quick Image Gen boots, so it needs a readiness gate. An unconfirmed sync id claim stops its caches from looking like legacy data on every boot while the host skips settings saves. It also offers NovelAI Precise Reference, shared with Image Generation, and keeps it out of exports. |
| Target seam | `public/scripts/sillybunny-conversation/media.js` (readiness guard); `none yet` for the sync id claim (open question: extract despite shared `index.js` globals?); `public/scripts/novelai-precise-reference.js` (requests, resolution, `director_reference_*` fields) and `public/scripts/novelai-precise-reference-ui.js` (shared-row editor), both also used by Image Generation. |
| Adapter shape | Readiness: `ensureQuickImageGenReady()` is reachable as the `ensureReady` capability member; Conversation modules decide when to await it. Sync claim: `qig_sync_cache_id_unconfirmed` in `localStorage` holds `{ id, user }`; `loadSettings()` reuses it as `_syncCacheId` only for the same user and an empty server id; the immediate `flushSettingsBackup()` is skipped while `settingsReady === false` and `scheduleDeferredInitialSync()` runs it on `SETTINGS_LOADED`; the claim is removed once the server stores the id. `initializeGalleryRepository()` returns quietly when `accountStorageScope` is null. Precise Reference: one `naiPreciseReference` state (`{ enabled, references }`, each `{ path, bytes, type, strength, fidelity }`) copied with `cloneNovelAIPreciseReferenceState()`; `genNovelAI()` refuses OpenAI-compatible proxies and resolves with `resolveNovelAIPreciseReferences()`; `regenerateImage()` sends only references kept from the original run; the editor mounts on `#qig-nai-precise-reference`, with `isNaiPreciseReferencePathInUse()` as `onRemoveFile`; `style.css` and the three `lib/` files carry the hunks named in File. Each block has a `SillyBunny divergence:` marker. |
| Protecting tests | `tests/unit/conversation/conversation-mode-scoped-profile.test.js` (readiness guard); `tests/unit/extensions/quick-image-gen-legacy-import.test.js` (sync claim, deferred sync); `tests/e2e/extensions/quick-image-gen-first-run.e2e.js`; `tests/e2e/home/welcome-startup.e2e.js`; `tests/unit/extensions/quick-image-gen-precise-reference.test.js`; `tests/unit/conversation/sillybunny-extension-media-integration.test.js`; `tests/unit/connections/novelai-precise-reference-editor.test.js`; `tests/e2e/connections/novelai-precise-reference-editor.e2e.js` |
| Validation | `npm run test:unit -- quick-image-gen-precise-reference.test.js sillybunny-extension-media-integration.test.js quick-image-gen-artifact-persistence.test.js novelai-precise-reference-editor.test.js data-maid-precise-reference.test.js`, `node --check`, `novelai-precise-reference-editor.e2e.js` in Chromium. |
| Rollback path | Readiness: remove the `ensureReady` member and revert Conversation callers to direct access. Sync claim: revert the hunks that use `getCurrentUserHandle`, `UNCONFIRMED_SYNC_CACHE_ID_KEY` or `removeUnconfirmedClaimWhenSaved()`. Precise Reference: revert the `SillyBunny divergence:` hunks in the five files and the `#qig-nai-precise-reference` container. Saved `naiPreciseReference` values stay unused. Keep both seam modules. |
| Last reviewed | 2026-12-11, `docs/ledger-target-seam-triage`. |
| Owner | Extension maintainer. |

### `public/scripts/extensions/stable-diffusion/index.js`, `public/scripts/extensions/stable-diffusion/settings.html`, `src/endpoints/novelai.js`, and `src/endpoints/data-maid.js` - NovelAI Precise Reference

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/stable-diffusion/index.js` [imports of both seam modules; `defaultSettings.novel_precise_reference`; `loadSettings()`; `switchModelSpecificControls()`; `generateNovelImage()`]; `public/scripts/extensions/stable-diffusion/settings.html` [empty `#sd_novel_precise_reference` container in the NovelAI block]; `src/endpoints/novelai.js` [`/generate-image` route]; `src/endpoints/data-maid.js` [`#collectFiles()`] |
| Area | Image Generation (NovelAI source), `POST /api/novelai/generate-image`, and Data Maid's loose user-file scan. |
| Divergence reason | Image Generation and the NovelAI route offer Precise Reference with the same editor, user-file storage and request checks as Quick Image Gen. Both send the same fields, keep `settings.json` small and refuse invalid input before NovelAI. Data Maid keeps referenced user files and flags orphans. |
| Target seam | `public/scripts/novelai-precise-reference.js` (request checks, path resolution, `director_reference_*` fields; used by server, Data Maid and Quick Image Gen); `public/scripts/novelai-precise-reference-ui.js` (shared-row editor, image preparation, user-file upload and delete). |
| Adapter shape | `index.js`: the seam imports; `novel_precise_reference: { enabled: false, references: [] }` in `defaultSettings`; `let novelPreciseReferenceEditor`, mounted once on `#sd_novel_precise_reference` in `loadSettings()` (switch `#sd_novel_precise_reference_enabled`, `onRemoveFile` deleting unreferenced files, `getState`/`onChange` on `extension_settings.sd.novel_precise_reference`, `getModel`) and refreshed in `switchModelSpecificControls()`. `generateNovelImage()` uses references only when `enabled === true`, resolves them with `resolveNovelAIPreciseReferences()` and sends `precise_reference`. `settings.html`: the empty container. `novelai.js`: `/generate-image` calls `buildNovelAIPreciseReferenceParameters(model, precise_reference ?? [], { anlasGuard })` after the V5 guard and before the API key read, answers 400 `{ error }` on a throw, spreads the result into `parameters` after `reference_strength_multiple`, and logs `precise_reference_count`. `data-maid.js`: `#collectFiles()` calls `collectPreciseReferenceFiles(settings, knownFiles)`. |
| Protecting tests | `tests/unit/connections/novelai-image-generation.test.js` (route encoding, 400 refusals); `tests/unit/conversation/sillybunny-extension-media-integration.test.js` (state and user-file resolution); `tests/unit/data/data-maid-precise-reference.test.js` (keeps `sb-nai-ref-*.png`, flags orphans); `tests/unit/connections/novelai-precise-reference-editor.test.js` (shared rows, saves, upload and cleanup); `tests/e2e/connections/novelai-precise-reference-editor.e2e.js` (real pages, desktop and mobile); `tests/audit/settings-inventory.e2e.js` (`#sd_novel_precise_reference_enabled`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` hunks in the four files together; never the server alone, because a server without them ignores `precise_reference`. Saved `novel_precise_reference` values stay unused in `settings.json`. Keep both seam modules: Quick Image Gen imports them. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Extension maintainer. |

### `public/scripts/extensions/in-chat-agents/companion/companion-panel.js` and `public/scripts/welcome-screen.js` - Conversation UI coexistence guards

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/in-chat-agents/companion/companion-panel.js` [`data-sb-conversation-mode` visibility guards; mutation observer]; `public/scripts/welcome-screen.js` [visibility suppression around `openConversationWorkspaceForAvatar()`; `renameConversationChat()` and `deleteConversationWelcomeChat()` calls in the recent-chat handlers] |
| Area | Mobile shell, welcome flow, and extension UI coexistence. |
| Divergence reason | Conversation Mode uses a different workspace surface than roleplay chat. Companion handles and welcome-screen recent-chat transitions must stay hidden or suppressed while Conversation Mode takes over the shell. |
| Target seam | `public/scripts/sillybunny-conversation/` owns the Conversation workspace state; the upstream-origin files stay DOM adapters. |
| Adapter shape | The companion panel file holds only `data-sb-conversation-mode` visibility guards and a mutation observer. The welcome screen file holds only temporary visibility suppression around `openConversationWorkspaceForAvatar()`, and the calls of `renameConversationChat()` and `deleteConversationWelcomeChat()` in the rename and delete handlers of a recent Conversation chat. |
| Protecting tests | `tests/unit/extensions/in-chat-agents-companion-panel.test.js`; `tests/unit/conversation/conversation-mode-scoped-profile.test.js`; `tests/unit/conversation/sillybunny-conversation-core-data-regressions.test.js` (the two exports the handlers call). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the DOM visibility guards and the two handler calls. Conversation store data is untouched. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI maintainer. |

### `src/endpoints/users-private.js` - account export and import compatibility

| Field | Value |
| --- | --- |
| File | `src/endpoints/users-private.js` [`/import-sillytavern/folder` and `/import-sillytavern/extensions` routes; `getImportReadCheck()`; `resolveReadableImportRoot()`; `syncThirdPartyExtension()`; `detectZipImportBase()`; `hasPortableNames()`; `importZipContents()`; `writeZipEntries()`; ZIP route error status]; `src/import-partial-files.js` |
| Area | Account data and backup compatibility. |
| Divergence reason | SillyBunny keeps fork-owned account metadata, user directories and import markers, and keeps upstream archive safety. Only an admin imports from a server folder, and a bad backup ZIP fails before anything is written. |
| Target seam | `src/users.js`, `src/entity-date-added.js`, `src/import-partial-files.js` (`movePartialFileIntoPlace()`), and the private-user endpoint helpers. |
| Adapter shape | Archive validation, route contracts and account-directory resolution stay upstream; fork metadata helpers stay separate. The two folder routes run behind `requireAdminMiddleware`; their read check (`getImportReadCheck()`, `resolveReadableImportRoot()`) passes every path for an admin. `syncThirdPartyExtension()` keeps the old extension at `<temp folder>-previous` until the synced copy is in place. `detectZipImportBase()` refuses a ZIP before any write. `runImportAfterSweepingPartialFiles()` then removes stale `.import-*.partial` files, and `writeZipEntries()` writes each entry to a temporary file, which `movePartialFileIntoPlace()` renames with the old file's mode, retrying Windows `EPERM`/`EBUSY`/`EACCES`; a failed entry closes the archive. The ZIP route answers 500 for an error with a `syscall`, else 400. |
| Protecting tests | `tests/unit/data/backups-hardening.test.js`; `tests/unit/server/users-import-guards.test.js`; `tests/unit/server/users-import-accounts-off.test.js`; `tests/unit/data/users-backup-zip-failures.test.js`; `tests/unit/data/import-partial-files.test.js`; `tests/unit/server/users-extension-sync-swap.test.js`; manual export and import smoke with a fork account archive. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the fork metadata branches; keep upstream archive validation. To let any user import server folders, remove `requireAdminMiddleware` from the two routes and `updateFolderImportVisibility()` with its call and `SETTINGS_LOADED` listener in `public/scripts/sillybunny-tabs/importer-ui.js`. Undo ZIP handling: remove `hasPortableNames()`, the `try` around `createWriteStream()`, the `zipfile.close()`, the temporary file, the sweep (`src/import-partial-files.js`), the `syscall` branch. Undo the read check: remove both helpers and their calls. Undo the swap: restore the `rm()` before the `rename()`. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Account and release integrator. |

### `src/endpoints/users-private.js` - SillyTavern import progress in the console

| Field | Value |
| --- | --- |
| File | `src/endpoints/users-private.js` [`copyDirectoryTree()` `onFileCopied` option; `copyAllowedFolderContents()`; `importZipContents()`; `writeZipEntries()`; `/import-sillytavern/folder` and `/import-sillytavern/zip` routes] |
| Area | Server console output during a SillyTavern folder or backup ZIP import. |
| Divergence reason | A large import can run for minutes with no other console output, and a user who sees no output can close SillyBunny during the import. Progress lines show that the import still runs. |
| Target seam | `src/sillybunny-import-progress.js` (`startImportProgressLog()`); `planned:` a SillyBunny module that holds the SillyTavern import routes and their copy helpers. |
| Adapter shape | `copyDirectoryTree()` takes an `onFileCopied` option (a no-op by default) that the recursion passes on and that runs after each `copyFile()`. `copyAllowedFolderContents()` takes the callback, passes it to `copyDirectoryTree()` and calls it after each root file that it copies; the two metadata imports do not call it. `importZipContents()` passes an optional `onFileImported` to `writeZipEntries()`, which calls it after each `importedFiles++`. Both routes call `startImportProgressLog()` after their request checks and before `recoverFileWritesInDirectorySync()`, pass `addFile` to the copy, and call `finish()` after `checkForNewContent()`. A failed import writes no end line. |
| Protecting tests | `tests/unit/data/sillybunny-import-progress.test.js` (the start, progress and end lines, the 5 s spacing, durations, file counts); `tests/unit/server/users-import-sillytavern.test.js` (start and end lines of a folder and a ZIP import; none for an extension sync; no end line for a failed ZIP). |
| Validation | 2026-12-21: lint, `npm run check:server-types`, import unit suites and ledger format on Windows; live folder and backup ZIP imports of 30,001 files on Bun and Node.js. |
| Rollback path | Remove the `onFileCopied` and `onFileImported` callbacks and the `startImportProgressLog()` calls with their `SillyBunny:` markers from `src/endpoints/users-private.js`. Delete `src/sillybunny-import-progress.js`, its test and the console tests in `tests/unit/server/users-import-sillytavern.test.js`. Replies and stored data do not change. |
| Last reviewed | 2026-12-21, PR #1192. |
| Owner | Account and release integrator. |

### `src/electron/` - Electron launcher removal

| Field | Value |
| --- | --- |
| File | `src/electron/Start.bat`, `src/electron/package.json` and `src/electron/package-lock.json` [removed]. SillyTavern also ships `src/electron/index.js` and `src/electron/start.sh`, which SillyBunny never adopted. |
| Area | Packaging and launchers. |
| Divergence reason | An Electron launcher package that cannot start must not ship: `package.json` names an `index.js` that SillyBunny never adopted, and `Start.bat` installs with `--ignore-scripts`, which skips the Electron binary download. Its lockfile also carries npm audit advisories that nothing covers. |
| Target seam | None. The root launchers start `server.js`, and SillyBunny ships no Electron entry point. |
| Adapter shape | None. A SillyTavern sync that changes `src/electron/**` leaves those changes out. |
| Protecting tests | None. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the removal commit (`git log --diff-filter=D -- src/electron/package.json`), which restores the three files at electron 41.1.1. The launcher still fails until `src/electron/index.js` comes from SillyTavern and the Electron binary is installed (`Start.bat` uses `--ignore-scripts`, which skips the `postinstall` download). |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Release integrator. |

### World Info files - shell integration and safe persistence

| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js` [fork shell layout and auxiliary lorebook sources; `convertCharacterFilters()` in `migrateWorldInfoData()`, `saveWorldInfo()`, `replaceWorldInfoData()` and `importWorldInfo()`]; `public/css/world-info.css` [fork shell layout]; `src/endpoints/worldinfo.js` [UTF-8 filename bounds and atomic writes] |
| Area | World Info, lorebooks, and settings UI. |
| Divergence reason | SillyBunny integrates World Info with the fork shell and auxiliary lorebook sources, and bounds UTF-8 filenames before atomic writes. A book that enters the cache without a load (import, embedded lorebook, save) still needs upstream's filter conversion, because the scan reads only the list format. |
| Target seam | `public/scripts/world-info-scan-core.js`, `public/scripts/world-info-batch-helpers.js`, and the World Info endpoint filename helpers. |
| Adapter shape | Upstream scan and persistence entry points stay stable. Fork shell layout, source discovery, canonical naming, atomic-write details and the upstream character-filter array migration go through narrow helpers. The editor preserves the migrated array format. `convertCharacterFilters()` converts 1.19 filters before every `worldInfoCache` write; only `migrateWorldInfoData()` (a load) saves the result. |
| Protecting tests | `tests/unit/editors/world-info-scan-core.test.js`; `tests/unit/editors/world-info-scan-chat.test.js`; `tests/unit/editors/world-info-endpoint-utils.test.js`; `tests/unit/editors/world-info-character-book.test.js`; `tests/unit/editors/world-info-batch-helpers.test.js`; `tests/unit/editors/world-info-cached-filter.test.js` (a saved book and an embedded lorebook are scanned with their 1.19 filters). |
| Validation | 2026-12-22: root and tests lint; World Info unit suites of `unit/editors`. |
| Rollback path | Revert shell and source integration and filename normalisation independently. The upstream World Info data format stays. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync review |
| Owner | World Info and shell integrator. |

### `public/scripts/world-info.js` - scan target for Conversation lorebooks

| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js` [`checkWorldInfo()`; `getSortedEntries()`; `getCharacterLore()`; `getChatLore()`; `getPersonaLore()`; `WorldInfoBuffer`] |
| Area | World Info scanning and Conversation mode. |
| Divergence reason | SillyBunny scans the lorebooks of a Conversation character that is not the open chat, with that thread's lorebook override and persona. Upstream scans only the active chat, so the same scan would change its prompts, sticky and cooldown state and Author's Note, and emit scan events. |
| Target seam | `public/scripts/sillybunny-conversation/world-info.js` (`getConversationWorldInfo()`). |
| Adapter shape | `checkWorldInfo()` and `getSortedEntries()` take an optional `scanTarget` (`WIScanTarget`); `WorldInfoBuffer` takes the key substitution function. With a target, the scan reads the target character's linked books and the global books, reads `chatWorld` and `personaWorld` in place of the chat and persona lorebooks, and applies the migrated character-filter array, `{{char}}`, `{{user}}` and the regex `{{char}}` to the target, using the target character, tags and persona. It skips the active chat's extension prompts, forced activations, sticky and cooldown writes, Author's Note write, `WORLDINFO_ENTRIES_LOADED` and `WORLDINFO_SCAN_DONE`. Without a target the scan is unchanged. |
| Protecting tests | `tests/unit/editors/world-info-scan-target.test.js` (active-chat scan and target scans); `tests/e2e/conversation/conversation-lorebooks.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `scanTarget` parameter and its branches from `getCharacterLore()`, `getChatLore()`, `getPersonaLore()`, `getSortedEntries()` and `checkWorldInfo()`, and the key substitution argument of `WorldInfoBuffer`. Revert `getConversationWorldInfo()` too. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | World Info and shell integrator. |

### `public/scripts/macros/engine/MacroEngine.js`, `public/scripts/macros/engine/MacroCstWalker.js`, `public/scripts/macros/engine/MacroRegistry.js`, and `public/scripts/macros/definitions/core-macros.js` - macro whitespace markers

| Field | Value |
| --- | --- |
| File | `public/scripts/macros/engine/MacroEngine.js` [`evaluate()` and its post-processors, `keepWhitespaceMarkers`]; `public/scripts/macros/engine/MacroCstWalker.js` [marker insertion and removal]; `public/scripts/macros/engine/MacroRegistry.js` [`resolve()` option `keepWhitespaceMarkers`]; `public/scripts/macros/definitions/core-macros.js` [`{{if}}` handler] |
| Area | Macros 2.0 whitespace trimming. |
| Divergence reason | The engine trims text after it resolves macros. SillyBunny keeps the whitespace that `{{newline}}`, `{{space}}` and `{{noop}}` produce, so `{{if}}` branches, scoped content and variable shorthand values keep it, and `{{noop}}` still stops the legacy `{{trim}}`. |
| Target seam | `public/scripts/macros/sillybunny-whitespace-markers.js`. |
| Adapter shape | `MacroCstWalker` marks `{{newline}}`, `{{space}}` and `{{noop}}` output, and removes the markers from arguments, from scoped content after its trim and from variable shorthand values after their trim. `MacroEngine.evaluate()` gives marked text to the `core:` post-processors that run first, runs the legacy `{{trim}}` through `applyLegacyTrim()`, and gives other post-processors text without markers. `resolve()` passes `keepWhitespaceMarkers` to `evaluate()`; only the `{{if}}` handler sets it. |
| Protecting tests | `tests/unit/chat/sillybunny-macro-whitespace.test.js`; `tests/e2e/chat/sillybunny-macro-whitespace.e2e.js`; `tests/frontend/MacroEngine.e2e.js`. |
| Validation | Root and `tests/` lint; `npm run test:unit -- sillybunny-macro-whitespace.test.js` and the full unit suite; `npm run check:frontend-budgets`; `e2e/chat/sillybunny-macro-whitespace.e2e.js` and `frontend/MacroEngine.e2e.js` in Chromium. |
| Rollback path | Remove the `SillyBunny:` lines in the four files and delete the marker module; the engine then trims as upstream does, and the marker specs fail until removed. If upstream fixes SillyTavern/SillyTavern#5673 and #5674 (open as #6040), take the upstream code, drop this adapter and keep the cases that still apply. |
| Last reviewed | 2026-11-02, macro whitespace markers. |
| Owner | Browser runtime integrator. |

### `public/scripts/slash-commands/SlashCommandParser.js` and `public/scripts/slash-commands/SlashCommandParserError.js` - STscript parser fixes

| Field | Value |
| --- | --- |
| File | `public/scripts/slash-commands/SlashCommandParser.js` [`parseBlockComment()`; `parseParserFlag()`; `parseCommand()`; `parseUnnamedArgument()`; `parseQuotedValue()`; `parseListValue()`; `parseValue()`; `indexValueMacros()`; `replaceGetvar()`]; `public/scripts/slash-commands/SlashCommandParserError.js` [`hint`]; `public/scripts/slash-commands/SlashCommandExecutionError.js` [`hint`] |
| Area | STscript parsing, parser errors and autocomplete positions. |
| Divergence reason | SillyBunny parses STscript as written and reports malformed input as a parser error at the right position. Upstream skips a character after a nested block comment, mis-reads quoted values, escapes and closures in split-count commands, and throws a TypeError for an empty `/parser-flag` or `/let key=`. |
| Target seam | `none: permanent hook` (parser fixes inside methods that share one index through the text). |
| Adapter shape | `parseBlockComment()` takes a character only when no nested comment starts at it. `parseParserFlag()` throws `Unexpected end of unnamed argument` when no flag name follows. `parseCommand()` reports an unknown command at `start`, and lists a `/let` `key=` name only with a value. `parseUnnamedArgument()` leaves an escaped first character to the split branches, tests for the end again after the quoted rest of a split-count command, adds a quote flag per closure, gives its error text and index, and joins a closure as source text. `parseQuotedValue()` discards the closing character only when it is a quote. Value parsers index macros from the source span with `indexValueMacros()`, which slices only when a character was dropped; `replaceGetvar()` takes its offset. Both `hint` getters slice to the end of the error line. |
| Protecting tests | `tests/e2e/chat/stscript-parser-errors.e2e.js` (every test fails on the upstream parser; uses `tests/support/helpers/stscript-parser-harness.js`); `tests/frontend/MacroSlashCommands.e2e.js`; `tests/unit/chat/slash-command-execution-error-hint.test.js`. |
| Validation | 2026-12-12: lint, unit suite, `stscript-parser-linear-work.test.js` (slice count), `e2e/chat/stscript-parser-errors.e2e.js` and `frontend/MacroSlashCommands.e2e.js` in Chromium. |
| Rollback path | Revert the `SillyBunny:` hunks in the three files. They are independent, except that a closure in a joined rest reads the quote flag each closure adds. No stored data changes. `tests/e2e/chat/stscript-parser-errors.e2e.js` fails until removed. |
| Last reviewed | 2026-12-12, macro positions without a slice for each value. |
| Owner | Browser runtime integrator. |

### `tests/playwright.config.js` - test servers, worker isolation, retries, traces and coverage

| Field | Value |
| --- | --- |
| File | `tests/playwright.config.js` [`installE2eClientCoverage()` call; `retries`; `failOnFlakyTests`; `serviceWorkers`; `trace` and `video`; one `getServerConfig()` spread; `testIgnore`] |
| Area | Test infrastructure: managed servers, per-worker accounts, port-4444 guard, retries, traces, opt-in V8 client coverage. |
| Divergence reason | Upstream's `workers: '50%'` overwhelms one server, its default `http://127.0.0.1:4444` base URL risks a developer's live runtime and causes cross-worker settings races, and `video: 'only-on-failure'` is invalid. Nightly runs need opt-in V8 client coverage and failure traces. A service worker answers requests that `page.route()` never sees. |
| Target seam | `tests/e2e-servers.js` (`getServerCount()`, `getServerConfig()`); `tests/e2e-servers-launch.js`; `tests/e2e-servers-prime.js`; `tests/e2e-servers-teardown.js`; `tests/e2e-client-coverage.js` (`installE2eClientCoverage()`). |
| Adapter shape | Calls `installE2eClientCoverage()` at load. Refuses the implicit `http://127.0.0.1:4444` fallback outside CI unless `SILLYBUNNY_ALLOW_MAINTAINER_SERVER=1`. Sets `retries: process.env.CI ? 1 : 0`, `failOnFlakyTests` to true only when `SILLYBUNNY_FAIL_ON_FLAKY_TESTS` is `1` (the nightly sets it), `serviceWorkers` to `'block'`, and `trace` and `video` to `'on-first-retry'` on CI, else `'retain-on-failure'`. Spreads one `await getServerConfig()` (`use` into `use`, `workers` replacing `'50%'`, `webServer`, `globalSetup`, `globalTeardown` and `projects` into the config). Without a base URL variable or `SILLYBUNNY_TEST_SERVERS=0`, the default is 1 managed server on a free port with a throwaway data root, per-worker admin accounts (`SILLYBUNNY_TEST_ISOLATE_ACCOUNTS`, default on) and `Accept-Encoding: identity`. `testIgnore` lists `**/foundation/**` and `**/audit/**`. |
| Protecting tests | `tests/unit/ci/e2e-servers.test.js` (server count, guard, isolation, headers, retries, trace modes); `tests/unit/ci/playwright-fail-on-flaky.test.js` (the switch in every config); `tests/e2e/ci/e2e-servers.e2e.js` (live multi-worker isolation); `tests/unit/ci/e2e-client-coverage-report.test.js`; `tests/unit/ci/e2e-smoke-config.test.js` (subset configs keep isolation and blocked service workers); `tests/unit/ci/surface-registry.test.js`. |
| Validation | `npm run lint` and `npm run test:unit` in `tests/`; `e2e-servers.test.js`; guarded live runs of `e2e-servers.e2e.js`, the smoke config and `golden-prompts.e2e.js`; a live `SILLYBUNNY_E2E_COVERAGE_DIR` coverage report with `--require-data`. |
| Rollback path | Revert the `SillyBunny:` hunks in `tests/playwright.config.js` (including `serviceWorkers`); delete `tests/e2e-servers.js`, `e2e-servers-launch.js`, `e2e-servers-prime.js`, `e2e-servers-teardown.js`, `e2e-servers.e2e.js`, `e2e-servers.test.js` and `e2e-client-coverage.js`. Runs then use `'50%'` workers against one server on port 4444, as upstream does. No app data changes. |
| Last reviewed | 2026-12-11, `failOnFlakyTests` switch and `serviceWorkers: 'block'`. |
| Owner | Test and release integrator. |

### `tests/frontend/MacroEngine.e2e.js`, `MacroLexer.e2e.js`, `MacroParser.e2e.js`, `MacroRegistry.e2e.js`, `MacroSlashCommands.e2e.js` and `MacroStoryString.e2e.js` - one booted page per worker

| Field | Value |
| --- | --- |
| File | `tests/frontend/MacroEngine.e2e.js`, `tests/frontend/MacroLexer.e2e.js`, `tests/frontend/MacroParser.e2e.js`, `tests/frontend/MacroRegistry.e2e.js`, `tests/frontend/MacroSlashCommands.e2e.js` and `tests/frontend/MacroStoryString.e2e.js` [import of `test`, `expect` and `testSetup` from `./shared-page.js`] |
| Area | Test infrastructure: app boots in the macro and STscript browser tests. |
| Divergence reason | These tests run the macro engine, its parser and registry, and slash commands inside the page, and need the booted app only as the place to run. Upstream boots the whole app for each test, which is most of their run time. |
| Target seam | `tests/support/helpers/shared-page.js`: its `test` boots one page per worker, restores chat metadata and global variables before each test, fails a test after a navigation, and starts the app with `bootApp()` and stubbed writes; `testSetup.awaitST` and `goST` do nothing. |
| Adapter shape | In each file, the `@playwright/test` and `./frontent-test-utils.js` imports become one import of `test`, `expect` and `testSetup` from `./shared-page.js`, under a `SillyBunny:` comment. Test bodies and `beforeEach(testSetup.awaitST)` or `goST` lines are unchanged. `tests/e2e/chat/sillybunny-macro-whitespace.e2e.js` is SillyBunny's own and uses the same import. A file may join only when it leaves no other state behind; MessageFormatter, MacroEnvBuilder and StscriptParserFixes leave state, and the other files write chats, lorebooks or settings. |
| Protecting tests | The six files and `tests/e2e/chat/sillybunny-macro-whitespace.e2e.js` themselves; the MacroEngine tests that expect empty variables fail when the restore is missing. |
| Validation | 2026-12-11: `npm run lint` in `tests/`; the macro and STscript specs of `tests/frontend/`, Chromium, `-s 2 -w 5`. |
| Rollback path | Restore the two upstream import lines in each file, and delete `tests/support/helpers/shared-page.js` when no file imports it. The tests then boot the app per test, as upstream does. No app data changes. |
| Last reviewed | 2026-12-11, Phase 10 preparation. |
| Owner | Test and release integrator. |

### `src/endpoints/settings.js` and `public/script.js` - settings saves without a change

| Field | Value |
| --- | --- |
| File | `src/endpoints/settings.js` [`POST /api/settings/save`]; `public/script.js` [`const settingsSync = createSettingsSync()`; `getSettings()`; `saveSettingsInner()`] |
| Area | Settings: the version check that keeps a stale tab or device from overwriting newer settings. |
| Divergence reason | SillyBunny refuses a settings save from a page that loaded before another page saved. Upstream has no such check, and every boot saves unchanged settings, so the check would refuse saves and show the conflict prompt without a real conflict. |
| Target seam | `isUnchangedSettingsSave()` in `src/settings-version.js` (server); `createSettingsSync()` in `public/scripts/sillybunny-settings-sync.js` (page). |
| Adapter shape | `POST /api/settings/save` answers a save whose content equals the stored settings, apart from `_version`, with `{ result: 'ok', version: <stored>, unchanged: true }` before the version check: no write, backup or new version. `saveSettingsInner()` accepts such an answer when its version is not lower than the one sent; other answers need a higher version. `public/script.js` remembers the key-sorted settings text (without `_version`) that `getSettings()` loaded and each confirmed save sent, and `saveSettingsInner()` sends no request when the payload equals it, but still sets `settings` and emits `SETTINGS_UPDATED`. Adapter lines: the import, `createSettingsSync()`, one `remember()` after the load, the check before the request, one `remember()` after a confirmed save. |
| Protecting tests | `tests/unit/data/settings-version-guard.test.js` (equal and changed content); `tests/unit/settings/settings-save-unchanged.test.js` (route: no write, stale pages); `tests/unit/connections/openai-custom-endpoint-credentials.test.js` (client versions, no request when unchanged); `tests/unit/settings/sillybunny-settings-sync.test.js` (key order, nested values, array order). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` hunks in `src/endpoints/settings.js` and `public/script.js`; delete `public/scripts/sillybunny-settings-sync.js` and `isUnchangedSettingsSave()`. Every boot then saves and raises the settings version, and other tabs show the conflict prompt at their next save. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `public/scripts/power-user.js` - Markdown auto-fix

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`fixMarkdown()` body; `autoFixMarkdown` import; `./utils.js` import without `countOccurrences` and `isOdd`]. `messageFormatting()` and `cleanUpMessage()` in `public/script.js` call `fixMarkdown()` unchanged. |
| Area | Message formatting: Auto-fix Markdown on displayed and stored messages. |
| Divergence reason | SillyBunny pairs whole `*` and `_` runs line by line and skips code. The upstream regex removes the spaces around nested emphasis, joins a `*` list marker to the bold label after it, and changes thematic breaks and code, in displayed and stored messages. |
| Target seam | `public/scripts/auto-fix-markdown.js`. |
| Adapter shape | `fixMarkdown()` keeps its export, signature and upstream doc comment. Its body is a `SillyBunny:` comment and `return autoFixMarkdown(text, forDisplay);`. The file imports `autoFixMarkdown` from `./auto-fix-markdown.js`; its `./utils.js` import no longer names `countOccurrences` and `isOdd`, which only the upstream body used. |
| Protecting tests | `tests/unit/chat/auto-fix-markdown.test.js` (issue #955 cases, upstream comparison, stored text, time budget); `tests/unit/chat/auto-fix-markdown-power-user.test.js` (import, marker, `fixMarkdown()` run against the module). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Put the upstream body back in `fixMarkdown()`, put `countOccurrences` and `isOdd` back in the `./utils.js` import, remove the `autoFixMarkdown` import, and delete `public/scripts/auto-fix-markdown.js` and its two tests. Saved messages keep their text; no formats change. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Bugfix integrator. |

### In-Chat Agents expressions and connection profiles

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/expressions/index.js`; `public/scripts/extensions/connection-manager/index.js`; `public/scripts/extensions/connection-manager/settings.html`; `public/scripts/extensions/connection-manager/view.html`; `public/scripts/extensions/connection-manager/profile.html`; `public/scripts/extensions/connection-manager/edit.html`; `public/scripts/extensions/connection-manager/style.css`; `public/scripts/extensions/shared.js`; `public/scripts/custom-request.js` [fork agent classification, sprite generation, profile-scoped request and secret-aware state hooks] |
| Area | Extension runtime, expressions, and connection-profile secrets. |
| Divergence reason | Fork-owned agent classification, generated sprites, profile-scoped requests and secret-aware connection state extend upstream extension surfaces. |
| Target seam | `public/scripts/extensions/in-chat-agents/`; `public/scripts/extensions/expressions/`; `public/scripts/extensions/connection-manager/`, including `profile-change-model.js` and `profile-change-notice.js`. |
| Adapter shape | Extension boot and provider calls stay in the upstream modules. Fork agent and profile decisions go through existing narrow exports. |
| Protecting tests | `tests/unit/extensions/expressions-agent.test.js`; `tests/unit/connections/connection-profile-request-fields.test.js`; `tests/unit/connections/connection-manager-profile-save.test.js`; `tests/unit/extensions/in-chat-agents-runner.test.js`; `tests/unit/connections/connection-profile-change-notice.test.js`; `tests/unit/connections/connection-profile-change-notice-reporting.test.js`; `tests/e2e/connections/connection-profile-change-notice.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Disable the fork classifier and profile hooks. Upstream expression and connection behaviour stays. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | In-Chat Agents maintainer. |

### Settings, personas, presets, and prompt context

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`fuzzySearchPersonas()`: the persona `title` field, weight 10]; `public/scripts/personas.js` [`getPersonaAppendixScopeKey()`; `normalizePersonaAppendices()`; `normalizePersonaAppendixSelections()`; the read order in `getActivePersonaAppendixIds()`; `composePersonaDescription()`; `setActivePersonaAppendixIds()`; `activeAppendices: {}` in the descriptor creators; the getters `getPersonaActiveAppendixIds()` and `getPersonaAppendixList()`]; `public/scripts/preset-manager.js`; `public/scripts/authors-note.js` [fork state transitions] |
| Area | Settings, persona state, presets, and prompt context. |
| Divergence reason | SillyBunny adds shell settings, scoped persona behaviour, preset synchronisation, and character and group Author's Notes, and keeps upstream persisted formats. |
| Target seam | `public/scripts/sillybunny-tabs.js`; `public/scripts/sillybunny-switcher/`; `public/scripts/sillybunny-mobile-bottom-bar.js`; `public/scripts/sillybunny-conversation/`; `public/scripts/preset-api-sync-lifecycle/`; `public/scripts/authors-note.js`. |
| Adapter shape | Upstream settings, preset and persona APIs stay authoritative. Fork state transitions sit in the named seams, and legacy keys stay. `fuzzySearchPersonas()` in `power-user.js` also searches `persona_descriptions[x].title` (weight 10), under a `SillyBunny:` marker. `personas.js` exports `getPersonaActiveAppendixIds()`, `getPersonaAppendixList()` and `normalizePersonaAppendixSelections()` under `SillyBunny:` markers; the last keeps a plain-list selection as the `__default__` scope and saves it, and Conversation Mode calls it too. |
| Protecting tests | `tests/unit/editors/persona-avatar-source-sync.test.js`; `tests/unit/editors/persona-management-ui.test.js` (notes in the bubble); `tests/unit/dialogs/sillybunny-switcher-list.test.js` (notes in the switcher); `tests/unit/editors/persona-appendix-selections.test.js` (plain-list selection survives roleplay start-up); `tests/unit/conversation/sillybunny-conversation-persona-runtime.test.js`; `tests/unit/editors/preset-api-sync-lifecycle.test.js`; `tests/unit/data/preset-save-deleted-default.test.js`; `tests/unit/connections/openai-preset-utils.test.js`; `tests/e2e/settings/sillybunny-settings-search.e2e.js` (persona title). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the fork settings and scoped-state adapters. Upstream preset, persona and character schemas stay unchanged. Un-export `normalizePersonaAppendixSelections()` and restore the copy in `sillybunny-conversation/personas.js` that migrates a plain list. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Settings and conversation integrator. |

### Content/default management and server initialization

| Field | Value |
| --- | --- |
| File | `server.js` [Node compile-cache setup; see the PR #1031 entry]; `src/endpoints/content-manager.js` [bundled-theme reconcile; `seedContentForUser()` thumbnail hook]; `src/server-init.js`; `src/server-main.js` [launch-token middleware, `/__sillybunny/trim`, compile-cache flush, cookie exemption]; `src/util.js`; `src/plugin-loader.js` |
| Area | Install, defaults, server lifecycle, runtime utilities, and Android app runtime. |
| Divergence reason | SillyBunny synchronises ignored default files, manages fork-owned bundled content and adds runtime safeguards. When the Android app sets `SILLYBUNNY_LAUNCH_TOKEN`, the server refuses requests without it and exposes a token-gated `/__sillybunny/trim` memory hook; it removes the token from `process.env` for child processes. |
| Target seam | `src/server-init.js`; `src/server-directory.js`; `src/runtime.js`; `src/node-compile-cache.js`; the bundled-content helpers in `content-manager.js` (`MANAGED_BUNDLED_THEMES`, `CONTRAST_REVISED_THEME_HASHES`, `RETIRED_BUNDLED_THEMES`, `reconcileManagedBundledThemes()`); `src/middleware/launchToken.js`. |
| Adapter shape | Startup order and upstream routes stay stable; default sync and content reconciliation sit behind small helpers. `content-manager.js`: each bundled theme revision lists the SHA-256 of the previous bundled file, so only an unmodified copy is replaced; a `CONTRAST_REVISED_THEME_HASHES` value is one SHA-256 or an array of earlier revisions; `RETIRED_BUNDLED_THEMES` lists the hash of every shipped `Libadwaita.json`, and `reconcileManagedBundledThemes()` deletes the file only on a hash match; seeding adds `Libadwaita Dark.json`. `seedContentForUser()` passes the managed-content reconcile a hook calling `invalidateThumbnail(directories, 'avatar', file)` from `thumbnails.js`, for replaced and stale cards. `src/server-main.js`: mount `createLaunchTokenMiddleware()` right after helmet; mount `POST /__sillybunny/trim` (rejects browser `Origin`, emits `memory_trim`, flushes the compile cache) only while the gate is on; flush the compile cache before exit; delete `SILLYBUNNY_LAUNCH_TOKEN` from `process.env` once the gate holds it; exempt `LAUNCH_COOKIE_NAME` from `/api/cookies/clear` only while on. Hooks are inert unless the token is non-empty. |
| Protecting tests | `tests/unit/data/default-preset-deletions.test.js`; `tests/unit/server/sillybunny-launcher-smol.test.js`; `tests/unit/server/launch-token.test.js`; `tests/unit/settings/bundled-theme-reconcile.test.js`; `tests/unit/data/managed-content-seeding.test.js` (thumbnail hook); `tests/unit/data/managed-content-app-roundtrip.test.js` (thumbnail route); CI `bun src/server-init.js` smoke; root lint. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert default and content reconciliation; upstream config initialisation and startup stay. For the Android hooks, remove from `src/server-main.js` the `createLaunchTokenMiddleware()` mount, the `/__sillybunny/trim` route and `memory_trim` listener, the exit `flushNodeCompileCache()`, the `delete process.env.SILLYBUNNY_LAUNCH_TOKEN` line and the `LAUNCH_COOKIE_NAME` exemption; delete `src/middleware/launchToken.js` and its tests. The hooks write no saved data. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Runtime and release integrator. |

### Chat backups, characters, and thumbnails

| Field | Value |
| --- | --- |
| File | `public/scripts/chat-backups.js` [stale-control check for disconnected backup controls]; `public/css/chat-backups.css` [cleanup row fields and buttons]; `src/endpoints/characters.js`; `src/endpoints/thumbnails.js`; `src/endpoints/image-metadata.js` [mobile preset and metadata helpers] |
| Area | Chat recovery, character assets, thumbnails, and media metadata. |
| Divergence reason | SillyBunny adds backup recovery presentation and mobile-aware character and media handling, and keeps upstream chat and image formats. |
| Target seam | `public/scripts/sillybunny-tabs.js`; the thumbnail and image-metadata helpers. |
| Adapter shape | Upstream archive and image routes stay stable; fork behaviour covers recovery UI, mobile presets and metadata helpers. Disconnected backup controls count as stale, so the browser recreates them after Chat History restores its legacy tree. In `image-metadata.js`, every writer of the metadata index runs its read, change and write inside `withMetadataIndexLock()` (`src/file-lock.js`, with no `directory`, so a purged user's root is not made again), and `getOrGenerateMetadataBatch()` and `ensureAddedTimestamps()` lock only the merge, not the decode. In `chat-backups.css`, the cleanup row's age, keep and unit fields take `--sb-control-min-height`, and its buttons keep the shared `.menu_button` floor, not a fixed `34px`. |
| Protecting tests | `tests/unit/data/backups-hardening.test.js`; `tests/unit/editors/character-save-guard.test.js`; `tests/unit/data/thumbnails-endpoint.test.js`; `tests/unit/data/image-metadata-concurrent-writes.test.js` (no lost folder or metadata write); `tests/unit/data/image-metadata-purged-user.test.js` (a purged root stays gone); `tests/unit/data/mobile-thumbnail-preset.test.js`; `tests/unit/data/chat-avatar-thumbnail-urls.test.js`; `tests/e2e/dialogs/sillybunny-overlays.e2e.js` (includes "Backups cleanup controls reach the target floor of the pointer"). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the backup UI and the mobile and media adapters. User chat and character data stay. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Chat and media integrator. |

### `start.sh` - Android app runtime

| Field | Value |
| --- | --- |
| File | `start.sh` [`is_android_app()` guards; `is_termux()`; `prefer_node_runtime()`; `prepare_android_runtime_switch()`; `recover_android_runtime_switch()`; `restore_android_runtime_switch()`; Pure Bun install flags; prerequisite skip; warm boot stamp; `prune_android_node_modules()`; cache cleanup; exit-77 handling; `HOST_OS` fallback] |
| Area | Android app runtime. |
| Divergence reason | The Android app bundles Node.js, git and npm (and Bun where `android/runtime.lock` pins it) and always sets `SILLYBUNNY_USE_BUN=1` or `SILLYBUNNY_USE_NODE=1`. `start.sh` skips Termux detection and the prerequisite installer there, supports Pure Bun mode, keeps storage small and handles APK reload. |
| Target seam | `scripts/install-prerequisites.sh`, `scripts/self-update.sh`, `scripts/dependency-state.js` and `scripts/prune-android-node-modules.js` own setup, updates, dependency state and Android `node_modules` pruning. |
| Adapter shape | `is_android_app()` guards wrap: Termux detection; the Node.js default when neither variable is set; the Pure Bun install flags (`--ignore-scripts --minimum-release-age=604800 --backend=copyfile`); `prepare_android_runtime_switch()` (moves `node_modules` to `.sillybunny-runtime-switch/node_modules` when the marker names the other runtime; a failed install puts it back, runs `git restore` for a rewritten tracked lock file and exits with the installer's status); `recover_android_runtime_switch()` (before the boot stamp); `restore_android_runtime_switch()`; the prerequisite skip; the APK `versionCode` in the warm boot stamp; `prune_android_node_modules()` (delegates to the script); post-install npm and Bun cache cleanup; exit-77 reload. `HOST_OS` falls back to `uname -s`. APK branches are inert unless `SILLYBUNNY_ANDROID_APP=1`. |
| Protecting tests | `tests/unit/android/android-app-mode-scripts.test.js` (includes "Android app runtime switch keeps the previous packages"); `tests/unit/server/sillybunny-launcher-smol.test.js`. |
| Validation | 2026-12-05: `bash -n start.sh`; `android-app-mode-scripts.test.js` and `sillybunny-launcher-smol.test.js`; `bun run start` and `npm run start:node` boots; old and new `start.sh` agree outside the app. |
| Rollback path | Remove `is_android_app()` and its guards: the `is_termux()` early return, the Node.js default in `prefer_node_runtime()`, the runtime-switch functions with `.sillybunny-runtime-switch/` and the lock file restore, the Pure Bun flags, the prerequisite skip, the boot stamp field, `prune_android_node_modules()`, cache cleanup, exit-77 handling. No saved data changes; a leftover `.sillybunny-runtime-switch/` folder is deletable. |
| Last reviewed | 2026-12-05, branch `feat/android-bun-start-fallback`. |
| Owner | Runtime and release integrator. |

### `start.sh` and `Start.bat` - notice of a Bun older than the supported one

| Field | Value |
| --- | --- |
| File | `start.sh` [`required_bun_version()`, `bun_version_is_older()`, `warn_if_bun_is_outdated()` and its call after `resolve_runtime_commands`]; `Start.bat` [`:warn_if_bun_is_outdated`, `:parse_semver` and the call after self-update] |
| Area | Supported Bun version of the launchers. |
| Divergence reason | SillyBunny pins its recommended Bun version in `packageManager` in `package.json` and requires at least that version in `engines.bun`. A launcher keeps the Bun that an install has, because other projects can share it, so an older Bun only gets a notice. |
| Target seam | `none: permanent hook` for the inline warning (launcher functions in shell and batch run before any module loads); `scripts/install-prerequisites.sh` and `scripts/Install-Prerequisites.ps1` read the same `packageManager` line for fresh installs. |
| Adapter shape | Before dependency installation, both launchers read `bun@X.Y.Z` from `package.json`, run `bun --version`, compare major, minor and patch (ignoring `-` or `+` suffixes), and print one `[SillyBunny] Bun <found> is older than the supported <required>. Update Bun to <required>.` line. Nothing prints in Node.js mode, in the Android app, or when either version cannot be read. The start goes on. |
| Protecting tests | `tests/unit/server/launcher-bun-version.test.js` (`start.sh` and `install-prerequisites.sh` on POSIX; `Start.bat` and `Install-Prerequisites.ps1` on `win32`); `tests/unit/server/start-node-bat-syntax.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the three functions of `start.sh` with their call, and `:warn_if_bun_is_outdated` and `:parse_semver` of `Start.bat` with the call. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Runtime and release integrator. |

### Repository policy, launchers, packaging, and build infrastructure

| Field | Value |
| --- | --- |
| File | Root upstream-origin files and repository policy and setup documents not named by a narrower entry; launcher scripts [fork runtime selection and branding]; `.github/workflows/pr-checks.yml`, `nightly.yml`, `release-e2e.yml`, `docker-smoke.yml`, `docker-publish.yml`, `bootstrap-smoke.yml` [CI ratchets, smoke, matrix and release gates]; `.github/workflows/art-derive.yml` [`run-art-tests` job]; `.github/ISSUE_TEMPLATE/config.yml` [contact links]; `.github/dependabot.yml` [cooldown, commit message, label]; `.github/release.yml` [categories]; `.gitignore` [`/coverage/`; `.agents/` except `skills/sb-*/` and `sillytavern-skills/`]; `.dockerignore` [`/assets-src`, `/docs`, `/screenshots`; `Update-Instructions.txt` removed]; `.npmignore` [`/assets-src`, `/docs`, `/screenshots`]; `docker/**`; `package.json` [`release-notes:sync` and `release-notes:check` scripts]; `tsconfig.server.json`; lockfiles; `webpack.config.js`; `tests/package.json` [devDependencies and scripts]; `tests/jest.config.json` [coverage settings]; `tests/.eslintrc.cjs` [`no-restricted-syntax`, override that extends the guards]; `tests/e2e/ci/sample.e2e.js` [zero-error boot assertions, `bootApp()` start with real writes] |
| Area | Release policy, packaging, launch, CI ratchets, container smoke tests, test runner configuration, project identity. |
| Divergence reason | SillyBunny carries fork branch policy, branding, Bun-first and Node-compatible launch paths, constrained installs, release automation and container defaults. Fork CI adds typecheck and coverage ratchets, E2E smoke and nightly legs, Docker smoke, launcher path legs and a byte-for-byte check of derived art. |
| Target seam | `.github/workflows/`; launcher scripts; `scripts/dependency-state.js`; `scripts/check-server-typecheck.js`; `scripts/check-unit-coverage.js`; `scripts/report-e2e-client-coverage.js`; `scripts/docker-smoke.js`; `tsconfig.server.json`; `tests/support/util/v8-coverage-compact-test-runner.js`; `tests/support/util/v8-coverage-compact-reporter.js`; `tests/eslint-support-guards.cjs`; `src/runtime.js`; Docker entrypoints. |
| Adapter shape | Upstream-compatible commands and contracts stay. Fork runtime selection, metadata, branding, CI ratchets (`check:server-types`, `check:unit-coverage`, `report:e2e-coverage`), PR/nightly E2E smoke and browser matrix jobs (`ubuntu-24.04` in `pr-checks.yml`, `nightly.yml`, `e2e-chromium-shards.yml`), Windows PR unit tests (both fetch the full history), runtime parity (`tests/runtime-parity.js`), launcher legs (`bootstrap-smoke.yml`), Docker smoke and release gates live in the named files. `.gitignore` ignores `/coverage/`, and `.agents/` except the `sb-*` skills and the kept SillyTavern skills. `.dockerignore` and `.npmignore` exclude `/assets-src`, `/docs` and `/screenshots` (`SillyBunny:` comment); `.dockerignore` also drops `Update-Instructions.txt`. `tests/package.json` adds `@bcoe/v8-coverage`, `diff-sequences`, `jest-circus`, `test:unit:coverage`, `test:parity` and `test:e2e:smoke`. `tests/jest.config.json` sets `workerIdleMemoryLimit: "512MB"`, V8 `collectCoverageFrom`, `testRunner` and compact reporter. `tests/.eslintrc.cjs` bans `async` `waitForFunction()` predicates and has one override that extends `tests/eslint-support-guards.cjs`. `tests/e2e/ci/sample.e2e.js` asserts zero boot console/`pageerror` events after a `bootApp()` start. `package.json` adds `release-notes:sync` and `release-notes:check` (`scripts/release-notes.js`). The issue contact links, Dependabot settings and release-note categories (read by `scripts/release-notes.js pull-requests`, with GitHub fallback) are SillyBunny's own (`# SillyBunny:` comments). |
| Protecting tests | `tests/unit/server/sillybunny-launcher-smol.test.js`; `tests/unit/server/cross-platform-launchers.test.js`; `tests/unit/server/launcher-path-legs.test.js`; `tests/unit/server/start-node-bat-syntax.test.js`; `tests/unit/ci/bootstrap-installer.test.js`; `tests/unit/ci/dependency-state.test.js`; `tests/unit/ci/pr-checks-workflow.test.js`; `tests/unit/ci/nightly-workflow.test.js`; `tests/unit/ci/release-workflows.test.js`; `tests/unit/ci/docker-smoke.test.js`. |
| Validation | 2026-12-26: root and tests lint; `release-notes`, `release-workflows`, `nightly-workflow`, `workflows-common` and ledger format unit suites; `actionlint` on changed workflows; live `v2.0.0` PR-list parity check. |
| Rollback path | Revert each launcher, workflow, ratchet script, test runner config (`.gitignore`, `tsconfig.server.json`, `tests/package.json`, `tests/jest.config.json`, `tests/.eslintrc.cjs`, `tests/e2e/ci/sample.e2e.js`) or packaging adapter independently. User data and upstream application formats stay. |
| Last reviewed | 2026-12-26, PR #1224 |
| Owner | Release integrator. |

### Bundled defaults and install-time content

| Field | Value |
| --- | --- |
| File | `default/config.yaml`; `default/content/index.json` [world, character and sprites lists]; `default/content/settings.json` [default theme palette, `sb_theme_text_revision`, `reduced_motion`]; `default/content/themes/*.json` [revised text colours, field focus edge] |
| Area | Install defaults and bundled content. |
| Divergence reason | SillyBunny ships fork defaults, agents, presets and settings, and keeps install-time migration and reset behaviour. `index.json` registers `Libadwaita Dark` and `Libadwaita Light`; `settings.json` makes `Libadwaita Dark` the default theme and sets `reduced_motion` to `false`. |
| Target seam | `src/server-init.js`; `src/endpoints/content-manager.js`; `src/sillybunny-managed-content.js` with its manifest `default/content/sillybunny-managed.json`; bundled-template update helpers; `public/scripts/sillybunny-theme-revisions.js` (applied theme colours). |
| Adapter shape | Upstream IDs and metadata keys stay; defaults and indexes change only through existing synchronisation paths. Theme text colours are revised in place (`main_text_color`, `italics_text_color`, `underline_text_color`, `quote_text_color`, and the text rules in `custom_css` through `--customThemeColor-text` and `--customThemeColor-hover-text`); `settings.json` carries the default theme's revised palette and `sb_theme_text_revision`. `index.json` lists `SillyBunny Lexicon.json` as a `world` after `Eldoria.json`, `default_AssistantReisen.png` and `default_AssistantTewi.png` as `character` entries before `default_Seraphina.png`, and `Assistant Reisen` and `Assistant Tewi` as `sprites` after `Seraphina`; the managed manifest fingerprints each (28 files per sprite pack), so an edited copy is kept as modified and a deleted one is not re-seeded. `index.json` does not list `default_SillyBunnyGuide.png` or the two Pura presets; `OBSOLETE_CONTENT_ITEMS` does not name them, so user copies stay. |
| Protecting tests | `tests/unit/data/default-preset-deletions.test.js`; `tests/unit/settings/bundled-theme-text-contrast.test.js` (4.5:1 text roles); `tests/unit/settings/libadwaita-theme-migration.test.js`; `tests/unit/ci/sillybunny-lexicon-coverage.test.js`; `tests/unit/data/sillybunny-shipped-managed-content.test.js`; `tests/unit/editors/world-info-scan-target.test.js`; `tests/unit/data/managed-content-fixtures.test.js`; `tests/e2e/home/bundled-assistant-cards.e2e.js`; `tests/unit/home/sillybunny-getting-started.test.js`; `tests/e2e/extensions/expression-packs.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore individual defaults through the bundled update flow. Existing users keep their saved theme and motion setting. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Defaults and release integrator. |

### `public/style.css`, `public/css/toggle-dependent.css` and `public/scripts/popup.js` - rules of removed markup, and a popup without an exit animation

| Field | Value |
| --- | --- |
| File | `public/style.css` [rules removed for markup SillyBunny deleted or the editor rebuild replaced: `#avatar_controls` and the `.char-button-*` family with its phone `@media` block, `.sb-character-editor-side-actions`, `.greetings-editor-shell`, `.character-greeting-label-row`, `.nanogpt-credits-popup`, `.editable-slider-notification`, `.swipe_picker_header`, `.select_chat_actions`]; `public/css/toggle-dependent.css` [`.toggleOn` and `.toggleOff` sibling rules of the two bind-preset check boxes]; `public/scripts/popup.js` [`#hide()`: a popup with `popup--animation-none` is removed at once] |
| Area | Blocking stylesheet size; Popup close. |
| Divergence reason | Blocking stylesheets delay first paint, so rules for markup that SillyBunny deleted or the editor rebuild replaced are removed once nothing builds what they name. A `popup--animation-none` popup skips its exit, because WebKit does not report the end of its 0ms backdrop animation. |
| Target seam | None for the stylesheets: each removal site carries a marker. `Popup.#hide()` for the popup. |
| Adapter shape | A rule is removed only with proof that nothing in markup or scripts creates what it names. The theme gives every closing popup a 200ms exit; a popup opened with `animation: 'none'` skips it, because WebKit does not report the end of its 0ms backdrop animation and the dialog would stay in the document for the 200ms. |
| Protecting tests | `tests/unit/mobile/mobile-character-editor-css.test.js` (removed rules stay absent); `tests/e2e/dialogs/popup-animation-none.e2e.js` (Chromium, Firefox, WebKit). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the removed rules in `style.css` and the `.toggleOn` and `.toggleOff` sibling rules in `toggle-dependent.css` from `refs/remotes/upstream/release`. In `Popup.#hide()`, replace the `afterExit` conditional with `runAfterAnimation` and delete `tests/e2e/dialogs/popup-animation-none.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/popup.js` - a Popup waits for a closing Popup that holds its ids

| Field | Value |
| --- | --- |
| File | `public/scripts/popup.js` [`POPUP_CLOSING_TWIN_WAIT_MS`; the wait at the start of `Popup#show()`; `#closingPopupsSharingIds()`] |
| Area | Popup open and close. |
| Divergence reason | A closing popup stays in the document until its exit animation ends. A new popup whose content holds the same ids would exist beside it, so `show()` waits for the closing popup, for 1000ms at most, and id lookups find the new content. |
| Target seam | `Popup#show()`, before the dialog is appended; `Popup.util.popups` and each popup's `#promise`. |
| Adapter shape | A closing popup stays in the document for its exit animation. `show()` first collects the closing popups whose content holds one of its ids and waits for their promises, at most 1000ms, so an `onClose` handler that awaits the new popup cannot hold it for ever. A popup whose ids no closing popup holds opens at once. |
| Protecting tests | `tests/e2e/dialogs/popup-closing-ids.e2e.js` (overlap, bounded wait, other ids, closing dialog stays modal). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `popup.js`, delete `POPUP_CLOSING_TWIN_WAIT_MS`, the wait at the start of `Popup#show()` and `#closingPopupsSharingIds()`. Delete `tests/e2e/dialogs/popup-closing-ids.e2e.js`. A popup then opens at once, and ids exist twice while a twin closes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/logprobs.js`, `public/scripts/secrets.js`, `public/css/secrets.css` and `public/scripts/backgrounds.js` - empty views as shared status pages

| Field | Value |
| --- | --- |
| File | `public/scripts/logprobs.js` [empty branch of `renderAlternativeTokensView()`]; `public/scripts/secrets.js` [`renderSecretsList()`: the `.secretKeyManagerListEmpty` toggle is removed and `adapter.onRendered(secrets)` draws the empty state]; `public/css/secrets.css` [empty line's opacity, weight and size removed]; `public/scripts/backgrounds.js` [`observeChatBackgroundsHint()` and its call] |
| Area | Token Probabilities, the secrets key manager, and the chat backgrounds hint. |
| Divergence reason | Upstream shows these empty views as one line of text. SillyBunny draws them as compact shared status pages, so each says what is empty and why, as other empty lists do. The chat backgrounds page builds when it first scrolls into view, so startup loads no status page stylesheet. |
| Target seam | `createStatusPage()` from `public/scripts/sillybunny-editor/status-page.js`, called where upstream wrote a line of text; the key manager's empty state is in `public/scripts/sillybunny-editor/adapters/secret-key-manager-dialog.js`. |
| Adapter shape | Each empty view is a compact shared status page. Token Probabilities has one state per reason (not enabled, not available with smooth streaming, generating, none for the message) and keeps upstream's sentences as descriptions. The empty key list shows "No Secrets Saved". The chat backgrounds hint keeps upstream's sentence with its translation attributes as the description of "No Chat Backgrounds", and is built when it first scrolls into view, so the status page stylesheet does not load at startup. |
| Protecting tests | `tests/e2e/settings/frontend-performance.e2e.js` (startup resource limit); surface audit of `status.logprobs.empty`, `status.secrets.no-keys` and `status.backgrounds.chat-empty`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's empty-view text in `logprobs.js`, `secrets.js` and the empty-line rule in `secrets.css`. Delete `observeChatBackgroundsHint()` and its call in `initBackgrounds()` in `backgrounds.js`. Remove the empty state in `secret-key-manager-dialog.js`, then the status page cases of the surface audit. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js` and `public/index.html` - Logit Bias rows and model defaults

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`normalizeLogitBiasPresets()` and its call in `normalizeLogitBiasState()`; `cohere_model` and `moonshot_model` defaults]; `public/index.html` [the two Logit Bias row templates; one option of `#model_pollinations_select`] |
| Area | Sampling (Logit Bias), Connections (Cohere, Moonshot, Pollinations). |
| Divergence reason | The Logit Bias list keeps each row's entry object and sortable array, so Add normalises live state in place. Cohere and Moonshot default to models their selects list, and Pollinations lists its default until the catalogue loads. |
| Target seam | `normalizeLogitBiasPresets()`; the Logit Bias row templates; `oai_settings.cohere_model` and `oai_settings.moonshot_model`; `#model_cohere_select`, `#model_moonshot_select` and `#model_pollinations_select`. |
| Adapter shape | A `keepEntries` mode normalises the live Logit Bias arrays and entries in place; a copy per call would cut the drawn rows off from the saved state when Add runs it. The row templates carry `ds-entity-row` and `ds-entity-row__button`. The Cohere default is `command-r-plus-08-2024` and the Moonshot default is `kimi-k3`, both listed in their selects. The Pollinations select lists its default `openai` until the catalogue loads. |
| Protecting tests | `tests/e2e/connections/sillybunny-backend-settings.e2e.js` ("Adding a Logit Bias entry keeps the rows…"); `tests/unit/connections/sillybunny-connection-defaults.test.js`; `tests/unit/connections/openai-static-models.test.js`; `tests/audit/settings-inventory.e2e.js` (`settings.backend.connections@chat-completion:cohere`); `tests/e2e/connections/sillybunny-connections-layout.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `openai.js`, delete the `keepEntries` branch of `normalizeLogitBiasPresets()` and its argument in `normalizeLogitBiasState()`; set `cohere_model` back to upstream's `command-r-plus` and `moonshot_model` to upstream's `kimi-latest`. In `index.html`, remove `ds-entity-row` classes from the two Logit Bias templates and the Pollinations `openai` option. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` and `public/scripts/openai.js` - the preset linking rows' descriptions

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#bind_preset_to_connection_copy`; `#bind_preset_to_sampling_copy`]; `public/scripts/openai.js` [`updateBindPresetToConnectionHelp()`; `updateBindPresetToSamplingHelp()`] |
| Area | Backend ▸ Presets, Preset API/Sampler Linking. |
| Divergence reason | Each preset linking row shows one subtitle, the description of its current mode, so the recommendation is not a second line. The description of a one-sentence mode ends without a period, as SillyBunny-written captions do. |
| Target seam | The two description elements after each linking switch's label, which the settings presentation pass makes the row's subtitle. |
| Adapter shape | The description of the current mode is written when the switch changes. The sampling row, `#bind_preset_to_sampling`, is SillyBunny's own; upstream has only the `#bind_preset_to_connection` toggle. Each row has one subtitle. The recommendation lines `#bind_preset_to_connection_tip` and `#bind_preset_to_sampling_tip` are removed. The one-sentence descriptions end without a period. |
| Protecting tests | `tests/e2e/connections/sillybunny-backend-settings.e2e.js` ("Preset API/Sampler Linking is a Chat Completions group of its own after Presets"); surface audit of `settings.backend.presets`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete `updateBindPresetToConnectionHelp()`, `updateBindPresetToSamplingHelp()` and their calls in `loadOpenAISettings()` and the two `input` handlers in `openai.js`. Delete the two `_copy` description elements in `index.html`. Upstream release has no description elements for these rows, so nothing returns. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js` and `public/scripts/group-chats.js` - capability icon names and the member lists' no-result guidance

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [capability icons of the Electron Hub, Chutes and NanoGPT model templates]; `public/scripts/group-chats.js` [`syncGroupListEmptyPage()`, `printGroupCandidates()`, `printGroupMembers()`] |
| Area | Connections model pickers; the group editor's member and candidate lists. |
| Divergence reason | A `title` is not an accessible name, so capability icons carry `role="img"` and `aria-label`. Empty group member and candidate lists use `docs/DESIGN.md` header-capitalised status-page titles and a no-match next-step description. |
| Target seam | The select2 result templates' icon markup; the values passed to the member lists' shared status page and `rows.dataset.emptyText`. |
| Adapter shape | Each capability icon is `role="img"` with an `aria-label` equal to its tooltip. A member list search without a match shows "Try a different search" as the status page's description; `printGroupCandidates()` and `printGroupMembers()` set header-capitalised status-page titles (`No Results`, `No Characters Available`, `Empty Group`). |
| Protecting tests | `tests/unit/connections/select2-model-templates.test.js`; `tests/unit/lists/sillybunny-group-list-adapters.test.js`; `tests/e2e/lists/group-editor-member-lists.e2e.js`; surface audit of the `status` family. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `role="img"` and `aria-label` from the capability icons in `openai.js`; clear the no-match description in `syncGroupListEmptyPage()` and restore upstream empty-text strings in `group-chats.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | SillyBunny maintainers. |

### Spinners in upstream-origin files, and two unused keyframes

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js` [Extensions manager loading row; update and move icons]; `public/scripts/extensions/assets/index.js` [download buttons]; `public/scripts/macros/engine/MacroBrowser.js`; `public/scripts/power-user.js` [Custom CSS wand]; `public/scripts/templates/dataMaidDialog.html` [glyph removed; `data-maid-dialog.js` draws the spinner]; `public/scripts/extensions/connection-manager/index.js` and `settings.html` [`#connection_profile_spinner`, same id]; `public/css/animations.css` [`@keyframes pulse` removed] |
| Area | Busy states; animations. |
| Divergence reason | A spinning `fa-spin` glyph is replaced by the shared spinner, so every busy state looks and animates alike and stops when hidden. The keyframes `pulse` was used only by upstream's `.dragover` rule, which the drop target entry replaced, so nothing uses it and the stylesheet drops it. |
| Target seam | The spinner helpers of `public/scripts/sillybunny-editor/status-page.js` (`spinnerMarkup()`, `createSpinner()`, `setIconBusy()`, `ensureSpinnerStyles()`). |
| Adapter shape | A spinning `fa-spin` glyph is replaced by the shared spinner. The spinner's stylesheet loads on first use, not at startup. A spinner under `.hidden` stops animating. `@keyframes pulse` has no user left; custom CSS that names it loses it. |
| Protecting tests | `tests/unit/editors/sillybunny-status-page.test.js`; `tests/unit/ci/upstream-template-compatibility.test.js`; `tests/e2e/editors/header-icon-button-parity.e2e.js`; surface audit of Connections, Data Maid and the Extensions manager. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the `fa-spin` glyphs of the listed files from `refs/remotes/upstream/release`, replacing the `setIconBusy()`, `spinnerMarkup()` and `createSpinner()` calls and their imports. Restore `@keyframes pulse` in `animations.css`; upstream's `.dragover` rule names it. `sb-list-item-in` is not in upstream release. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/style.css` - the disabled strength

| Field | Value |
| --- | --- |
| File | `public/style.css` [`input[type="checkbox"]:disabled` takes `--sb-disabled-opacity`]; `public/index.html` [cache keys only] |
| Area | Disabled controls. |
| Divergence reason | Every disabled control takes the shared disabled strength (50%, and 40% under `prefers-contrast: more`), so a disabled checkbox dims like the other disabled controls. |
| Target seam | `--sb-disabled-opacity` in `public/css/sillybunny-theme.css` (50%, 40% under `prefers-contrast: more`). |
| Adapter shape | One declaration, under a `SillyBunny:` marker. |
| Protecting tests | `tests/unit/settings/libadwaita-states-css.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the `opacity: var(--sb-disabled-opacity)` declaration and its marker from the `input[type="checkbox"]:disabled` rule in `style.css`. `--sb-disabled-opacity` stays in `sillybunny-theme.css` for the other controls. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Surfaces moved onto shared patterns in upstream-origin files (task 14.6j)

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [MovingUI off-screen warning as a shared banner with Reset Panels, keeping `#movingUIOffscreenReset`]; `public/index.html` [`#advanced-formatting-cc-notice` removed]; `public/scripts/world-info.js` [clamp warning as a banner]; `public/scripts/slash-commands.js` [`/help hotkeys` and `/help 3` open the Keyboard Shortcuts window]; `public/scripts/extensions/regex/debugger.html` [`role="listitem"` on the rule template] and `debugger.css` [boxed list and rows]; `public/style.css` [image, video and swipe bars on the OSD fill and ink]; `public/css/file-form.css` [`color: inherit` on the three `.mes_audio_container .mes_img_swipes` rules]; `public/css/toggle-dependent.css` [rules of the removed notice] |
| Area | Banners, overlaid controls, the regex debugger, shortcut help. |
| Divergence reason | These surfaces take the shared patterns. The MovingUI and World Info clamp warnings are banners, `/help hotkeys` opens the Keyboard Shortcuts window, and image, video and swipe bars take the overlaid-control fill and ink. A notice that never showed is removed. |
| Target seam | `public/scripts/sillybunny-editor/banner.js`; `openShortcutsWindow()` in `public/scripts/sillybunny-shortcuts.js`; `--sb-osd-bg` and `--sb-osd-ink`; `UPSTREAM_SORTABLES` in `public/scripts/sillybunny-editor/reorder-menu.js`. |
| Adapter shape | Each surface keeps its ids, toggles and handlers and takes the shared pattern. The MovingUI title has no final period, under a new i18n key. |
| Protecting tests | `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/e2e/dialogs/toast-queue.e2e.js`; `tests/unit/dialogs/sillybunny-toast-motion.test.js`; surface audit of `dialog.window.regex-debugger`, `editor.prompt`, `editor.quick-reply` and `panel.companion.panel`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore from `refs/remotes/upstream/release`: the info blocks in `power-user.js` and `world-info.js`, `#advanced-formatting-cc-notice` with its `toggle-dependent.css` rules, the `/help hotkeys` and `/help 3` cases, `debugger.html` and `debugger.css`, and the bar rules in `style.css` and `file-form.css`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Final periods and off-scale paddings in upstream-origin files (task 14.6k)

| Field | Value |
| --- | --- |
| File | `public/index.html` [one-sentence captions and tooltips written by SillyBunny, each line with a `SillyBunny: no final period` marker, and their `data-i18n` keys]; `public/scripts/extensions/connection-manager/index.js` [same rule for a SillyBunny string]; `public/style.css` [`.menu_button` horizontal padding `16px` to `18px`; the `@import` keys]; `public/css/promptmanager.css` [`.completion_prompt_manager_tab_button` `8px 16px` to `6px 18px`]; `public/scripts/swipe-picker.js` [cache key of the entity list sheet] |
| Area | Copy (the period rule); spacing. |
| Divergence reason | SillyBunny's copy rule leaves a one-sentence caption or tooltip that SillyBunny wrote without a final period, and its spacing scale (`3, 6, 9, 12, 18, 24, 36px`) replaces two paddings with the nearest value that keeps each control's height. Upstream wording keeps its own periods. |
| Target seam | The marked lines; the spacing scale of `docs/DESIGN.md` (`3, 6, 9, 12, 18, 24, 36px`). |
| Adapter shape | SillyBunny-written one-sentence captions and tooltips end without a period; upstream wording keeps its own. The two paddings sit on the scale value nearest them that keeps each control's height. |
| Protecting tests | `tests/unit/ci/copy-judge.test.js`; `tests/e2e/settings/shell-panel-button-sizes.e2e.js`; the surface audit's `copy` check (period of SillyBunny-written strings) and parity check. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the final period and the `data-i18n` key of each line marked `no final period` in `index.html` and `connection-manager/index.js`. Restore `.menu_button` padding `16px` in `style.css` and `8px 16px` for `.completion_prompt_manager_tab_button` in `promptmanager.css`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### The old shortcut message removed from upstream-origin files (task 14.6l)

| Field | Value |
| --- | --- |
| File | `public/scripts/system-messages.js` [`system_message_types.HOTKEYS` and the `hotkeys` system message, with a `SillyBunny:` marker where the type was]; `public/scripts/templates/hotkeys.html` [deleted] |
| Area | Shortcut help. |
| Divergence reason | The Keyboard Shortcuts window is the one shortcut overview, and `/help hotkeys` and `/help 3` open it. No code path shows upstream's `hotkeys` chat message, so the type, the message and the template are removed. |
| Target seam | `openShortcutsWindow()` in `public/scripts/sillybunny-shortcuts.js`, which `/help hotkeys` and `/help 3` open. |
| Adapter shape | No code path shows the old chat message, so the type, the message and the template are gone. The `help_hotkeys_*` keys stay in the upstream locale files. An upstream sync that brings the template back leaves it unused. |
| Protecting tests | `tests/unit/settings/sillybunny-shortcuts.test.js` (registry lists spelled in the test); `tests/unit/ci/upstream-template-compatibility.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore `system_message_types.HOTKEYS`, the `hotkeys` system message and `public/scripts/templates/hotkeys.html` from `refs/remotes/upstream/release`. Point the `hotkeys` case in `slash-commands.js` at them, and add the template back to `tests/support/fixtures/upstream-origin-public-files.json`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/welcome-screen.js` - arrow keys in the recent-chat filters

| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js` [one `bindRovingFocus(...)` call for `.welcomeRecentTabs` per mounted panel; its import] |
| Area | Home, the recent-chat filters. |
| Divergence reason | The recent-chat filters are one Tab stop. The arrow keys, Home and End move between them and select, as in the sidebar tabs of the settings pages, so a keyboard user does not tab through every filter. |
| Target seam | `public/scripts/sillybunny-editor/list-focus.js` (`bindRovingFocus`). |
| Adapter shape | The call, with the import from `./sillybunny-editor/list-focus.js`, which keeps one focus module in the start load. The filter buttons are one Tab stop; Left, Right, Home and End move between them and select. The markup stays `role="group"` with `aria-pressed`. |
| Protecting tests | `tests/e2e/settings/keyboard-shell.e2e.js`; `tests/unit/lists/sillybunny-roving-focus.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the marked `bindRovingFocus(...)` call for `.welcomeRecentTabs` and its import in `welcome-screen.js`. Each filter button is a Tab stop again. `list-focus.js` stays, because `sillybunny-tabs.js` uses it. Update the filter checks in `tests/e2e/settings/keyboard-shell.e2e.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Drawer headers, the composer's text size and the accent presets' state (task 14.6o)

| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` and `public/scripts/a11y.js` [`interactableSelectors` and `buttonSelectors`: a chevron inside its drawer header leaves them; `.inline-drawer-toggle:not(.ds-row, [aria-expanded], #sb-openai-prompt-manager .inline-drawer-toggle)` takes the Tab stop and the button role; display-only entity tag chips in `a11y.js` take no role]; `public/css/mobile-styles.css` [`#send_textarea` font size `max(16px, var(--mainFontSize))`]; `public/scripts/power-user.js` [`syncAccentPresetState()` calling `isAccentPresetPressed()` from `applyThemeColor`, and the `.sb-accent-preset` click handler reading `ACCENT_PRESET_COLORS` from the theme module; upstream has no accent presets] |
| Area | Keyboard access to drawers; the composer on phones; Appearance accent presets. |
| Divergence reason | A drawer is one Tab stop, its header, so its chevron leaves the keyboard and role lists and Enter does not click twice. The composer never goes under 16px on a phone, below which iOS zooms into a focused field. The accent preset that matches the accent is marked pressed. |
| Target seam | The selector lists of `keyboard.js` and `a11y.js`; `applyThemeColor()`; `ACCENT_PRESET_COLORS` and `isAccentPresetPressed()` in `public/scripts/sillybunny-theme-css.js`. |
| Adapter shape | A drawer is one Tab stop, its header. A header that names itself with `aria-expanded`, is a row that binds Enter itself, or is the hidden legacy Prompt Manager drawer `#sb-openai-prompt-manager .inline-drawer-toggle` is left out, so Enter does not click twice. The composer follows the text size and never goes under 16px, below which iOS zooms into a focused field. The accent preset that matches the accent carries `aria-pressed="true"` and a ring. |
| Protecting tests | `tests/e2e/dialogs/focus-rings-dialog-order.e2e.js`; `tests/e2e/dialogs/dialogs-accessibility.e2e.js`; `tests/unit/settings/sillybunny-entity-tag-accessibility.test.js`; `tests/audit/surface-audit.e2e.js` (`dialog.window.data-maid`, `editor.group` and list surfaces). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore `.inline-drawer-icon` in the lists of `keyboard.js` and `a11y.js`; drop the marked `.inline-drawer-toggle:not(…)` entries and the tag chip exemption. Remove `syncAccentPresetState()`, its call and the `isAccentPresetPressed` import (keep `ACCENT_PRESET_COLORS` in `sillybunny-theme-css.js`; the click handler reads it), and the `#send_textarea` rule in `mobile-styles.css`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Capitalisation of SillyBunny-written labels in upstream-origin files

| Field | Value |
| --- | --- |
| File | `public/index.html` [two accessible names; 14 switch-row titles; row subtitles without a trailing period; capitalisation]; `public/script.js`; `public/scripts/chat-backups.js`; `public/scripts/extensions.js`; `public/scripts/group-chats.js`; `public/scripts/kai-settings.js`; `public/scripts/nai-settings.js`; `public/scripts/openai.js`; `public/scripts/power-user.js`; `public/scripts/preset-manager.js`; `public/scripts/textgen-settings.js`; `public/scripts/templates/promptManagerHeader.html`; `public/scripts/templates/wandMenu.html`; `public/scripts/BulkEditOverlay.js`; `public/scripts/PromptManager.js`; `public/scripts/extensions/connection-manager/index.js` [`getCommandCheckLabel()`: check labels in sentence capitalisation, while `FANCY_NAMES` stays in header capitalisation for row titles]; `public/scripts/extensions/connection-manager/settings.html`; `public/scripts/extensions/quick-reply/index.js`; `public/scripts/extensions/quick-reply/html/qrEditor.html` [the Icon field's label key is "Icon", not "Label"]; `public/scripts/extensions/regex/editor.html`; `public/scripts/extensions/regex/index.js`; `public/scripts/tags.js`; `public/scripts/extensions/tts/index.js`; `public/scripts/bookmarks.js`; `public/scripts/chats.js`; `public/scripts/secrets.js`; `public/scripts/welcome-screen.js`; toast titles and periods also in `public/scripts/backgrounds.js`, `public/scripts/personas.js`, `public/scripts/world-info.js`, `public/scripts/extensions/expressions/index.js` and `public/scripts/extensions/quick-reply/src/ui/SettingsUi.js` |
| Area | Labels, headings, tooltips, accessible names and toast titles that SillyBunny wrote on lines it had already changed. |
| Divergence reason | SillyBunny's capitalisation rule applies to strings that SillyBunny wrote on lines it had already changed: header capitalisation for headings, button labels, tooltips, field labels and row titles; sentence capitalisation for other roles and toast titles; no final period on one-sentence messages. Upstream wording stays. |
| Target seam | None: the strings are edited in place. The copy register of the UI polish sweep lists the strings and their form, built by a script from the rule in `docs/DESIGN.md` (Capitalisation Rule). |
| Adapter shape | Header capitalisation for headings, button labels, menu items, tooltips, field labels and row titles; sentence capitalisation for the other roles and for toast titles; `…` for a three-dot ellipsis. A one-sentence toast message or dialog body has no final period. Only strings that are not verbatim upstream text change, and a key that a locale file translates keeps its key. A changed line carries `SillyBunny: capitalisation by DESIGN.md` or `SillyBunny: no trailing period, by DESIGN.md` where no marker was in reach. |
| Protecting tests | `tests/unit/ci/sillybunny-label-capitalisation.test.js` (role-tagged labels and settings inventory switch names; exemptions in `tests/support/fixtures/label-capitalisation-allowlist.json`); `tests/unit/ci/sillybunny-capitalisation-rule.test.js`; `tests/unit/ci/upstream-template-compatibility.test.js`; the tests that assert each label. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the capitalisation and the period of each marked string from `refs/remotes/upstream/release`, where the string exists there; keep the keys that a locale file translates. Remove `tests/unit/ci/sillybunny-label-capitalisation.test.js`, its allowlist and the label assertions of other tests. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/extensions/expressions/` - Character Expressions settings and sprite list

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/expressions/index.js` [import and call of `adoptExpressionsSettings()` at the end of `addSettings()`; keydown handlers of controls that became native buttons removed; add dialog response "Add"; `isPlaceholder`; `showFileName` in `getListItem()`; `is-destructive` on the upload naming dialog's Replace Existing]; `public/scripts/extensions/expressions/settings.html` and `list-item.html` [native buttons with a name and a tooltip; header capitalisation with every `data-i18n` key kept; the sprite tile is a list item whose picture is a button; picture button before the action buttons; symbolic icon for a tile with no sprite; file name caption]; `public/scripts/extensions/expressions/style.css` [theme tokens, sprite list grid, overlaid tile actions, dimmed placeholder icon, ellipsis caption, label bar growth] |
| Area | Customize, Extensions, Character Expressions: settings rows, sprite actions, custom expressions row, sprite list and tiles. |
| Divergence reason | Upstream's Character Expressions controls include icon elements and keydown handlers that a keyboard or screen reader cannot reach or name. SillyBunny makes them native buttons with a name and tooltip, lays the settings out as shared rows, and gives sprite tiles a symbolic icon and file name caption. |
| Target seam | `adoptExpressionsSettings()` in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`, called after the controls hold their saved values. |
| Adapter shape | The adapter builds the rows from the extension's own controls (seven sprite actions as button rows in one group, the two prompt-strategy radios as a toggle row over the same radios, the folder override as an entry row, the agent title and status as one row). Ids, handlers, stored settings and slash commands are unchanged. Markup changes only where a control had to become a native button or carry a name. `index.js` flags the placeholder image and gives each image of an expression with more than one sprite `showFileName`. `list-item.html` keeps the upstream title "No Image" as the empty tile button's name. |
| Protecting tests | `tests/unit/extensions/expressions-settings-adapter.test.js`; `tests/unit/ci/sillybunny-button-forms.test.js`; `tests/e2e/extensions/expressions-settings.e2e.js` (empty tile, captions, Tab order, destructive Replace Existing); `tests/e2e/extensions/expression-packs.e2e.js`; `tests/e2e/extensions/extension-settings-rows.e2e.js`; settings inventory of Extensions. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `adoptExpressionsSettings()` import and call in `expressions/index.js`. Restore the keydown handlers, `showFileName`, `isPlaceholder` and the add dialog's response, and `settings.html`, `list-item.html` and `style.css`, from `refs/remotes/upstream/release`. Delete the adapter in `utility-dialogs.js` and its test. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/backgrounds.js`, `public/index.html`, the `/bg` command files and two stylesheets - Backgrounds gallery with folder sections

| Field | Value |
| --- | --- |
| File | `public/scripts/backgrounds.js` [folder tiles, drill-in, breadcrumb, old selection mode, assign and unassign popups and cover button removed with their handlers; `folderIndex` stays for the automatic `thumbnailFile`; `attachBackgroundGallery()` hands the Global tab to the gallery; select, rename, lock and delete callable by file name; `getBackgroundTargets()`; `delBackground()` returns whether the server accepted; `THUMBNAIL_COLUMNS_MAX_MOBILE` and `getMaxThumbnailColumnsForViewport()`, the zoom cap on a phone]; `public/index.html` [folder tile and new-folder templates, New Folder, bulk and breadcrumb controls, per-thumbnail folder and cover buttons removed; `#bg_menu_content`, `#bg-filter`, `#bg-sort`, `#auto_background`, `#add_background_button_top` and the zoom buttons keep their ids]; `public/scripts/slash-commands.js` and `public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js` [`/bg` and its enum read `getBackgroundTargets()`]; `public/css/backgrounds.css` and `public/css/mobile-styles.css` [rules of folder tiles, breadcrumb, cover buttons and old selection mode removed]; `public/style.css` [cache key of the `backgrounds.css` import] |
| Area | Customize, Backgrounds & Effects: the gallery's folders, search, per-background actions and selection. |
| Divergence reason | Background folders are collapsible sections with a count, with the shared search, selection mode and per-thumbnail menu that Characters, Groups and personas have, in place of upstream's cover tiles and drill-in view. Folder names and memberships stay in upstream's index and routes. |
| Target seam | `public/scripts/sillybunny-background-gallery.js` with `public/scripts/sillybunny-background-sections.js` and `public/css/sillybunny-background-gallery.css`, loaded with Backgrounds & Effects; the `backgrounds` scope in `public/scripts/sillybunny-folders.js` and `public/scripts/sillybunny-folder-manager.js`. |
| Adapter shape | Folder names, memberships and `thumbnailFile` stay in upstream's image-metadata index and go only through upstream's routes (`/api/backgrounds/folders`, `/api/image-metadata/folders/*`); no field is added to upstream's records. A folder's order, colour and expanded state are in `power_user.sb_folders.backgrounds`, keyed by upstream's folder id. The interface files a background in one folder; a background that the index holds in several shows in each until moved. A closed folder builds no thumbnails, so commands read the cached server list. At 768px or narrower, zoom stops at three columns, so a thumbnail stays large enough to tap. The Chat tab is unchanged. |
| Protecting tests | `tests/e2e/lists/background-folders.e2e.js`; `tests/e2e/settings/backgrounds-tabs-query.e2e.js`; `tests/unit/lists/sillybunny-background-sections.test.js`; `tests/unit/lists/sillybunny-folders.test.js`; `tests/unit/lists/sillybunny-folder-manager.test.js`; `tests/e2e/settings/sillybunny-settings-consistency.e2e.js`; `tests/frontend/MacroSlashCommands.e2e.js`; settings inventory of Backgrounds & Effects. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore from `refs/remotes/upstream/release`: the folder tiles, drill-in, breadcrumb, selection mode and popups of `backgrounds.js`, the `index.html` templates and controls, the `/bg` reads and the removed CSS. Delete `sillybunny-background-gallery.js`, `sillybunny-background-sections.js` and the `backgrounds` folder scope. Remove the phone column cap. Index folders stay valid. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html`, `public/style.css`, `public/css/mobile-styles.css` and six scripts and templates - a button shows an icon or a label

| Field | Value |
| --- | --- |
| File | `public/index.html` [Browser Cache and MovingUI Reset buttons, group speaker bar's three buttons, Chat History cancel, preview and clean buttons lose icons; character editor's two Add buttons lose labels and keep them as tooltip and accessible name]; `public/scripts/BulkEditOverlay.js` [All and Mutual]; `public/scripts/chat-backups.js` [Preview and Clean]; `public/scripts/openai.js` [server config's three actions]; `public/scripts/templates/dataMaidDialog.html` [Scan]; `public/scripts/extensions/expressions/settings.html` [five actions]; `public/scripts/extensions/regex/editor.html`, `public/scripts/extensions/regex/style.css` [Test Mode as a label-only toggle with a pressed fill]; `public/style.css` [speaker bar's icon-only container rule removed; short view keeps one row]; `public/css/mobile-styles.css` [speaker bar's phone grid] |
| Area | Buttons that showed an icon and a label together, outside the top bar. |
| Divergence reason | A button shows an icon or a label, not both (HIG UI Icons). Buttons outside the top bar that paired them keep the label, and the character editor's two Add buttons keep the icon, with the label as tooltip and accessible name. |
| Target seam | `BUTTON_FORMS` in `tests/support/helpers/button-forms.js` (buttons and their forms); `public/scripts/sillybunny-editor/selection-mode.js` (selection action bar); `public/css/sillybunny-character-editor.css` (square icon-only size). |
| Adapter shape | Each button keeps its id, classes, handler, `data-i18n` key and accessible name. Only the icon element or the visible label is removed, under a marker. Hidden transports and unrendered templates stay as upstream has them. |
| Protecting tests | `tests/unit/ci/sillybunny-button-forms.test.js`; `tests/unit/ci/upstream-template-compatibility.test.js` (icons removed on purpose); `tests/unit/lists/sillybunny-selection-mode.test.js`; `tests/unit/chat/group-chat-greetings-qol.test.js`; `tests/e2e/chat/composer-bar-controls.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the removed icon elements or labels in the listed files from `refs/remotes/upstream/release`: the `index.html` buttons, `BulkEditOverlay.js`, `chat-backups.js`, `openai.js`, the Data Maid, Expressions and Regex templates, and the speaker bar rules in `style.css` and `mobile-styles.css`. Update `BUTTON_FORMS` and its tests. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/power-user.js`, `public/index.html` and `src/endpoints/data-maid.js` - Font Settings with imported fonts

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`sb_fonts` default; `fontHost.save` returns the result of `saveSettings()`; `loadFontsModule()` and `normalizeFontSettings()` called from `loadPowerUserSettings`; `applyGoogleFont` hands a saved or imported font to the fonts module and keeps a no-module path for default settings; `#google_font_custom` and `#apply_google_font` handlers and `buildGoogleFontHref` removed]; `public/index.html` [Custom row and apply button removed from the Font group; Preset subtitle; `Presets` optgroup; hidden `#sb_font_import_input`]; `src/endpoints/data-maid.js` [file names starting `sb-font-` skipped in the loose-file scan unless `power_user.sb_fonts` is readable and does not name them, beside the Chat Archive exclusion] |
| Area | Customize, Appearance, Font Settings: bundled presets, imported font files, an earlier Google Fonts name. |
| Divergence reason | Font Settings is one select row of bundled presets and imported fonts, with import and removal in its menu, in place of upstream's Custom Google Fonts row. Imported files live in the account's files and in `power_user.sb_fonts`, and Data Maid leaves the files that the list names alone. |
| Target seam | `public/scripts/sillybunny-fonts.js` (loaded on demand: import and removal through `/api/files/upload` and `/api/files/delete`, `sb_fonts` normaliser, `@font-face`, naming dialog); `public/scripts/sillybunny-appearance.js` (profile select row); `public/webfonts/` (preset files). |
| Adapter shape | `power_user.google_font` stays the choice and holds a family name. `power_user.sb_fonts` lists imported files as `{ id, family, file, weight, style, format }`. A choice resolves to an imported family, else a bundled preset (a name that differs only by case or spaces is rewritten at load), else the Google stylesheet, kept only for names saved before the Custom row was removed. Default settings load no module and no font file. An import or removal that does not save the list undoes itself: it deletes no file that the list still names. |
| Protecting tests | `tests/unit/settings/sillybunny-fonts.test.js`; `tests/unit/settings/sillybunny-fonts-page.test.js`; `tests/unit/data/font-routes.test.js` (Node.js and Bun); `tests/unit/data/data-maid-fonts.test.js`; `tests/e2e/settings/font-import.e2e.js`; `tests/e2e/dialogs/dialog-header-metrics.e2e.js`; `tests/e2e/settings/frontend-performance.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's `#google_font_custom` row, `#apply_google_font` handler and `buildGoogleFontHref` from `refs/remotes/upstream/release`. Remove the `sb_fonts` default, restore `saveSettingsDebounced()` in `fontHost`, the `loadFontsModule()` and `normalizeFontSettings()` calls and the `sb-font-` skip and `savedFontFiles` in `data-maid.js`. Delete `sillybunny-fonts.js`; saved `sb_fonts` stays unread. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/power-user.js` - palette presets, contrast inks and accent profiles

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`sillybunny-theme-css.js` import; `applyAccentContrastPalette()` and `applyLandingContrastPalette()` with the `applyThemeColor()` calls to both; `syncThemeColorPickersFromState()`, `applySillyBunnyPalettePreset()` and the `.sb-theme-preset-button` click handler; `sb_accent_profiles` and `ACCENT_PROFILE_SEED_VERSION` defaults; `hasAccentProfileSeedVersion` and `normalizeAccentProfiles()` in `loadPowerUserSettings()`; `applyThemeColors()` and `getThemePaletteObject()` reading `THEME_COLOR_PROPERTIES`] |
| Area | Appearance: palette presets, accent contrast inks, surface tone, accent profiles. |
| Divergence reason | SillyBunny writes `--sb-on-accent`, `--sb-on-solid-accent`, the landing inks and `data-sb-surface-tone` from the quote and blur tint colours, offers three palette presets, and keeps accent profiles. Upstream has none of these. |
| Target seam | `public/scripts/sillybunny-theme-css.js`: `computeAccentInks()`, `computeSurfaceTone()`, `PALETTE_PRESETS`, `THEME_COLOR_PROPERTIES`, `ACCENT_PROFILE_SEED_VERSION`, `normalizeAccentProfiles()`, `getSeedAccentProfiles()`. |
| Adapter shape | The two apply functions pass the saved colours to the theme module and write the returned inks, tone and landing inks to `document.documentElement`, and do nothing when the result is `null`. `applyThemeColor()` calls both apply functions after upstream's `emitThemeUpdated()`, which stays its last upstream line. The picker, preset, `applyThemeColors()` and `getThemePaletteObject()` loops read `THEME_COLOR_PROPERTIES` and `PALETTE_PRESETS`. The load step stores the profiles and seed version that `normalizeAccentProfiles()` returns, and saves when `changed` is true. The `power_user` defaults take the seeds from `getSeedAccentProfiles()`. |
| Protecting tests | `tests/unit/settings/sillybunny-theme-css.test.js`; `tests/unit/settings/sillybunny-accent-profiles.test.js`; `tests/unit/settings/bundled-theme-text-contrast.test.js`; `tests/unit/settings/bundled-theme-message-contrast.test.js`; `tests/unit/dialogs/toast-theme-contrast.test.js`; `tests/e2e/home/home-contrast.e2e.js`; `tests/unit/settings/theme-updated-event.test.js` (one `THEME_UPDATED` for a colour change). |
| Validation | 2026-12-22: root and tests lint; `unit/settings/`; marker, ledger and source size checks. |
| Rollback path | Remove the two apply functions and their `applyThemeColor()` calls, `applySillyBunnyPalettePreset()` and its handler, `sb_accent_profiles` defaults, `hasAccentProfileSeedVersion` and normalise call; restore inline colour loops in `applyThemeColors()`, `getThemePaletteObject()` and `syncThemeColorPickersFromState()`, then drop those names from the import. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync review |
| Owner | UI overhaul integrator. |

### `public/scripts/power-user.js` - Reset Theme to Default Libadwaita Dark

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`.sb-theme-preset-reset` handler; `resetThemeToDefault()`; `THEME_RESET_DEFAULTS` import] |
| Area | Customize, Appearance: the UI Theme group's reset row. |
| Divergence reason | Reset Theme to Default Libadwaita Dark restores the theme SillyBunny ships, not an edited copy: colours, effects, an empty Custom CSS, the selected theme, Blur Strength, Shadow Width and the font choice, after a confirmation. Upstream has no such reset. |
| Target seam | `THEME_RESET_DEFAULTS` in `public/scripts/sillybunny-theme-css.js`; the row in `presentTheme()` of `public/scripts/sillybunny-appearance.js`. |
| Adapter shape | The delegated click handler opens the shared alert ("Reset Theme?", Cancel, destructive Reset). `resetThemeToDefault()` writes the frozen table into `power_user` (shipped Libadwaita Dark colours and effects, Custom CSS cleared, selected theme, Blur Strength, Shadow Width, font choice). It then calls `applyThemeColors`, `applyThemeEffects`, `applyBlurStrength`, `applyShadowWidth`, `applyCustomCSS` and `applyGoogleFont`. No new stored key. |
| Protecting tests | `tests/e2e/dialogs/custom-css-window.e2e.js`; `tests/unit/settings/sillybunny-theme-reset-defaults.test.js`; `tests/unit/settings/theme-custom-css-import.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the `.sb-theme-preset-reset` handler, `resetThemeToDefault()` and the `THEME_RESET_DEFAULTS` import in `power-user.js`, then the reset row in `presentTheme()` of `sillybunny-appearance.js`. `THEME_RESET_DEFAULTS` and its test stay if anything else reads them. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/power-user.js` and `public/index.html` - Custom CSS save state and its two confirm dialogs

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`updateThemeCssSaveState()`, `resolveGeneratedCustomCss()`, `confirmThemeCssReplace()`, `escapeHtml` import]; `public/index.html` [`#custom_css_save_state` static `title` and `aria-label`] |
| Area | Appearance Custom CSS save button state and AI wand or theme-switch dialogs. |
| Divergence reason | Upstream applies `custom_css` with no save state, AI wand confirm or theme-switch warning. Because SillyBunny stores Custom CSS inside themes, switching themes can lose unsaved edits, so the button reflects save state and both dialogs confirm first. |
| Target seam | `public/scripts/sillybunny-theme-css.js`; `public/scripts/sillybunny-appearance.js` (button placement); `public/css/sillybunny-theme.css` (saved dimming and narrow label hiding). |
| Adapter shape | `updateThemeCssSaveState()` syncs `title`, `aria-label` ("Save Custom CSS to Theme" or "Custom CSS Saved") and visible label ("Save" or "Saved") to satisfy WCAG 2.5.3. Both dialogs pass one translated string to `callGenericPopup` with explicit action buttons; the theme-switch dialog runs the theme name through `escapeHtml()`. Each hunk carries a `SillyBunny:` marker. |
| Protecting tests | `tests/unit/settings/theme-custom-css-import.test.js`; `tests/unit/settings/sillybunny-theme-css.test.js`; `tests/e2e/dialogs/custom-css-window.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore prior `callGenericPopup` strings, drop `title`, `aria-label` and `escapeHtml` additions in `power-user.js`, and restore static `#custom_css_save_state` attributes in `public/index.html`. No stored key changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Feature maintainer. |

### `public/scripts/power-user.js` - bundled theme text repair

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`SB_THEME_TEXT_REVISION` constant; repair block in `loadPowerUserSettings()` after the Libadwaita palette repair; Dark V 1.0 migration quote colour; one call after `themes = data.themes` that selects `Libadwaita Dark` for a saved `Libadwaita`]; `default/content/settings.json` [`sb_theme_text_revision` seed] |
| Area | Startup migration of saved theme text colours after the bundled themes' text colours were revised. |
| Divergence reason | SillyBunny must update the saved text colours of a bundled theme that a user applied before those colours were raised to the contrast floor. A user's colours change only when the saved theme name and all ten saved colour keys match a previous bundled version exactly. |
| Target seam | `public/scripts/sillybunny-theme-revisions.js` (`planThemeTextRepair()` and per-theme revision data, including chat and message tints); `getRenamedBundledThemeName()` in `public/scripts/sillybunny-theme-css.js`. |
| Adapter shape | Under `// SillyBunny:` markers. While `power_user.sb_theme_text_revision` is below `SB_THEME_TEXT_REVISION`, the block imports the revisions module dynamically, applies the planned colours (CSS only when it is the previous bundled CSS and the loaded theme carries the revised CSS), records the marker and saves. A failed import leaves the marker unset, so the next start retries. The Dark V 1.0 migration writes the current Libadwaita Dark quote colour. The default `settings.json` seeds the marker, so fresh installs never load the module. The rename call runs before the palette and text repairs, which find the theme by name. |
| Protecting tests | `tests/unit/settings/sillybunny-theme-revisions.test.js`; `tests/unit/settings/sillybunny-renamed-bundled-theme.test.js`; `tests/e2e/settings/sillybunny-theme-text-repair.e2e.js`; `tests/unit/settings/libadwaita-theme-migration.test.js`; `tests/unit/settings/bundled-theme-message-contrast.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `SB_THEME_TEXT_REVISION` constant and the repair block in `public/scripts/power-user.js`, restore the earlier quote colour in the Dark V 1.0 migration, remove the `sb_theme_text_revision` seed from `default/content/settings.json`, then delete `public/scripts/sillybunny-theme-revisions.js` and its tests. Colours already written and the saved `sb_theme_text_revision` key stay. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Settings and conversation integrator. |

### `public/style.css`, `public/css/mobile-styles.css`, `public/css/toggle-dependent.css` and `public/index.html` - right-nav block transports and the Import tab loading text

| Field | Value |
| --- | --- |
| File | `public/style.css` [per-type, shrink and mobile-grid rules of the right-nav block deleted; `SillyBunny:` comment where they stood]; `public/css/mobile-styles.css` [same deletion]; `public/css/toggle-dependent.css` [no-hotswap layout rule deleted]; `public/index.html` [static `#sb_character_import_loading` line deleted] |
| Area | Legacy right-nav block (`#rm_PinAndTabs`, `#CharListButtonAndHotSwaps`) and the Import tab's static loading line. |
| Divergence reason | The legacy right-nav block keeps one rule that hides its transports, so the per-type, shrink and mobile-grid rules over several sheets go. The Import tab shows the shared loading page, so its static loading line goes. |
| Target seam | `public/css/sillybunny-tabs.css` (one unconditional rule hides the right-nav pin and hot swaps as transports); `createStatusPage` in `public/scripts/sillybunny-tabs/character-panel.js` (loading page for the Import tab); `public/scripts/sillybunny-character-import.js`. |
| Adapter shape | The rules and the static loading line are deleted. The Import tab script no longer writes the loading line. Ids, handlers and stored keys are unchanged. |
| Protecting tests | `tests/e2e/mobile/mobile-character-toggle-and-panels.e2e.js`; `tests/e2e/data/character-import.e2e.js`; `tests/e2e/settings/character-shell-performance.e2e.js`; `tests/unit/data/character-import-panel.test.js`; `tests/unit/lists/characters-menu-contrast-css.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the deleted right-nav rules in `style.css`, `mobile-styles.css` and `toggle-dependent.css`, and the `#sb_character_import_loading` line in `index.html`, from `refs/remotes/upstream/release`. Remove the hiding rule in `sillybunny-tabs.css` and the loading page in `sillybunny-character-import.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/style.css` - libadwaita shell foundation

| Field | Value |
| --- | --- |
| File | `public/style.css` [`:root` variable swaps including `--sb-line-body`; checkbox rule block; `sb-chat-disclosure-in` keyframe and the reasoning reveal that plays it] |
| Area | Shell typography, status colors, controls, and chat disclosures. |
| Divergence reason | The libadwaita shell needs root-level defaults that load before fork sheets: Adwaita Sans and Mono font stacks, libadwaita dark status colours, the 1.81 display step, libadwaita check buttons, the Body line height token and a short reasoning disclosure reveal. |
| Target seam | `public/css/sillybunny-theme.css` owns layer, radius, motion and light-tone tokens; `style.css` keeps only root defaults and base control styling. |
| Adapter shape | Variable value swaps in `:root`, the checkbox rule block, and one `sb-chat-disclosure-in` keyframe with the reasoning reveal that plays it; theme part 150 plays it for OOC blocks. The status-colour, checkbox, reveal and keyframe blocks carry inline `SillyBunny` comments. |
| Protecting tests | `tests/unit/settings/ui-motion-css-compliance.test.js`; `tests/unit/ci/mobile-css-budgets.test.js`; `tests/unit/server/frontend-assets.test.js`; `tests/unit/settings/body-line-height-token.test.js` (Body line height token and its readers); `tests/e2e/editors/field-height-body-line.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the variable values, checkbox block and disclosure keyframe. Persisted themes and user CSS are unaffected. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI and shell integrator. |

### `public/style.css` - hover gating of the drawer header

| Field | Value |
| --- | --- |
| File | `public/style.css` [`.inline-drawer-header:hover` rule inside `@media (hover: hover)`] |
| Area | Settings drawers. |
| Divergence reason | A hover fill sticks after a tap on touch. SillyBunny applies the upstream `.inline-drawer-header:hover` rule only where a pointer can hover. |
| Target seam | `public/css/sillybunny-theme.css`: the `.inline-drawer-header:hover` block, which carries the SillyBunny fill. |
| Adapter shape | The upstream `.inline-drawer-header:hover` rule is wrapped in `@media (hover: hover)` under a `/* SillyBunny: */` marker. Selectors, declarations and position are unchanged, so a hover fill no longer sticks after a tap on touch. |
| Protecting tests | `tests/unit/ci/design-rule-ratchet.test.js` and `tests/unit/ci/audit-design-rules.test.js` (count); `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` and `tests/e2e/connections/sillybunny-backend-settings.e2e.js` (drawer headers). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `@media (hover: hover)` wrapper and its marker around the `.inline-drawer-header:hover` rule in `style.css`; the rule's selectors and declarations stay. The `.inline-drawer-header:hover` block in `sillybunny-theme.css` stays. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/style.css` - drop target

| Field | Value |
| --- | --- |
| File | `public/style.css` [`.dragover` rule] |
| Area | Drag-and-drop highlight. |
| Divergence reason | A drop area takes SillyBunny's 2px accent ring and 10% accent fill (`docs/DESIGN.md`, Drop Target), in place of upstream's dashed outline, brightness filter and pulse animation, so it follows the theme and does not animate. |
| Target seam | `none: permanent hook` (one CSS rule on an upstream element). The rule stays in `style.css` and reads `--sb-accent` from `public/css/sillybunny-theme.css`. |
| Adapter shape | Under a `/* SillyBunny: */` marker, `.dragover` draws a 2px inset outline at 40% accent and a 10% accent inset-shadow fill, in place of the dashed outline, the brightness filter and the pulse. The `.dragover.no_animation` rule is removed, and `dragdrop.js` still adds that class. The class contract is unchanged. |
| Protecting tests | `tests/unit/settings/libadwaita-states-css.test.js`; `tests/e2e/dialogs/window-dialogs.e2e.js` (class contract). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `style.css`, restore upstream's `.dragover` rule and its `.dragover.no_animation` rule from `refs/remotes/upstream/release`. Restore `@keyframes pulse` in `animations.css`, which the spinner entry removes. The `dragover` class contract stays. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/css/extensions-panel.css` - Extensions page action rows

| Field | Value |
| --- | --- |
| File | `public/css/extensions-panel.css` [two rules for the `.disabled` and `.warning` states of the two upstream action buttons; old header-row and notify-label rules removed] |
| Area | Customize ▸ Extensions: top action buttons and update notice switch. |
| Divergence reason | The Extensions page shows Manage extensions and Install extension as button rows made of upstream's own buttons. The `disabled` class from `script.js` and the `warning` class from `extensions.js` must still show on them. |
| Target seam | `public/scripts/sillybunny-settings-subpage.js` builds the Extensions group and adopts `#extensions_details` and `#third_party_extension_button` as button rows and `#extensions_notify_updates` as a switch row. Ids and handlers are unchanged. |
| Adapter shape | Two rules under one `SillyBunny:` marker keep the `.disabled` and `.warning` states that upstream sets on the two buttons once they are button rows. The SillyBunny rules for the old header row and the notify label are removed. |
| Protecting tests | `tests/unit/settings/sillybunny-settings-subpage.test.js`; `tests/e2e/connections/sillybunny-backend-settings.e2e.js`. |
| Validation | 2026-11-15: root and tests lint, full unit run, page specs, inventory, parity, axe and registry smoke specs of the page and the list family. |
| Rollback path | Delete the two marked rules for `#extensions_details` and `#third_party_extension_button`. They go with the button-row adoption (`adoptActionRow` in `sillybunny-settings-subpage-descriptors.js`); without it the rules match nothing. |
| Last reviewed | 2026-11-15, UI polish sweep (task 4.10). |
| Owner | UI overhaul integrator. |

### `public/css/extensions-panel.css` - built-in extension settings rows

| Field | Value |
| --- | --- |
| File | `public/css/extensions-panel.css` [three rules: adopted side-by-side rows wrap; a button moved into a row's suffix does not wrap; the empty TTS status line takes no space] |
| Area | The settings pages of built-in extensions, after the shared rows adopt their controls. |
| Divergence reason | Settings of built-in extensions are rebuilt as shared rows. Rows that upstream lays out side by side must wrap, a button in a row's suffix must keep its label on one line, and the empty TTS status line must not show as a blank strip. |
| Target seam | `normalizeExtensionSettings` and `watchExtensionSettings` in `public/scripts/sillybunny-settings-presentation.js`, reached only for containers that `isBuiltInExtensionContainer` (`public/scripts/sillybunny-settings-subpage-descriptors.js`) allows. |
| Adapter shape | Three rules, each marked `SillyBunny:`: adopted rows that upstream lays out side by side wrap; a button moved into a row's suffix does not wrap; the empty TTS status line takes no space. Third-party extension settings are never adopted. |
| Protecting tests | `tests/unit/extensions/sillybunny-extension-settings.test.js`; `tests/e2e/extensions/extension-settings-rows.e2e.js`. |
| Validation | 2026-11-14: root and tests lint, full unit run, e2e specs that name the changed classes. |
| Rollback path | Delete the three marked rules: the `.sb-subpage-detail-content` row wrap, the `.ds-row-suffix` button rule and `#tts_status:empty`. Remove them with `normalizeExtensionSettings` and `watchExtensionSettings` in `sillybunny-settings-presentation.js`. |
| Last reviewed | 2026-11-14, UI polish sweep (task 2.10). |
| Owner | UI overhaul integrator. |

### `public/css/extensions-panel.css` - extension toggle column

| Field | Value |
| --- | --- |
| File | `public/css/extensions-panel.css` [`.extensions_info .extension_toggle` `flex-basis` and `width`] |
| Area | Extension toggle column width. |
| Divergence reason | Extension cards use the shared switch, which is wider than a fixed small column. Upstream sets no width for `.extension_toggle`, so SillyBunny sizes the column to `--sb-switch-width` and the switch is not clipped. |
| Target seam | `--sb-switch-width` in `public/css/sillybunny-theme.css`. |
| Adapter shape | Under a `/* SillyBunny: */` marker, `flex-basis` and `width` of `.extensions_info .extension_toggle` read the shared switch width instead of 42px, so the switch is not clipped. |
| Protecting tests | `tests/e2e/connections/sillybunny-backend-settings.e2e.js`; `tests/e2e/extensions/extensions-row-actions.e2e.js`; `tests/unit/settings/libadwaita-states-css.test.js`. |
| Validation | 2026-11-12: the three protecting specs. |
| Rollback path | Delete the marked `.extensions_info .extension_toggle` rule. Upstream has no rule for this class: restore the file's rules from `refs/remotes/upstream/release`, and give the column a width that fits the switch. |
| Last reviewed | 2026-11-12, UI polish sweep. |
| Owner | UI overhaul integrator. |

### `public/css/mobile-styles.css` - mobile chat bar guardrails

| Field | Value |
| --- | --- |
| File | `public/css/mobile-styles.css` [`@media screen and (max-width: 768px)` block marked `SillyBunny:`, "final mobile chat-bar guardrails"] |
| Area | The phone chat bar: composer block, action and input sizes in both densities. |
| Divergence reason | On phones, the chat bar's block size, action size and input height must not fall under the pointer's target floor in either density. Upstream's compact rules shrink the input, the send form and the icons below it. |
| Target seam | Density tokens in `public/css/sillybunny-theme.css` (`--sb-density-floor`, `--sb-density-t`); `public/css/sillybunny-mobile-shell.css` (composer grid at 450px and below: `--sb-composer-columns`, `--sb-composer-rows`, `--sb-composer-areas`, `--sb-composer-row-gap`). |
| Adapter shape | The marked block sets `--bottomFormBlockSize`, `--sb-composer-action-size` and `--sb-mobile-composer-input-height` no lower than `--sb-density-floor`, in normal and compact density. Its compact rules no longer shrink the input, the left send form or the icons. |
| Protecting tests | `tests/unit/settings/density-tokens-css.test.js`; `tests/e2e/mobile/mobile-composer-spacing.e2e.js`; `tests/e2e/mobile/mobile-ios26-keyboard-layout.e2e.js`. |
| Validation | 2026-11-12: full unit run, e2e specs that name the changed classes, chat captures at 390x844 in both densities. |
| Rollback path | Delete the marked `@media screen and (max-width: 768px)` block ("final mobile chat-bar guardrails"). Keep the density tokens in `sillybunny-theme.css` and the composer grid in `sillybunny-mobile-shell.css`. Rerun `tests/unit/settings/density-tokens-css.test.js`. |
| Last reviewed | 2026-11-16, UI polish sweep (task 7.3). |
| Owner | UI overhaul integrator. |

### `public/scripts/RossAscends-mods.js` - the Characters pin only on desktop

| Field | Value |
| --- | --- |
| File | `public/scripts/RossAscends-mods.js` [`OpenNavPanels()`: the `NavLockOn` and `NavOpened` condition, plus the `LAYOUT_MOBILE_QUERY` import] |
| Area | `OpenNavPanels()`: the right panel opening on load when `NavLockOn` and `NavOpened` are `'true'`. |
| Divergence reason | Upstream opens the right panel on load when it was pinned and open. In a narrow desktop window that opens it over the phone layout. SillyBunny applies the pin above the phone layout only. |
| Target seam | `LAYOUT_MOBILE_QUERY` in `public/scripts/sillybunny-editor/breakpoints.js`; `createCharactersPinRow()` in `public/scripts/sillybunny-tabs/interface-settings-ui.js` (the pin switch). |
| Adapter shape | One import and one extra condition, `!window.matchMedia(LAYOUT_MOBILE_QUERY).matches`, under a `SillyBunny:` marker. Upstream's pin handler, `NavLockOn` and `#rm_button_panel_pin` are unchanged. The switch on Customize ▸ Interface ▸ Desktop proxies the hidden pin button. |
| Protecting tests | `tests/unit/lists/sillybunny-character-list.test.js`; `tests/e2e/settings/sillybunny-settings-consistency.e2e.js`; `tests/e2e/lists/character-list.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `LAYOUT_MOBILE_QUERY` import and the `!window.matchMedia(LAYOUT_MOBILE_QUERY).matches` term in `OpenNavPanels()`. Keep `createCharactersPinRow()` in `sillybunny-tabs/interface-settings-ui.js`; it proxies the pin button and does not read the condition. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - Interface page groups

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#DesktopSection` and `#MobileSection` drawers and the "Parser Flags" label removed, Miscellaneous subtitle shortened, each under a `<!-- SillyBunny: … -->` marker] |
| Area | Customize ▸ Interface: Desktop, Mobile, STscript Settings and Miscellaneous. |
| Divergence reason | The Interface page follows the settings page contract. It builds boxed groups in place of upstream's two nested drawers, and the two parser flags are rows of STscript Settings, so the drawers and the "Parser Flags" label would show the settings twice. Reload Chat belongs to Chat History, not Miscellaneous. |
| Target seam | `injectThemePicker()` in `public/scripts/sillybunny-tabs/interface-settings-ui.js`; the Interface, Bars & Panels and Messages entries of `SB_SETTINGS_SECTION_ORDER` in `public/scripts/sillybunny-settings-content.js`. |
| Adapter shape | The two drawers and the label are removed. The Interface page builds General, Desktop and Mobile. Bars & Panels holds Bottom Bar. The two Paper Texture storage keys stay unread. The two parser flag switches are rows of STscript Settings. Setting ids and stored keys are unchanged. |
| Protecting tests | `tests/e2e/settings/sillybunny-settings-consistency.e2e.js`; `tests/unit/settings/sillybunny-interface-rows.test.js`; `tests/unit/settings/sillybunny-settings-content.test.js` (group order, Bottom Bar); `tests/e2e/settings/page-limits.e2e.js`; `tests/unit/settings/paper-texture-retired.test.js`; `tests/audit/settings-inventory.e2e.js`. |
| Validation | 2026-12-27: settings consistency and page limits at desktop and phone widths. |
| Rollback path | Restore the Miscellaneous subtitle when returning Reload Chat. Restore the `#DesktopSection` and `#MobileSection` drawers and the "Parser Flags" label in `index.html` from `refs/remotes/upstream/release`. Remove the matching groups from `injectThemePicker()` and the Interface entry of `SB_SETTINGS_SECTION_ORDER`. |
| Last reviewed | 2026-12-27, Customize page split |
| Owner | Settings maintainer. |

### `public/index.html` - editor chrome stylesheet loads on demand

| Field | Value |
| --- | --- |
| File | `public/index.html` [head `<link data-sb-deferred-style …>` of `css/sillybunny-character-editor.css`, a SillyBunny line before `css/user.css`; upstream has no link to this sheet] |
| Area | Head stylesheets: `css/sillybunny-character-editor.css`, the editor chrome sheet. |
| Divergence reason | The editor chrome stylesheet is not needed for the first paint, so it stays out of the blocking-CSS budget. A deferred placeholder keeps its place in the cascade, and editors wait for the sheet before they show. |
| Target seam | `loadListEditorStyles()` and `holdEditorsUntilStyled()` in `public/scripts/sillybunny-editor/list-shell.js`; `loadStylesheetAsync()` in `public/scripts/dynamic-styles.js` adopts the placeholder in place, so the sheet keeps its place in the cascade before `css/user.css`. |
| Adapter shape | A `<link data-sb-deferred-style data-sb-panel-style data-sb-href="..." data-sb-media="all">` placeholder, which upstream's head lacks, sits before `css/user.css`, marked `SillyBunny:`. Its key matches `EDITOR_CHROME_STYLESHEET` and the loader lists. Every editor and window that uses the sheet waits for it before it shows. The static character and group editors stay invisible until it applies. |
| Protecting tests | `tests/e2e/editors/editor-styles-first-frame.e2e.js`; `tests/unit/editors/sillybunny-editor-styles-gate.test.js`; `tests/unit/settings/compositor-scroll-and-deferred-css.test.js`; `tests/e2e/settings/frontend-performance.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Replace the `data-sb-deferred-style` placeholder with a blocking `<link rel="stylesheet" href="css/sillybunny-character-editor.css">` at the same place. Then remove `holdEditorsUntilStyled()` and the `EDITOR_CHROME_STYLESHEET` wait in `list-shell.js` and the editors. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend performance owner. |

### `public/scripts/chats.js` - Data Bank Add menu as a sheet

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [`openAttachmentManager` → `renderButtons()`: `presentMenuAsSheet()` call on the `.actionButtonsModal` node; import; `dispose()` in the cleanup] |
| Area | The Data Bank Add menu (`.actionButtonsModal`) in `openAttachmentManager`. |
| Divergence reason | On phones the Data Bank Add menu opens as a bottom sheet, like the composer menus, in place of upstream's popover. The sheet works on upstream's own node, so its handlers and markup do not change. |
| Target seam | `presentMenuAsSheet()` in `public/scripts/sillybunny-editor/sheet-gestures.js`. |
| Adapter shape | One `presentMenuAsSheet()` call on the upstream node in `renderButtons()`. `getTrigger` returns the Add button pressed last, `close: () => modal.hide()`, and `dispose()` runs in the existing cleanup. The import and the block carry `SillyBunny:` markers. No handler, markup or Popper line changes. |
| Protecting tests | `tests/unit/dialogs/sillybunny-menu-sheet.test.js`; `tests/e2e/dialogs/window-dialogs.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `presentMenuAsSheet` import, the `addMenuTrigger` and `addMenuSheet` lines in `renderButtons()`, the `addMenuTrigger = button` assignment and the `addMenuSheet.dispose()` call. Keep `sheet-gestures.js`; other menus use it. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/group-chats.js` - group member rows and empty state

| Field | Value |
| --- | --- |
| File | `public/scripts/group-chats.js` [member row `activation: 'activate'`; "View Character Card" menu item and `openGroupMemberEditor`; `syncGroupListEmptyPage`; `createStatusPage` import] |
| Area | The member and candidate rows of the group editor and their empty and no-results state. |
| Divergence reason | Group member rows open the character on a press and have no chevron, so a row keeps its grip, switch and menu, and the menu names the press. An empty or unmatched member list shows the shared compact status page; upstream shows nothing. |
| Target seam | The shared entity row (`activation`); `createStatusPage` in `public/scripts/sillybunny-editor/status-page.js` (shared status page). |
| Adapter shape | Member rows use `activation: 'activate'` with no chevron, so a row keeps grip, switch and menu. A press and a new "View Character Card" menu item open the character through `openGroupMemberEditor`. `syncGroupListEmptyPage` puts the compact status page beside an empty list. The rows keep `:empty` and `data-empty-text`, which extensions read. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/unit/lists/sillybunny-group-list-adapters.test.js`; `tests/e2e/lists/group-editor-member-lists.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `activation: 'activate'` option, the "View Character Card" item with `openGroupMemberEditor`, `syncGroupListEmptyPage` with its calls, and the `createStatusPage` import. Keep the rows' `:empty` and `data-empty-text`; extensions read them. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/group-chats.js` - group member move items

| Field | Value |
| --- | --- |
| File | `public/scripts/group-chats.js` [`onGroupMemberMenuClick`: `reorderMenuItems` call and its own menu section; import] |
| Area | Group member row menu. |
| Divergence reason | Member rows move through the row menu. The shared reorder helper leaves out a move that cannot act, leaves out the section while a search or filter hides members, announces the new position and keeps focus on the row. |
| Target seam | `public/scripts/sillybunny-editor/reorder-menu.js`. |
| Adapter shape | `onGroupMemberMenuClick` passes the member's position in the draft order, the member filter state and the existing `runGroupMemberAction('up'/'down')` to `reorderMenuItems`. It puts the returned items in their own menu section. The import and the menu block carry `SillyBunny:` markers. |
| Protecting tests | `tests/unit/lists/sillybunny-group-list-adapters.test.js`; `tests/e2e/lists/group-editor-member-lists.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `reorderMenuItems` import, its call and the `{ items: moves }` section in `onGroupMemberMenuClick`. Keep the `up` and `down` actions of `runGroupMemberAction`, which the helper's `move` callback uses. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/group-chats.js` and `public/scripts/slash-commands.js` - group member slash commands

| Field | Value |
| --- | --- |
| File | `public/scripts/group-chats.js` [`runGroupMemberCommand`; `enqueueGroupEditSave`; `saveDraft`; `reconcileEditorDraft`; `updateGroupAvatar`]; `public/scripts/slash-commands.js` [`performGroupMemberAction`; the `runGroupMemberCommand` import] |
| Area | The `/member-up`, `/member-down`, `/member-remove`, `/member-enable` and `/member-disable` commands. |
| Divergence reason | Upstream commands change the selected group and save it. The editor of this fork keeps an explicit-save draft, so a command through the editor changed only the draft, nothing after a list click, and another group's draft after a group switch. Scripts and extensions rely on the saved change. |
| Target seam | `slash-commands.js`: `none: permanent hook` (one dispatch branch). `runGroupMemberCommand` in `group-chats.js`: `none yet` (open question: extract despite reading editor draft state `group-chats.js` owns?). |
| Adapter shape | `performGroupMemberAction` sends `up`, `down`, `remove`, `enable` and `disable` to `runGroupMemberCommand`; `view` keeps `runGroupMemberActionByChid`. The command queues behind `enqueueGroupEditSave` alongside `saveDraft`, mutates `selected_group` via `moveGroupMember` or `applyMemberAction`, lets an owning editor adopt via `reconcileEditorDraft`, saves with `editGroup(id, true, false)` (rolling back memory and draft on error), updates the list avatar and emits `GROUP_UPDATED`. `reconcileEditorDraft` merges `members`, `disabled_members` and `member_models` as one unit. |
| Protecting tests | `tests/unit/chat/group-member-draft-ownership.test.js` (list click, editor-owned group, cross-group, event); `tests/e2e/lists/group-editor-member-lists.e2e.js` (a saved reorder after a list click). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `runGroupMemberCommand`, `enqueueGroupEditSave`, the `ROSTER_KEYS` roster grouping (`member_models` included) and the branch in `performGroupMemberAction`, which then sends every action to `runGroupMemberActionByChid`. Scripts that call these commands then change only the editor draft again. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/group-chats.js` - group editor member list popout lifetime

| Field | Value |
| --- | --- |
| File | `public/scripts/group-chats.js` [`doCurMemberListPopout`; `closeMemberListPopout`; calls in `select_group_chats` and `deleteGroup`] |
| Area | The member list popout of the group editor. |
| Divergence reason | The editor keeps an explicit-save draft. Its popout lists the draft, has no Save control and stayed open after the editor closed, so a change made in it was lost on reload without a sign. The popout closes with the editor. |
| Target seam | `none: permanent hook` (lifetime edits inside an upstream function; the popout is a clone of the editor's own list, made in `group-chats.js`). |
| Adapter shape | `doCurMemberListPopout` keeps one release function and watches `#rm_group_chats_block` with an `IntersectionObserver`. `closeMemberListPopout` runs the release at once. `select_group_chats` calls it when it loads another group, `deleteGroup` when it deletes the open group, and the popout's Close control and a second press of its button call it after their fade. |
| Protecting tests | `tests/unit/lists/sillybunny-group-list-adapters.test.js` (closes on another group and when the editor leaves the screen, stays on a reload of the same group); `tests/e2e/lists/group-editor-member-lists.e2e.js` (Back, closing the Characters panel, another group; the Close control). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `closeMemberListPopout`, its three calls and the observer. Restore the two fade callbacks that remove the clone and destroy its tag menus and search. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js`, `public/scripts/a11y.js` and `public/scripts/keyboard.js` - drawer toggle on an extension's Extensions page

| Field | Value |
| --- | --- |
| File | `public/script.js` [`.inline-drawer-toggle` click handler: an early return for a drawer with `data-sb-detail-opened="true"`]; `public/scripts/a11y.js` [`buttonSelectors` and `PROSE_BUTTON_SELECTOR`: exclude `[data-sb-detail-header="controls"]`]; `public/scripts/keyboard.js` [`interactableSelectors` and `proseCoreSelectors`: exclude `[data-sb-detail-header="controls"]`] |
| Area | The drawer of an extension that the Extensions page shows as a page. |
| Divergence reason | The Extensions page keeps the body of such a drawer open and hides its toggle. A third-party extension can keep a control in the drawer header: clicks must not close the body, and the kept wrapper must not stay a nested `role="button"` or dead Tab stop. |
| Target seam | `openNamedDrawer` and `hideDrawerHeader` in `public/scripts/sillybunny-settings-presentation.js` set the attributes, strip outer button semantics and keep the header. |
| Adapter shape | The `script.js` handler returns before toggling when the clicked toggle's drawer has `data-sb-detail-opened="true"`. `a11y.js` and `keyboard.js` exclude `[data-sb-detail-header="controls"]` from `.inline-drawer-toggle` so kept headers do not regain `role="button"` or `tabindex="0"`. Each modified block carries a `SillyBunny:` comment. |
| Protecting tests | `tests/e2e/extensions/extension-settings-rows.e2e.js` (header button stays interactive, bare header has no button role or Tab stop, card stays open at 1440 and 390 px); `tests/unit/extensions/sillybunny-extension-settings.test.js` (header keeps third-party controls and hides built-in Summarize). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the early return in `script.js` and the `[data-sb-detail-header="controls"]` exclusions in `a11y.js` and `keyboard.js`. Header controls that do not stop clicks then close the card again, and kept headers regain outer button semantics. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - settings sidebar search row

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#sb-settings-search-input` inside the `#sb-settings-page` block, which SillyBunny added and upstream lacks; the input is bare, with no label wrapper or icon] |
| Area | Settings sidebar search row. |
| Divergence reason | The settings sidebar search is the shared search entry, which draws the icon and the clear button itself. The markup holds only the bare input; a label wrapper and an icon in the page would draw them twice. |
| Target seam | `public/scripts/sillybunny-editor/search-entry.js`, which wraps the bare input at startup. |
| Adapter shape | The input `#sb-settings-search-input` keeps its id and listeners. It is bare, with no label wrapper or icon, because the search entry component builds them. |
| Protecting tests | `tests/e2e/connections/sillybunny-backend-settings.e2e.js`; `tests/foundation/shared-ui.e2e.js`; `tests/unit/settings/sillybunny-search-entry.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the marked comment. To go back to hand-made markup, restore a label wrapper and icon around `#sb-settings-search-input` and stop adopting the input with `search-entry.js` in `sillybunny-tabs.js`. Keep the id; the settings search reads it. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - settings sidebar Close

| Field | Value |
| --- | --- |
| File | `public/index.html` [`<button id="sb-settings-sidebar-close">` after the search toggle in `#sb-settings-sidebar-header` of the added `#sb-settings-page` block] |
| Area | Settings sidebar header: a second Close button, shown only in the phone layout. |
| Divergence reason | On a phone, the content header that holds `#sb-settings-close` is off screen and inert while the sidebar shows. The sidebar header has its own Close button, hidden above the phone width, so the visible page can be closed. |
| Target seam | `initSettingsPageClose()` in `public/scripts/sillybunny-tabs.js`, which binds it to the same `closeSettingsPage()` as `#sb-settings-close`. |
| Adapter shape | One marked `<button id="sb-settings-sidebar-close">` after the search toggle in `#sb-settings-sidebar-header` of the `#sb-settings-page` block, which is SillyBunny's. `#sb-settings-close` stays in the content header. The new button is `display: none` above the phone width. |
| Protecting tests | `tests/e2e/dialogs/sillybunny-overlays.e2e.js` ("Settings Close"). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the marked `#sb-settings-sidebar-close` button, its binding in `initSettingsPageClose()` and its rules in `sillybunny-tabs.css`. `#sb-settings-close` stays. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Frontend identity, localization, and static boot assets

| Field | Value |
| --- | --- |
| File | `public/locales/*.json` [header-case keys beside sentence-case upstream keys; 80 inherited repeated keys (81 repeat lines) deduplicated in `public/locales/ru-ru.json` keeping the active last value; the `Loading Chat` value has no ellipsis in all 16 locales]; `public/img/**` [logo, app and PWA icons]; `public/*.ico` [`favicon.ico`, `st.ico`, `st-launcher.ico`]; `public/login.html`, `public/index.html` [favicon links; font links with `?v=` keys]; `public/manifest.json` [one `maskable` 512 entry]; `public/global.d.ts`; `public/lib/polyfill.js`; `public/webfonts/**` [Adwaita Sans and Mono; preset fonts]; `src/frontend-assets.js` [font preload and rewrite paths] |
| Area | Branding, localization, login, PWA metadata, compatibility, and static assets. Favicon, app icons and PWA icons. |
| Divergence reason | SillyBunny replaces product identity and translated copy, removes duplicate keys in `ru-ru.json`, adds fork provider assets, and aligns browser and PWA boot metadata. It ships Adwaita Sans and Adwaita Mono (OFL, licences alongside) in place of Figtree, and the preset fonts. |
| Target seam | Static assets and locale catalogs; no runtime seam. Icon masters in `assets-src/art/master/logo/` are listed in `assets-src/art/art-manifest.json`. `node scripts/art/cli.js derive --write` makes the icon and ICO files from them; `prove` checks them byte for byte. |
| Adapter shape | Keep upstream locale keys, manifest structure, icon dimensions and browser compatibility contracts. Font preload and rewrite paths in `public/index.html` and `src/frontend-assets.js` match `public/webfonts/`. When font bytes change, change the `?v=` key on every URL in that family's `stylesheet.css`, then run `npm run stamp:css` for its links. Adwaita Mono files are WOFF2 subsets of GNOME `adwaita-fonts-50.0` (`https://download.gnome.org/sources/adwaita-fonts/50/adwaita-fonts-50.0.tar.xz`, SHA-256 `4c927fbfeec1c503801ba510c2c94e0054c82c522cf7ba0d3be5d4d41fcf5c86`, `mono/AdwaitaMono-{Regular,Bold,Italic,BoldItalic}.ttf`), made with fontTools 4.67.0 `pyftsubset --unicodes=<the face's unicode-range> --layout-features=* --name-IDs=* --name-languages=* --notdef-outline --flavor=woff2`. Favicon links of `index.html` and `login.html` are `img/sillybunny/logo-{16,32,48,64}.png` with no SVG link; the login logo is `img/sillybunny/logo.svg`. `favicon.ico`, `st.ico` and `st-launcher.ico` (same bytes; PNG entries at 16, 24, 32, 48, 64, 128 and 256), `img/logo.png`, `img/icon-*` and `img/apple-icon-*` keep their names and sizes. `manifest.json` has one `maskable` 512 entry, `img/sillybunny/maskable-512.png`. Never write these files by hand: change an approved SVG or a fix file and run the art tool. Eight unused images are removed (the four bunny frames, `sillybunny-bunny.gif`, `sillybunny-guide-bunny.png`, `sillybunny-guide-assistant-portrait.png`, `sillybunny-badge.svg`). `img/sillybunny-pixel-logo.png`, `-og.png` and `img/sillybunny-badge.png` stay, because saved chats store them as `force_avatar`. The preset fonts Inter, JetBrains Mono, Roboto, Public Sans and Source Serif 4 (SIL OFL 1.1, each upstream licence file beside its fonts; Source Serif 4 carries the Reserved Font Name "Source") are unmodified upstream files, never subset, converted or re-saved: Inter v4.1 `web/InterVariable{,-Italic}.woff2`, JetBrains Mono v2.304 `fonts/variable/JetBrainsMono{,-Italic}[wght].ttf`, Roboto v3.016 `web/split/Roboto{,-Italic}[wdth,wght].ttf`, Public Sans v2.001 `fonts/variable/PublicSans{,-Italic}[wght].ttf`, Source Serif 4 4.005R `WOFF2/VAR/SourceSerif4Variable-{Roman,Italic}.ttf.woff2`. Only brackets and commas are removed from file names. Each `stylesheet.css` declares the exact family name and the weight range from the font's `fvar` table. `index.html` does not link the preset fonts; a preset's sheet loads only when chosen. A header-case key with the same value sits beside its sentence-case upstream key in each locale that has it. No upstream key is renamed or removed. `ru-ru.json` keeps each key once, with the value of upstream's last copy. At a sync, remove repeats that return and confirm each deduplicated key still exists. |
| Protecting tests | `tests/unit/server/frontend-assets.test.js`; `tests/unit/ci/locale-validators.test.js`; `tests/unit/server/webfonts-format.test.js` (WOFF2 and TTF signatures, URLs resolve, licence file per preset, family names, `?v=` keys); `tests/e2e/settings/webfonts-load.e2e.js` (every face loads through `FontFace`); `scripts/art/test/` (`npm test --prefix scripts/art`: icon files derived again from the masters); `tests/unit/art/sillybunny-art-manifest.test.js` (every icon has the size of its grid); `tests/unit/server/frontend-asset-middleware.test.js`; `tests/unit/ci/frontend-contract-audit.test.js` (every file the pages name exists); `tests/unit/chat/sillybunny-saved-chat-images.test.js` (the three kept images exist). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore individual assets or translations without changing persisted data. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI and localization integrator. |

### `public/script.js` - system avatar

| Field | Value |
| --- | --- |
| File | `public/script.js` [`export const system_avatar`] |
| Area | Frontend identity and chat message avatars. |
| Divergence reason | SillyBunny must show its own logo as the avatar of `/sys`, tool-call and system messages, where upstream uses `img/five.png`. |
| Target seam | `none: permanent hook` (one constant). The logo files are derived from the masters in `assets-src/art/master/logo/` by `node scripts/art/cli.js derive --write`. |
| Adapter shape | `export const system_avatar = 'img/sillybunny/logo-64.png';` under one `// SillyBunny:` marker, as a `const`. `getSillyBunnyFrontendIconSrc`, `window.SillyBunnyFrontendIcon` and `data-sb-frontend-icon` are gone. No script sets the favicon: the links are static in `index.html` and `login.html`. `public/scripts/sillybunny-retired-keys.js` removes the retired `sb-frontend-icon` key from browsers. `system_avatar` is saved as `force_avatar`, so `img/sillybunny-pixel-logo.png`, `img/sillybunny-pixel-logo-og.png` and `img/sillybunny-badge.png` stay in `public/img/`. |
| Protecting tests | `tests/unit/ci/__snapshots__/script-export-surface.test.js.snap` (export names); `tests/unit/chat/sillybunny-saved-chat-images.test.js`; `tests/unit/settings/sillybunny-retired-keys.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Set `system_avatar` in `public/script.js` back to upstream's `img/five.png`. Keep `img/sillybunny/logo-64.png` and the older `img/sillybunny-pixel-logo.png`, `img/sillybunny-pixel-logo-og.png` and `img/sillybunny-badge.png` in `public/img/`, because saved messages keep their `force_avatar` path. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI and localization integrator. |

### `public/login.html`, `public/css/login.css`, `public/scripts/login.js` and `public/scripts/a11y.js` - login page

| Field | Value |
| --- | --- |
| File | `public/css/login.css` [self-contained tokens under `body.login`, copied from the Libadwaita and Libadwaita Light themes, `prefers-color-scheme` picks the tone; Alert-tier dialog, illustration slot, user grid, fields, buttons, hover, coarse-pointer, reduced-motion and forced-colours rules; sky tokens `--sb-login-sky-top` and `--sb-login-sky-bottom` per tone; slot `linear-gradient`, `contain: size`, `align-items: flex-start`; banner height `min(30dvh, 10.5rem)`; `--sb-focus-ring` at 80% of Accent; `#loginArt[data-sb-art-fit='smooth'] .sbPixelArt`; column block with the 48rem dialog, `minmax(0, 17rem)` column, 24rem slot and centred form]; `public/login.html` [`#loginArt` slot, a decorative placeholder registered as `login-both`, hidden from assistive technology; Login and Send as `menu_button_primary`; `#errorMessage` with `role="alert"`, present and empty; stylesheet keys, see the "stylesheet cache keys" entry]; `public/scripts/login.js` [each `.userSelect` card, and `#loginButton`, `#sendRecovery` and `#cancelRecovery`, `role="button"`, `tabindex="0"`, Enter and Space run its click handler (`makeKeyboardButton()`), the card named by its visible text, avatars `alt=""`; dynamic `import()` of `sillybunny-login-art.js` with a `catch`, and `mountLoginArt()` on `#loginArt`; for `performLogin()`, see the "an account that was signed out" entry]; `public/scripts/a11y.js` [no list roles on `#userList` and its cards, which overwrote the button role] |
| Area | The login page. |
| Divergence reason | The login page follows the Libadwaita design in the system colour scheme and shows the mascot picture beside or above the form. Each account card is a button that Tab, Enter and Space operate, and a failed login is announced. Upstream's page does none of this. |
| Target seam | `login.css`'s own tokens (the page loads `style.css`, not `sillybunny-theme.css`); `createArtPlaceholder()` and the `login-{column,banner}-{day,night}` rows of `PIXEL_ART` in `public/scripts/sillybunny-home/art-sources.js`; `public/scripts/sillybunny-login-art.js`, taking `createPixelFigure`, `sizePixelFigure`, `largestStepThatFits` and `watchPixelScale` from `public/scripts/sillybunny-home/pixel-art.js`. |
| Adapter shape | Marked hunks in the four files. Every upstream id, field and handler is kept. `login.js` holds the dynamic `import()` with a `catch` and one call under one `// SillyBunny:` marker, so a failed load or a throw while the art starts only logs a warning and the art is never on the path of the form. The logic stays in `sillybunny-login-art.js`. |
| Protecting tests | `tests/e2e/server/login-keyboard.e2e.js`; `tests/e2e/art/login-art.e2e.js`; `tests/unit/art/sillybunny-login-art.test.js`; `tests/unit/server/login-page.test.js`; `tests/unit/settings/density-tokens-css.test.js`; `tests/audit/surface-audit.e2e.js` (the `home.login` surface). |
| Validation | 2026-12-11: root and `tests/` lint, full unit run, budgets, `tests/e2e/server/login-keyboard.e2e.js` in Chromium, `home.login` audit, focus ring at 80% of Accent (`9a93e5ac0`). |
| Rollback path | Restore `login.html`, `login.css` and `login.js` from `refs/remotes/upstream/release`. In `a11y.js`, add `#userList` and `#userList .userSelect` back to the list selectors. Delete `sillybunny-login-art.js` and the `login-*` rows of `PIXEL_ART`, with their tests. |
| Last reviewed | 2026-12-14, startup module budget reclaim. |
| Owner | UI overhaul integrator. |

### `public/style.css`, `public/css/login.css` and `public/login.html` - logo rendering

| Field | Value |
| --- | --- |
| File | `public/style.css` [`img[src*="img/sillybunny/logo-"]` rule]; `public/css/login.css` [`body.login .logo` rule]; `public/login.html` [favicon block; `login.css` key; logo path] |
| Area | Frontend identity and login. |
| Divergence reason | SillyBunny must draw its new logo files without distortion in system-message avatars and on the login page. They need `object-fit: contain` like the old pixel logo, and the vector login logo must not use `image-rendering: pixelated`. The login page also links the new files as favicons. |
| Target seam | `none: permanent hook` (static markup and one CSS rule). |
| Adapter shape | `style.css` gives the new logo files `object-fit: contain` and keeps the old `img[src*="sillybunny-pixel-logo"]` selector in the same rule, so saved narrator avatars look as before. `login.css` sets no `image-rendering: pixelated` on `.logo`, because the login logo is a vector. `login.html` carries the favicon block, the `login.css` key (the service worker answers `/css/` stale-while-revalidate) and the logo path, each under a `<!-- SillyBunny: -->` marker. |
| Protecting tests | None dedicated: no test reads the `style.css` selector or the `login.css` rule. `tests/unit/ci/frontend-contract-audit.test.js` only checks that the files the pages name exist. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the logo-file selector from the `object-fit` rule in `public/style.css`; the old `sillybunny-pixel-logo` selector stays. Put `image-rendering: pixelated` back on `body.login .logo` in `public/css/login.css`. In `public/login.html`, restore the earlier favicon block and the pixel logo path, and run `npm run stamp:css`. No saved data changes; the older logo files stay in `public/img/` for saved chats. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI and localization integrator. |

### Upstream CSS surfaces and compatibility styling

| Field | Value |
| --- | --- |
| File | Modified upstream-origin files under `public/css/` not named by a narrower active entry. |
| Area | Shell integration, dialogs, tags, extensions, streaming, accessibility, and responsive styling. |
| Divergence reason | SillyBunny adapts upstream surfaces to the fork shell, theme tokens, mobile viewport, and WebKit and accessibility requirements. |
| Target seam | Fork stylesheets and scoped `sb-*` and feature selectors; upstream sheets retain only necessary compatibility overrides. |
| Adapter shape | Keep overrides selector-scoped, token-aware, prefixed for supported WebKit properties, and covered by motion and budget ratchets. |
| Protecting tests | `tests/unit/ci/mobile-css-budgets.test.js`; `tests/unit/settings/ui-motion-css-compliance.test.js`; frontend budgets; desktop and mobile smoke. |
| Validation | `npm run check:frontend-budgets`, `npm run build:frontend`, focused CSS tests, WebKit prefix scan. |
| Rollback path | Remove scoped fork overrides per surface while retaining upstream base styles and user CSS. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | UI and mobile shell integrator. |

### Core browser runtime, settings, and templates

| Field | Value |
| --- | --- |
| File | Modified upstream-origin files directly under `public/scripts/`, `public/scripts/templates/`, `public/scripts/macros/`, `public/scripts/slash-commands/` and `public/scripts/autocomplete/` not named by a narrower active entry. |
| Area | Browser runtime, settings, prompt assembly, macros, commands, chat UI, storage, and templates. |
| Divergence reason | SillyBunny integrates fork shell, Conversation Mode, provider compatibility, accessibility, persistence safeguards, and prompt behaviour through existing upstream browser APIs. |
| Target seam | Fork lifecycle modules, `public/scripts/sillybunny-conversation/`, storage utilities, and feature-specific helpers. |
| Adapter shape | Preserve upstream exports and persisted schemas. Keep fork behaviour behind imports, narrow hooks, templates or compatibility helpers. |
| Protecting tests | Full browser unit suite; macro E2E suite; Conversation tests; settings and preset tests; frontend budgets. |
| Validation | `npm run lint`, full unit suite, `npm run build:frontend`, Chromium E2E. |
| Rollback path | Remove feature adapters independently while preserving upstream settings, character, chat, preset and macro formats. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Browser runtime integrator. |

### Built-in extension adapters

| Field | Value |
| --- | --- |
| File | Modified upstream-origin files under `public/scripts/extensions/` not named by a narrower active entry, including caption, connection manager, expressions, memory, Stable Diffusion, translation, TTS and vectors. |
| Area | Extension boot, provider integration, settings UI, media, memory, speech, and vector storage. |
| Divergence reason | SillyBunny connects built-in extensions to fork agents, profiles, shell behaviour, providers and Conversation Mode without changing extension manifests or persisted settings incompatibly. |
| Target seam | Feature-local extension helpers and fork-owned integration modules. |
| Adapter shape | Preserve extension IDs, settings keys, provider request contracts and upstream activation behaviour. Keep fork hooks narrow. |
| Protecting tests | Extension boot, ICA, connection-profile, TTS, vectors, translation, memory and image-generation unit coverage; browser smoke. |
| Validation | Full unit suite, root lint, frontend build and budgets, release E2E. |
| Rollback path | Disable or remove each integration hook independently while retaining extension settings and manifests. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Extension integrator. |

### Server endpoints and persisted-data adapters

| Field | Value |
| --- | --- |
| File | Modified upstream-origin files under `src/endpoints/` not named by a narrower active entry. |
| Area | Accounts, settings, secrets, chats, groups, characters, media, providers, extensions, presets, tokenizers, and maintenance routes. |
| Divergence reason | SillyBunny adds fork providers, shell and Conversation integrations, hardening, and compatibility behaviour while retaining upstream route and storage contracts. |
| Target seam | Endpoint-local helpers, `src/endpoints/conversation-*`, request filters, and provider adapters. |
| Adapter shape | Preserve request and response shapes and upstream on-disk schemas. Validate at route boundaries and delegate fork logic to side-effect-free helpers. |
| Protecting tests | Full endpoint and unit suite; request-filter and backup hardening tests; character, settings and provider tests; Node and Bun startup smoke. |
| Validation | Full unit suite, root lint, Node syntax checks, Node and Bun server smoke, release E2E. |
| Rollback path | Revert endpoint adapters by area without rewriting user data or removing migration paths. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Server and data compatibility integrator. |

### Server core, middleware, parsers, and vector backends

| Field | Value |
| --- | --- |
| File | Modified upstream-origin files directly under `src/`, plus `src/middleware/**`, `src/git/**`, `src/png/**`, `src/validator/**` and `src/vectors/**`, not named by a narrower active entry. |
| Area | Server lifecycle, configuration, auth, plugins, parsing, archives, Git, images, prompt conversion, and vector providers. |
| Divergence reason | SillyBunny adds runtime parity, fork configuration, security checks, card compatibility, plugin behaviour and provider support around upstream server contracts. |
| Target seam | `src/runtime.js`, server lifecycle helpers, path containment, middleware helpers, and provider-specific modules. |
| Adapter shape | Keep startup ordering and public APIs stable. Use guarded runtime detection and shared validation and security helpers. |
| Protecting tests | Server supervisor and runtime, path containment, card and parser, prompt converter, request filter, plugin, image and vector tests. |
| Validation | Full unit suite, root lint, Node syntax checks, Node and Bun initialisation and startup smoke. |
| Rollback path | Revert helpers per subsystem while preserving configuration, plugin, character-card and vector data compatibility. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Server runtime integrator. |

### simple-git named imports

| Field | Value |
| --- | --- |
| File | `plugins.js` [import of `simpleGit as git`]; `src/plugin-loader.js` [`simpleGit: git` destructured from the dynamic `import('simple-git')` in `updatePlugins()`]; `src/endpoints/extensions.js` [import]; `src/git/client.js` [import] |
| Area | Git integration for server plugins, extensions and the git backend client. |
| Divergence reason | SillyBunny must import simple-git by its named `simpleGit` export, because simple-git 4 removes the default export. The named export exists since 3.10, so the change also works on 3.x. |
| Target seam | None; the import statement is the whole divergence. |
| Adapter shape | Each file takes the named `simpleGit` export in place of the default export and keeps its local name: `git` in `plugins.js` and `src/plugin-loader.js`, `simpleGit` in the others. |
| Protecting tests | `tests/unit/extensions/plugin-loader.test.js` (mocks the named export); `tests/unit/extensions/extensions-discover.test.js` (loads `src/endpoints/extensions.js` and `src/git/client.js` without mocks). No test loads `plugins.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the default import in each file: `import { default as git, CheckRepoActions } from 'simple-git'` in `plugins.js`, `{ default: git, CheckRepoActions }` in the dynamic import of `src/plugin-loader.js`, `import { CheckRepoActions, default as simpleGit } from 'simple-git'` in `src/endpoints/extensions.js`, and `import simpleGit from 'simple-git'` in `src/git/client.js`. Do this only on simple-git 3. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### Startup build cache, memoized version info, and Node V8 compile cache

| Field | Value |
| --- | --- |
| File | `server.js` [`enableNodeCompileCache()` before the dynamic import of `src/server-supervisor.js`]; `src/server-main.js` [`flushNodeCompileCache()` after listen; `headersTimeout`, `keepAliveTimeout`; cached `sessionTimeout`; cached `shouldServeFrontendAssets()`]; `src/util.js` [re-export of `getVersion()` and `invalidateVersionCache()`; `MemoryLimitedMap` LRU; compile-cache re-export]; `webpack.config.js` [package versions from JSON; memoized cache metadata; `cache: false`; in-process minimizer on Android]; `src/middleware/webpack-serve.js` [`/lib.js` fast path; dynamic `webpack` import]; `start.sh`, `Start.bat`, `Start-Node.bat` [default `NODE_COMPILE_CACHE`] |
| Area | Startup latency: lazy webpack build, git version lookup, LRU cache, keep-alive timeouts, Node V8 compile cache. |
| Divergence reason | Upstream imports webpack eagerly, spawns up to six sequential `simple-git` and `command-exists` processes on every cold boot and `getVersion()` call, and leaves Node V8 bytecode caching off. SillyBunny defers webpack to cache misses, memoizes git metadata, makes `MemoryLimitedMap` an O(1) LRU, and enables the V8 compile cache across launchers. |
| Target seam | `src/node-compile-cache.js` (compile cache enable and flush); `webpack.config.js` and `src/middleware/webpack-serve.js` (lazy webpack, Android in-process minimizer); `src/version-info.js` (memoized `getVersion()`, `invalidateVersionCache()`); `src/util.js` (`MemoryLimitedMap`). |
| Adapter shape | `server.js` calls `enableNodeCompileCache()` before the dynamic import of `src/server-supervisor.js`. `src/server-main.js` calls `flushNodeCompileCache()` after listen, sets `headersTimeout = 66_000` and `keepAliveTimeout = 65_000`, caches `sessionTimeout` in the Bun middleware setup and caches `shouldServeFrontendAssets()`. `src/middleware/webpack-serve.js` returns early when `req.path !== '/lib.js'` and imports `webpack` dynamically only on bundle cache misses. `webpack.config.js` reads package versions from JSON, memoizes cache metadata per process, sets `cache: false`, and runs the minimizer in-process (`parallel: false`) on Android APK and Termux, for both `minimizer-webpack-plugin` and `terser-webpack-plugin`; the plugin default stays elsewhere. `src/util.js` re-exports `getVersion()` and `invalidateVersionCache()` from `src/version-info.js`, makes `MemoryLimitedMap` an O(1) `Map`-ordered LRU, and re-exports the compile-cache helpers. `start.sh`, `Start.bat` and `Start-Node.bat` export the default `NODE_COMPILE_CACHE` before Node.js starts. On POSIX, `start.sh` and `enableNodeCompileCache()` use an environment `NODE_COMPILE_CACHE` only when the current user owns the directory and group and others cannot write to it; otherwise they use the default directory, created with mode `0700`. On Windows, `enableNodeCompileCache()` uses only the default directory and warns once about any other value; the batch launchers clear an external value before any Node.js process starts. |
| Protecting tests | `tests/unit/server/startup-webpack-and-compile-cache.test.js`; `tests/unit/connections/prompt-caching.test.js`; `tests/unit/server/util-pure.test.js`; `tests/unit/server/util.test.js`; `tests/unit/server/frontend-assets.test.js`; `tests/unit/server/sillybunny-launcher-smol.test.js`; `tests/unit/data/thumbnails-endpoint.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in the eight files above, delete `src/version-info.js`, `src/node-compile-cache.js` and `tests/unit/server/startup-webpack-and-compile-cache.test.js`, and restore eager `webpack` and upstream `simple-git` `getVersion()` calls. No user data changes. The `node_modules/.cache/sillybunny-v8` cache is regenerable and safe to delete. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### simple-git environment in the Android app

| Field | Value |
| --- | --- |
| File | `plugins.js` [`git(pluginPath, getAndroidAppGitOptions())` in the update loop]; `src/plugin-loader.js` [same call in `updatePlugins()`]; `src/endpoints/extensions.js` [`getAndroidAppGitOptions()` spread into `OPTIONS`]; `src/git/client.js` [`simpleGit(getAndroidAppGitOptions())` in the `SimpleGitClient` constructor]; each file also carries the import |
| Area | Git in the Android app: plugin updates, extensions, git backend client. |
| Divergence reason | The Android app gives git its paths, CA bundle and identity only through `GIT_*` variables, and simple-git 4 removes every inherited `GIT_*` variable that `allowEnvironment` does not name. Git in the app then cannot find its helpers, verify https or commit, so Server Tools, extension and plugin updates fail. |
| Target seam | `getAndroidAppGitOptions()` in `src/android-app-gate.js`. |
| Adapter shape | Each file imports `getAndroidAppGitOptions()` and passes its result to simple-git, as listed under File. Outside the Android app it returns an empty object, so these calls keep simple-git's environment guard as upstream does. |
| Protecting tests | `tests/unit/android/android-app-git-environment.test.js` (the `allowEnvironment` option at each simple-git call site, in and outside app mode); `tests/unit/android/android-app-gate.test.js` (with the real simple-git and git, inherited git variables reach git only in app mode). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `getAndroidAppGitOptions` import and its use in each file: `git(pluginPath)` in `plugins.js` and `src/plugin-loader.js`, `Object.freeze({ timeout: { block: 5 * 60 * 1000 } })` in `src/endpoints/extensions.js`, `simpleGit()` in `src/git/client.js`. In the Android app, git then loses its exec path, CA bundle and identity, so fetches, clones and pulls over https fail there. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Runtime and release integrator. |

### Upstream test harness and dependency metadata

| Field | Value |
| --- | --- |
| File | Modified upstream-origin files under `tests/`, including frontend macro E2E fixtures, Jest and Playwright configuration, package metadata, request-filter utilities, and inherited smoke tests. |
| Area | Test infrastructure and release validation. |
| Divergence reason | SillyBunny extends inherited coverage for fork routes, direct-app and account-login startup, Node and Bun parity, frontend behaviour, and release browser validation. |
| Target seam | `tests/` helpers and configuration only. |
| Adapter shape | Preserve upstream test semantics where applicable. Parameterise base URLs and startup modes rather than hardcoding local state. |
| Protecting tests | The full Jest and Playwright suites themselves. |
| Validation | `npm run test:unit`, focused changed-test lint, serial Chromium E2E. |
| Rollback path | Revert fork fixtures and config independently from production code, retaining tests that protect shipped compatibility. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Test and release integrator. |

### Data Bank Window redesign

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [lazy `data-bank-dialog.js` import when `openAttachmentManager()` runs; `frameDataBankManager()` in `onOpening`, given the saved sort field and order; `loadDataBankStyles()` awaited before `callGenericPopup()`; `decorateDataBankRow()`]; `public/scripts/extensions/attachments/manager.html` [marked hunks]; `public/scripts/extensions/attachments/style.css` [scoped `.sb-data-bank-window [hidden]` rule] |
| Area | Data Bank attachment manager presentation and row actions. |
| Divergence reason | Upstream shows the Data Bank as a popup with its own toolbar and fixed layout. SillyBunny frames the same manager as a Window with shared search, sort and row menus, while the original controls, IDs and drop target stay in place. |
| Target seam | `public/scripts/sillybunny-editor/adapters/data-bank-dialog.js`. |
| Adapter shape | Keep source inputs, attachment IDs, scopes, render functions, existing action nodes and callbacks. Pass the saved sort to the adapter, which selects it in the adopted select. Load the entity list sheet before row construction; a load failure still opens the Window. Forward shared menu actions to original controls, keep the `.popup` drop target, and frame the manager as a Window. Rows use shared entity-row classes, while Bulk Edit clicks the hidden `.bulkAction*` buttons. Scope `[hidden]` because the popup sits outside the dialog host. |
| Protecting tests | `tests/e2e/dialogs/window-dialogs.e2e.js` (search, sort, Close, keyboard, bulk, drop, overflow actions); `tests/e2e/dialogs/dialog-opening-layout.e2e.js` (opening size); `tests/unit/dialogs/data-bank-dialog-adapter.test.js` (source validation, forwarding, sort, keyboard, sheet loader, Bulk Edit); `tests/e2e/lists/tag-manager.e2e.js`; `tests/e2e/lists/character-folders.e2e.js`; `tests/e2e/dialogs/sillybunny-overlays.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-frame.e2e.js`; `tests/e2e/dialogs/sillybunny-dialog-tiers.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`. |
| Validation | 2026-12-22: `data-bank-dialog-adapter` unit test, root lint and frontend budgets. |
| Rollback path | In `public/scripts/chats.js`, remove the `frameDataBankManager()`, `decorateDataBankRow()` and `loadDataBankStyles()` calls and their import. Revert the marked hunks in `manager.html` and `style.css` of the attachments extension. Drop `tests/unit/dialogs/data-bank-dialog-adapter.test.js` and the Data Bank cases in `tests/e2e/dialogs/window-dialogs.e2e.js`. |
| Last reviewed | 2026-12-22, PR #1202 review fixes. |
| Owner | UI overhaul integrator. |

### `public/style.css` - Home stylesheet import

| Field | Value |
| --- | --- |
| File | `public/style.css` [`@import url(css/sillybunny-home.css?v=…)` in place of the `welcome.css` import] |
| Area | Home state, Home layout and shell width. |
| Divergence reason | SillyBunny must load all Home styles from `sillybunny-home.css` in place of upstream's `welcome.css`, because its Home screen has its own state, shell width, art panels and Recent Chats layout. `welcome.css` stays on disk, unreferenced. |
| Target seam | `public/css/sillybunny-home.css` (all Home rules: state, shell width, bottom gap, one-column layout, Recent Chats, art panels, hero, and two rules carried from `welcome.css`: `#chat .mes[type="assistant_message"] .mes_button` and `.welcomeForkNotice*`); `public/scripts/sillybunny-home-state.js` (`#sheld[data-sb-home='on']`). |
| Adapter shape | The `welcome.css` import is replaced by one `@import url(css/sillybunny-home.css?v=…)` line under one `/* SillyBunny: */` marker. `public/css/welcome.css` stays on disk, unreferenced. `style.css` carries no `?v=` key; the stamp keys its imports, `sillybunny-home.css` among them. The Home shell width is `min(max(1120px, var(--sheldWidth)), 100dvw - 32px)`, and the top bar keeps its chat width while Home is shown. |
| Protecting tests | `tests/unit/home/sillybunny-home-state.test.js`; `tests/e2e/home/home-state.e2e.js` (composer hidden on Home, top-bar box equal on Home and in a chat); `tests/e2e/home/home-layout.e2e.js` (shell width, one column, header, tiles, bottom gap); `tests/unit/home/sillybunny-home-stylesheet-guard.test.js`; `tests/unit/mobile/side-panel.test.js`; `tests/e2e/mobile/side-panel-engine.e2e.js`; `tests/e2e/art/art-panels.e2e.js`; `tests/e2e/art/art-pixel-evenness.e2e.js`; `tests/e2e/art/home-hero-art.e2e.js`; `tests/unit/art/sillybunny-home-art-layout.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Put the upstream `welcome.css` import back in `public/style.css` in place of the `sillybunny-home.css` import, and run `npm run stamp:css`. Revert it together with the Home skeleton adapter, because only `sillybunny-home.css` styles the Home markup. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/welcome-screen.js` - Home recent chats that failed to load

| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js` [`getRecentChats()` takes an `onRequestFailed` callback; `openWelcomeScreen()` and `sendWelcomePanel()` pass `failed` to the template and `retryRecentChats` to `mountHome()`; the `sillybunnyHome.html` key] |
| Area | Home's Recent Chats: failed requests, empty lists and chats without messages. |
| Divergence reason | Upstream's request for the recent chats returns no chats both when the list is empty and when the request fails, so Home would say the user has no chats. SillyBunny tells the two apart and shows an error page with Try Again. |
| Target seam | `mountHome()` in `public/scripts/sillybunny-home/mount.js` (error status page `status.home.recent-failed` with Try Again); `public/scripts/templates/sillybunnyHome.html`. |
| Adapter shape | Marked hunks. Upstream's request and its empty result are unchanged. `failed` is set only when the request failed and no chat is listed. The Home template has upstream's `is_empty` branch for a chat file without messages (#6484), and its key changes with the markup. |
| Protecting tests | `tests/e2e/home/home-layout.e2e.js` (failed state); `tests/e2e/home/home-windows.e2e.js`; `tests/audit/surface-audit.e2e.js` (the `status.home.recent-failed` surface).; `tests/frontend/EmptyChat.e2e.js` (the preview in the chat files and in Recent Chats). |
| Validation | 2026-12-21: `EmptyChat`, `home-layout` and `home-windows` pass; root and tests lint. |
| Rollback path | Remove the `onRequestFailed` parameter and its call in `getRecentChats()`, the `recentChatsFailed` variable, the `failed` option of `sendWelcomePanel()` and `buildWelcomeTemplateData()`, and `retryRecentChats`. Remove the `failed` state from `mountHome()` and the template. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.1 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/welcome-screen.js` - Home skeleton adapter and mode switcher resume

| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js` [import of `sillybunny-home/`; template path and `?v=` key; `getWelcomePanelMode()`, `setWelcomePanelMode()`, `buildWelcomeTemplateData()`; `mountHome()` and `loadHomeMenuFor()` (Chat Menu) in `sendWelcomePanel()`; `openWelcomeScreen({ force: true })`; `refreshWelcomeScreen()`; `getRecentChats()`; `refreshCharacterAvatarCache()`; assistant functions (see Adapter shape)]; `public/scripts/sillybunny-tabs.js` [mode switcher calls `resumeLatestRoleplayChat({ canOpen })`] |
| Area | Home (template, Recent Chats, display modes) and the top-bar mode switcher. |
| Divergence reason | SillyBunny must render its own Home screen from a fork template and the `sillybunny-home/` modules, with a hero, Full, Compact and List Only display modes, assistant cards and Recent Chats as a boxed list, while `welcome-screen.js` only mounts it and keeps upstream's Recent Chats behaviour. The top-bar mode switcher must also resume the newest Roleplay chat from Home, ignoring pins. |
| Target seam | `public/scripts/sillybunny-home/` (mount, tiles, assistant cards, picker and registry, managed-content status and actions, Getting Started, Bundled Extras, menus, focus, `windows.js` including `loadHomeMenuFor()`, `assistant-chat.js`); `public/scripts/templates/sillybunnyHome.html`; `public/scripts/sillybunny-chat-mode-memory.js`; `public/scripts/sillybunny-tabs.js`. |
| Adapter shape | Under `// SillyBunny:` markers: the import of `sillybunny-home/`; the template path and its `?v=` key; `getWelcomePanelMode()` and `setWelcomePanelMode()`; the slimmed `buildWelcomeTemplateData()`; one `mountHome()` call after the template renders (stopping the panel's observers and subscriptions via `beginPanelLifetime()` in `sillybunny-home/footer-fit.js`); a re-check after the template `await` that no chat opened meanwhile; in-place re-render (`openWelcomeScreen({ force: true })` removes only non-panel children); the row's pin plus a lazy-loaded Chat Menu (`sillybunny-home/menu.js`) through `resolveRecentChatTarget()`; focus capture and restore around `refreshWelcomeScreen()`; `resumeLatestRoleplayChat({ canOpen })` for the switcher. The tour, handbook, Launchpad deck, starter pack, hero action grid and Temporary Chat button are removed. Upstream Recent Chats behaviour stays. Assistants: `getBundledAssistantConfig()` and `getDefaultAssistantConfig()` resolve through the registry (an unknown id means the default assistant, Reisen with or without her card); `findBundledAssistantCharacter()` only looks a card up; `isBundledAssistantCharacter()` matches by avatar (the server seeds Reisen and Tewi, the browser never creates a card); no startup check or listener touches the account keys of an assistant not in the registry, so a Nahida card and its keys stay as they were; `migrateAssistantPointer()` runs after the startup checks; `getAssistantLibrary()` answers the cards model from the loaded characters and the account's deletion marks and lists library characters (`listCharacters`); one `createAppAssistantActions()` set, lazy-loaded from `sillybunny-home/assistant-chat.js` via `loadAssistantActions()`, serves every render. Thumbnails: the cards and the picker take thumbnails from `getMobileThumbnailUrl()` at every viewport (the marked import name and the `getThumbnailUrl` line in the marked assistants block of the `mountHome()` call); `refreshCharacterAvatarCache()` also refreshes the cached file of that preset and gives a picture that has it a new source on the same preset (four marked places: the `mobileThumbnailUrl` constant, its `fetch` with `cache: 'reload'`, the `cacheBustedMobileThumbnailUrl` constant, and the `img.src` line that picks between the two busted URLs; the desktop refresh is unchanged); a Recent Chats row takes `char_thumbnail` from `getMobileThumbnailUrl()` (one marked line in `getRecentChats()`; the `system_avatar` fallback and the group row collage on `getGroupAvatar()` are unchanged). `sendWelcomePanel()` reads the managed-content status in parallel with the template, waits for a first answer only for a short cap and otherwise reuses the last status, passes `assistants: { getCards, getPickerEntries, setPointer, actions, getThumbnailUrl }` with the Restore and Update offers and actions to `mountHome()`, and keeps the cards current through `managedAssistants.keepCardsCurrent()` on the handle that `mountHome()` returns. `showManagedChange()` clears a card's deleted mark after a Restore and renders Home again; `managedAssistants` holds the status client. The exported `setAssistantPointer()` writes or clears the Welcome Page Assistant pointer, refuses an avatar not in the library, and renders Home again. `chooseHomeAssistant()` calls it for the third card, the picker and the character list's Set as assistant (`assignCharacterAsAssistant()`), reporting failures via `globalThis.toastr?.error(...)`. `openRecentConversationChat()` takes `{ enable }`, so a card can open a fresh Conversation without Conversation Mode. A Bunny Guide card that a user still has is an ordinary character; `assistant-registry.js` (`BUNDLED_CARD_AVATARS`) keeps its file name as a literal so Getting Started does not count it as the user's own. One-line markers sit at `getPermanentAssistantAvatar`, `openPermanentAssistantChat` and `assignCharacterAsAssistant`. |
| Protecting tests | `tests/unit/home/sillybunny-home-modes.test.js`; `tests/unit/home/sillybunny-home-menu.test.js`; `tests/unit/home/sillybunny-home-panel-lifetime.test.js`; `tests/e2e/home/home-observers.e2e.js` (observers stop when a chat opens); `tests/unit/home/sillybunny-home-stylesheet-guard.test.js` (nothing loads `welcome.css`); `tests/e2e/home/home-windows.e2e.js`; `tests/e2e/home/getting-started.e2e.js`; `tests/e2e/home/bundled-assistants.e2e.js` (registry, startup without Reisen, pointer migration, Nahida keys untouched); `tests/e2e/home/home-assistants.e2e.js` (card states, thumbnails, New Chat, picker, Set as assistant); `tests/e2e/home/managed-updates.e2e.js` (Restore, Update Available, Keep Mine). |
| Validation | 2026-12-30: `tests/unit/home/sillybunny-home-menu-loading.test.js`, Home and CI unit tests, start-up module graph, root and tests lint. |
| Rollback path | Restore `public/scripts/welcome-screen.js` and its template path from before the Home scaffold, which drops the `sillybunny-home/` import, `mountHome()`, the pin and Chat Menu on Recent Chats rows, the assistant functions and `resumeLatestRoleplayChat()`. Delete `public/scripts/sillybunny-home/` and `public/scripts/templates/sillybunnyHome.html`, and revert the Home stylesheet import and the mode switcher's call to `resumeLatestRoleplayChat()` in `public/scripts/sillybunny-tabs.js`. The `assistant` account key keeps naming Reisen after the pointer migration, and the other `WelcomePage_*` keys that Home wrote stay stored and unused. |
| Last reviewed | 2026-12-30, Home menu loader |
| Owner | UI overhaul integrator. |

### `public/index.html`, `public/css/loader.css`, `public/style.css` and `public/script.js` - mascot boot splash

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#preloader > .sb-boot-splash` markup; `sillybunny-splash.js?v=` tag; `sillybunny-boot-guard.js?v=` key]; `public/css/loader.css` [mascot, line, dots and loop rules]; `public/style.css` [`loader.css?v=` import]; `public/script.js` [boot mark and `.splash-screen` class in `firstLoadInit()`] |
| Area | Frontend boot and startup splash. |
| Divergence reason | SillyBunny paints a pixel-art mascot splash with a flavour line on the first frame, in place of upstream's logo, throbber and message. A classic script picks the variant and sizes the picture before the module bundle loads. |
| Target seam | `public/scripts/sillybunny-splash.js` (`window.SillyBunnySplash`, `ART`, `ART_VERSION`, `LOOP_FILES`); `sillybunny-splash-loop.js`; `sillybunny-splash-preferences.js`; `sillybunny-splash-setting.js`; `sillybunny-boot-marks.js`; `sillybunny-boot-guard.js`; `public/img/sillybunny/splash-{reisen,tewi,both}@native.webp`. |
| Adapter shape | `index.html`: `#preloader > .sb-boot-splash` holds `img.sb-boot-mascot[alt=""]` and `p.sb-boot-line[role=status]` (hidden label, `.sb-boot-line-reader`, `aria-hidden` letter spans and four sparkles, dots), then one classic `<script src="scripts/sillybunny-splash.js?v=…">`, under `SillyBunny:` markers. The inline script keeps only boot-surface pinning. `loader.css` replaces the throbber, logo and message rules under one marker; the finished line is the base style, so a rule that removes animations leaves the whole line. `#load-spinner` and action-loader rules are unchanged. Keep the `?v=` key on the `loader.css` import (see the "stylesheet cache keys" entry) and on the splash tag. `script.js` marks `sb-boot-init-start` and adds `.splash-screen` to `.sb-boot-splash` in `firstLoadInit()`. |
| Protecting tests | `tests/unit/home/sillybunny-splash.test.js` (variant, fit, line pool); `tests/unit/home/sillybunny-splash-loop.test.js`; `tests/unit/home/sillybunny-splash-preferences.test.js`; `tests/unit/home/sillybunny-splash-setting.test.js`; `tests/unit/settings/sillybunny-boot-marks.test.js`; `tests/e2e/home/splash.e2e.js` (boot held open, picture size, reduced motion); `tests/e2e/home/splash-loop.e2e.js`; `tests/e2e/home/splash-loop-frames.e2e.js` (loop frame 0 equals still); `tests/unit/settings/sillybunny-boot-guard.test.js`; `tests/e2e/art/art-pixel-evenness.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the splash hunks in `index.html` (markup, splash tag, boot-guard key), `loader.css` and the `loader.css` import key in `style.css`. Remove the boot mark and `.splash-screen` class in `firstLoadInit()`. Remove the Splash Character row (`sillybunny-splash-setting.js`). Saved `sb-splash-character` and `sb-reduced-motion` (localStorage) and `WelcomePage_SplashCharacter` (account storage) stay. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/backgrounds.js` - toast for a video that cannot be a background

| Field | Value |
| --- | --- |
| File | `public/scripts/backgrounds.js` [`convertFileIfVideo()`: the toast when no converter is installed] |
| Area | Backgrounds: upload of a video. |
| Divergence reason | SillyBunny plays MP4, WebM, OGV and M4V backgrounds itself, so the toast names these formats. Upstream asks the user to install its Video Background Loader extension. |
| Target seam | none: permanent hook (one message inside an upstream function). |
| Adapter shape | One marked `toastr.warning()` in place of upstream's toast with a click action. Upstream's `formData.delete('avatar')` after it stays, because the text says that the video was not added. |
| Protecting tests | `tests/e2e/lists/background-video-upload.e2e.js`. |
| Validation | 2026-12-29: the spec passes in Chromium, and fails with the old text. |
| Rollback path | Restore upstream's toast. No stored data changes. |
| Last reviewed | 2026-12-29, after the SillyTavern 1.20.2 sync |
| Owner | Feature maintainer. |

### `public/scripts/backgrounds.js` - Backgrounds tabs with a query string

| Field | Value |
| --- | --- |
| File | `public/scripts/backgrounds.js` [`initBackgrounds()`: marked lines around the `$('#bg_tabs').tabs()` call] |
| Area | Backgrounds panel tabs (Global, Chat) and app boot. |
| Divergence reason | With `<base href="/">`, the tab links resolve to `/#id`. When the page URL has a query string, jQuery UI treats the tabs as remote and loads a second copy of the app into a panel. SillyBunny keeps the tabs local. |
| Target seam | `none: permanent hook` (a jQuery UI tab fix that `<base href="/">` requires). `public/index.html` (`<base href="/">`, `#bg_tabs`, anchors `#bg_global_tab` and `#bg_chat_tab`) stays unchanged. |
| Adapter shape | Marked lines before and after the `tabs()` call: set each tab `<li>` `aria-controls` from its anchor hash; pass `beforeLoad: event => event.preventDefault()`; remove the `aria-live` that jQuery UI adds to the panels. |
| Protecting tests | `tests/e2e/settings/backgrounds-tabs-query.e2e.js` (one `#sheld` and `#chat`, no request for `/`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `aria-controls` assignment, the `beforeLoad` option and the `aria-live` removal in `initBackgrounds()`. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Bugfix integrator. |

### `public/script.js`, `public/scripts/stats.js`, `public/scripts/slash-commands.js`, `public/scripts/power-user.js`, `public/scripts/welcome-screen.js`, `public/scripts/bookmarks.js` and `public/scripts/extensions/vectors/index.js` - Temporary Chat write seams

| Field | Value |
| --- | --- |
| File | `public/script.js` [state and chat imports; `selectCharacterById({ temporary })`, `getTemporaryChat()`, `getOneCharacter()`, `getCharacters()`, `clearChat()`, aborted-generation save, `reloadCurrentChatUnsafe()`, `saveChatDebounced()`, `saveChatImmediately()`, `updateRemoteChatName()`, `flushPendingChatSaves()`, `flushPendingChatSavesForNavigation()`, `renameCharacter()`, settings payload, `select_selected_character`, `doNewChat()`]; `public/scripts/stats.js` [`statMesProcess()`]; `public/scripts/slash-commands.js` [`openChat()`]; `public/scripts/power-user.js` [`doRandomChat()`]; `public/scripts/welcome-screen.js` [`openRecentCharacterChat()`]; `public/scripts/bookmarks.js` [`/branch-create`, `/checkpoint-create`]; `public/scripts/extensions/vectors/index.js` [`getCurrentChatId`] |
| Area | Chat lifecycle: a Roleplay chat that is never written to disk (Temporary Chat), and every way out of a chat. |
| Divergence reason | A user can chat with a character with nothing written to disk: no chat file, stats, last-chat record, server commit or vector index. Each upstream save path needs a guard, and every way out of the chat, including `/go`, `/char` and `/random`, asks to save, discard or stay. |
| Target seam | `public/scripts/sillybunny-temporary-chat-state.js` (flag, reserved chat name, `isTemporaryChatWith`, `reassertReservedChatName`, `assertChatFileWritable`; no imports); `public/scripts/sillybunny-temporary-chat.js` (`startTemporaryChat`, `leaveTemporaryChat`). Own guards: `server-generations.js` (`getOpenChatTarget`), `sillybunny-conversation/auto-engine.js`, `sillybunny-tabs.js`. |
| Adapter shape | One-line `// SillyBunny:` markers. `script.js`: state imports; `selectCharacterById({ temporary })` calls `getTemporaryChat()` in place of `getChat()`, and reselecting the open card passes `staying: true`; `getOneCharacter()` and `getCharacters()` restore the reserved name; `clearChat()` skips the itemized-prompt save; the save after an aborted generation is skipped; `reloadCurrentChatUnsafe()` redraws from memory, and ends the temporary chat when another card is selected; `saveChatDebounced()`, `saveChatImmediately()`, `updateRemoteChatName()` and `flushPendingChatSaves()` write nothing; `flushPendingChatSavesForNavigation({ staying })` calls `leaveTemporaryChat()`; `renameCharacter()` leaves first; the settings payload sends `active_character: null`; `select_selected_character` writes the real chat name to `#selected_chat_pole`; `doNewChat()` never deletes the real chat. `stats.js`: `statMesProcess()` returns early. `slash-commands.js` `openChat()` and `power-user.js` `doRandomChat()` open the character with `selectCharacterById()`, which asks first, and stop on false. `welcome-screen.js`: `openRecentCharacterChat()` asks before it selects. `bookmarks.js`: both commands call `assertChatFileWritable()`. `vectors/index.js`: a module-local `getCurrentChatId` returns `''` for a temporary chat. |
| Protecting tests | `tests/e2e/chat/temporary-chat.e2e.js` (no write outside a read-only allowlist; leave paths; vectors); `tests/unit/chat/temporary-chat-seams.test.js`; `tests/unit/chat/temporary-chat-navigation.test.js`; `tests/unit/chat/stats-temporary-chat.test.js`; `tests/unit/chat/sillybunny-temporary-chat.test.js`; `tests/unit/chat/sillybunny-temporary-chat-state.test.js`; `tests/unit/chat/chat-save-queue-runtime.test.js` (normal save path); `tests/unit/chat/server-generations-frontend.test.js`; `tests/unit/ci/script-export-surface.test.js` (snapshot unchanged). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove each marker and the state imports in the seven files and the guards in `server-generations.js`, `sillybunny-conversation/auto-engine.js` and `sillybunny-tabs.js`. Delete `sillybunny-temporary-chat.js`, `sillybunny-temporary-chat-state.js` and their tests. No saved setting depends on the state. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Feature maintainer. |

### `public/script.js` - Quick Image Gen first-run seed and Welcome at first run

| Field | Value |
| --- | --- |
| File | `public/script.js` [helper import; `getSettings()` line before `loadExtensionSettings()`; top of `doOnboarding()`] |
| Area | Settings load at boot and the first-run flow. |
| Divergence reason | SillyBunny opens its own Welcome at first run, in place of upstream's name popup, so a new account names its persona there. Quick Image Gen starts as if its wizard had been seen, because the wizard otherwise opens under the Welcome dialog, where its buttons cannot be pressed. |
| Target seam | `public/scripts/sillybunny-first-run-defaults.js` (`showFirstRunWelcome(avatarId)`, `seedQuickImageGenFirstRun()`); `sillybunny-welcome.js`; `sillybunny-welcome-persona.js`; `sillybunny-welcome-startup.js`; `sillybunny-home/welcome-boot.js`. |
| Adapter shape | Three marked one-liners: the import of both helpers; `settings.extension_settings = seedQuickImageGenFirstRun(settings.extension_settings);` directly before `loadExtensionSettings(settings, …)` in `getSettings()`; `if (await showFirstRunWelcome(avatarId)) return;` at the top of `doOnboarding()`, above the upstream popup, which stays as the fallback. `#onboarding_template` stays in `index.html`. |
| Protecting tests | `tests/unit/home/sillybunny-first-run-defaults.test.js`; `tests/unit/home/sillybunny-welcome.test.js` (trigger matrix, persona writes); `tests/e2e/home/welcome-startup.e2e.js` (first run, fallback popup); `tests/e2e/extensions/quick-image-gen-first-run.e2e.js` (one dialog, no wizard, starter presets). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the helper import, the `seedQuickImageGenFirstRun()` line and the `showFirstRunWelcome()` line. The upstream popup then handles every first run, and the Quick Image Gen wizard opens again on a new install. Saved settings stay; a saved `setupWizardSeen: true` keeps the wizard closed. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `src/server-startup.js`, `src/endpoints/themes.js`, `public/scripts/extensions.js` and `public/scripts/power-user.js` - Bundled Extras

| Field | Value |
| --- | --- |
| File | `src/server-startup.js` [`app.use('/api/sillybunny/themes', …)` mount]; `src/endpoints/themes.js` [`/create` publish helper]; `public/scripts/extensions.js` [`isOfficialExtension`, `confirmAndDeleteExtension`]; `public/scripts/power-user.js` [`switchUiTheme` export, `registerUiTheme`] |
| Area | Bundled Extras window: extension, preset and theme actions; theme creation on the server. |
| Divergence reason | The Bundled Extras window installs, enables and removes bundled extras through the Extensions panel's own flows, including its delete confirm. SillyBunnyTeam repositories count as first party. Pinned third-party CSS themes install through a server route that checks each file hash first. |
| Target seam | `src/endpoints/sillybunny-bundled-themes.js` (`POST /api/sillybunny/themes/install-bundled`); `src/sillybunny-bundled-themes.js` (pinned allowlist); `src/sillybunny-publish-file.js`; `public/scripts/sillybunny-bundled-extras.js`; `public/scripts/sillybunny-home/bundled-extras-{window,actions,adapters,presets}.js`. |
| Adapter shape | One-line `// SillyBunny:` markers. `server-startup.js`: one `app.use('/api/sillybunny/themes', lazyRouter(() => import(…)))` beside the other `/api/sillybunny/*` mounts. `themes.js`: `/create` publishes through the shared helper. `extensions.js`: `isOfficialExtension` accepts `github.com/SillyBunnyTeam/` (anchored regex); `confirmAndDeleteExtension(name)` is the old `onDeleteClick` body, exported, and the panel handler calls it. `power-user.js`: `switchUiTheme` is exported; `registerUiTheme(theme)` adds a theme saved by another route to the list and select. |
| Protecting tests | `tests/unit/settings/sillybunny-bundled-themes.test.js` (redirects, endless body, stalls); `tests/unit/data/sillybunny-publish-file.test.js`; `tests/unit/extensions/sillybunny-official-extension.test.js` (official check, delete confirm); `tests/unit/home/sillybunny-bundled-extras.test.js`; `tests/unit/home/sillybunny-bundled-extras-actions.test.js`; `tests/unit/home/sillybunny-bundled-extras-presets.test.js`; `tests/e2e/home/bundled-extras.e2e.js` (row actions, delete confirm, theme route 201 and 409). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `/api/sillybunny/themes` mount from `src/server-startup.js`. Restore the previous `/create` body (temp file and `fs.linkSync()`) in `themes.js`. Revert `isOfficialExtension`, `confirmAndDeleteExtension()`, the `switchUiTheme` export and `registerUiTheme()`. Delete the themes route, allowlist, `sillybunny-publish-file.js`, the client modules and their tests. Installed themes and extensions stay. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `src/endpoints/content-manager.js` and `src/endpoints/presets.js` - Restore default presets

| Field | Value |
| --- | --- |
| File | `src/endpoints/content-manager.js` [`restoreDefaultPresetFiles`, exclusive copy]; `src/endpoints/presets.js` [`POST /restore-defaults`] |
| Area | Bundled default presets: the Presets panel's "Restore default presets" button. |
| Divergence reason | The Presets panel brings back bundled presets that a user deleted or never received. It never overwrites a preset file that is there, edited or not. The copy is exclusive, so a file that appears during the restore is kept. |
| Target seam | `none yet` (open question: move `restoreDefaultPresetFiles` and the route out of upstream files into a default-preset module?). The button is in `public/scripts/preset-manager.js`. |
| Adapter shape | The route passes the user's directories and the preset types to `restoreDefaultPresetFiles`. It restores each bundled preset whose file is missing, deleted or never seeded, with an exclusive copy (`COPYFILE_EXCL`, one-line marker). An existing file is never written over or reported as restored. A written preset gets its permissions set and its deletion record cleared. |
| Protecting tests | `tests/unit/data/default-preset-deletions.test.js` (empty folder, deleted preset, edited preset kept, file appearing mid-restore). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `restoreDefaultPresetFiles()` from `content-manager.js`, the `POST /restore-defaults` route and its import from `presets.js`, and the button that calls the route in `public/scripts/preset-manager.js`. Restored presets stay, with their deletion records cleared. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Runtime and release integrator. |

### `src/endpoints/content-manager.js` - managed bundled content reconcile

| Field | Value |
| --- | --- |
| File | `src/endpoints/content-manager.js` [`seedContentForUser`: imports, options, marker gating, `reconcileManagedContentWithStatus(...)`] |
| Area | Bundled default content per user at start-up: managed cards, sprite folders and worlds. |
| Divergence reason | Unedited bundled cards, sprite folders and worlds are brought up to date at start-up. Upstream copies each item once and never updates it. Anything the user changed is left alone. |
| Target seam | `src/sillybunny-managed-content.js` (`createManagedContent`, `reconcileManagedContentWithStatus`, `readReconcileMarker`, `writeReconcileMarker`); `scripts/build-managed-manifest.js` writes `default/content/sillybunny-managed.json`. With no manifest, nothing is managed. |
| Adapter shape | Marked edits: imports from `src/sillybunny-managed-content.js`; `seedContentForUser` exported with optional `{ managedDirectory, appVersion }`; per-user marker gating (clean passes only) around `reconcileManagedBundledQuickReplies` and `reconcileManagedBundledThemes`; `reconcileManagedContentWithStatus(...)` before seeding; marker refresh after seeding on clean passes. |
| Protecting tests | `tests/unit/data/sillybunny-managed-content.test.js` (fingerprints, classification, merge, backups); `tests/unit/data/managed-content-app-roundtrip.test.js` (real characters router); `tests/unit/data/managed-content-seeding.test.js`; `tests/unit/data/managed-content-fixtures.test.js`; `tests/unit/data/managed-manifest-script.test.js`; `tests/unit/data/sillybunny-managed-content-signature.test.js`; `tests/unit/data/boot-reconciliation-markers.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked `reconcileManagedContentWithStatus`, `readReconcileMarker` and `writeReconcileMarker` calls in `content-manager.js`; delete `src/sillybunny-managed-content.js` to retire managed content. `<user>/.sillybunny-reconcile-marker.json` is regenerable and can be deleted. Backups in `<user>/backups/managed/` stay. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Runtime and release integrator. |

### `src/server-startup.js` - managed content routes

| Field | Value |
| --- | --- |
| File | `src/server-startup.js` [`setupPrivateEndpoints`: `app.use('/api/sillybunny/managed-content', …)` after the themes mount] |
| Area | Private REST routes: status, update and restore of managed bundled content. |
| Divergence reason | The managed content routes are mounted among the private endpoints, after the themes mount. A signed-in user can then list, update and restore bundled content with CSRF protection, login and per-user folders already applied. |
| Target seam | `src/endpoints/sillybunny-managed-content.js` (`createManagedContentRouter({ bundledDirectory, createService, rateLimit })`). |
| Adapter shape | One marked mount in `setupPrivateEndpoints`: `app.use('/api/sillybunny/managed-content', lazyRouter(() => import('./endpoints/sillybunny-managed-content.js')))` after the themes mount, so CSRF, login and per-user directories apply. |
| Protecting tests | `tests/unit/data/sillybunny-managed-content-router.test.js` (bad bodies, path-like names, per-user isolation, rate limit); `tests/unit/data/sillybunny-managed-content-signature.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `/api/sillybunny/managed-content` mount from `setupPrivateEndpoints`, then delete `src/endpoints/sillybunny-managed-content.js` and its tests. Home then shows no Restore or Update offers. No saved data changes; backups stay on disk. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Runtime and release integrator. |

### `public/scripts/openai.js` - Chat Completion settings drawers

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`groupOpenAISettingsIntoDrawers()` and `updateOpenAISettingsGroupVisibility()`, which upstream lacks; import of `sillybunny-settings-content.js`] |
| Area | Presets page, Chat Completions: grouping of the settings into drawers. |
| Divergence reason | Upstream keeps the Chat Completion settings as fixed markup in `index.html`. SillyBunny groups the live blocks into drawers that keep preset-bound prompt controls together. The group titled System Messages keeps its former title, "Character Names & Prompt Formatting", as a search alias. |
| Target seam | `public/scripts/sillybunny-settings-content.js` (`OPENAI_SETTINGS_GROUPS`, `groupSettingsIntoDrawers`, `syncGroupedSettingsVisibility`); `public/scripts/sillybunny-settings-search.js` reads `data-sb-search-aliases`. |
| Adapter shape | Upstream has no drawer grouping; it keeps these settings as fixed markup in `index.html`, such as the Character Names Behavior radios. `openai.js` imports the module and holds two one-line wrappers. The first passes `#range_block_openai`, `OPENAI_SETTINGS_GROUPS` and the `sb-openai-settings-drawer` class. The second syncs `#range_block_openai .sb-openai-settings-drawer`. Call sites keep their names. The drawers store no open state. Setting ids and inputs are unchanged. |
| Protecting tests | `tests/unit/settings/sillybunny-settings-drawers.test.js` (grouping, visibility, no stored state); `tests/unit/connections/openai-settings-drawers.test.js` (no `OpenAIDrawerState:` key); `tests/e2e/connections/sillybunny-backend-settings.e2e.js` (System Messages group, old title in search); `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (Prompting group titles). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the import, both wrappers and their calls in `openai.js`, plus `OPENAI_SETTINGS_GROUPS`, `groupSettingsIntoDrawers` and `syncGroupedSettingsVisibility` in `sillybunny-settings-content.js` (keep `createSettingsDrawer` for `textgen-settings.js`). The settings return to fixed markup. To drop only the alias, remove `searchAliases` of `sb-openai-names`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/textgen-settings.js` - Text Completion settings drawers

| Field | Value |
| --- | --- |
| File | `public/scripts/textgen-settings.js` [`groupTextGenSettingsIntoDrawers()`, which upstream lacks; its call in `loadTextGenSettings()`; import of `createSettingsDrawer`] |
| Area | Sampling page, Text Completion: grouping of the sampler settings into drawers. |
| Divergence reason | Upstream shows the Text Completion samplers and blocks as one flat list. SillyBunny groups them into drawers, as it does for Chat Completion, and keeps the live nodes, so the long list is easier to scan. |
| Target seam | `public/scripts/sillybunny-settings-content.js` (`createSettingsDrawer`). |
| Adapter shape | Upstream has no drawer grouping; the samplers stay fixed markup in `index.html`. `groupTextGenSettingsIntoDrawers()` runs at the end of `loadTextGenSettings()`. It moves the live nodes into the five `sb-textgen-*` drawers that `createSettingsDrawer()` builds with the class `sb-textgen-settings-drawer`, keeps the toolbar first and stores no drawer state. Node identity, ids and stored keys are unchanged. |
| Protecting tests | `tests/unit/connections/textgen-settings-drawers.test.js` (drawer order, plain headings, no stored state); `tests/unit/settings/sillybunny-settings-drawers.test.js` (drawer builder). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete `groupTextGenSettingsIntoDrawers()`, its call in `loadTextGenSettings()` and the import. The samplers return to the flat list. Delete `tests/unit/connections/textgen-settings-drawers.test.js`. The `.sb-textgen-drawers` selectors in `sillybunny-tabs/backend-panels.js` then match nothing. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` and `public/scripts/openai.js` - Preset API/Sampler Linking group

| Field | Value |
| --- | --- |
| File | `public/index.html` [Preset API/Sampler Linking drawer: three switch labels with `data-i18n` keys, Save Profile and Clear Profile buttons]; `public/scripts/openai.js` [toast in `maybeShowPresetConnectionBindingReminder()`] |
| Area | Presets page, Chat Completions preset linking settings. |
| Divergence reason | A drawer heading inside a boxed Presets list breaks the group rule in `docs/DESIGN.md`. SillyBunny shows the three linking switches as their own group after Presets, with header-capitalised labels and text-only Save Profile and Clear Profile buttons. |
| Target seam | `mountPresetLinkingGroup()` in `public/scripts/sillybunny-tabs/backend-panels.js` moves the blocks into `#sb-preset-linking`; `public/css/sillybunny-tabs.css` styles them. |
| Adapter shape | The drawer is SillyBunny's: upstream has only the `#bind_preset_to_connection` link button in the Chat Completion Presets header, and no sampling switch, per-model profiles, profile buttons or reminder toast. The `#bind_preset_to_connection` id stays. The three switch labels and their `data-i18n` keys use header capitalisation; the two profile buttons lose their icons. The toast quotes the first label, so its text follows. A `<!-- SillyBunny: -->` marker sits above the drawer and a `// SillyBunny:` marker above the toast. |
| Protecting tests | `tests/e2e/connections/sillybunny-backend-settings.e2e.js` (linking group and Backend group flow); `tests/e2e/settings/sillybunny-settings-consistency.e2e.js` (Prompting group titles); `tests/unit/connections/openai-sampling-profiles.test.js` (text-only profile buttons). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the three labels and keys, the two button icons and the toast text; delete both markers. In `backend-panels.js`, remove the `mountPresetLinkingGroup()` call and function and the `sb-preset-linking` hide condition, and anchor Chat Completions on its preset row in `placeSharedPresetControls()`. In `sillybunny-tabs.css`, remove the `#sb-preset-linking` rules, the Autosave border rule and restore the `.sb-settings-flat-section > .sb-setting-inline-copy-center` rule. In `sillybunny-theme.css`, restore the `#openai_api-presets` linking rules. Drop the group test and title. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js` - API connection state attribute

| Field | Value |
| --- | --- |
| File | `public/script.js` [import; `setOnlineStatus`, `startStatusLoading`, `stopStatusLoading`, `changeMainAPI`] |
| Area | API connection status: telling an offline app from one whose first status check has not ended. |
| Divergence reason | `online_status` reads `no_connection` until the first status check ends, so an offline app and a check in flight look the same. SillyBunny sets `data-sb-connection` on the document so Home can show Connect a Model only when the app is offline. |
| Target seam | `public/scripts/sillybunny-connection-state.js` (`getConnectionState`, `createConnectionReflection`, `setConnectionStatus`, `setStatusCheckPending`) sets `data-sb-connection` on `<html>`; `public/css/sillybunny-home.css` shows the Connect a Model button from it. |
| Adapter shape | One import and five one-line calls under `// SillyBunny:` markers: `setConnectionStatus(online_status)` in `setOnlineStatus` (every call); `setStatusCheckPending(true)` in `startStatusLoading`; `setStatusCheckPending(false)` in `stopStatusLoading`; `stopStatusLoading()` in `changeMainAPI` right after `setOnlineStatus('no_connection')`, which also hides the loading mark of a cancelled check; `setStatusCheckPending(true)` before `getStatusHorde()` in `changeMainAPI`. Upstream leaves the loading mark on after that switch. Known limit: a superseded Text Completion, Kobold or Novel check can read `offline` while the newer check is in flight. |
| Protecting tests | `tests/unit/connections/sillybunny-connection-state.test.js`; `tests/unit/connections/openai-status-reconnect.test.js` (pending until the check ends; a switch of the API ends the loading state); `tests/e2e/home/home-offline-link.e2e.js` (held status request, superseded check, Horde, Cancel); `tests/unit/home/sillybunny-assistants-view.test.js`; `tests/unit/home/sillybunny-home-focus.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the import and the five marked calls in `setOnlineStatus`, `startStatusLoading`, `stopStatusLoading` and `changeMainAPI`. Delete `sillybunny-connection-state.js` and its readers of `data-sb-connection` in `sillybunny-home.css` and the connection panels. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### Regex and Quick Reply empty-list text

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/regex/dropdown.html` [three list containers: `data-no-scripts-text`]; `public/scripts/extensions/regex/style.css` [`::after` rule]; `public/scripts/extensions/quick-reply/html/settings.html` [`#qr--set-qrList`: `data-no-qrs-text`]; `public/scripts/extensions/quick-reply/style.css` [`:has(> .qr--set-qrListContents:empty)::after` rule] |
| Area | The empty Regex script lists (global, preset and scoped) and the empty Quick Reply set list. |
| Divergence reason | `renderExtensionTemplateAsync` sanitises templates with DOMPurify, which drops the non-data `no-scripts-text` attribute, so upstream's empty Regex lists show no text. SillyBunny holds the text in `data-` attributes and draws it with `::after`; an empty Quick Reply set gets the same. |
| Target seam | `none: permanent hook` (CSS `::after` rules on upstream lists). The `::after` rules read `data-no-scripts-text` and `data-no-qrs-text`. |
| Adapter shape | `renderExtensionTemplateAsync` sanitises templates with DOMPurify, which drops the non-data `no-scripts-text` attribute. The Regex lists use `data-no-scripts-text`, with `data-i18n="[data-no-scripts-text]…"` and the same locale key. `#qr--set-qrList` has `data-no-qrs-text="No Quick Replies"` and a matching `data-i18n` target. Do not mirror `quick-reply/style.less`; the manifest loads `style.css`. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/e2e/extensions/extension-settings-rows.e2e.js` (empty-list text shows; placeholder carrier with `::after: none` ignored). |
| Validation | 2026-11-16: root and `tests/` lint, full unit run, `tests/e2e/extensions/extension-settings-rows.e2e.js`, Quick Reply specs, parity, axe and smoke audits. |
| Rollback path | Put `no-scripts-text` and its `data-i18n` target back on the three Regex containers, and `attr(no-scripts-text)` in `regex/style.css`. Remove `data-no-qrs-text` from `#qr--set-qrList` and the `:has(> .qr--set-qrListContents:empty)::after` rule in `quick-reply/style.css`. |
| Last reviewed | 2026-12-11, `docs/ledger-target-seam-triage`. |
| Owner | UI overhaul integrator. |

### `public/style.css`, `public/css/mobile-styles.css` and `public/scripts/group-chats.js` - group speaker bar

| Field | Value |
| --- | --- |
| File | `public/style.css` [added `.group_speaker_controls` block and its `@container` queries]; `public/css/mobile-styles.css` [added phone group bar and `.group_speaker_controls.is-typing` row]; `public/scripts/group-chats.js` [`groupSpeakerControls` adapter wiring `updateGroupSpeakerControls` and `init`]; `public/index.html` [`#group_speaker_controls` block in `#form_sheld`] |
| Area | The group chat's speaker bar above the composer: speaker chips, the typing line and the bar's buttons. |
| Divergence reason | On a phone the speaker bar clipped the third chip under its buttons and hid the chips while a member typed. The bar now wraps its chips, drops button labels and then chip names as it narrows, keeps the speakers in view, and each chip states whether it is selected. |
| Target seam | `public/scripts/group-turn-routing.js` (`createGroupSpeakerControls` owns speaker-bar DOM updates, `aria-pressed`, hide/restore, and typing state); `@container` rules in `style.css`; `.is-typing` grid areas in `mobile-styles.css`. |
| Adapter shape | The chips wrap, not clipped in a fixed 328px list. The bar is a size container: from 900px down its three buttons show icons only; from 520px down a chip shows its avatar only. On a phone the typing line has its own grid row above the chips, and no rule hides the chips while a member types. `createGroupSpeakerControls` sets `aria-pressed` beside `.selected`. Upstream has no speaker bar: its markup, rules and script are SillyBunny's own. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/e2e/chat/composer-bar-controls.e2e.js`; `tests/unit/chat/group-chat-greetings-qol.test.js`; `tests/unit/lists/group-speaker-selection-api.test.js`; `tests/unit/chat/group-turn-routing.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `container-type` and `@container` rules of `.group_speaker_controls` in `style.css`, the `.is-typing` grid rows in `mobile-styles.css`, and `createGroupSpeakerControls` wiring in `group-chats.js`. Upstream has no speaker bar to restore. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js`, `public/index.html` and `public/css/toggle-dependent.css` - message edit row and delete bar

| Field | Value |
| --- | --- |
| File | `public/script.js` [`updateEditArrowClasses`, `.mes_edit_up` handler]; `public/index.html` [`#dialogue_del_mes` markup]; `public/css/toggle-dependent.css` [the Document style's removed rule that hid older rows' actions] |
| Area | The message edit row's Move Up and Move Down, the delete-mode bar, and the Document chat style's action rows. |
| Divergence reason | Move Up and Move Down follow the real ends of the chat, not the rendered window, and load the older page when a message moves into it. The delete bar reads Cancel, a live selected count, then Delete. Older rows in the Document style keep their actions. |
| Target seam | `public/scripts/sillybunny-message-selection.js` (sets the `#dialogue_del_mes_*` ids on the delete bar); `public/css/sillybunny-message-actions.css`; `public/css/sillybunny-chat-styles.css`. |
| Adapter shape | Move Up and Move Down are disabled at the ends of the chat (`0` and `chat.length - 1`), not of the rendered messages. Move Up renders the older page first (`showMoreMessages()`) when the message above is not rendered. The delete bar reads Cancel, a live count `#dialogue_del_mes_count` (`role="status"`), then Delete, with IDs unchanged. `toggle-dependent.css` no longer hides older rows' actions; SillyBunny's sheets show them on hover or focus (fine pointer) or in the row (coarse pointer). Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/foundation/message-actions.e2e.js`; `tests/e2e/chat/chat-scroll-regressions.e2e.js`; `tests/unit/settings/message-actions-contrast.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's end checks in `updateEditArrowClasses` and the `.mes_edit_up` handler (remove the `showMoreMessages()` call), and upstream's `#dialogue_del_mes` markup. Restore the removed `toggle-dependent.css` rule that hides older rows' actions. Remove the matching rules in the SillyBunny sheets. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - Bottom Bar and Guided Generations in Chat Actions

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#option_toggle_bottom_bar` and `#option_toggle_guided_generations` in `#options`; cache keys of `css/sillybunny-mobile-navigation.css` and `css/sillybunny-theme.css`] |
| Area | Roleplay composer, Chat Actions and Extension Actions. |
| Divergence reason | Chat Actions toggles both the bottom chat bar and the default-hidden Guided Generations bar on both layouts, and the phone tray keeps Quick Replies accessible. |
| Target seam | `public/scripts/extensions/guided-generations/index.js` (`syncBarVisibility`, `toggleBar`); `public/scripts/sillybunny-tabs/interface-settings-ui.js`; `public/scripts/sillybunny-mobile-bottom-bar.js`; `public/css/sillybunny-mobile-navigation.css`. |
| Adapter shape | Two marked anchors in `#options`: `#option_toggle_bottom_bar` (Hide Bottom Bar) followed by `#option_toggle_guided_generations.displayNone` (Show Guided Generations, revealed only by the active extension). Regenerate stylesheet cache keys with `npm run stamp:css`. |
| Protecting tests | `tests/e2e/extensions/guided-generations-bar.e2e.js` (both layouts, Quick Replies, Input History, menu and switch); `tests/unit/server/stylesheet-cache-keys.test.js` (keys). |
| Validation | 2026-12-28: focused Guided Generations and Interface units and Chromium bar spec on desktop and phone. |
| Rollback path | Remove the `#option_toggle_guided_generations` anchor and its extension handlers while keeping the marked `#option_toggle_bottom_bar` anchor, or remove both with their bottom-bar handlers. Restore the mobile tray stylesheet and run `npm run stamp:css`. |
| Last reviewed | 2026-12-28, feat/guided-bar-default-off |
| Owner | Roleplay composer maintainer. |

### `public/index.html`, `public/style.css`, `public/scripts/a11y.js` and the Stable Diffusion and Token Counter extensions - composer menus

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#option_delete_mes` in the Options menu]; `public/style.css` [composer menu row rules]; `public/scripts/a11y.js` [`composerControlSelectors`, `role="button"` with `title` as the name]; `public/scripts/extensions/stable-diffusion/index.js` and `style.css` [`#sd_dropdown`, Popper `right-start`]; `public/scripts/extensions/token-counter/index.js` [wand row icon `fa-hashtag`] |
| Area | The composer's Options (☰) and wand menus, the image-generation drop-down, and the composer's icon controls. |
| Divergence reason | The composer menus follow one design: Delete messages ends the Options menu in Destructive Red, rows the app hides stay hidden, and the image-generation drop-down opens beside its row on an opaque surface. The composer's icon controls get a button role and a name. |
| Target seam | The menu row rules in `public/css/sillybunny-theme.css` (one row rule, the danger row, `--sb-menu-row-height`); `presentMenuAsSheet()` in `public/scripts/sillybunny-action-menu.js`. |
| Adapter shape | Delete messages is the Options menu's last row, after its own separator, in Destructive Red. The row rule does not set `display` with `!important`, so jQuery `hide()` and `.displayNone` keep rows hidden. `style.css` drops the rows' `opacity: .5` and hover selectors. The image-generation drop-down opens beside its menu row (Popper `right-start` with flip and `preventOverflow`) on an opaque popover surface. The composer's `div.interactable` icon controls get `role="button"`, named by `title`. Item labels and `data-i18n` keys are unchanged. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/e2e/dialogs/composer-menu-sheets.e2e.js`; `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/unit/chat/composer-control-roles.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Move `#option_delete_mes` back in `index.html` and drop its separator. Remove the composer menu row rules in `style.css`, `composerControlSelectors` in `a11y.js`, the `right-start` Popper options and the `#sd_dropdown` rules of Stable Diffusion, and the `fa-hashtag` icon of Token Counter. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/extensions/tts/index.js` and `public/scripts/extensions/tts/system.js` - a narration as running work

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/tts/index.js` [`syncNarrationWork()`, `toggleNarration()`; the calls in `updateUiAudioPlayState()`, `resetTtsPlayback()`, `moduleWorker()` and `processTtsQueue()`; `playAudioData()`; `startSound()`; `completeCurrentAudioJob()`; `onNarrateOneMessage()`; the cancelled end of `tts()`; `text` of an audio job; `paragraphText` of a segment job and the check after `getVoice()` in `processTtsQueue()`]; `public/scripts/extensions/tts/system.js` [the `modifier` in `generateTts()`] |
| Area | What a narration shows while it plays. |
| Divergence reason | A narration goes on behind any page and can only be stopped from the wand menu. The notification centre shows who speaks, with Pause and Stop. A sound that cannot be played or that the browser refuses never ended, which held the queue and the card. |
| Target seam | `syncNarration()` in `public/scripts/sillybunny-running-work.js`, loaded with the first narration. |
| Adapter shape | One function reads the state of the player and describes it. `audioPaused`, which SillyTavern reads and never sets, holds the pause, also of a sound that still loads, and ends with the last job. The `onerror` of the player and a refused `play()` end the job as `ended` does. The queue describes the state before it waits for a voice, and no narration means no Stop sign on a message. |
| Protecting tests | `tests/unit/conversation/tts-conversation-integration.test.js` (`a narration is running work…`, `the row of a narration`); `tests/e2e/extensions/extension-work.e2e.js` (`a narration`). |
| Validation | 2027-01-01: root and tests lint; unit suite; `tests/e2e/extensions/extension-work.e2e.js` with a fake voice. No narration with a real voice. |
| Rollback path | Remove the three functions, their calls, `narrationWork`, `text`, the segment's `paragraphText`, `onerror` and the marked `audioPaused` lines. |
| Last reviewed | 2027-01-01, notification centre, phase 10. |
| Owner | The toast and notification forms work. |

### `public/scripts/extensions/tts/index.js` - the `tts` body class on load

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/tts/index.js` [`loadSettings()`: `$('body').toggleClass('tts', Boolean(extension_settings.tts.enabled))`] |
| Area | `loadSettings()`: the `tts` class on `<body>`, which shows the TTS controls (Narrate All Chat in the wand menu, the message narrate buttons). |
| Divergence reason | `enabled` is `undefined` until the TTS switch is first used, and jQuery's `toggleClass(name, undefined)` flips the class instead of removing it. That showed Narrate All Chat with TTS off, so SillyBunny passes a boolean. |
| Target seam | `none: permanent hook` (one line). The line is `$('body').toggleClass('tts', Boolean(extension_settings.tts.enabled))`. |
| Adapter shape | The setting is coerced to a boolean. A setting that was never switched is `undefined`, and `toggleClass(name, undefined)` flips the class instead of removing it. Marked `SillyBunny:`. |
| Protecting tests | `tests/unit/extensions/tts-body-class.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `loadSettings()`, replace `Boolean(extension_settings.tts.enabled)` with `extension_settings.tts.enabled` and delete the marker. Delete `tests/unit/extensions/tts-body-class.test.js`, which asserts the boolean. The class then flips on a fresh profile. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Built-in extensions and TTS integrator. |

### `public/scripts/keyboard.js`, `public/css/extensions-panel.css` and the Quick Reply and Regex extension sheets - target floors

| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` [wand menu focusable selector: `:not(.extension_container)`]; `public/css/extensions-panel.css` [Extensions manager switches: invisible `::before` hit area]; `public/scripts/extensions/quick-reply/style.css` [phone layout actions and grips: `--qr--target`]; `public/scripts/extensions/regex/style.css` [editor checkbox rows, bulk checkbox, drag handle: `min-block-size`] |
| Area | Controls under the target floor (32px on a fine pointer, 44px on a coarse one), and a dead tab stop in the wand menu. |
| Divergence reason | Small controls stay under the pointer's target floor (32px fine, 44px coarse) in upstream: the manager's switches, Quick Reply grips and actions, and the Regex checkboxes and drag handle. The wand menu's extension wrapper also takes a dead tab stop. |
| Target seam | `--sb-density-floor` (the pointer's floor) in each rule; `--qr--target` in the Quick Reply sheet; an invisible `::before` hit area on `.extensions_info .extension_toggle input[type="checkbox"]`. |
| Adapter shape | The wand menu's focusable selector skips `.extension_container`, a wrapper that took a tab stop. The Extensions manager's switches keep their drawn size and gain an invisible hit area at the floor, with the upstream tick reset so it does not move. The Quick Reply 38px sizes at 600px and below become `--qr--target` (`max(38px, var(--sb-density-floor, 38px))`), which the grid columns use; its grips and set-settings labels take the floor. The regex editor's checkbox labels, bulk checkbox and drag handle take `min-block-size: var(--sb-density-floor)`. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/unit/mobile/touch-target-floors-css.test.js`; `tests/e2e/dialogs/composer-menu-sheets.e2e.js` (no wrapper tab stop in the wand); `tests/e2e/extensions/quick-reply-bar-layout.e2e.js`; `tests/e2e/extensions/extensions-row-actions.e2e.js`. |
| Validation | 2026-11-17: root and `tests/` lint, full unit run, related e2e specs, audit of `menu.composer.wand`, `editor.regex`, `dialog.window.regex-editor` and `list.quick-replies`. |
| Rollback path | Remove `:not(.extension_container)` from the wand selector in `keyboard.js`, the invisible `::before` hit area of the extension switches, the `--qr--target` rules and grip floors in `quick-reply/style.css`, and the `min-block-size` floors in `regex/style.css`. Keep the `--sb-density-floor` token. |
| Last reviewed | 2026-11-17, UI polish sweep (task 7.9). |
| Owner | UI overhaul integrator. |

### `public/script.js` and the TTS extension - menu focus and menu icons

| Field | Value |
| --- | --- |
| File | `public/script.js` [delayed chat autofocus in `getChat()` and `getTemporaryChat()`]; `public/scripts/extensions/tts/index.js` [`addAudioControl()`: `#tts_media_control` class and closed `div`]; `public/index.html` [cache keys only] |
| Area | Focus after a chat loads while a menu or picker is open; the TTS row of the wand menu. |
| Divergence reason | After a chat loads, upstream's delayed autofocus moves focus to the message box, so an open menu, picker or greeting viewer stops answering Escape and the arrow keys. The TTS wand row starts with the play icon, so it never shows an empty icon slot. |
| Target seam | `public/scripts/sillybunny-action-menu.js` (menu layers, Escape from outside); the `#tts_media_control` markup. |
| Adapter shape | One marked guard in each of the two delayed-focus callbacks returns early while focus is in `[role="menu"]`, `[role="listbox"]`, `.sb-action-popover`, `.sb-action-sheet`, `.sbGreetingArt` or `dialog[open]` (so closing the greeting picture viewer with Escape keeps focus on its opener, and a dialog that opens inside the wait keeps the focus it was given). One marked class on the TTS control: `fa-solid fa-circle-play` from the start. |
| Protecting tests | `tests/e2e/dialogs/quick-switcher.e2e.js`; `tests/unit/dialogs/sillybunny-action-menu.test.js`; `tests/e2e/dialogs/composer-menu-sheets.e2e.js`; `tests/audit/surface-audit.e2e.js` (`menu.composer.wand`); `tests/e2e/art/greeting-art.e2e.js` (delayed autofocus); `tests/e2e/dialogs/dialogs-accessibility.e2e.js` (greeting picture viewer, Escape). |
| Validation | 2026-12-27: quick-switcher and action-menu suites passed. |
| Rollback path | Delete the two marked early-return guards in the delayed-focus callbacks of `getChat()` and `getTemporaryChat()`. In `addAudioControl()`, remove `fa-solid fa-circle-play` from the `#tts_media_control` class. Revert the related assertions in the protecting tests. |
| Last reviewed | 2026-12-27, quick switcher PR. |
| Owner | UI overhaul integrator. |

### `public/style.css`, `public/css/select2-overrides.css` and the Quick Reply and Regex extensions - type-ahead lists and list overlays

| Field | Value |
| --- | --- |
| File | `public/style.css` [`:not(.ui-autocomplete)` on the three `body .ui-widget-content` rules]; `public/css/select2-overrides.css` [`!important` border removed from `.select2-dropdown`]; `public/scripts/extensions/quick-reply/style.css` [set switcher list and rows, icon reset, set row metrics]; `public/scripts/extensions/regex/style.css` [script row metrics, row-wrapper overrides, loaded after `sillybunny-tabs.css`]; `public/scripts/extensions/quick-reply/src/ui/ctx/SubMenu.js` [`place()` fallback]; `public/index.html` [cache keys only] |
| Area | Select2 drop-downs, jQuery UI autocomplete lists, the slash-command list, server URL history, the Quick Reply context menu, submenu and set switcher, and the sortable rows of the regex, Quick Reply, logit bias and sampler lists. |
| Divergence reason | Select2, jQuery UI autocomplete, the slash-command list and the Quick Reply menus take the shared popover surface, which draws its edge as a ring. Sortable Regex, Quick Reply and sampler rows take the row metrics. The Quick Reply submenu stays on screen on a phone. |
| Target seam | The shared popover block and `--sb-typeahead-shadow` in `public/css/sillybunny-theme.css`; the row family of `docs/DESIGN.md` (Boxed Lists and Rows). |
| Adapter shape | Marked declarations and rules in the files above. jQuery UI's autocomplete list takes SillyBunny's popover surface, which draws its edge as a ring, so `.select2-dropdown` has no `!important` border. `SubMenu.place()` has one fallback branch: with room on neither side, the submenu opens under its parent item, or above it when the window ends there. |
| Protecting tests | `tests/e2e/extensions/quick-reply-editor.e2e.js`; `tests/e2e/dialogs/swipe-picker.e2e.js`; `tests/e2e/dialogs/sillybunny-overlays.e2e.js`; `tests/unit/lists/characters-menu-contrast-css.test.js`; `tests/audit/surface-audit.e2e.js` (`menu.select2.extension-dropdown`, `menu.autocomplete.*`, `menu.quick-reply.context`, `list.quick-replies`, `list.regex-scripts`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `:not(.ui-autocomplete)` from the three `body .ui-widget-content` rules, restore the `!important` border of `.select2-dropdown`, and delete the marked rules in the Quick Reply and Regex sheets. In `SubMenu.place()`, remove the fallback branch. Run `npm run stamp:css`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js`, `public/scripts/secrets.js`, `public/scripts/user.js`, `public/scripts/group-chats.js`, `public/css/secrets.css` and the Summarize, Quick Reply, Regex and TTS extensions - upstream windows and dialogs

| Field | Value |
| --- | --- |
| File | `public/script.js` [`callPopup` Cancel display left to CSS, first focus on OK or, when OK deletes, on Cancel, and the focus back to the opener on close; delegated Close keydown matches `#groupMemberListPopoutClose` and `.qr--close`]; `public/scripts/user.js` [New User confirm page: `onClosing` veto submits the form; creation callback closes through Back or Cancel]; `public/scripts/group-chats.js` [member popout Close: `role`, `tabindex`, `title`, `aria-label`]; `public/css/secrets.css` [selected row uses `--sb-flat-selected-bg`]; `public/scripts/extensions/memory/index.js` [summary popout Close, `import { t }`]; `public/scripts/extensions/quick-reply/src/ui/ButtonUi.js` and `quick-reply/style.css` [popout Close: role, tab stop, name, density-floor height]; `public/scripts/extensions/regex/editor.html` and `regex/style.css` [Test Mode in the body; group labels at Caption size]; `public/scripts/extensions/tts/index.js` and `tts/style.css` [voice rows use `start` of `createButtonRow`; row margins]; `public/index.html` and `public/style.css` [cache keys only] |
| Area | Upstream dialogs and windows: legacy `#dialogue_popup`, New User, the Regex editor, TTS voices, debug actions, and the Close controls of the summary, group members and Quick Reply popouts. |
| Divergence reason | Upstream's dialogs and windows must follow the dialog tiers: New User is a Dialog page, the legacy `callPopup` dialog is a bottom sheet on phones, and the summary, group member and Quick Reply popouts have Close buttons that the keyboard operates at the target floor. |
| Target seam | `adoptLegacyPopup()` in `public/scripts/sillybunny-editor/sheet-gestures.js`; `promoteQuestion()` in `public/scripts/sillybunny-editor/popup-frame.js`; the `chevron` option of `createRow` and the `start` option of `createButtonRow` in `public/scripts/sillybunny-editor/rows.js`; the Dialog-page rule in `public/css/sillybunny-theme.css`. |
| Adapter shape | Marked one-line hunks and attribute changes in the files above. The behaviour lives in the SillyBunny modules of the target seam. |
| Protecting tests | `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/e2e/dialogs/utility-dialogs.e2e.js`; `tests/e2e/dialogs/window-content-dialogs.e2e.js`; `tests/e2e/dialogs/window-tools-dialogs.e2e.js`; `tests/e2e/dialogs/native-dialog-replacements.e2e.js`; `tests/e2e/dialogs/misc-form-dialogs.e2e.js`; `tests/e2e/mobile/mobile-shell-smoke.e2e.js`; `tests/e2e/dialogs/dialog-initial-focus.e2e.js`; `tests/unit/dialogs/sillybunny-popup-frame.test.js`; `tests/unit/dialogs/sillybunny-sheet-gestures.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove each marked hunk: the `callPopup` focus and Close keydown changes in `script.js`, the New User `onClosing` changes, the member popout Close attributes, the summary and Quick Reply Close changes, the Regex editor and TTS row changes, and the `secrets.css` selection rule. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html`, `public/script.js`, `public/style.css`, `public/css/mobile-styles.css`, `public/css/popup.css` and the Gallery, Expressions and Summarize extensions - picture overlays

| Field | Value |
| --- | --- |
| File | `public/index.html` [two `dragClose` templates]; `public/script.js` [Close keyboard handler]; `public/style.css` [zoomed avatar cap, focus reveal of its controls, opaque `.draggable` windows, six removed rules: `#bgtest`, `#rm_characters_topbar_buttons`, `#GroupFavDelOkBack .menu_button` (the shell toolbar rules style the buttons of the `#GroupFavDelOkBack` slot, see "group editor toolbar slot for extension buttons"), `#form_rename_chat`, `.nanogpt_info_btn`, `.character-greetings-*` and `.character-greeting-label-row`]; `public/css/mobile-styles.css` [zoomed avatar and Visual Novel wrapper rules, moved to `sillybunny-theme.css`]; `public/css/popup.css` [crop and enlarged image heights in a sheet]; `public/scripts/extensions/gallery/index.js` [no inline window background]; `public/scripts/extensions/expressions/style.css` [Visual Novel wrapper box]; `public/scripts/extensions/memory/style.css` [summary popout restore label] |
| Area | The zoomed avatar, the gallery and other draggable windows, the crop and image zoom popups, and the Visual Novel sprites. |
| Divergence reason | At 360px wide, the zoomed avatar's Close lay under the top bar, the Close controls were not keyboard-operable, chat text showed through draggable windows, and Visual Novel sprites covered the composer. SillyBunny caps and centres the avatar, opaques the windows and fits the sprites above the chat. |
| Target seam | `.zoomed_avatar` and `.draggable` (`dragClose` as a button); `resolveOwnFrameSheetTier()` in `public/scripts/sillybunny-editor/popup-frame.js`, reached by `popup.js` through `framePopup()`; `body.waifuMode #visual-novel-wrapper`. |
| Adapter shape | The zoomed avatar is capped to the window less the top bar and centred under it. The `dragClose` controls of the avatar and gallery templates are buttons named Close; one delegated keydown handles Enter and Space. Draggable windows are opaque without blur. Under the overlay breakpoint the crop and image zoom popups are Dialog and Window sheets; above it they keep their own frames. In Visual Novel mode the sprites fill the free area above the chat (`expressions/index.js` keeps its z-index). The summary popout's restore label reaches 4.5:1 on its opaque window. |
| Protecting tests | `tests/e2e/dialogs/picture-overlays.e2e.js`; `tests/audit/picture-overlay-fixtures.e2e.js`; `tests/unit/dialogs/sillybunny-popup-frame.test.js`; `tests/e2e/mobile/side-panel-adapters.e2e.js`; `tests/e2e/mobile/side-panel-engine.e2e.js`; `tests/e2e/dialogs/popup-scroll.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's two `dragClose` templates and the Close handler in `script.js`. Remove the zoomed avatar, focus reveal and opaque `.draggable` rules in `style.css`, the `popup.css` sheet rules, the Gallery background change, the Expressions wrapper box and the summary restore label rule. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/extensions/expressions/index.js` - sprites in the Echo, Whisper and Ripple picture slot

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/expressions/index.js` [loader in `init()`; `sb:expression-changed` in `sendExpressionCall()`; `sb:expression-sprites-changed` in `validateImages()`] |
| Area | The picture slot of the Echo, Whisper and Ripple chat styles. |
| Divergence reason | The Echo, Whisper and Ripple chat styles show a character's expression sprite in the picture slot. They need to know when the expression or its sprite list changes, which upstream's extension does not announce. |
| Target seam | `public/scripts/extensions/expressions/chat-style-sprites.js`, imported by `init()` on first use of one of the three styles; `public/css/sillybunny-chat-styles.css` paints the result. |
| Adapter shape | Three marked hunks: a loader in `init()` that imports the module once when the body has `echostyle`, `whisperstyle` or `ripplestyle` and hands it the extension's own functions; a `sb:expression-changed` event in `sendExpressionCall()`; a `sb:expression-sprites-changed` event in `validateImages()`. The module marks message elements with `data-sb-expression` and `--sb-message-expression` and stores nothing. |
| Protecting tests | `tests/unit/extensions/chat-style-sprites.test.js`; `tests/e2e/extensions/chat-style-expressions.e2e.js`; `tests/e2e/settings/frontend-performance.e2e.js` (start-up resource count). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked loader in `init()` and the `sb:expression-changed` and `sb:expression-sprites-changed` events in `sendExpressionCall()` and `validateImages()`. Delete `chat-style-sprites.js`, its tests and the sprite rules in `sillybunny-chat-styles.css`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/action-loader.js` - start-up splash fade-out

| Field | Value |
| --- | --- |
| File | `public/scripts/action-loader.js` [`dismissPreloader()`] |
| Area | Start-up: removal of the initial HTML splash (`#preloader`) after the first loader hide. |
| Divergence reason | Upstream removes `#preloader` at once, which cuts the splash out. SillyBunny fades it out first, reports the finished boot to the boot guard, and removes it when the transition ends or does not run (Reduced Motion). |
| Target seam | `public/css/loader.css` (`sb-boot-exit` transition); `public/scripts/sillybunny-boot-guard.js` (`window.SillyBunnyBootGuard`). |
| Adapter shape | `dismissPreloader()` stands in place of upstream's `yoinkPreloader()`. It reports the finished boot to the boot guard, adds `sb-boot-exit`, and removes the element when the transition ends or after its duration plus 100 ms. Repeated calls share one promise. A zero duration (Reduced Motion) removes the element at once. |
| Protecting tests | `tests/e2e/home/splash.e2e.js` ("removes the preloader once the app has booted"); `tests/unit/home/sillybunny-splash.test.js`. |
| Validation | 2026-11-20: root lint, unit suite, budgets, contracts and design rules. |
| Rollback path | Replace `dismissPreloader()` with upstream's `yoinkPreloader()` from `refs/remotes/upstream/release`, and change its three callers in `script.js`. Remove the `sb-boot-exit` rules in `loader.css`; keep `sillybunny-boot-guard.js` if other code reads `bootCompleted`. |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | UI overhaul integrator. |

### `public/scripts/i18n.js` - translation writes and the language select

| Field | Value |
| --- | --- |
| File | `public/scripts/i18n.js` [`translateElement()`; translation write; `formatSettingsMacroExamples(element)` call; exported `addLanguagesToDropdown(root)`] |
| Area | Translation of elements at run time, and the UI language select. |
| Divergence reason | Translation writes must not wake the observers of the shell and the settings page. A removed attribute and an unchanged value are skipped, code styling is restored after a write, and the language select can be filled again after the settings split detaches it. |
| Target seam | `public/scripts/sillybunny-settings-macros.js` (`formatSettingsMacroExamples`); `public/scripts/sillybunny-tabs.js`, which calls `addLanguagesToDropdown()` again with the Data content that holds the select. |
| Adapter shape | Four marked hunks: `translateElement()` returns when the `data-i18n` attribute is gone before its queued mutation is delivered; an attribute or text is written only when the translation differs from the present value; `formatSettingsMacroExamples(element)` runs after a translation is written; `addLanguagesToDropdown(root)` is exported, takes a root, skips a select it has filled (`data-sb-languages-loaded`) and binds the named change handler per select. |
| Protecting tests | `tests/unit/settings/sillybunny-data-security.test.js`; `tests/unit/settings/settings-inventory.test.js`; `tests/e2e/home/home-windows.e2e.js` (Welcome window language select). |
| Validation | 2026-11-20: root lint, unit suite, budgets, contracts and design rules. |
| Rollback path | Remove the four marked hunks: the early return in `translateElement()`, the write-only-if-different checks, the `formatSettingsMacroExamples` import and call, and the `root` parameter and `data-sb-languages-loaded` filter of `addLanguagesToDropdown()`. Remove its second call in `sillybunny-tabs.js`. |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | UI and localization integrator. |

### `public/scripts/i18n.js` - start-up helpers loaded inside `initLocales()`

| Field | Value |
| --- | --- |
| File | `public/scripts/i18n.js` [`initLocales()`; the removed static imports of `./power-user.js` and `./secrets.js`]; `public/index.html` [the module script of `public/scripts/power-user.js`] |
| Area | The browser's module graph and the order in which start-up modules load. |
| Divergence reason | `power-user.js` and `secrets.js` are in the import cycle around `script.js`. A static import of them puts `i18n.js` into that cycle, and with it every module that imports `t()` and that a cycle member imports. |
| Target seam | None: the two `import()` calls and the module script are the adapter. |
| Adapter shape | `initLocales()` awaits `fetch('/locales/lang.json')`, `import('./power-user.js')`, and `import('./secrets.js')` together before use; `script.js` has loaded both. `index.html` runs `scripts/power-user.js` as a module script after `scripts/i18n.js`, so `power-user.js` still starts the cycle. |
| Protecting tests | `tests/unit/ci/startup-evaluation-order.test.js` (no read before initialisation at start-up); `tests/unit/chat/smooth-streaming-and-observer-firewalls.test.js` (`initLocales()` calls both helpers); `tests/unit/ci/import-cycle-ratchet.test.js`. |
| Validation | 2026-12-25: root and tests lint, unit suite, budgets, production build, a start in Chromium. |
| Rollback path | Restore the two static imports, remove the hunk in `initLocales()` and the module script in `index.html`. Then add the modules that `tests/unit/ci/import-cycle-ratchet.test.js` names to `tests/support/fixtures/import-cycles.json`. |
| Last reviewed | 2026-12-25, architecture sweep. |
| Owner | UI and localization integrator. |

### `public/scripts/bulk-edit.js` and `public/scripts/filters.js` - selection and filter state of the shared character list

| Field | Value |
| --- | --- |
| File | `public/scripts/bulk-edit.js` [five guards on `characterGroupOverlay.legacyRowSelectionEnabled`]; `public/scripts/filters.js` [`hasAnyFilter({ ignore })`] |
| Area | Characters list: bulk selection, and the check for an active filter. |
| Divergence reason | The shared Characters list owns selection, so upstream's row checkboxes and selection state changes must not run on it. The filter check can also leave out filter types that a view neutralises, such as the main list's group and folder toggles. |
| Target seam | `public/scripts/sillybunny-character-list.js`; the selection mode of `public/scripts/sillybunny-editor/selection-mode.js`. |
| Adapter shape | `bulk-edit.js`: five marked guards on `characterGroupOverlay.legacyRowSelectionEnabled`, so upstream's row checkboxes and state changes run only while the shared list does not own selection. `filters.js`: `hasAnyFilter({ ignore })` leaves the named filter types out of the check, under one marker. |
| Protecting tests | `tests/unit/lists/bulk-edit.test.js`; `tests/unit/lists/bulk-edit-overlay.test.js`; `tests/unit/lists/group-chat-bulk-actions.test.js`; `tests/unit/lists/sillybunny-character-list.test.js`; `tests/unit/lists/sillybunny-character-list-state.test.js`; `tests/unit/lists/sillybunny-group-list-adapters.test.js`; `tests/e2e/lists/character-list.e2e.js`. |
| Validation | 2026-11-20: root lint, unit suite, budgets, contracts and design rules. |
| Rollback path | Remove the five `legacyRowSelectionEnabled` guards in `bulk-edit.js`. In `filters.js`, remove the `ignore` option of `hasAnyFilter()` and the `ignore` argument at its call in `script.js`. Update `tests/unit/lists/bulk-edit-overlay.test.js`. |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | UI overhaul integrator. |

### `public/css/rm-groups.css` and `public/css/st-tailwind.css` - group member lists and settings sizing helpers

| Field | Value |
| --- | --- |
| File | `public/css/rm-groups.css` [removed rules of member lists, row actions, empty texts, search layout, model override inputs: three markers]; `public/css/st-tailwind.css` [`.ds-control-flex`, `.ds-label-bounded`, `.textarea_compact`] |
| Area | Group editor member lists; width helpers of settings rows. |
| Divergence reason | Group member lists are boxed lists that the shared entity list draws, so upstream's member list, row action, empty text, search and model override rules are removed. Settings rows need two opt-in width helpers that leave upstream's helpers unchanged. |
| Target seam | `public/css/sillybunny-entity-list.css` and `public/css/sillybunny-character-editor.css` (member lists); `public/scripts/sillybunny-editor/rows.js` and `public/scripts/sillybunny-settings-presentation.js` (rows that take the helpers). |
| Adapter shape | `rm-groups.css`: the upstream rules of the member lists, their row actions, empty texts, search layout and model override inputs are removed, under three markers that name where each is drawn. `st-tailwind.css`: two added helpers, `.ds-control-flex` and `.ds-label-bounded`, under one marker; `.textarea_compact` takes its size from the `--sb-type-*` scale. |
| Protecting tests | `tests/unit/lists/sillybunny-group-list-adapters.test.js`; `tests/e2e/lists/group-editor-member-lists.e2e.js`; `tests/unit/settings/libadwaita-surface-layers-css.test.js`. |
| Validation | 2026-11-20: root lint, unit suite, budgets, contracts and design rules. |
| Rollback path | Restore the removed rules of `rm-groups.css` from `refs/remotes/upstream/release`, and the markup they style in `group-chats.js`. Delete `.ds-control-flex` and `.ds-label-bounded` and their uses in `rows.js` and the settings modules. Restore the upstream `.textarea_compact` size. |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js`, `public/scripts/extensions/shared.js` and `public/index.html` - Custom endpoint profile Additional Parameters

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`setCustomEndpointPreset()` `parameters` option; `bindCustomEndpointParameterFields()` and `writeCustomEndpointParameter()`, called in `onCustomizeParametersClick()`; Save handler; dropdown change, Delete and `/custom-endpoint-profile` calls; `loadCustomEndpointPresets()` fill; `syncCustomEndpointPresetSelectionBySecretId()`]; `public/scripts/extensions/shared.js` [imports; `getChatCompletionProfileRequestOverrides()` call]; `public/index.html` [Endpoint Profiles description] |
| Area | Custom (OpenAI-compatible) endpoint profiles: the Additional Parameters (`custom_include_body`, `custom_exclude_body`, `custom_include_headers`) saved with a profile, applied when it is selected, and sent by requests through a connection profile that names it. |
| Divergence reason | Upstream has no Custom endpoint profiles; its Additional Parameters are one set that every Custom URL uses. SillyBunny stores them with each endpoint profile (#551), so a switch of endpoint does not send one endpoint's body fields and headers (which can carry a token) to another. A connection profile request sends the values that applying the profile sets. |
| Target seam | `public/scripts/openai-preset-utils.js`: `CUSTOM_ENDPOINT_PARAMETER_KEYS`, `pickCustomEndpointParameters()`, `fillMissingCustomEndpointParameters()`, `getCustomEndpointProfileRequestOverrides()`, `normalizeCustomEndpointPreset()`, `resolveSavedCustomEndpointSelection()`, `upsertCustomEndpointPreset()`, `resolveCustomEndpointSelectionBySecretId()`, `removeCustomEndpointPreset()`, `findCustomEndpointPresetByName()`. |
| Adapter shape | `openai.js`: `setCustomEndpointPreset()` takes `parameters`, stores the picked values on the profile and writes them to `oai_settings`. `bindCustomEndpointParameterFields()` replaces the three upstream `input` handlers of the dialog; `writeCustomEndpointParameter()` writes each edit to `oai_settings` and the selected profile (None stores no edit; an edit after a selection change is dropped). The Save handler stores the live values. The dropdown change, Delete and `/custom-endpoint-profile` pass `parameters`. `loadCustomEndpointPresets()` fills only the selected profile and passes no `parameters` to its apply. `syncCustomEndpointPresetSelectionBySecretId()` writes the stored values of the newly selected profile (empty for None). `shared.js`: `getChatCompletionProfileRequestOverrides()` calls `getCustomEndpointProfileRequestOverrides()`. `index.html`: the Endpoint Profiles description. Each under a `SillyBunny:` marker. |
| Protecting tests | `tests/unit/connections/openai-preset-utils.test.js`; `tests/unit/connections/openai-custom-endpoint-credentials.test.js` (Save, reload, selection, None, Delete, dialog edits, connection profile); `tests/unit/connections/openai-proxy-presets.test.js` (load-time apply, description text); `tests/unit/connections/connection-manager-profile-save.test.js`; `tests/unit/connections/connection-profile-request-fields.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `openai.js`, remove the `parameters` option, `parametersToApply` and its uses in `setCustomEndpointPreset()`, the `parameters:` arguments of the dropdown, Save, Delete and `/custom-endpoint-profile` calls, the `pickCustomEndpointParameters(oai_settings)` spread in Save, the `fillMissingCustomEndpointParameters()` call, the `applyParameters` check and `Object.assign(oai_settings, ...)` in `syncCustomEndpointPresetSelectionBySecretId()`, and both imports. Restore the three upstream `input` handlers (write `oai_settings`, call `saveSettingsDebounced()`) in place of `bindCustomEndpointParameterFields()`. In `shared.js`, remove the marked imports and call. In `openai-preset-utils.js`, remove the keys, the three helpers, its field map, the `parametersToApply` assignments in `upsertCustomEndpointPreset()` and the two spreads in `normalizeCustomEndpointPreset()`. Restore the `index.html` description and the changed test expectations. Profiles lose the three keys at the next save; live parameters stay; a value held only by a non-selected profile is lost. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Preset/API sync owner. |

### `src/private-request-filter.js` and `default/config.yaml` - addresses that reach a private host in another form, and Tailscale

| Field | Value |
| --- | --- |
| File | `src/private-request-filter.js` [import; `privateIpRanges`; `#isPrivateIp()`; `#isAllowedPrivateAddress()`]; `default/config.yaml` [comment under `privateAddressWhitelist.allowedRanges`] |
| Area | Outbound request filtering (SSRF protection). |
| Divergence reason | An unspecified address (`0.0.0.0`, `::`) and an IPv4-mapped IPv6 address (`::ffff:127.0.0.1`) reach a host service, so SillyBunny blocks them as it blocks the plain form; upstream lets both pass. Upstream blocks `100.64.0.0/10`, where users reach their own backends over Tailscale; SillyBunny keeps it open. |
| Target seam | `src/private-address-forms.js` (`unmapIpv4Address()`). |
| Adapter shape | One import, two added ranges (`0.0.0.0/8`, `::/128`) in `privateIpRanges`, and one `unmapIpv4Address()` call each in `#isPrivateIp()` and `#isAllowedPrivateAddress()`, each under a marker. `privateIpRanges` has no `100.64.0.0/10` entry; a marker stands where upstream has it, and the `allowedRanges` comment of `default/config.yaml` says that the range needs no entry. The socket still connects to the address as resolved. |
| Protecting tests | `tests/unit/server/private-request-filter.test.js` (addresses that reach a private host in another form; the shared address space of Tailscale stays open); `tests/unit/server/search-visit.test.js`. |
| Validation | 2026-12-22: `private-request-filter` unit tests, the Tailscale cases also against the code with the range; `100.100.50.100` connects on Node.js and Bun with the filter on. |
| Rollback path | Remove the import, the two ranges and the two `unmapIpv4Address()` calls, then delete `src/private-address-forms.js` and the test block. To follow upstream on Tailscale, add `100.64.0.0/10` back, drop its test and restore upstream's example in `default/config.yaml`. No stored data changes. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server runtime integrator. |

### `public/scripts/chats.js` - message style blocks under @adobe/css-tools 4.5

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [import; `decodeStyleTags()`: `removeUnscopableCss(sheet)` before `sanitizeRuleSet()`] |
| Area | Message rendering: `decodeStyleTags()`, which turns a message's `<style>` blocks into CSS scoped to the message (`.mes_text `) or to an in-chat agent panel. |
| Divergence reason | @adobe/css-tools 4.5 gives `@property`, `@scope` and other at-rules their own node types and parses nested rules. `sanitizeRuleSet()` prefixes only rule selectors, so those nodes would apply to the whole page. SillyBunny removes them, as 4.4 effectively did. |
| Target seam | `public/scripts/sillybunny-style-tag-scope.js` (`removeUnscopableCss()`). |
| Adapter shape | One marked import and one marked `removeUnscopableCss(sheet)` call before `sanitizeRuleSet()`. The helper removes every node type outside the 4.4 set, and throws on a nested rule or at-rule, which `decodeStyleTags()` shows as `CSS ERROR`. |
| Protecting tests | `tests/unit/settings/sillybunny-style-tag-scope.test.js`; `tests/e2e/chat/message-formatting-inline-style.e2e.js` (message style blocks stay inside the message). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the import and the call, delete `sillybunny-style-tag-scope.js` and its unit test, then pin `@adobe/css-tools` to `~4.4.4` in `package.json` and regenerate both lockfiles. Nothing is stored. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/byaf.js` - BYAF character image paths

| Field | Value |
| --- | --- |
| File | `src/byaf.js` [`getCharacterImages()`: `fullImagePath`] |
| Area | BYAF character import: `getCharacterImages()`. |
| Divergence reason | url-join 5.2 rewrites `&` in a path part to `?`, so `images/Tom & Jerry.png` was not found and the import fell back to the default avatar. ZIP entry names are POSIX paths, so `path.posix.join()` builds them without URL rules. |
| Target seam | `none: permanent hook` (one line). |
| Adapter shape | One marked `path.posix.join(path.posix.dirname(characterPath), imagePath)` line in place of `urlJoin(path.dirname(characterPath), imagePath)`, and no `url-join` import. |
| Protecting tests | `tests/unit/data/byaf-import.test.js` (image whose file name has URL characters). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the upstream `urlJoin` line and import, then pin `url-join` to `~5.0.0` in `package.json` and regenerate both lockfiles. Imported cards keep their stored avatar. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/prompt-converters.js`, `src/endpoints/backends/chat-completions.js`, `public/scripts/openai.js`, `public/style.css` and `public/index.html` - prompt cache markers, routing keys and the server request settings

| Field | Value |
| --- | --- |
| File | `src/prompt-converters.js` [`cachingAtDepthForClaude()`, `cachingAtDepthForOpenRouterClaude()`, `cachingSystemPromptForOpenRouter()`]; `src/endpoints/backends/chat-completions.js` [removed start-up caching constants and `isOpenRouterModelCacheable()`; caching and routing calls; `claude.enableAdaptiveThinking`; `convertMessagesToResponsesFormat()`]; `public/scripts/openai.js` [`shouldForwardChatId()` in `createGenerationParameters()`; Request Options description; removed Server Config card]; `public/style.css` [removed `.sb-chat-completion-*` rules]; `public/index.html` [cache keys of `css/sillybunny-theme.css`, `css/sillybunny-tabs.css`] |
| Area | Chat Completions prompt caching: `cache_control` breakpoints, cache routing keys, the OpenAI Responses input, and the Presets rows for the `config.yaml` keys that the server reads for each request. |
| Divergence reason | SillyBunny keeps cache marker placement, the OpenRouter catalog lookup and provider routing keys in `src/prompt-caching.js`, fixing upstream's system, empty, prefill and Responses `instructions` cases. It shows the server request settings in Backend ▸ Presets, where a change applies at once. Upstream's `config.yaml` keys and presets are unchanged. |
| Target seam | `src/prompt-caching.js`; `src/endpoints/server-admin.js`; `public/scripts/local-url-utils.js` (`shouldForwardChatId`); `public/scripts/sillybunny-server-request-settings.js`. |
| Adapter shape | `prompt-converters.js`: the three functions keep their signatures and call `src/prompt-caching.js`. `chat-completions.js`: one marked call each to `applyClaudeRequestCaching()`, `applyOpenRouterRequestCaching()`, `applyNanoGptRequestCaching()`, `applyElectronHubRequestCaching()`, `applyOpenAiSessionCacheKey()` (Chat Completions and Responses) and `applySessionRoutingKey()` (Mistral, Azure OpenAI, xAI); `claude.enableAdaptiveThinking` is read per request; `convertMessagesToResponsesFormat()` lifts only the leading `system`/`developer` run into `instructions`. `openai.js`: one import and one `shouldForwardChatId()` call in `createGenerationParameters()`; the Request Options description (`Tools, media, and reasoning`); the Server Config card removed. `style.css`: its `.sb-chat-completion-*` rules removed. `index.html`: stylesheet cache keys. |
| Protecting tests | `tests/unit/connections/prompt-caching.test.js`; `tests/unit/connections/prompt-converters.test.js`; `tests/unit/connections/upstream-provider-parity.test.js`; `tests/unit/chat/story-mode-request-controls.test.js`; `tests/unit/connections/sillybunny-cache-routing.test.js`; `tests/unit/connections/sillybunny-server-request-settings.test.js`; `tests/unit/server/stylesheet-cache-keys.test.js`; `tests/e2e/connections/prompt-caching-settings.e2e.js`; `tests/e2e/connections/sillybunny-backend-settings.e2e.js`; `tests/e2e/settings/sillybunny-settings-consistency.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's bodies of the three `prompt-converters.js` functions. In `chat-completions.js`, restore the start-up caching constants, `isOpenRouterModelCacheable()`, the inline marker code of the Claude, OpenRouter, NanoGPT and Electron Hub paths and upstream's `convertMessagesToResponsesFormat()`; remove the marked calls. In `openai.js`, restore the Fireworks-only `chat_id` condition and remove the import. Remove the `createServerRequestSettings()` call from `public/scripts/sillybunny-backend-pages.js`, the `sb-openai-prompt-caching` entry from `public/scripts/sillybunny-settings-content.js`, `refreshPresets()` from `public/scripts/sillybunny-tabs.js`, and the `data-sb-sensitivity-owned` check from `public/scripts/sillybunny-settings-presentation.js`. Delete `src/prompt-caching.js`, `sillybunny-server-request-settings.js`, `shouldForwardChatId()` and their tests; revert Lexicon entry A30 and the settings inventory fixture. `server-admin.js` may keep its `YAMLMap` read fix. The settings are then editable only in `config.yaml`, applied after a restart. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and API compatibility integrator. |

### `src/endpoints/openai.js`, `public/scripts/extensions/stable-diffusion/index.js` and `settings.html` - retired Sora 2 video generation removal

| Field | Value |
| --- | --- |
| File | `src/endpoints/openai.js` [removed `POST /generate-video` route; unused `abortOnRequestClose` and `delay` imports]; `public/scripts/extensions/stable-diffusion/index.js` [removed `isSora2` branch of `generateOpenAiImage()`, `openai_duration` default, load, handler and listener]; `public/scripts/extensions/stable-diffusion/settings.html` [removed `#sd_openai_duration` control with `data-sd-model="sora-2,sora-2-pro"`] |
| Area | Image Generation extension: OpenAI provider settings, generation routing and backend video endpoint. |
| Divergence reason | OpenAI retired `sora-2`, `sora-2-pro` and the `/v1/videos` API on 24 September 2026, so requests to them always fail. Upstream still keeps the `/api/openai/generate-video` route, the client routing and the `#sd_openai_duration` control. |
| Target seam | `public/scripts/image-model-catalogs.js` (`getOpenAIImageModels()` lists only `gpt-image-*` models); none for the route and control removal. |
| Adapter shape | Each of the three files carries a marked removal: the route and its two imports, the `isSora2` branch with the `openai_duration` default, load, handler and listener, and the `#sd_openai_duration` control. Saved `extension_settings.sd.openai_duration` keys are ignored without migration. |
| Protecting tests | `tests/unit/connections/image-model-catalogs.test.js`; `tests/unit/connections/image-model-discovery.test.js` (route removed); `tests/unit/connections/image-model-selection.test.js` (no Sora 2 paths); `tests/unit/settings/settings-inventory.test.js`; `tests/audit/settings-inventory.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the route and imports in `openai.js`; restore `openai_duration`, `onOpenAiDurationSelect()`, the `isSora2` branch and the binding in `index.js`; restore the control in `settings.html`; add `#sd_openai_duration` back to `tests/support/fixtures/settings-inventory.json`; remove the two regression tests. Stored settings stay untouched. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and image-generation provider integrator. |

### `src/constants.js`, `src/users.js`, `src/endpoints/chats.js`, `src/server-startup.js` and `src/server-main.js` - conversation storage

| Field | Value |
| --- | --- |
| File | `src/constants.js` [`conversations` line of `USER_DIRECTORY_TEMPLATE`]; `src/users.js` [`UserDirectoryList` typedef line]; `src/endpoints/chats.js` [`export` on `IntegrityMismatchError`, `InvalidChatDataError`, `DestructiveChatSaveError`; `conversationChat` early return in `updateChatRecords()`; `updateChatRecordsAt()`; import]; `src/server-startup.js` [import and `/api/sillybunny-conversation` mount]; `src/server-main.js` [`conversationIndex` import and `close()` in `exitProcess()`] |
| Area | Conversation mode storage on the server: user folders, chat persistence and API routing. |
| Divergence reason | Upstream has no place for conversations. Conversation mode keeps each conversation in its own folder, with one roleplay-format chat file per chat, so a conversation chat gets the same locking, integrity check, save guard, backups and recovery as a roleplay chat, with no message cap. |
| Target seam | `src/conversation-paths.js`, `src/conversation-store.js`, `src/conversation-schema.js`, `src/conversation-index.js`, `src/endpoints/sillybunny-conversation.js`, `src/chat-recovery.js` (`conversation` target type). |
| Adapter shape | `constants.js`: one `conversations` line, which puts the folder in startup folder creation, account backup ZIP, import whitelist and account purge. `users.js`: one typedef line. `chats.js`: the three `export`s; `updateChatRecords()` returns early for a `conversationChat` target through `resolveConversationChatTarget()` and `updateChatRecordsAt()`. `server-startup.js`: import and one `app.use('/api/sillybunny-conversation', ...)`. `server-main.js`: import and `conversationIndex.close()` after `characterIndex.close()`. |
| Protecting tests | `tests/unit/conversation/conversation-user-directory.test.js`; `tests/unit/conversation/conversation-update-chat-records.test.js`; `tests/unit/conversation/conversation-routes.test.js` (also the one mount); `tests/unit/conversation/conversation-store.test.js`; `tests/unit/conversation/conversation-store-chats.test.js`; `tests/unit/conversation/conversation-store-index.test.js`; `tests/unit/conversation/conversation-index.test.js` (also under `bun test`); `tests/unit/conversation/conversation-paths.test.js`; `tests/unit/chat/chat-recovery-endpoints.test.js`; `tests/unit/chat/chat-integrity-rotation.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `conversations` line, the typedef line, the three `export`s, the `conversationChat` early return (`updateChatRecordsAt()` folds back into the function), the router mount, and the `conversationIndex` import and `close()` call. Delete the seam modules. Conversations stay in `conversations/`; an older build needs them restored by hand from `backups/_conversation_migration/<date>/sillybunny_conversation.json`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/data-maid.js` - uploads that conversation chats name

| Field | Value |
| --- | --- |
| File | `src/endpoints/data-maid.js` [`readConversationChatMessages` import; loop at the end of `#collectChatAndGroupReferences()`] |
| Area | Images and files that Data Maid takes as in use (`#collectImages()`, `#collectFiles()`). |
| Divergence reason | Data Maid offers an image or file for deletion unless a chat in `chats/` or `group chats/` names it. Conversation chats live in `conversations/<conversationId>/chats/`, which upstream does not read, so their uploads and generated pictures would show as loose while the chat still shows them. |
| Target seam | `src/conversation-media-references.js` (`readConversationChatMessages()`). |
| Adapter shape | One import and one marked loop at the end of `#collectChatAndGroupReferences()`, which calls `readConversationChatMessages(this.directories, { strict: true })` and passes each record to `recordMessage()`. `strict` rejects on a read failure, so a skipped chat cannot make its files look loose. The group avatar is not listed. |
| Protecting tests | `tests/unit/data/data-maid-conversations.test.js`; `tests/unit/data/data-maid-external-media.test.js`; `tests/unit/data/data-maid-fonts.test.js`; `tests/unit/extensions/sillybunny-chats-archive.test.js` (mocks `src/util.js` by name). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the import and the marked loop, then delete `src/conversation-media-references.js`. No stored data changes. Data Maid then lists files that only a conversation chat names as loose. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/settings.js` - conversation migration before a settings read

| Field | Value |
| --- | --- |
| File | `src/endpoints/settings.js` [`ensureMigrated` import; `try` block at the start of the `POST /get` handler] |
| Area | Settings: `POST /api/settings/get`, which gives the page its stored settings at boot. |
| Divergence reason | Conversations move out of `settings.json` into the user's `conversations/` folder. The move must finish before the page reads its settings version, or the page's next settings save fails on an old version. Upstream's `/get` handler only reads the file. |
| Target seam | `ensureMigrated()` in `src/conversation-migration.js`. |
| Adapter shape | One import and one `try` block at the start of `/get`. It calls `ensureMigrated(request.user)` before `settings.json` is read. When the state is `migrated` and the settings file stamp changed, it deletes the `singleFileCache` and `settingsResponseCache` entries. It logs a thrown error and goes on. |
| Protecting tests | `tests/unit/conversation/conversation-settings-read-migration.test.js` (real `/get` and `/save` routes); `tests/unit/conversation/conversation-migration.test.js`; `tests/unit/conversation/conversation-migration-routes.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the import and the `try` block. Settings are then read as upstream reads them. A user whose conversations have not moved yet has them moved later, so the page's next settings save is refused until it reloads. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Settings and conversation integrator. |

### `public/scripts/welcome-screen.js` - Home recent chats and pins of conversations

| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js` [`PinnedChatsManager.getKey()`; recent chat fields; `getRecentChats()`; Home open, rename and delete calls] |
| Area | Home Recent Chats rows of Conversation Mode: pin key, open, rename and delete. |
| Divergence reason | Home lists recent chats of Conversation mode among those of roleplay. A conversation chat is no file in `chats/`, so a row names it by conversation id and chat id and pins it under a key built from them. Home waits briefly for the conversation list. |
| Target seam | `public/scripts/sillybunny-conversation/` (`loadConversationWelcomeChats()`, `openWelcomeConversation()`, `openConversationWorkspaceForAvatar()`, `renameConversationChat()`, `deleteConversationWelcomeChat()`); `public/scripts/sillybunny-home/focus.js` (`readRecentChatIdentity()`); `public/scripts/templates/sillybunnyHome.html`. |
| Adapter shape | A recent chat of a conversation carries `conversation_id` and `conversation_chat_id`; the template writes `data-conversation-id` and `data-conversation-chat-id`. `PinnedChatsManager.getKey()` returns `conversation_<conversationId>_<chatId>`. `getRecentChats()` awaits `loadConversationWelcomeChats()`, which waits three seconds at most. Open calls `openWelcomeConversation()` (falling back to `openConversationWorkspaceForAvatar()`) so Home uses Conversation mode's persona; rename and delete await the Conversation functions. Home helper parameters are named `chatId`. |
| Protecting tests | `tests/unit/home/sillybunny-home-recent-chat.test.js`; `tests/unit/home/sillybunny-home-focus.test.js`; `tests/unit/conversation/sillybunny-conversation-settings-store.test.js` (recent chat fields); `tests/e2e/home/home-assistants.e2e.js`; `tests/e2e/home/home-layout.e2e.js`; `tests/e2e/home/home-state.e2e.js`. |
| Validation | 2026-12-27: focused Home, conversation and persona-memory unit/E2E suites passed. |
| Rollback path | Revert the marked conversation hunks in `welcome-screen.js` (the two fields, the pin key, the awaited `loadConversationWelcomeChats()`, open and delete calls), the matching template attributes and `readRecentChatIdentity()`. Roll back with the conversation storage entry. Pins already moved stop matching. No stored data changes. |
| Last reviewed | 2026-12-27, persona chat memory PR. |
| Owner | UI overhaul integrator. |

### `src/endpoints/characters.js` - conversations of a deleted or renamed card

| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` [import; `/rename` handler; `/delete` handler when `delete_chats` is true] |
| Area | `POST /api/characters/delete` and `POST /api/characters/rename`: what each does to the user's conversation folders. |
| Divergence reason | A conversation names its characters by avatar file. Upstream's routes change the card, its chats, backups and thumbnail only, so a conversation would keep a gone or old file name. SillyBunny deletes the conversations of a card deleted with its chats, and rewrites the avatar file name on rename. |
| Target seam | `src/conversation-cleanup.js` (`deleteConversationsOfCharacter()`, `renameCharacterInConversations()`), built on `src/conversation-store.js`. |
| Adapter shape | Two imports. In `/rename`, one `ensureMigrated()` call before the card file changes its name, so that conversations still in `settings.json` are in the store, and one `await renameCharacterInConversations()` after the card is renamed and before the answer. In `/delete`, one `deleteConversationsOfCharacter()` call after the card and its metadata go, only when `delete_chats` is true. Each call answers a count and never throws. |
| Protecting tests | `tests/unit/conversation/conversation-cleanup-routes.test.js` (real routes); `tests/unit/conversation/conversation-cleanup.test.js`; `tests/unit/server/character-route-inputs.test.js` (route guards). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the imports, the two `/rename` calls, and the `/delete` call with its `delete_chats` condition. Deleted cards leave their conversation folders on disk, and renamed cards leave the old file name in conversations. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/avatars.js` - conversations of a deleted persona

| Field | Value |
| --- | --- |
| File | `src/endpoints/avatars.js` [import; `POST /delete` handler after the file unlink and thumbnail drop] |
| Area | `POST /api/avatars/delete`, the one route that deletes a persona: its effect on conversation folders. |
| Divergence reason | A conversation belongs to one persona. Upstream's route removes the persona file and thumbnail only, so its conversations would stay with no persona to show them. SillyBunny deletes them with the persona. |
| Target seam | `src/conversation-cleanup.js` (`deleteConversationsOfPersona()`), built on `src/conversation-store.js`. |
| Adapter shape | One import and one call after the persona file is unlinked and its thumbnail is dropped. The call is synchronous, so the handler stays a plain function and a throw from a bad body stays an Express error. It answers a count and never throws. |
| Protecting tests | `tests/unit/conversation/conversation-persona-delete-route.test.js` (real route); `tests/unit/conversation/conversation-cleanup.test.js`; `tests/unit/server/hostile-file-names-media.test.js` (route guards). |
| Validation | 2026-11-25: root lint; `npm run test:unit` in `tests/`; persona specs; `bun server.js` and `node server.js` with `curl` to `/api/avatars/delete`; the route test fails with the call removed. |
| Rollback path | Remove the import and the `deleteConversationsOfPersona()` call in `/delete`. A deleted persona leaves its conversation folders on disk. No stored data changes. |
| Last reviewed | 2026-11-25, conversation mode rework, task 3A. |
| Owner | Server and data compatibility integrator. |

### `public/script.js` - Delete messages takes the selection mode

| Field | Value |
| --- | --- |
| File | `public/script.js` [`openMessageDelete()`; `messageDeleteRequestId`; `clearChat()` reset of `is_delete_mode`; exported `removeRenderedMessagesFrom`]; `public/index.html` [cache key of `sillybunny-tabs.css`]; `public/scripts/power-user.js` [cache key of `sillybunny-chat-styles.css`] |
| Area | Roleplay's "Delete messages": Options > Delete messages and `/del` with no number. |
| Divergence reason | Upstream shows a checkbox on each message, takes one message and everything after it, and confirms with a bar. SillyBunny gives roleplay and conversation mode one selection mode: any messages, Shift ranges, Select All, a count, and Delete behind a confirmation. Entry points, ids and events stay the same. |
| Target seam | `public/scripts/sillybunny-message-selection.js` (`openMessageSelection`), `public/scripts/sillybunny-message-selection-utils.js`, on `public/scripts/sillybunny-editor/message-selection.js`. |
| Adapter shape | `openMessageDelete` keeps its guard (a generating reply refuses the mode), tracks `messageDeleteRequestId` and `chatRenderVersion` (`isStillWanted`), and calls `openMessageSelection({ deleteToolCalls, isStillWanted, syncWindowControls, onExit })` through a dynamic `import()`. `clearChat()` resets `is_delete_mode`. `syncWindowControls` calls `printMessages()` or `syncChatHistoryWindowControls()`. `removeRenderedMessagesFrom` is a new marked export. Upstream's `.mes` click, `#dialogue_del_mes_ok` and `#dialogue_del_mes_cancel` handlers stay and have no effect. |
| Protecting tests | `tests/e2e/chat/message-selection-roleplay.e2e.js`; `tests/unit/chat/sillybunny-message-selection-utils.test.js`; `tests/unit/chat/sillybunny-message-selection-races.test.js`; `tests/frontend/DeleteToolCalls.e2e.js`; `tests/foundation/message-actions.e2e.js` (delete mode is the selection mode); `tests/unit/lists/sillybunny-selection-mode.test.js`; `tests/unit/ci/script-export-surface.test.js` (export snapshot). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's `openMessageDelete()` body (the `#dialogue_del_mes` bar, `.del_checkbox`, `is_delete_mode`). Remove the `removeRenderedMessagesFrom` export and its line in `tests/unit/ci/__snapshots__/script-export-surface.test.js.snap`. Delete the two `sillybunny-message-selection` modules. Upstream's handlers work again. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js` - the zoomed avatar opens through the avatar viewer

| Field | Value |
| --- | --- |
| File | `public/script.js` [`$(document).on('click', '.mes .avatar', …)` handler; `dragElement` and `loadMovingUIState` dropped from the import lists]; `public/index.html` [cache key of `css/sillybunny-theme.css`] |
| Area | The zoomed avatar of a message in roleplay and conversation mode. |
| Divergence reason | Upstream's click handler builds the zoomed window in place. SillyBunny has one module that opens, toggles and closes the zoomed avatar, so a character's picture opens at the same place and with the same saved Moving UI position in both modes. |
| Target seam | `public/scripts/sillybunny-avatar-viewer.js` (`toggleZoomedAvatar`, `getZoomedAvatarKey`). |
| Adapter shape | The handler keeps its DOM reading (`is_user`, `is_system`, picture and thumbnail sources, persona and character checks). In place of the window-building code it calls `toggleZoomedAvatar({ file, src })` through a dynamic `import()`. A message with no picture opens nothing. The Close keydown handler and the Escape handling of `RossAscends-mods.js` stay. |
| Protecting tests | `tests/e2e/dialogs/avatar-viewer.e2e.js`; `tests/unit/dialogs/sillybunny-avatar-viewer.test.js`; `tests/unit/android/android-avatar-resource-budget.test.js` (handler reading and call); `tests/e2e/settings/has-scope.e2e.js`; `tests/e2e/dialogs/picture-overlays.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Put the window code back in the handler, restore the `dragElement` and `loadMovingUIState` imports, and delete `public/scripts/sillybunny-avatar-viewer.js`. Conversation mode's `chrome.js` calls that module, so remove those calls or restore its own window code. Moving UI positions saved under `zoomFor_<key>` still work. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `src/endpoints/users-admin.js` - conversation index cleanup on user purge

| Field | Value |
| --- | --- |
| File | `src/endpoints/users-admin.js` [`conversationIndex` import; `POST /delete` when `request.body.purge` is truthy] |
| Area | Account administration: dropping purged user conversation previews from `_cache/conversations.sqlite`. |
| Divergence reason | SillyBunny keeps conversation message previews in `_cache/conversations.sqlite`. Purging a user removes the user's folder, but the index still holds the rows, so SillyBunny drops them. Upstream has no such index. |
| Target seam | `conversationIndex.retain()` in `src/conversation-index.js`. |
| Adapter shape | Imports `conversationIndex`. Calls `conversationIndex.retain(directories.conversations, [])` in a best-effort `try/catch` right after `fsPromises.rm(directories.root, ...)` removes a purged user's data folder. Both hunks carry `SillyBunny:` markers. |
| Protecting tests | `tests/unit/server/users-admin-routes.test.js` (purge removes the user's rows from `conversationIndex`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `conversationIndex` import and the marked `try` block that calls `conversationIndex.retain(directories.conversations, [])` after the folder removal in `POST /delete`. Update `tests/unit/server/users-admin-routes.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `public/script.js` - Continue saves stored message text

| Field | Value |
| --- | --- |
| File | `public/script.js` [`Generate()`: the `coreChat` map `original_mes`; both Continue `continue_mag` assignments; two removed `promptReasoning.removePrefix(continue_mag)` calls; the `!dryRun` condition of the Continue timer rewrite] |
| Area | Continue persistence when prompt-only changes alter the prompt copy, and the stored generation timer. |
| Divergence reason | The port of upstream PR #6130 (merge `c39479adc`) differs in one source: `original_mes` is `chatItem.mes`, not the local `message`. The local `message` is the prompt source (substituted first message, empty companion history host, in-chat agent regex output), and saving it would overwrite the stored message on Continue. |
| Target seam | `Generate()` in `public/script.js`. |
| Adapter shape | One marked line, `original_mes: chatItem.mes`, in the object that the `coreChat` map returns. The two `continue_mag = coreChat[j].original_mes ?? coreChat[j].mes` assignments and the removal of both `promptReasoning.removePrefix(continue_mag)` calls are upstream's lines and carry no marker. The timer rewrite follows upstream's hidden-message refusal and warning (#6361); its marked condition adds `!dryRun`, because a dry run only builds the prompt. |
| Protecting tests | `tests/unit/chat/story-mode-request-controls.test.js` (`Continue preserves stored message text`; five cases fail without the change); `tests/frontend/ContinueHiddenMessage.e2e.js` (a refused Continue keeps the timer). |
| Validation | 2026-12-21: `ContinueHiddenMessage` and `story-mode-request-controls` pass; root and tests lint. |
| Rollback path | Remove the `original_mes: chatItem.mes` line, restore `continue_mag = coreChat[j].mes` at both sites and the two `promptReasoning.removePrefix(continue_mag)` calls, and remove the five Continue tests. Stored chats stay unchanged. Remove `!dryRun` from the timer condition to restore upstream's; keep the refusal before the rewrite. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.1 sync |
| Owner | Core frontend and generation runtime integrator. |

### `public/script.js` - dropped character files return their avatars

| Field | Value |
| --- | --- |
| File | `public/script.js` [`processDroppedFiles()`] |
| Area | Character import from drops, Assets, Welcome, card replacement and `SillyTavern.getContext().processDroppedFiles`. |
| Divergence reason | SillyBunny's drops share `runCharacterImport()` with the Import tab, which needs a result row for each file. Upstream's `processDroppedFiles()` returns the avatar file names of the imported characters (#6451), which extensions read. |
| Target seam | `runCharacterImport()` in `public/script.js`; the Import tab in `public/scripts/sillybunny-character-import.js`. |
| Adapter shape | A marked hunk. `processDroppedFiles()` calls `runCharacterImport()` with the drop MIME gate, the file name map and `select-last`, and returns the `id` of each successful result in file order. |
| Protecting tests | `tests/frontend/CharacterCards.e2e.js`; `tests/unit/data/character-import-operation.test.js` (drops return imported avatars). |
| Validation | 2026-12-21: `CharacterCards` and the import unit suites pass; root and tests lint. |
| Rollback path | Return nothing from `processDroppedFiles()`. Extensions then cannot tell which characters a drop imported. No stored data changes. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.1 sync |
| Owner | Character import and extension compatibility integrator. |

### `public/scripts/extensions/expressions/index.js` and `public/css/mobile-styles.css` - idle poll caching and simplified icon-control selectors

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/expressions/index.js` [`moduleWorker()` poll; `setImage()`; `removeExpression()`; state flags]; `public/css/mobile-styles.css` [icon-control `:has()` rule] |
| Area | Expressions 2-second `moduleWorker` poll and mobile icon-control `:has()` selector matching. |
| Divergence reason | Upstream calls `removeExpression()`, `.is(':visible')` and jQuery `.show()`/`.hide()` every 2 seconds, even on idle Home or in hidden tabs, which forces style and layout reads. The icon-control override chained five `:has()` pseudo-classes per button; fewer `:has()` match the same elements with less selector work. |
| Target seam | Boolean state guards (`expressionRemovedForEmptyChat`, `lastVnMode`, `vnWrapperInitialized`, `lastOfflineModeDisplayed`, `pendingNewChat`) in `expressions/index.js`; icon-control sizing contract in `public/css/sillybunny-theme.css`. |
| Adapter shape | `index.js`: keep `newChat` in `pendingNewChat` when `document.hidden` skips `moduleWorker()`; run `removeExpression()` once per transition into an empty chat; cache visual-novel wrapper and offline banner visibility so jQuery calls run only on a change; reset `expressionRemovedForEmptyChat` in `setImage()` and `lastOfflineModeDisplayed` in `removeExpression()`. `mobile-styles.css`: marked rule with `:not(span, small, b, strong)` on `:only-child` branches and `:not(:has(> :is(span, small, b, strong)))` on `input[hidden] +` branches. |
| Protecting tests | `tests/unit/settings/sillybunny-idle-render-contracts.test.js`; `tests/unit/settings/icon-control-sizing-css.test.js`; `tests/unit/ci/mobile-css-budgets.test.js`; `tests/unit/settings/css-has-scope.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the state flags, the `document.hidden` early return and the guards in `expressions/index.js` to restore unconditional 2-second jQuery calls. Restore the expanded `:not(:has(> ...))` chain in `mobile-styles.css` and `tests/unit/settings/icon-control-sizing-css.test.js`. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend performance owner. |

### `public/scripts/keyboard.js` and `public/scripts/a11y.js` - combined selector queries and scoped observer rescans

| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` [`MutationObserver` callback; selector cache; `registerInteractableType()`]; `public/scripts/a11y.js` [`applyA11yRules()`] |
| Area | Global `document.body` `MutationObserver` callbacks for keyboard focusability and ARIA roles. |
| Divergence reason | Upstream `keyboard.js` runs 30 `querySelectorAll` calls per mutated element and rescans the whole subtree on every `class` toggle. Upstream `a11y.js` runs `querySelectorAll(a11ySelector)` and all 8 rules on every added leaf during streaming. Both cause thousands of redundant DOM queries. |
| Target seam | `public/scripts/keyboard.js` (`rebuildSelectorCaches()`, `collectDescendantAffectingClasses()`, `classChangeAffectsDescendants()`); leaf-element and root-match gate in `applyA11yRules()` in `public/scripts/a11y.js`. |
| Adapter shape | `keyboard.js`: one comma-joined selector (invalidated by `registerInteractableType()`); observe `class` with `attributeOldValue: true`; rescan descendants only when `disabled`, `not_focusable`, or a class used as an ancestor or inside `:not()`, `:is()`, `:where()` or `:has()` changed (an unreadable selector counts every class); skip descendant queries when `childElementCount === 0`. `a11y.js`: test `element.matches(a11ySelector)` before the rule loop; skip `querySelectorAll` for leaves. |
| Protecting tests | `tests/unit/settings/sillybunny-observer-scoping.test.js`; `tests/unit/settings/sillybunny-keyboard-selector-cache.test.js`; `tests/unit/settings/sillybunny-keyboard-enter.test.js`; `tests/unit/chat/composer-control-roles.test.js`; `tests/unit/settings/top-bar-control-roles.test.js`; `tests/unit/settings/sillybunny-entity-tag-accessibility.test.js`. |
| Validation | 2026-11-23: `npm run lint`, `tests/` eslint, `npm run check:frontend-budgets`, `npm run check:design-rules`, `npm run check:frontend-contracts`, focused keyboard, a11y and observer unit suites. |
| Rollback path | In `keyboard.js`, remove `rebuildSelectorCaches()`, `collectDescendantAffectingClasses()`, `readClassName()`, `getCombinedInteractableSelector()`, `classChangeAffectsDescendants()`, `attributeOldValue: true` and the `scanDescendants` gate. In `a11y.js`, restore `[element, ...element.querySelectorAll(a11ySelector)]`. No stored data changes. |
| Last reviewed | 2026-11-23, Track 1 Slice 1B performance pass. |
| Owner | Frontend performance owner. |

### `public/script.js`, `public/scripts/reasoning.js` and `public/scripts/util/stream-fadein.js` - streaming reasoning dirty-checks, scroll coalescing, and segmenter reuse

| Field | Value |
| --- | --- |
| File | `public/script.js` [`captureChatMessageResizeViewportState()`; `refreshObservedChatMessageResizeViewportStates()`; `disposeChatMessageResizeObserver()`; `refreshChatMessageResizeState()`; `setFirstSwipe()`]; `public/scripts/reasoning.js` [`updateReasoningUI()`, `updateReasoning()`, `ReasoningHandler.updateDom()`]; `public/scripts/util/stream-fadein.js` [`segmentTextInElement()`] |
| Area | Streaming updates, reasoning DOM and regex, `#chat` scroll anchors, and stream fade-in segmentation. |
| Divergence reason | Upstream re-formats and morphs an unchanged reasoning block on every prose tick, runs `getRegexedString()` twice per tick, refreshes viewport anchors on every scroll event with full linear scans, deep-clones `message.extra` on every intermediate swipe tick, and allocates an `Intl.Segmenter` per tick. |
| Target seam | `public/scripts/chat-render-lifecycle/anchor.js` (binary search); dirty-tracking fields in `ReasoningHandler` in `reasoning.js`; `segmenterCache` in `stream-fadein.js`; rAF coalescing and shallow swipe updates in `script.js`. |
| Adapter shape | `script.js`: skip anchor scans while pinned near the bottom during streaming; coalesce `refreshObservedChatMessageResizeViewportStates()` to one `requestAnimationFrame`, cancelled in `disposeChatMessageResizeObserver()`; default `refreshChatMessageResizeState()` to the microtask-shared delivery state; shallow-copy `extra` in intermediate `setFirstSwipe()` ticks, full `structuredClone` on initial, final and stop. `reasoning.js`: plain-message fast path in `updateReasoningUI()`; cache regexed inputs and rendered DOM. `stream-fadein.js`: cache `Intl.Segmenter` per granularity; assign `span.textContent`. |
| Protecting tests | `tests/unit/chat/chat-render-lifecycle-anchor.test.js`; `tests/unit/chat/chat-render-lifecycle-message-rendering.test.js`; `tests/unit/mobile/mobile-streaming.test.js`; `tests/unit/chat/sillybunny-streaming-render-guards.test.js`; `tests/unit/chat/reasoning-token-accounting.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `pendingChatMessageResizeViewportRefreshFrame`, the near-bottom anchor skip, the delivery-state default and the shallow copy in `script.js`; the plain-message fast path and `#last*` caches in `reasoning.js`; `segmenterCache` and restore `innerText` in `stream-fadein.js`. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend performance owner. |

### `public/scripts/PromptManager.js` and `public/scripts/openai.js` - deferred prompt renders, owned list skip, and batched preset saves

| Field | Value |
| --- | --- |
| File | `public/scripts/PromptManager.js` [`render()`; `#isPromptSurfaceHidden()`; `#isPromptEditorOwned()`; `flushDeferredRender()`; injection-position listener]; `public/scripts/openai.js` [`loadOpenAISettings()`; `onSettingsPresetChange()`; `scheduleOpenAiSettingsSave()`] |
| Area | Prompt Manager rendering, injection-position listener lifecycle, OpenAI settings hydration, and preset switching. |
| Divergence reason | Upstream `PromptManager.render()` runs a dry-run generation and builds hidden legacy list DOM and sortables even when the editor tab is closed or owned by SillyBunny, and leaks `change` listeners. Upstream `openai.js` scans `settingsToUpdate` in a loop (`O(K^2)`) and fires dozens of redundant saves per preset switch. |
| Target seam | `public/scripts/PromptManager.js` guards, paired with `public/scripts/sillybunny-prompt-editor.js`; `settingsToUpdateByKey` and `scheduleOpenAiSettingsSave()` in `public/scripts/openai.js`. |
| Adapter shape | `PromptManager.js`: defer `render()` in a closed drawer, inactive `.sb-shell-panel` or hidden `#sb-settings-page`; flush on `sb:shell-tab-activated` for backend `editor`; when owned by `.sb-prompt-owned`, keep the legacy shell once, skip `renderPromptManagerListItems()` and `makeDraggable()`; reuse `this.boundHandleInjectionPositionChange`. `openai.js`: index `settingsToUpdate` once by key; wrap `onSettingsPresetChange()` in `isApplyingOpenAiPreset = true`, recalculate costs once, cancel the pending save; route control handlers through `scheduleOpenAiSettingsSave()`. |
| Protecting tests | `tests/unit/editors/sillybunny-prompt-preset-performance.test.js`; `tests/unit/editors/prompt-manager-lifecycle-rendering.test.js`; `tests/unit/editors/prompt-manager-lifecycle.test.js`; `tests/unit/editors/sillybunny-prompt-editor.test.js`; `tests/unit/connections/openai-sampling-profiles.test.js`; `tests/unit/connections/openai-proxy-presets.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `pendingDeferredRender`, `forcingDeferredRender`, `boundHandleInjectionPositionChange`, `#isPromptEditorOwned()`, `#isPromptSurfaceHidden()` and `flushDeferredRender()` in `PromptManager.js`. Remove `settingsToUpdateByKey`, `isApplyingOpenAiPreset` and `scheduleOpenAiSettingsSave()` in `openai.js` and restore direct `saveSettingsDebounced()` calls. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend performance owner. |

### `src/endpoints/chats.js`, `src/endpoints/characters.js`, `public/script.js`, `public/scripts/itemized-prompts.js`, `public/scripts/macros/engine/MacroEngine.js`, `public/scripts/world-info.js`, `public/scripts/backgrounds.js`, and `public/scripts/tokenizers.js` - chat OOM guards, bounded session caches, and macro/WI fast paths

| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` [calls `isSameChatSaveContentFast()` from `../chat-save-comparison.js`]; `src/endpoints/characters.js` [`simple: true` chat listings]; `public/script.js` [`getExistingCharacterChats()`, `deleteCharacterChatByName()`, `substituteParams()`, `substituteParamsLegacy()`, `#dialogue_del_mes_ok`, `trimItemizedPrompts()` call after `push` in `Generate()`]; `public/scripts/itemized-prompts.js` [`trimItemizedPrompts()` calls on load, save and add]; `public/scripts/macros/engine/MacroEngine.js` [`canFastReturnPlainText()`, `evaluate()`]; `public/scripts/world-info.js` [`parseRegexFromString()`, `WorldInfoBuffer`]; `public/scripts/backgrounds.js` [`THUMBNAIL_BLOBS`]; `public/scripts/tokenizers.js` [`evictTokenCacheForChat()`, `CHAT_DELETED` listener] |
| Area | Chat memory ceilings, browser cache bounds, bulk deletion observer cleanup, MacroEngine and World Info scanning. |
| Divergence reason | Loading or deleting a character's chats read every `.jsonl` in full, and save comparison parsed identical payloads twice. In long sessions `itemizedPrompts`, `tokenCache`, `THUMBNAIL_BLOBS` and bulk message removal kept unbounded heap and detached DOM. `substituteParams()` and `WorldInfoBuffer` repeated environment builds, haystack concatenation, lowercasing and regex compilation. |
| Target seam | `src/chat-save-comparison.js` (`isSameChatSaveContentFast()`); `src/chat-recovery.js` (streaming line scanner); `public/scripts/sillybunny-settings-sync.js` (SHA-256 fingerprint); `src/chat-last-message-date.js` (`readChatLastMessageDate()`); bounded helpers in their own modules (`trimItemizedPrompts()`, `evictTokenCacheForChat()`, `cacheThumbnailBlobUrl()`, `MacroEngine.canFastReturnPlainText()`, `WorldInfoBuffer` caches). |
| Adapter shape | `chats.js`: calls `isSameChatSaveContentFast()` in `chat-save-comparison.js` to skip reparsing byte-equal rows. `characters.js`: `simple: true` listings give `last_mes` from `readChatLastMessageDate()` and keep the recoverable target fallback. `script.js`: `simple: true` in the two chat-list calls; plain-string fast return in the two `substituteParams` functions; `unobserveChatMessageResize()` before bulk removal; `trimItemizedPrompts(itemizedPrompts)` after `push` in `Generate()`. `itemized-prompts.js`: cap at `MAX_ITEMIZED_PROMPTS = 500` per chat when it loads, saves and adds a set. `MacroEngine.js`: track non-core processors, fast-return plain strings. `world-info.js`: non-slash short-circuit, whole-word regex cache, memoised haystacks. `backgrounds.js`: 64-entry LRU, revoke evicted URLs. `tokenizers.js`: evict a chat's token bucket on `CHAT_DELETED`. |
| Protecting tests | `tests/unit/chat/sillybunny-memory-engine.test.js`; `tests/unit/chat/chat-recovery.test.js`; `tests/unit/chat/chat-recovery-endpoints.test.js`; `tests/unit/chat/chat-files-hardening.test.js`; `tests/unit/chat/characters-chats-simple-listing.test.js`; `tests/unit/chat/sillybunny-itemized-prompts-cap.test.js`; `tests/unit/chat/sillybunny-itemized-prompts-generate-cap.test.js`; `tests/unit/settings/sillybunny-settings-sync.test.js`; `tests/unit/connections/token-cache-bounds.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the byte-equal skip in `isSameChatSaveContentFast()` (`src/chat-save-comparison.js`), the `readChatLastMessageDate()` call in `simple` listings, the `simple: true` flags, `canFastReturnPlainText()` fast paths, the `trimItemizedPrompts()` calls in `itemized-prompts.js` and `script.js`, the `unobserveChatMessageResize()` calls in `#dialogue_del_mes_ok`, the `WorldInfoBuffer` caches, `cacheThumbnailBlobUrl()` and the `CHAT_DELETED` listener. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend performance owner. |

### `public/script.js` - settings sync fingerprint call sites

| Field | Value |
| --- | --- |
| File | `public/script.js` [`getSettings()`; `saveSettingsInner()`] |
| Area | Settings boot fingerprinting and debounced settings save unchanged-skip fast path. |
| Divergence reason | `settingsSync.getFingerprint()` returns a promise, because the SHA-256 digest runs in `crypto.subtle` where the page has it. Both call sites wait for it. |
| Target seam | `public/scripts/sillybunny-settings-sync.js` (`getFingerprint()`: canonical JSON, then SHA-256, with a JavaScript fallback where `crypto.subtle` is missing, such as a LAN address over plain HTTP). |
| Adapter shape | Two marked call sites: `getSettings()` awaits the fingerprint of `data.settings`; `saveSettingsInner()` builds `body` first and awaits the fingerprint of `body`, so the remembered fingerprint is of the text the server receives. |
| Protecting tests | `tests/unit/settings/sillybunny-settings-sync.test.js`; `tests/unit/chat/sillybunny-memory-engine.test.js`; `tests/unit/connections/openai-custom-endpoint-credentials.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the two `await` keywords and markers in `script.js`, and revert `sillybunny-settings-sync.js` to a function that returns the canonical JSON string. No stored settings or sync contract changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend performance integrator. |

### Lazy heavy routers, lazy heavy dependencies, and hot API scaling

| Field | Value |
| --- | --- |
| File | `src/server-startup.js` [`lazyRouter()` mounts]; `src/transformers.js`, `src/request-proxy.js`, `src/users.js`, `src/endpoints/avatars.js`, `src/endpoints/backgrounds.js`, `src/endpoints/characters.js`, `src/endpoints/content-manager.js`, `src/endpoints/extensions.js`, `src/endpoints/google.js`, `src/endpoints/horde.js`, `src/endpoints/image-metadata.js`, `src/endpoints/settings.js`, `src/endpoints/speech.js`, `src/endpoints/thumbnails.js`, `src/endpoints/tokenizers.js`, `src/endpoints/translate.js`, `src/endpoints/vectors.js`, `src/endpoints/worldinfo.js` [lazy imports, stat-validated caches, bulk and zero-copy fast paths; each hunk carries a `SillyBunny:` marker] |
| Area | Server boot graph, optional routers, heavy imports and hot backend API routes. |
| Divergence reason | Upstream imports every optional router, WASM tokenizer, Jimp, Transformers and archive package at boot, and does redundant disk reads, full PNG decodes and uncached scans on hot routes. SillyBunny defers them to first use and adds bounded stat-validated caches, with every upstream route contract kept. |
| Target seam | `lazyRouter()` in `src/server-startup.js`; `src/file-stamp.js` (`createFileStamp`, `isFileStampCurrent`); `src/character-index.js` (`getDirectoryEntries`, `setMany`); `src/entity-date-added.js`; `src/png/extract.js` (`extractTextChunks`, `extractCharacterCardText`); `src/transformers-image.js`; `src/jimp.js`. |
| Adapter shape | All exported symbols and route contracts stay. `server-startup.js`: `lazyRouter()` (also exported as `createLazyRouter`) mounts 21 optional routers (`novelai`, `chat-archive`, `stable-diffusion`, `horde`, `vectors`, `translate`, `classify`, `caption`, `search`, `openrouter`, `nanogpt`, `backends/kobold`, `backends/text-completions`, `speech`, `azure`, `minimax`, `data-maid`, `volcengine`, and three `sillybunny-*` routers) with coalescing, retry on failed import and one `console.error` line per failed load. Lazy dynamic imports on first use: `sillytavern-transformers`, `vectra`, `bing-translate-api`, `google-translate-api-x`, `@zeldafan0225/ai_horde`, `wavefile`, `archiver` (`users.js`), `proxy-agent` (`createRequire`), and `src/jimp.js` (avatars, characters, content-manager, image-metadata, thumbnails). `characters.js`: bulk `getDirectoryEntries`/`setMany`, `fileStat` passthrough, `memoryCache` fill on SQLite hits, `extractCharacterCardText` on `/all` (checks every chunk CRC), bounded `calculateChatSize` cache. `settings.js`: file cache keyed by file stamp, serialised `/get` response cache, weak `ETag` and `304`, `stat.size` plus `Buffer.equals` in `areFilesEqual`. `tokenizers.js`: lazy WASM packages, `#loadPromise` coalescing, Tiktoken encoding cache, 4,096-entry `getTokenCountCacheKey()` (namespace plus SHA-256) LRU with in-flight dedupe, `POST /count-batch` with per-entry fallback and an `estimated` array (also on `POST /openai/count?per_message=1`), plus `estimated: true` on single `/openai/count` and `/*/encode` fallback or error replies. `extensions.js`: `GET /discover?manifests=1` cached manifests, one `git.fetch('origin')` in `/version` and `/update`. `thumbnails.js`: single `stat`, content-type LRU, generation dedupe, in-place resize, `private` `Cache-Control` (Firefox `no-store` kept). `backgrounds.js`, `image-metadata.js`: `image-metadata.json` cached by file stamp, header-byte `isAnimated`, background metadata queue, `POST /api/backgrounds/all` awaits `ensureAddedTimestamps()`, logs a failed write once per user data root, and queues metadata generation only after a write succeeds. `worldinfo.js`: file-stamp header cache on `/list`, raw validated JSON on `/get`. |
| Protecting tests | `tests/unit/server/lazy-router-mounting.test.js`; `tests/unit/data/character-index.test.js`; `tests/unit/data/png-chunk-bounds.test.js`; `tests/unit/data/entity-date-added.test.js`; `tests/unit/settings/settings-save-unchanged.test.js`; `tests/unit/connections/tokenizers-runtime.test.js`; `tests/unit/connections/tokenizer-estimated-cache.test.js`; `tests/unit/extensions/extensions-discover.test.js`; `tests/unit/data/thumbnails-endpoint.test.js`; `tests/unit/editors/world-info-endpoint-utils.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `SillyBunny:` hunks in the 19 files to restore eager imports and uncached handlers. Remove `src/png/extract.js` and `tests/unit/server/lazy-router-mounting.test.js`, `tests/unit/server/lazy-heavy-dependencies.test.js`, `tests/unit/data/character-index-bulk-query.test.js`, `tests/unit/data/png-text-chunk-extraction-parity.test.js`, `tests/unit/data/entity-date-added-read-first-reconcile.test.js`, `tests/unit/data/character-chat-size-and-listing.test.js`, `tests/unit/server/settings-cache-and-etag.test.js`, `tests/unit/connections/tokenizers-lazy-loading-and-count-batch.test.js`, `tests/unit/server/extension-endpoint-git-fetch-and-discover.test.js`, `tests/unit/data/thumbnail-content-type-and-generation-caches.test.js`, `tests/unit/data/image-metadata-and-backgrounds-caches.test.js` and `tests/unit/data/world-info-endpoint-caches.test.js`. Revert the bulk helpers in `src/character-index.js` and `src/entity-date-added.js`. All caches are in memory; saved data is unchanged. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### `src/encryption.js` and `src/endpoints/secrets.js` - scrypt `maxmem` parity and bounded secrets file cache

| Field | Value |
| --- | --- |
| File | `src/encryption.js` [`SCRYPT_OPTIONS`]; `src/endpoints/secrets.js` [`secretsFileCache`, `SECRETS_CACHE_TTL_MS`, `clearSecretsCache()`, `readSecret()`] |
| Area | Secrets-at-rest `scryptSync` key derivation and hot-path `secrets.json` read caching. |
| Divergence reason | Upstream's `SCRYPT_OPTIONS` omits `maxmem`, so `N = 32768, r = 8` exceeds the 32 MiB OpenSSL/BoringSSL default on Node 24 and Bun 1.4+ and throws `ERR_CRYPTO_INVALID_SCRYPT_PARAMS`. `readSecret()` also reads, parses and decrypts `secrets.json` on every API call. |
| Target seam | `SCRYPT_OPTIONS` in `src/encryption.js`; bounded `secretsFileCache` and `clearSecretsCache()` in `src/endpoints/secrets.js`. |
| Adapter shape | `encryption.js`: `maxmem: 64 * 1024 * 1024` on `SCRYPT_OPTIONS`. `secrets.js`: decrypted `secrets.json` entries are cached (64 files at most) by file stamp and `passphraseDigest`, only for a passphrase-encrypted file. Each entry expires after `SECRETS_CACHE_TTL_MS` (30 seconds), reads return `structuredClone` copies, and a write invalidates. A plaintext file is read directly and never cached. |
| Protecting tests | `tests/unit/data/secrets-encryption-and-data-maid-scan.test.js`; `tests/unit/connections/secrets.test.js`; `tests/unit/connections/secrets-cache.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `maxmem` from `SCRYPT_OPTIONS` (this breaks encrypted secrets on Node 24 and Bun 1.4+). Revert the `secretsFileCache` lookup and invalidation helpers in `secrets.js`. The `secrets.json` file and its `STENC01` format are unchanged. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### `src/endpoints/data-maid.js` - single-pass streaming scan, Conversation Mode media protection, and mobile thumbnails

| Field | Value |
| --- | --- |
| File | `src/endpoints/data-maid.js` [`generateReport()`; `#readSettingsOnce()`; `#collectChatAndGroupReferences()`; `collectConversationModeReferences()`; `#collectGroupChats()`; `#collectImages()` parameters; `revokeTokensForHandle()`, `beginReportGeneration()`, `isCurrentReportGeneration()`, `endReportGeneration()`, `generateToken()`, `POST /report`; avatar and persona thumbnail directory loops] |
| Area | Data Maid loose-asset scanning, orphan safety and mobile thumbnail cleanup. |
| Divergence reason | Upstream reads and parses every `.jsonl` chat four times serially, misses SillyBunny's mobile avatar and persona thumbnail directories, and does not read `extension_settings.sillybunny_conversation`, so it could list live Conversation Mode attachments and group avatars as orphans. |
| Target seam | `collectConversationModeReferences()` and `#collectChatAndGroupReferences()` inside `src/endpoints/data-maid.js`. |
| Adapter shape | Marked additions: stream each `.jsonl` chat once through `node:readline`; parse `settings.json` and `groups/*.json` once per report as strict JSON objects; reject when `groups`, `groupChats`, `chats`, `.jsonl` chats, `groups/*.json` or `settings.json` fail non-`ENOENT` reads, when `conversations` hits a non-`ENOENT`/`ENOTDIR` error, or when `settings.json` or a group file is not a JSON object; track per-handle generations on `POST /report`: a scan start revokes every earlier token, so a failed rescan leaves none, and a superseded scan gets `409`; reuse collected group chat IDs in `#collectGroupChats()`; keep `extension_settings.sillybunny_conversation` media and group avatars; scan mobile thumbnail directories. `#collectImages()` takes the scan's sets. |
| Protecting tests | `tests/unit/data/secrets-encryption-and-data-maid-scan.test.js`; `tests/unit/data/data-maid-conversations.test.js`; `tests/unit/data/data-maid-precise-reference.test.js`; `tests/unit/data/data-maid-external-media.test.js`; `tests/unit/data/data-maid-fonts.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked streaming collector, `#readSettingsOnce()`, `collectConversationModeReferences()`, mobile thumbnail loops, report-generation token revocation on `POST /report` and `generateToken()`, and restore `#collectGroupChats()`'s own group scan alongside upstream's `#parseAllChats`/`#parseAllMetadata` scans. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### `public/scripts/utils.js`, `public/scripts/dom-handlers.js`, `public/scripts/BulkEditOverlay.js`, `public/scripts/dynamic-styles.js`, and `public/index.html` - compositor scroll and deferred CSS priority

| Field | Value |
| --- | --- |
| File | `public/scripts/utils.js` [`addLongPressEvent()`]; `public/scripts/dom-handlers.js` [`wheel` handling scoped by `focusin`/`focusout`]; `public/scripts/BulkEditOverlay.js` [long-press touch listeners]; `public/scripts/dynamic-styles.js` [`findStylesheetLink()`, `matchesLinkHref()`, `loadStylesheetAsync()`, `whenNoStylesheetLoading()`, `whenApplied()`]; `public/index.html` [deferred stylesheet links, `sillybunny-mobile-navigation.css` `media`, `--doc-height` rAF script] |
| Area | Compositor scrolling, deferred stylesheet priority and cascade, and `--doc-height` resize coalescing. |
| Divergence reason | Upstream attaches non-passive document-level touch and wheel listeners that force main-thread scroll hit-testing, and competes for startup sockets with `rel="preload" as="style"` on deferred stylesheets. SillyBunny uses passive or focused-scope listeners, adopts deferred placeholders in place before `css/user.css`, and coalesces `--doc-height` writes. |
| Target seam | `public/scripts/performance-loader.js` (`activateDeferredStyles()`); `public/scripts/dynamic-styles.js`; `public/scripts/mobile-shell-lifecycle/index.js`. |
| Adapter shape | `utils.js`: `addLongPressEvent()` shares one delegated passive touch listener set and ties each press to its own touch. `dom-handlers.js`: `{ passive: false }` `wheel` handling only on a focused `input[type="number"][step]`. `BulkEditOverlay.js`: passive long-press listeners. `dynamic-styles.js`: `findStylesheetLink()` and `loadStylesheetAsync()` adopt `<link data-sb-deferred-style data-sb-href\|data-sb-source-href>` placeholders in place before `css/user.css` with the final `media` set before the first request; `matchesLinkHref()` compares without query and fragment; in WebKit the promise waits up to each sheet's timeout for loading sheets (`whenNoStylesheetLoading()`), as WebKit applies none meanwhile. `index.html`: `sillybunny-mobile-navigation.css` has a `media` gate; font and panel sheets are deferred placeholders; `--doc-height` updates run in one rAF. |
| Protecting tests | `tests/unit/settings/compositor-scroll-and-deferred-css.test.js`; `tests/unit/settings/sillybunny-performance-loader.test.js`; `tests/unit/settings/dynamic-styles-deferred-adoption.test.js`; `tests/unit/mobile/add-long-press-event.test.js`; `tests/unit/server/stylesheet-cache-keys.test.js`; `tests/e2e/settings/dynamic-styles-applied.e2e.js`; `tests/unit/mobile/mobile-shell-lifecycle-document-panning.test.js`; `tests/unit/ci/frontend-contract-audit.test.js`; `tests/unit/ci/mobile-css-budgets.test.js`; `tests/unit/dialogs/sillybunny-color-picker-theme-contrast.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `SillyBunny:` hunks in the five files and remove `tests/unit/settings/compositor-scroll-and-deferred-css.test.js`. No persisted settings or data change. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend performance owner. |

### Streaming, reasoning, sanitization, and `#chat` observer hot-path hardening (PR #1034)

| Field | Value |
| --- | --- |
| File | `public/script.js` [`messageFormatting()` `onConvertedHtml`; `getDisplayRegexPlacement()`; `createIncrementalBlockFormatter` wiring; `applyStreamFadeIn` `isFinal`; `shouldReduceStreamingDomWork` and `shouldUsePlainTextStreamingPreview` arguments]; `public/scripts/sse-stream.js` [`StreamPacer`]; `public/scripts/reasoning.js` [closed `<details>` skip]; `public/scripts/util/stream-fadein.js` [tail-only segmenting]; `public/scripts/chats.js` [`<style>` fast path, 128-entry CSS cache, `isExternalMediaAllowed()` cache]; `public/scripts/streaming-display.js` [rAF coalescing]; `public/scripts/extensions/regex/engine.js` [`hasApplicableRegexScripts()`, bucket cache]; `public/scripts/message-formatter.js` [`hasHooks()`]; `public/scripts/slash-commands.js` [`sb:guided-generations-guides-changed` event]; `public/scripts/i18n.js`, `public/scripts/keyboard.js`, `public/scripts/a11y.js`, `public/scripts/RossAscends-mods.js` [`.mes_text` and `.mes_reasoning` observer short-circuits]; `public/scripts/extensions/quick-image-gen/index.js` [`#chat` observer; deferred `localStorage` parses; marker reads `SillyBunny divergence:`] |
| Area | Streaming pacing, incremental formatting, fade-in, closed reasoning, sanitiser caches and `#chat` observer firewalls. |
| Divergence reason | During streaming, upstream re-formats the whole message and closed reasoning on every tick, clones every character with `structuredClone`, grows `.text_segment` spans without bound, and wakes eight broad `MutationObserver`s on each `.mes_text` mutation. SillyBunny avoids that work and keeps final render and sanitisation identical. |
| Target seam | `public/scripts/util/stream-fadein.js` (`splitStreamingBlocks`, `createIncrementalBlockFormatter`, `applyStreamFadeIn`); `public/scripts/mobile-streaming.js`; `public/scripts/sse-stream.js` (`StreamPacer`). |
| Adapter shape | `script.js`: wires `createIncrementalBlockFormatter` with `getStreamingBlockFormatSignature()` (answers `null`, so the whole message is formatted, when a regex, agent, card or `MessageFormatter` hook script, a prompt-bias strip, a reasoning marker, `noscript`, `frameset`, unencoded `style` or an indented `>` with `encode_tags` can change a block; the key includes the external media policy); `messageFormatting` takes an eighth parameter `onConvertedHtml`. `regex/engine.js` exports `hasApplicableRegexScripts()` and caches compiled `(placement, mode)` buckets with a macro-syntax guard. `message-formatter.js` has `hasHooks()`. `slash-commands.js` dispatches `sb:guided-generations-guides-changed` when `/inject`, an ephemeral inject removal or `/flushinject` changes injects. `sse-stream.js`: shallow builders in place of per-char `structuredClone`, single-event `smooth_streaming_no_think`, rAF `StreamPacer` with timer fallback. `reasoning.js`: skip closed-`<details>` formatting while thinking; lazy `toggle` listener. `stream-fadein.js`: at most 48 live `.text_segment` spans. `chats.js`: `<style>`/`<custom-style>` fast path; 128 cached sanitised CSS blocks. `streaming-display.js`: rAF with 66 ms floor. `i18n.js`, `keyboard.js`, `a11y.js`, `RossAscends-mods.js`: skip prose churn. `quick-image-gen/index.js`: `#chat` observer is `subtree: false`, `addedNodes` only; media privacy refresh on `MESSAGE_SWIPED` and `CHARACTER_MESSAGE_RENDERED`. |
| Protecting tests | `tests/unit/chat/smooth-streaming-and-observer-firewalls.test.js`; `tests/unit/chat/streaming-block-format.test.js`; `tests/unit/settings/message-prose-observers.test.js`; `tests/unit/chat/script-injects-notification.test.js`; `tests/unit/mobile/mobile-streaming.test.js`; `tests/unit/chat/sse-stream.test.js`; `tests/e2e/chat/sse-stream.e2e.js`; `tests/e2e/chat/streaming-render-work.e2e.js`; `tests/unit/conversation/sillybunny-extension-media-integration.test.js`; `tests/unit/extensions/quick-image-gen-precise-reference.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `SillyBunny:` hunks in the 14 files and the companion helpers in `mobile-streaming.js`, `ooc-blocks.js`, `markdown-engine.js`, `guided-generations` and `in-chat-agents`. Remove `tests/unit/chat/smooth-streaming-and-observer-firewalls.test.js`. All caches and format state are in memory; saved chats and settings are unchanged. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend runtime integrator. |

### `default/config.yaml`, `src/server-main.js`, `src/endpoints/extensions.js`, `src/endpoints/users-private.js`, `src/endpoints/content-manager.js`, `src/endpoints/groups.js`, `src/express-common.js` and `src/middleware/whitelist.js` - content-fingerprint cache clear, compression LRU, precompiled whitelist and boot markers

| Field | Value |
| --- | --- |
| File | `default/config.yaml` [`performance.compression.loopbackBypass`; `restartCacheClear.mode`]; `src/server-main.js` [`createCompressedStaticMiddleware` mounts]; `src/endpoints/extensions.js` [`invalidateBrowserCaches()` calls in `/install`, `/update`, `/switch`, `/delete`; `bumpRestartCacheGeneration()` in `/move`]; `src/endpoints/users-private.js` [`/import-sillytavern/extensions`]; `src/endpoints/content-manager.js` [`getDefaultPresetDeletions()`, `getContentIndex()`, reconcile marker]; `src/endpoints/groups.js` [`.migrated-v1` signature]; `src/express-common.js` [`compileIpPatterns()` call and re-export, `getForwardedIps()`, `getTrustedProxies()`]; `src/middleware/whitelist.js` [`compileIpPatterns()` import, precompiled `whitelist`, `{{ipDetails}}` escape] |
| Area | Startup caching, response compression, IP whitelist matching and boot reconciliation markers. |
| Divergence reason | Upstream clears browser caches on every restart, compresses loopback traffic with no static cache, re-parses CIDR whitelists per request, loads `handlebars` for 403 pages, and re-runs full reconciliation every cold boot. SillyBunny fingerprints content, caches proxied static assets, precompiles CIDRs and skips no-op reconciliations. |
| Target seam | `src/ip-patterns.js`; `src/server-boot-marker.js` (`computeContentBootId`, `getRestartCacheBootId`, `bumpRestartCacheGeneration`); `src/middleware/restartCacheClear.js`; `src/middleware/response-compression.js` (`getResponseCompressionMiddleware`, `createZstdResponseMiddleware`, `createCompressedStaticMiddleware` with optional `canServe(filePath, stat)`, `hasUnsafeStaticPathSegment()`, `resolveStaticRequest()`); `src/loopback-request.js` (`hasForwardingHeaders`, `isLoopbackAddress`); `src/sillybunny-managed-content.js` (`readReconcileMarker`, `writeReconcileMarker`, `reconcileManagedContentWithStatus`). |
| Adapter shape | `config.yaml`: `performance.compression.loopbackBypass: auto`, `restartCacheClear.mode: content`. `server-main.js`: `createCompressedStaticMiddleware(publicDirectory, { setHeaders: setPublicAssetHeaders })` ahead of `express.static`, and one over `FRONTEND_DIST_ROOT` ahead of each of `frontendAssetMiddleware.immutableAssets` and `publicAssets`; only the `immutableAssets` mount passes `canServe: frontendAssetMiddleware.canServeImmutable`, so a hashed file that fails the integrity check is never answered from the cache. `extensions.js`: `invalidateBrowserCaches()` bumps the acting user's value (shared value when `global`, admin only); `/move` and `users-private.js` `/import-sillytavern/extensions` call `bumpRestartCacheGeneration()`. `ip-patterns.js`: WeakMap-cached `compileIpPatterns()`. `express-common.js`: loopback fast paths, header short-circuit in `getForwardedIps()`, value-compared `getTrustedProxies()`. `whitelist.js`: precompile `whitelist` at startup; escape `{{ipDetails}}` without `handlebars`. `content-manager.js`: hoisted `getDefaultPresetDeletions()`, `getContentIndex()` cached by stat signature, unchanged `content.log` not rewritten, reconciliation gated by `<user>/.sillybunny-reconcile-marker.json` on clean passes. `groups.js`: signature prefixed with `GROUPS_MIGRATION_VERSION` stored in `<user>/_groups_metadata/.migrated-v1` on clean passes only. |
| Protecting tests | `tests/unit/server/content-boot-id.test.js`; `tests/unit/server/response-compression.test.js` (`resolveStaticRequest`, zstd errors); `tests/unit/server/frontend-asset-middleware.test.js`; `tests/unit/server/restart-cache-clear.test.js`; `tests/unit/server/restart-cache-clear-seed.test.js`; `tests/unit/server/middleware-whitelist.test.js`; `tests/unit/server/forwarded-client-address.test.js`; `tests/unit/data/managed-content-seeding.test.js`; `tests/unit/data/startup-data-migrations.test.js`; `tests/unit/server/esm-importmap-and-frontend-build.test.js` (cases q to y: compressed cache before the immutable route). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `SillyBunny:` hunks in the eight files and the companion updates in `src/server-boot-marker.js`, `src/middleware/restartCacheClear.js`, `src/middleware/response-compression.js`, `public/sw.js` and `public/scripts/sillybunny-restart-cache-clear.js`. Remove `tests/unit/server/content-boot-id.test.js`, `tests/unit/server/service-worker-fetch-handler.test.js`, `tests/unit/server/response-compression-loopback-and-static-lru.test.js`, `tests/unit/server/whitelist-cidr-patterns.test.js` and `tests/unit/data/boot-reconciliation-markers.test.js`. Removing only the `canServe` line lets the cache answer for a damaged hashed file. The two marker files are cache hints. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### `src/middleware/webpack-serve.js` - compressed static LRU ahead of `/lib.js`

| Field | Value |
| --- | --- |
| File | `src/middleware/webpack-serve.js` [`createCompressedStaticMiddleware` import; `getCompressedLibHandler()` in `sendPublicLib()`] |
| Area | Vendor bundle (`/lib.js`) HTTP delivery and response compression caching. |
| Divergence reason | Upstream serves `/lib.js` with `res.sendFile()`, which bypasses the static compression LRU and recompresses the 1 to 2 MB vendor bundle on every remote or proxied page load. SillyBunny serves it pre-compressed from RAM to proxied and remote clients. |
| Target seam | `src/middleware/response-compression.js` (`createCompressedStaticMiddleware`). |
| Adapter shape | One marked import and a `getCompressedLibHandler()` wrapper inside `sendPublicLib()` that serves `/lib.js` from the compressed static LRU ahead of `res.sendFile`. `Cache-Control: no-cache`, the loopback bypass and `ENOENT` auto-rebuild recovery stay. |
| Protecting tests | `tests/unit/server/response-compression-loopback-and-static-lru.test.js`; `tests/unit/server/response-compression.test.js`. |
| Validation | 2026-11-26: root and `tests/` ESLint; focused Jest suites `response-compression-loopback-and-static-lru.test.js` and `response-compression.test.js`. |
| Rollback path | Remove the marked import and `getCompressedLibHandler()` call so `sendPublicLib()` falls through to `res.sendFile()`. The cache is in memory; no user data changes. |
| Last reviewed | 2026-11-26, PR #1037 Wave-1 follow-up. |
| Owner | Server runtime integrator. |

### `public/index.html`, `public/script.js`, `public/scripts/backgrounds.js`, `public/scripts/extensions.js`, `public/scripts/system-messages.js`, `public/scripts/tokenizers.js`, `public/scripts/extensions/quick-reply/index.js`, `public/scripts/extensions/token-counter/index.js` and `public/scripts/extensions/tts/index.js` - boot waterfall parallelization, loopback SW retirement, lazy bundled extensions, and tokenizer batching/LRU

| Field | Value |
| --- | --- |
| File | `public/index.html` [`window.__sbBootPrefetch` script; `<link rel="modulepreload" href="lib.js">`]; `public/script.js` [`DOMContentLoaded` startup gate; `dismissPreloader()`; `/sw.js` registration; avatar `avatarImg`; code-block `hljs` observer; background list start; `onProgressStreaming()`: swipe-info `extra` shallow-copied on intermediate ticks, deep-cloned on `isFinal`]; `public/scripts/backgrounds.js` [`ensureBackgroundsLoaded()`, `getBackgrounds()`, `loadFolders()`]; `public/scripts/system-messages.js` [template fetch deferral]; `public/scripts/extensions.js` [`/api/extensions/discover?manifests=1`; wand templates; Kokoro prefetch; `extensionSettingsDedupeObserver`]; `public/scripts/extensions/tts/index.js` [lazy provider imports; worker interval]; `public/scripts/tokenizers.js` and `public/scripts/extensions/token-counter/index.js` [LRU cache; batching; `drawChunks`]; `public/scripts/extensions/quick-reply/index.js` [boot settings snapshot] |
| Area | Boot waterfall, Service Worker lifecycle, extension activation, chat rendering and client tokenisation. |
| Divergence reason | Upstream serialises startup behind `window.load` and sequential fetches, registers a loopback Service Worker that thrashes Cache Storage, imports all 28 TTS providers eagerly, re-fetches `/api/settings/get` per extension, highlights offscreen code, and uses unbatched tokenizer caches. SillyBunny parallelises boot, retires loopback and WebView Service Workers, lazy-loads extensions and batches tokenisation. |
| Target seam | `none yet` (cross-cutting startup and tokenizer hot paths in upstream-origin modules; open question: should the tokenizer cache get its own module?). |
| Adapter shape | `index.html`: one-shot `window.__sbBootPrefetch` (`csrf` `cache: 'no-store'`, `version`, `lang`, `extensionsDiscover`) and `lib.js` `modulepreload` before `script.js`. `script.js`: starts on `DOMContentLoaded`, consumes prefetch, parallelises post-CSRF reads keeping `SETTINGS_LOADED -> APP_INITIALIZED -> APP_READY`; non-blocking `dismissPreloader()`; retires `/sw.js` and `sillybunny-cache-*` caches on loopback and Android WebView (`wv`), using `/sw.js?v=20261124a` remotely; desktop thumbnail `avatarImg` (`data-original-src` zoom, lazy load); memoises rollout flags via `createChatRenderLifecycleRolloutCache()` (`public/scripts/chat-render-lifecycle/rollout-guard.js`); defers offscreen `hljs` via `IntersectionObserver`/`beforeprint`; starts backgrounds beside avatars/characters and awaits before `APP_INITIALIZED`. `backgrounds.js`: `ensureBackgroundsLoaded()` joins a running load; `getBackgrounds()` queues one more; `loadFolders()` and `preloadImageMetadata()` run together. `system-messages.js`: template XHRs run post-`APP_READY` when idle. `extensions.js`: inline manifests with fallback; parallel wand templates; Kokoro prefetch when active; exposes boot `/api/settings/get` snapshot to `quick-reply` and `in-chat-agents`; observer `subtree: false`. `tts/index.js`: lazy-imports 28 providers; 1 s worker runs only on active TTS work. `tokenizers.js`, `token-counter/index.js`: two-level `Map` LRU (20x20,000 in memory; 500/chat IndexedDB), dirty-flag IDB saves, in-flight dedupe, `/api/tokenizers/openai/count?per_message=1` batching, `/api/tokenizers/count-batch` (`404` fallback), skipping cache writes on `estimated` or malformed counts, `getTextTokensAsync`, `DocumentFragment` `drawChunks`. |
| Protecting tests | `tests/unit/connections/tokenizer-cache-and-boot-waterfall.test.js`; `tests/unit/android/android-avatar-resource-budget.test.js`; `tests/unit/chat/chat-render-lifecycle-message-rendering.test.js`; `tests/unit/connections/tokenizer-estimated-cache.test.js`; `tests/unit/connections/tokenizer-cache-priming.test.js`; `tests/unit/connections/tokenizers-openai-count-fallback.test.js`; `tests/unit/extensions/extensions-discover.test.js`; `tests/unit/extensions/extensions-disable.test.js`; `tests/unit/conversation/tts-conversation-integration.test.js`; `tests/unit/server/startup-module-graph.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `SillyBunny:` hunks in the nine files and the companion updates in `sillybunny-splash.js`, `sillybunny-conversation/context.js` and `in-chat-agents/index.js`. Remove `tests/unit/connections/tokenizer-cache-and-boot-waterfall.test.js`. No settings schema changes; the `sillybunny_conv_unread_cleaned_v1` `localStorage` flag is harmless. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend runtime integrator. |

### `public/script.js` - synchronous module evaluation and DOMContentLoaded boot

| Field | Value |
| --- | --- |
| File | `public/script.js` [`waitForDomContentLoaded()` and its jQuery ready-handler call; character-list sort callback registration; `optionsPopper` and `exportPopper` initialization] |
| Area | Browser module evaluation and initial app boot. |
| Divergence reason | A top-level await makes `script.js` asynchronous and can defer modules in its import cycle until after the jQuery ready handler runs in WebKit. Startup must begin at DOMContentLoaded and must not wait for `window.load`. |
| Target seam | `waitForDomContentLoaded()` remains in `public/script.js`; start-up callbacks and DOM objects initialize in its jQuery ready handler. |
| Adapter shape | Remove the top-level await and `waitForPageLoad()`. The ready handler awaits `waitForDomContentLoaded()`, then registers character-list callbacks and creates the two Popper instances after the import cycle and DOM are ready. |
| Protecting tests | `tests/unit/connections/script-startup-order.test.js` (no top-level await; the ready handler waits for DOMContentLoaded); `tests/unit/connections/tokenizer-cache-and-boot-waterfall.test.js` (DOMContentLoaded gate); `tests/e2e/home/splash.e2e.js` (preloader clears after boot). |
| Validation | 2026-12-21: focused checks pass; full suite has an unrelated hostile-path failure; browser checks waited in the shared queue over 20 minutes. |
| Rollback path | Restore the top-level `await waitForDomContentLoaded()`, `waitForPageLoad()` and its ready-handler call; move sort callback and Popper initialization back to module scope. Remove the startup-order unit test and restore the prior gate slice. No saved data changes. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.0 startup-order repair. |
| Owner | Frontend runtime integrator. |

### `src/middleware/webpack-serve.js` and `webpack.config.js` - prebuilt vendor bundle seeding

| Field | Value |
| --- | --- |
| File | `src/middleware/webpack-serve.js` [`trySeedPrebuiltPublicLib` import; call in `compilePublicLib()` before `Reusing precompiled frontend libraries...`]; `webpack.config.js` [`getWebpackCacheVersion()` via `computePublicLibInputsHash()`] |
| Area | Frontend vendor bundle (`lib.js`) startup caching. |
| Divergence reason | Upstream compiles `public/lib.js` with Webpack on the first boot of each fresh install or version bump, which is slow and memory-heavy on Android/Termux and low-power machines. SillyBunny seeds a verified release-built `dist/lib/lib.js` and falls back to live compilation, with one log line naming the reason, on any mismatch. |
| Target seam | `src/prebuilt-lib.js` (`computePublicLibInputsHash()`, `trySeedPrebuiltPublicLib()`). |
| Adapter shape | One marked import and one marked `trySeedPrebuiltPublicLib()` call ahead of the `Reusing precompiled frontend libraries...` check in `compilePublicLib()`, plus `webpack.config.js` delegating `getWebpackCacheVersion()` input hashing to `computePublicLibInputsHash()` so Node.js `cacheVersion` stays portable across checkout paths and line endings. A missing, stale, symlinked or corrupted artefact falls back to live Webpack. The seed checks `inputsHash`, `webpackVersion`, `cacheVersion` (Node.js only) and SHA-256. |
| Protecting tests | `tests/unit/server/prebuilt-lib-and-backup-zip.test.js`; `tests/unit/server/startup-webpack-and-compile-cache.test.js`. |
| Validation | 2026-12-09: root and `tests/` lint, server typecheck, `tests/unit/server/prebuilt-lib-and-backup-zip.test.js`, `tests/unit/server/startup-webpack-and-compile-cache.test.js`, and Bun/Node.js seeding parity checks. |
| Rollback path | Remove the marked import and call in `webpack-serve.js`, restore local input hashing in `webpack.config.js`, delete `src/prebuilt-lib.js` and `scripts/build-prebuilt-lib.js`, and remove the prebuilt-lib step from `.github/workflows/release.yml`. `webpack-serve.js` then compiles live. No user data changes. |
| Last reviewed | 2026-12-13, `refactor/export-lock-and-ledger-hygiene`. |
| Owner | Runtime and release integrator. |

### `src/users.js` - lazy streaming fflate backup ZIP with ZIP64 fallback

| Field | Value |
| --- | --- |
| File | `src/users.js` [`archiver` import removed; `createBackupArchive()`; `user-backup-files.js` and `zip-native-deflate.js` imports] |
| Area | Full account data backup export (`POST /api/users/backup`, `createBackupArchive()`). |
| Divergence reason | Upstream imports `archiver` (81 transitive packages) at startup, which adds cold-boot latency and memory even when no backup is exported. SillyBunny streams backups with lazy `fflate` (STORE for compressed media) and falls back to lazy `archiver` only past ZIP64 limits. |
| Target seam | `src/user-backup-files.js` (root, file walk, ZIP32 limits and checked open); `src/zip-native-deflate.js` (`NativeDeflateZipEntry`, `crc32()`, `BACKUP_DEFLATE_LEVEL`, `getZipEntryName()`, `getZipUnixAttributes()`); the streaming helpers stay in `src/users.js`. |
| Adapter shape | No top-level `archiver` import. `createBackupArchive()` streams files through lazy `fflate`: native-zlib deflate for compressible files, STORE for compressed media, clamped DOS mtimes, Unix modes, backpressured reads, secret exclusions, vanished-path tolerance, and mid-stream ZIP32 entry and offset bounds. Past ZIP32 limits it falls back to lazy `archiver` with `forceZip64: true`, which listens for read-stream errors. The root resolves with `realpath()`; files open with `O_NOFOLLOW`. `getZipEntryName()` cleans names. Entries whose disk path is their ZIP name claim it first, then renamed files, then renamed empty folders; a clashing entry is skipped with a warning. Non-empty folders and symlinks get no entries. |
| Protecting tests | `tests/unit/server/prebuilt-lib-and-backup-zip.test.js`; `tests/unit/server/zip-native-deflate.test.js`; `tests/unit/data/users-backup-restore-names.test.js`; `tests/unit/server/users-private-routes.test.js`; `tests/unit/server/users-folder-guards.test.js`; `tests/unit/data/users-backup-zip-failures.test.js`. |
| Validation | 2026-12-29: backup, file identity and CI unit tests. |
| Rollback path | Restore the top-level `archiver` import and upstream's `createBackupArchive()` body, remove `src/user-backup-files.js` and its import, and remove the backup ZIP cases from `tests/unit/server/prebuilt-lib-and-backup-zip.test.js` and the other protecting tests. The backup stays standard ZIP/ZIP64; no user data changes. |
| Last reviewed | 2026-12-29, backup file walk extraction |
| Owner | Server and data compatibility integrator. |

### `Dockerfile` and `docker/docker-entrypoint.sh` - cached layer install, prebuilt dist assets, and direct init

| Field | Value |
| --- | --- |
| File | `Dockerfile` [`builder` stage; runtime stage dependency layer; `COPY --from=builder`]; `docker/docker-entrypoint.sh` [`bun src/server-init.js` call] |
| Area | Docker image build caching, prebuilt vendor and frontend asset baking, and container startup initialisation. |
| Divergence reason | Upstream copies the whole repository before `bun install` (the dependency layer rebuilds on every commit), builds an unminified `/lib.js` with no prebuilt `dist/frontend/`, and starts `bun run init` through a package-manager wrapper on every container start. SillyBunny caches the dependency layer, bakes minified `dist/` assets and runs init directly. |
| Target seam | `scripts/build-prebuilt-lib.js`, `scripts/build-frontend-assets.js` (`--require-terser`), `docker/build-lib.js` and `src/server-init.js`. |
| Adapter shape | `Dockerfile`: multi-stage build with `ARG APP_HOME=/home/bun/app`. The `builder` stage (`FROM oven/bun:1.5.0-alpine AS builder`) has no `NODE_ENV=production`, copies `package.json`, `bun.lock` and `.npmrc` before `bun install --frozen-lockfile`, copies the source, then runs `node ./scripts/build-prebuilt-lib.js` (fallback `bun ./docker/build-lib.js`) and `node "./scripts/build-frontend-assets.js" --require-terser`. A failed library build fails the image; a failed frontend build removes `dist/frontend` and does not. The runtime stage keeps `ENV NODE_ENV=production` and `ENV SILLYBUNNY_DOCKER=1`, installs with `--production` after copying the manifests, and takes `dist` with `COPY --from=builder`. `docker-entrypoint.sh`: `bun src/server-init.js` replaces `bun run init`. |
| Protecting tests | `tests/unit/server/sillybunny-launcher-smol.test.js`; `tests/unit/server/install-type.test.js`; `tests/unit/server/release-asset-seeder.test.js`; `tests/unit/server/self-update-release-asset-seeding.test.js`; `tests/unit/server/dockerfile-prebuilt-asset-build.test.js`; `tests/unit/ci/frontend-build-terser.test.js`; `tests/unit/ci/docker-smoke.test.js` (every command is installed). |
| Validation | 2026-12-28: upstream's Alpine 3.23 pin is not needed. With `pwritev2` refused, as before Linux 6.9, this image's Bun 1.5.0 writes at a file position; Node.js does not. |
| Rollback path | Restore the single-stage `Dockerfile` (`COPY --chown=bun:bun . ./` before `bun install`, and `bun "./docker/build-lib.js"`), remove `--require-terser` from `scripts/build-frontend-assets.js`, and restore `$PREFIX bun run init` in `docker/docker-entrypoint.sh`. No user volume or config format changes. |
| Last reviewed | 2026-12-28, SillyTavern 1.20.2 sync |
| Owner | Runtime and release integrator. |

### `webpack.config.js`, `public/scripts/extensions.js`, `default/config.yaml`, and `src/server-main.js` - extension-safe ESM importmap, flattened CSS, and Bun pre-minified `/lib.js` vendors

| Field | Value |
| --- | --- |
| File | `webpack.config.js` [vendor aliases on Bun]; `public/scripts/extensions.js` [`prefetchExtensionAsset()`, `addExtensionScript()`]; `default/config.yaml` [`performance.frontendBuild.enabled`]; `src/server-main.js` [`GET /`; `/frontend-assets/` compressed static mount] |
| Area | Frontend asset pipeline, `/lib.js` bundling, deferred CSS adoption and extension module loading. |
| Divergence reason | Upstream chains 19 serial CSS `@import` requests from `style.css` and serves hundreds of unhashed ESM modules that force warm-reload `304` revalidations. SillyBunny flattens the CSS and serves content-hashed immutable ESM assets through one `<script type="importmap">` that keeps singleton identity for unbundled third-party extensions. |
| Target seam | `scripts/build-frontend-assets.js`, `src/frontend-assets.js` and `src/middleware/frontend-assets.js` (`canServeImmutable()`, `resolveStaticRequest()` from `src/middleware/response-compression.js`). |
| Adapter shape | `webpack.config.js`: aliases large vendor packages to official pre-minified builds on Bun. `extensions.js`: built-in extension URLs resolve through `import.meta.resolve()`. `config.yaml`: `performance.frontendBuild.enabled` defaults to `auto`. `server-main.js`: `GET /` serves RAM-cached `readRewrittenFrontendHtml()` when prebuilt assets are active, falls back to `sendFile()`, answers the plain page for `sbRawFrontend=1`, and passes `canServe: frontendAssetMiddleware.canServeImmutable` to the `/frontend-assets/` compressed cache. `src/middleware/frontend-assets.js` takes each file from `resolveStaticRequest()` and refuses unsafe segments through `hasUnsafeStaticPathSegment()`. |
| Protecting tests | `tests/unit/server/esm-importmap-and-frontend-build.test.js` (cases u to y: hashed-name spellings, directory requests, comparison with `express.static`); `tests/unit/server/frontend-assets.test.js`; `tests/unit/server/frontend-asset-middleware.test.js`; `tests/unit/server/script-module-identity.test.js`; `tests/unit/server/startup-module-graph.test.js`; `tests/unit/chat/markdown-engine-setting.test.js`; `tests/unit/extensions/extension-boot-lifecycle.test.js`; `tests/unit/extensions/extension-boot-lifecycle-activation.test.js`; `tests/unit/server/response-compression-loopback-and-static-lru.test.js` (`canServe`); `tests/unit/server/response-compression.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Set `performance.frontendBuild.enabled: false` or `SB_DEV=1` for raw `public/` serving. For a code rollback, revert the marked `SillyBunny:` hunks in the four files, `scripts/build-frontend-assets.js`, `src/frontend-assets.js`, `src/middleware/frontend-assets.js` and `.github/workflows/release.yml`, and remove `tests/unit/server/esm-importmap-and-frontend-build.test.js`. `dist/frontend/` is gitignored; no user data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Runtime and release integrator. |

### `public/scripts/world-info.js`, `public/scripts/openai.js`, `public/script.js`, `public/scripts/itemized-prompts.js`, `public/scripts/macros/engine/MacroEngine.js`, `public/scripts/macros/definitions/core-macros.js` and `public/scripts/power-user.js` - client TTFT tokenization, pre-send waterfall, and macro/template caching

| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js` [`loadWorldInfo`, `getCharacterLore`, `getGlobalLore`, `WorldInfoBuffer` regex caches, `checkWorldInfo`]; `public/scripts/openai.js` [`squashSystemMessages`, `Message.createAsync`, `Message.fromPromptAsync`, `populateChatCompletion`, `populateDialogueExamples`, `buildRuntimeAgentMessages`, `prepareMultimodalImage`, `clearMultimodalImageCache`, `getMultimodalImageCacheSize`, `getMultimodalImageCacheBytes`]; `public/script.js` [`pingServer`, `getCharacterCardFieldsLazy`, `Generate()`, `saveSettingsInner()` (`recordSuccessfulServerContact`), shadow-prompt count guard, `countLastMessageForAutoContinue`]; `public/scripts/itemized-prompts.js` [`saveItemizedPrompts`, `markItemizedPromptsDirty`]; `public/scripts/macros/engine/MacroEngine.js` [`parseDocumentCached`, `evaluate`, `clearParseCache`, `getParseCacheSize`, `getParseCacheBytes`]; `public/scripts/macros/definitions/core-macros.js` [`{{if}}` regexes, `splitOnTopLevelElse`]; `public/scripts/power-user.js` [`getCompiledStoryStringTemplate`, `renderStoryString`] |
| Area | Prompt assembly and pre-send pipeline, World Info scanning, macro parsing, story-string compilation. |
| Divergence reason | Upstream counts tokens one by one in `O(K²)` and `O(S²)` loops, clones World Info books on read-only scans, re-fetches multimodal attachments, saves all itemized prompts and pings the server on every send, and re-parses macros and templates each turn. SillyBunny batches, caches and skips this work. |
| Target seam | The marked code in the seven files: `loadWorldInfo({ readOnly })`; `prepareMultimodalImage()` LRU; `squashSystemMessages()`; `buildRuntimeAgentMessages()`; `markItemizedPromptsDirty()`; `parseDocumentCached()`; `getCompiledStoryStringTemplate()`. |
| Adapter shape | `world-info.js`: `{ readOnly }` skips `originalData` clones; `Promise.all` book loads; per-scan regex caches; `checkWorldInfo()` counts per-entry tokens in one `Promise.all` batch, pre-expands common macros, and verifies joined text near budget. `openai.js`: single-pass `squashSystemMessages()` preserving upstream boundaries; optional `name` on `Message.createAsync()` and `Message.fromPromptAsync()`; parallel `primeOpenAITokenCache()`; `buildRuntimeAgentMessages()` counts off the send path unless `dryRun` or Prompt Manager is open; 32-entry / 32 MiB `prepareMultimodalImage()` LRU. `itemized-prompts.js`: dirty and loaded-chat guard in `saveItemizedPrompts()`. `script.js`: 5-second `pingServer({ allowRecentContact: true })`; `getCharacterCardFieldsLazy()`; `main_api !== 'openai'` shadow-prompt guard; `markItemizedPromptsDirty()`; `countLastMessageForAutoContinue()`. `MacroEngine.js`: 512-entry / 16 MiB CST LRU (4 MiB per entry, 64 KiB key limit). `core-macros.js`: module-scoped `{{if}}` regexes, no-`{{else}}` skip, 256-entry `elseSplitCache`. `power-user.js`: 64-entry template LRU; direct `instruct` and `context` reads. |
| Protecting tests | `tests/unit/chat/world-info-batched-counting.test.js`; `tests/unit/editors/world-info-macro-order.test.js`; `tests/unit/editors/world-info-activation.test.js`; `tests/unit/editors/world-info-scan-core.test.js`; `tests/unit/editors/world-info-save.test.js`; `tests/unit/connections/upstream-provider-parity.test.js`; `tests/unit/extensions/in-chat-agent-runtime-row.test.js`; `tests/unit/connections/tokenizer-cache-priming.test.js`; `tests/unit/chat/macro-comment-pipes.test.js`; `tests/unit/chat/sillybunny-macro-whitespace.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `SillyBunny:` hunks in the seven files and remove `tests/unit/chat/world-info-batched-counting.test.js`, `tests/unit/connections/openai-squash-system-messages.test.js`, `tests/unit/chat/pre-send-waterfall.test.js` and `tests/unit/chat/macro-engine-template-caches.test.js`. All caches and dirty flags are in memory; no saved chat, preset or setting format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend runtime and generation pipeline integrator. |

### `src/server-main.js`, `src/private-request-filter.js`, `src/request-proxy.js`, `src/endpoints/google.js`, `src/endpoints/backends/chat-completions.js` and `src/util.js` - server TTFT pooling, Vertex OAuth2 cache, OpenRouter catalog SWR, SSE UTF-8 and Node netstat skip

| Field | Value |
| --- | --- |
| File | `src/server-main.js` [`http.globalAgent` and `https.globalAgent` options]; `src/private-request-filter.js` [`PrivateRequestAgent` constructor]; `src/request-proxy.js` [`initRequestProxy`]; `src/endpoints/google.js` [`getVertexAIAuth`, `invalidateVertexAIAuthCache`, `getGoogleApiConfig`]; `src/endpoints/backends/chat-completions.js` [`sendMakerSuiteRequest`, `continueGenerateContentStream`, `forwardResponsesStream`, `forwardInteractionStream`]; `src/util.js` [`pollStreamingRequestConnection`] |
| Area | Outbound HTTP pooling, Vertex OAuth2, OpenRouter catalogue, SSE streaming, disconnect polling. |
| Divergence reason | Upstream leaves idle pooled sockets open, mints a Vertex JWT every turn, stalls `/generate` on expired OpenRouter catalogs, parses Gemini chunks slowly, splits SSE UTF-8, and polls `netstat` on Node. SillyBunny avoids each while keeping non-pooled `maxSockets` uncapped and proxy/agent-base pooling deadlock-free. |
| Target seam | `src/outbound-keep-alive.js` (`getKeepAliveAgentOptions()`, `configureProxyAgentKeepAlive()`, `attachAgentBaseQueueDrain()`); `src/prompt-caching.js` (OpenRouter catalog SWR); `src/gemini-long-decode.js`; `src/connection-state-checker.js` (`usesNetstatPolling()`); `src/generation-journal.js`. |
| Adapter shape | `server-main.js`: `getKeepAliveAgentOptions(cliArgs.enableKeepAlive)` in global agents (caps `maxSockets: 64`, `keepAliveMsecs: 15000`, `timeout: 4000` only when keep-alive is enabled). `private-request-filter.js`: `PrivateRequestAgent` uses the same options and, with keep-alive on, calls `attachAgentBaseQueueDrain()` so failed connects drain queued requests. `request-proxy.js`: omits constructor `timeout` on `ProxyAgent` and calls `configureProxyAgentKeepAlive()` to deduplicate cold sub-agent fills, uncap the outer router, add sub-agent idle timeouts and queue draining, and keep the absolute URL on reused plain-http proxy sockets. `google.js`: 16-entry `sha256(saJson)` token LRU with 21-minute margin, in-flight deduplication, `invalidateVertexAIAuthCache()`, cached `projectId`. `chat-completions.js`: cached `projectId`, `401` eviction, `continueGenerateContentStream()`, `StringDecoder('utf8')`. `util.js`: `!isBunRuntime() && usesNetstatPolling()` early return in `pollStreamingRequestConnection()`. |
| Protecting tests | `tests/unit/connections/provider-token-and-catalog-caches.test.js`; `tests/unit/server/outbound-keep-alive.test.js`; `tests/unit/server/private-request-filter.test.js`; `tests/unit/connections/prompt-caching.test.js`; `tests/unit/connections/upstream-provider-parity.test.js`; `tests/unit/connections/gemini-long-decode.test.js`; `tests/unit/connections/google-model-request.test.js`; `tests/unit/chat/resumable-generations.test.js`; `tests/unit/chat/server-generation-commit.test.js`; `tests/unit/server/connection-state-checker.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in the six files and the companion helpers in `src/outbound-keep-alive.js`, `src/prompt-caching.js`, `src/gemini-long-decode.js`, `src/connection-state-checker.js` and `src/generation-journal.js`. No stored credential, chat or configuration changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime and provider backend integrator. |

### `src/endpoints/tokenizers.js` - bounded WASM tokenizer residency and idle disposal

| Field | Value |
| --- | --- |
| File | `src/endpoints/tokenizers.js` [`TokenizerResidencyManager`, tokenizer load paths, token-count cache] |
| Area | Server tokenizers (SentencePiece, web tokenizers, Claude tokenizer, Tiktoken encoders). |
| Divergence reason | Upstream keeps every loaded WASM tokenizer in off-heap memory for the process lifetime, which causes Android low-memory kills when users switch model families. SillyBunny bounds active instances and frees idle ones, and keeps the JS token-count cache warm. |
| Target seam | `TokenizerResidencyManager`, `tokenizerResidencyManager`, `isLowMemoryTokenizerHost()`, `getTokenizerResidencyStatus()`, `disposeAllTokenizers()`, `clearTokenCountCache()` in `src/endpoints/tokenizers.js`. |
| Adapter shape | An LRU of resident heavy tokenizers: 1 active instance with a 90 s idle TTL on Android/Termux, 2 with a 300 s TTL on desktop (`unref()`ed timers). Eviction calls `.free()` on Tiktoken and Claude encoders, `.dispose()` on `@agnai/web-tokenizers`, and `processor.delete()`, `sentencepiece.FS.unlink('sentencepiece.model')` and `#pieceIdCache.clear()` on SentencePiece. A 4,096-entry token-count LRU keyed by `getTokenCountCacheKey()` (namespace plus SHA-256 of the text) survives; the next cache miss reloads lazily. |
| Protecting tests | `tests/unit/connections/tokenizer-wasm-residency.test.js` (tokenizer residency manager); `tests/unit/connections/tokenizers-runtime.test.js`; `tests/unit/connections/tokenizers-openai-count-fallback.test.js`; `tests/unit/connections/tokenizer-cache-priming.test.js`. |
| Validation | 2026-12-09: root and `tests/` lint, focused Jest suites, `tests/unit/connections/tokenizer-wasm-residency.test.js`, and ledger format checks. |
| Rollback path | Remove `TokenizerResidencyManager`, the disposal hooks and the JS count LRU from `src/endpoints/tokenizers.js`. Encoders then stay resident. No saved data changes. |
| Last reviewed | 2026-12-09, corrected LRU size (`4,096`) and `getTokenCountCacheKey()`. |
| Owner | Server runtime and memory integrator. |

### `src/jimp.js`, `src/endpoints/characters.js`, `src/endpoints/thumbnails.js`, `src/endpoints/image-metadata.js`, and `default/config.yaml` - thumbnail, avatar crop bounds, and image pipeline efficiency

| Field | Value |
| --- | --- |
| File | `src/jimp.js` [plugin list, `JimpMime.webp`]; `src/endpoints/characters.js` [`applyAvatarCropResize`]; `src/endpoints/thumbnails.js` [format coercion, `setCachedThumbnailContentType`, `readFileHeader`, `readImageDimensionsHeaderFirst`, `processSingleImage`]; `src/endpoints/image-metadata.js` [`getAverageColorWithJimp`, `AVERAGE_COLOR_MAX_DIMENSION`]; `default/config.yaml` [thumbnail format comment] |
| Area | Thumbnail generation, avatar crop and resize bounds, WebP support, warm-cache dimension checks, average colour sampling. |
| Divergence reason | Upstream loads unused Jimp plugins, reads whole cached thumbnails to get dimensions, samples colour over full bitmaps, and does not validate crop values. SillyBunny trims the plugins, supports WebP, reads headers only, and bounds crop and cover sizes against huge allocations. |
| Target seam | `src/jimp-safe.js` (`safeCover()`, `MAX_SAFE_COVER_DIMENSION` 8192, `MAX_SAFE_COVER_PIXELS` 33,554,432); `applyAvatarCropResize()`; `normalizeThumbnailFormat()`; `readImageDimensionsHeaderFirst()`; `getAverageColorWithJimp()`. |
| Adapter shape | `jimp.js`: 13 unused plugins removed (`@jimp/plugin-resize` kept); `JimpMime.webp` exposed. `characters.js`: `applyAvatarCropResize()` guards `crop !== null`, validates finite positive crop values with no size cap, and clamps unresized output (`!crop.want_resize`) to the cropped bitmap. `thumbnails.js`: `'webp'` accepted in format coercion and encoded; `RIFF....WEBP` sniffed in `setCachedThumbnailContentType()`; bounded async header reads (`4 KiB`, `64 KiB`, then full) replace sync full-file reads; only `processSingleImage()` passes `withoutEnlargement: true`. `image-metadata.js`: bitmaps over 256 px are downscaled (`NEAREST_NEIGHBOR`) first. `config.yaml`: documents `"webp"`; defaults stay `"png"` and `"jpg"`. |
| Protecting tests | `tests/unit/data/image-and-thumbnail-pipeline.test.js` (image pipeline, `safeCover` bounds, `applyAvatarCropResize` clamping and rejection); `tests/unit/data/thumbnails-endpoint.test.js`; `tests/unit/server/character-route-inputs.test.js`; `tests/unit/data/mobile-thumbnail-preset.test.js`; `tests/unit/android/android-avatar-resource-budget.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in the four source files and `default/config.yaml`, and the bounds in `src/jimp-safe.js`. PNG and JPG avatars and thumbnails stay compatible; no media file changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime and media pipeline integrator. |

### `src/server-startup.js` and `src/plugin-loader.js` - lazy router mounting and deferred plugin update imports

| Field | Value |
| --- | --- |
| File | `src/server-startup.js` [`lazyRouter` and the `app.use()` mounts that call it]; `src/plugin-loader.js` [reserved-name constants, `updatePlugins`, `initPlugin()` record of the plugin folder] |
| Area | Server startup memory and router initialisation. |
| Divergence reason | Upstream imports every non-boot Express router at cold start, which adds idle memory and start-up time on low-memory devices. |
| Target seam | `lazyRouter()` (also exported as `createLazyRouter`) in `src/server-startup.js`; deferred `simple-git` and `command-exists` imports in `updatePlugins()` in `src/plugin-loader.js`. |
| Adapter shape | `server-startup.js`: 21 optional routers (`novelai`, `chat-archive`, `stable-diffusion`, `horde`, `vectors`, `translate`, `classify`, `caption`, `search`, `openrouter`, `nanogpt`, `backends/kobold`, `backends/text-completions`, `speech`, `azure`, `minimax`, `data-maid`, `volcengine`, three `sillybunny-*`) mount through `lazyRouter(() => import(...))`; it caches the module and passes a synchronous throw or a load failure to `next(error)`. Core routers keep static imports; mount paths are unchanged. `plugin-loader.js`: three reserved names inlined; `simple-git` and `command-exists` imported inside `updatePlugins()`. `loadPlugins()` stays static in `src/server-main.js`. `initPlugin()` records the plugin folder with `realpathSyncWithFallback()`, as the plugin manager does. |
| Protecting tests | `tests/unit/server/lazy-router-deferred-loading.test.js` (`createLazyRouter` defers loading; answers through `next(error)`); `tests/unit/extensions/plugin-loader.test.js`; `tests/unit/conversation/conversation-mode-scoped-profile.test.js`. |
| Validation | 2026-12-22: `plugin-loader`, `android-app-git-environment` and `lazy-router-deferred-loading` unit tests after the plugin update lost its private request filter checks, which never ran. |
| Rollback path | Restore static imports of the 21 routers in `src/server-startup.js` and top-level `simple-git` and `command-exists` imports in `src/plugin-loader.js`, and `fs.realpathSync()` in `initPlugin()` (which drops the EISDIR fallback). Mount paths and plugin contracts stay the same. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server runtime integrator. |

### `src/endpoints/groups.js`, `src/endpoints/sprites.js`, and `src/endpoints/assets.js` - bounded file-stamp read caches

| Field | Value |
| --- | --- |
| File | `src/endpoints/groups.js` [group JSON cache and its invalidation in create, edit, migration, delete]; `src/endpoints/sprites.js` [`GET /api/sprites/get` listing cache and invalidation in import, upload, delete]; `src/endpoints/assets.js` [asset directory listing cache, pre-read directory stamps] |
| Area | Synchronous JSON and directory reads for groups, sprites and assets. |
| Divergence reason | Upstream reads and parses every group file and scans sprite and asset directories on every request. Bounded caches validated with settled `src/file-stamp.js` stamps remove repeated disk reads while staying consistent across writes and same-tick updates. |
| Target seam | `src/file-stamp.js` (`statFileStamp`, `isFileStampCurrent`) with bounded LRU caches in each endpoint module and test helpers `clearGroupsCache`, `getGroupsCacheStats`, `clearSpritesCache`, `getSpritesCacheStats`, `clearAssetsCache`, `getAssetsCacheStats`. |
| Adapter shape | Parsed group JSON (cap 512), sprite directory listings (cap 256) and asset directory listings (cap 128) capture `FileStamp`s via `statFileStamp()` before reading and validate settled hits with `isFileStampCurrent()` (recording `null` stamps for absent asset directories so later creation invalidates the cache). Every create, edit, upload, migration and delete route invalidates the affected entries. |
| Protecting tests | `tests/unit/data/file-stamp-caches.test.js` (settled hits, same-size same-mtime rewrites, unsettled stamps, absent subdir creation); `tests/unit/data/groups-sprites-assets-read-caches.test.js` (groups, sprites and assets caches invalidate on writes); `tests/unit/data/entity-date-added-endpoints.test.js`; `tests/unit/chat/entity-last-chat-endpoints.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `src/file-stamp.js` imports, marked cache maps and invalidation calls in the three files. Caches are in memory; no on-disk format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime integrator. |

### `src/endpoints/stats.js`, `public/scripts/stats.js`, `public/scripts/request-compression.js`, `public/scripts/utils.js`, and `public/scripts/extensions/vectors/index.js` - incremental stats, native gzip compression, zero-copy PNG scan, and bounded caches

| Field | Value |
| --- | --- |
| File | `src/endpoints/stats.js` [`applyStatIncrements`, `POST /api/stats/increment`]; `public/scripts/stats.js` [`flushPendingStatIncrements`, `statMesProcess`, `getStats`]; `public/scripts/request-compression.js` [`canUseNativeCompressionStream`]; `public/scripts/utils.js` [`dateCache`, PNG chunk scanner]; `public/scripts/extensions/vectors/index.js` [`hashCache`] |
| Area | Per-turn character stats, client request compression, PNG card chunk reads, long-session browser caches. |
| Divergence reason | Upstream re-uploads the whole `stats.json` map on every message and swipe, gzips on the browser main thread, copies `IDAT` bytes when reading PNG cards, and lets `dateCache` and `hashCache` grow without bound. |
| Target seam | `applyStatIncrements()` and `POST /api/stats/increment`; `flushPendingStatIncrements()`; `CompressionStream('gzip')` path; `DataView` PNG scanner and bounded `dateCache`; bounded `hashCache`. |
| Adapter shape | `stats.js` (server): `POST /api/stats/increment` takes single or batched deltas and rejects prototype-pollution keys; `/get`, `/update` and `/recreate` are unchanged. `stats.js` (client): `statMesProcess()` batches over a 1,500 ms debounce, flushes before `getStats()` and on `pagehide`, and falls back to `/get` plus `/update` on 404. `request-compression.js`: native `CompressionStream('gzip')`, `fflate` fallback. `utils.js`: `DataView` PNG scan without copying `IDAT`; `dateCache` capped at 500 LRU entries. `vectors/index.js`: `hashCache` capped at 2,000 LRU entries. |
| Protecting tests | `tests/unit/data/character-stats-increment.test.js`; `tests/unit/data/client-caches-and-request-compression.test.js` (per-turn stats delta, browser memory helpers); `tests/unit/chat/stats-temporary-chat.test.js`; `tests/unit/data/png-chunk-bounds.test.js`; `tests/unit/data/png-chunk-fuzz.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in the five files and remove the `/api/stats/increment` route. `/api/stats/get` and `/api/stats/update` stay intact; `stats.json` and PNG card formats do not change. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Runtime and memory integrator. |

### `public/scripts/slash-commands/SlashCommandParser.js` and `public/scripts/autocomplete/MacroAutoComplete.js` - O(N) STScript parsing and MacroAutoComplete parse gate

| Field | Value |
| --- | --- |
| File | `public/scripts/slash-commands/SlashCommandParser.js` [`macroBraceDepth`, `macroBraceScannedIndex`, sticky regex cache, lazy `isExtension`, `isThirdParty` and `source` getters, `registerLanguage` guard]; `public/scripts/autocomplete/MacroAutoComplete.js` [`{{` gate before `MacroParser.parseDocument()`, leaf-element skip, observer callback] |
| Area | STScript parser speed and free-text macro autocomplete gating. |
| Divergence reason | Upstream rescans `this.text.slice(0, this.index)` on every `\|` and allocates per-token slices and regexes (`O(pipes × N)`), and `MacroAutoComplete` runs a synchronous `MacroParser.parseDocument()` on every keystroke. SillyBunny parses in `O(N)` and gates the macro parse. |
| Target seam | `none: permanent hook` (parser state and gates inside upstream methods). |
| Adapter shape | `SlashCommandParser.js`: incremental `macroBraceDepth` and `macroBraceScannedIndex`; cached sticky (`y`) regexes; lazy `isExtension`, `isThirdParty` and `source` getters; one-time `hljs.registerLanguage` guard. `MacroAutoComplete.js`: `shouldShowNormally && text.includes('{{')` short-circuit and the leaf-element skip. |
| Protecting tests | `tests/unit/chat/stscript-parser-linear-work.test.js`; `tests/unit/chat/macro-autocomplete-gating.test.js` (linear STScript parse, split-brace and strict-escape cases, lazy `Error.stack`, `MacroAutoComplete` gate); `tests/unit/chat/macro-comment-pipes.test.js`. |
| Validation | 2026-11-26: root and `tests/` lint, `npm run check:frontend-budgets`, `check:frontend-contracts`, `check:design-rules`, focused Jest suites. |
| Rollback path | Revert the marked blocks in both files to restore upstream parsing and observer handling. Caches are in memory; no script format changes. |
| Last reviewed | 2026-12-11, `docs/ledger-target-seam-triage`. |
| Owner | Frontend runtime and UI performance integrator. |

### `public/scripts/extensions/quick-reply/src/QuickReply.js` and `public/scripts/extensions/quick-reply/style.css` - modal editor observer teardown, event-driven syntax highlighting, template cache and popup class toggles

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/quick-reply/src/QuickReply.js` [modal editor open and close, `scheduleSyntaxUpdate()`, `qrEditor.html` cache, popup state classes]; `public/scripts/extensions/quick-reply/style.css` [every `#qr--modalEditor` popup selector] |
| Area | Quick Reply modal editor lifecycle, syntax highlighting, template fetch and popup CSS selectors. |
| Divergence reason | Upstream leaks `document.body` `MutationObserver` instances when the editor closes, runs a 60 Hz `requestAnimationFrame` copy loop while it is open, refetches `qrEditor.html` with `no-store` on each open, and uses 237 `.popup:has(#qr--modalEditor...)` selectors that force wide `:has()` invalidation. |
| Target seam | `none: permanent hook` (popup state classes `sb-qr-modal-editor-popup`, `-executing` and `-minimized`, the session-cached template, event-driven `scheduleSyntaxUpdate()` and `try/finally` teardown are edits inside `QuickReply.js` and `style.css`). |
| Adapter shape | `QuickReply.js` toggles the popup classes, caches `qrEditor.html` per session, and tears down observers and listeners in `try/finally`. `style.css` replaces all 237 `:has(#qr--modalEditor...)` prefixes with `:where(.sb-qr-modal-editor-popup):not(#qr--modalEditor)` plus the `-executing` and `-minimized` classes, and keeps the `-webkit-backdrop-filter` companions. `:where()` adds no specificity and `:not(#qr--modalEditor)` always matches, so specificity equals the `:has()` form. |
| Protecting tests | `tests/unit/extensions/quick-reply-modal-css-specificity.test.js` (specificity of every marker selector); `tests/unit/settings/css-has-scope.test.js`; `tests/unit/ci/webkit-prefix-companions.test.js`; `npm run check:design-rules`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked blocks in both files to restore the `:has(#qr--modalEditor)` selectors and upstream's lifecycle. No saved Quick Reply set or setting changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and performance integrator. |

### `public/css/brands.min.css` and `public/scripts/extensions.js` - cold-load font swap and wand-menu observer

| Field | Value |
| --- | --- |
| File | `public/css/brands.min.css` [`font-display` of the brands `@font-face` rules]; `public/scripts/extensions.js` [`showHideExtensionsMenu`, `#extensionsMenu` observer, `APP_READY` handler] |
| Area | Cold-load font rendering and the wand-menu visibility watcher. |
| Divergence reason | Upstream's `brands.min.css` blocks icon paint with `font-display: block`, and `extensions.js` leaks a one-second `setInterval(showHideExtensionsMenu, 1000)` when the wand menu is empty. |
| Target seam | `none: permanent hook` (a `font-display` value and one observer in two upstream-origin files). |
| Adapter shape | `brands.min.css`: `font-display:swap`. `extensions.js`: an `#extensionsMenu` `MutationObserver` with an `APP_READY` check replaces `setInterval(showHideExtensionsMenu, 1000)`. |
| Protecting tests | `tests/unit/extensions/interval-pollers-removed.test.js`; `tests/unit/settings/picker-windowing-and-list-focus-cleanup.test.js`; `tests/unit/settings/css-has-scope.test.js`; `tests/unit/ci/webkit-prefix-companions.test.js`; `tests/unit/ci/audit-design-rules.test.js`; `tests/unit/server/startup-module-graph.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in `brands.min.css` and `extensions.js`. No saved data, locale file or settings key changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and performance integrator. |

### `public/scripts/chats.js` - callers of `getFileAttachment()` stop on a failed download

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [`openFilePopup`, `editAttachment`, `downloadAttachment`, `moveAttachment`] |
| Area | Chat and Data Bank attachments when the file cannot be fetched. |
| Divergence reason | Upstream's `getFileAttachment()` resolves to `undefined` after a failed fetch, and its four callers do not check. `moveAttachment()` and `editAttachment()` can replace the original with the text "undefined". SillyBunny stops in each caller. |
| Target seam | The first line after each `getFileAttachment()` call in the four functions. |
| Adapter shape | Four `if (typeof <content> !== 'string') { return; }` blocks, each marked `SillyBunny:`. The `typeof` check lets an empty attachment still open, download and move. Other callers need no guard: `vectorizeFile()` in `public/scripts/extensions/vectors/index.js` catches the `TypeError`. |
| Protecting tests | `tests/unit/data/attachment-fetch-resilience.test.js` (one test per guard). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the four `typeof` blocks and the matching tests. Stored chats and `user/files` are untouched. Drop this entry if an upstream sync adds equivalent checks. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Core frontend and chat data integrator. |

### `public/scripts/extensions/caption/index.js` - a caption whose chat was closed

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/caption/index.js` [`getOpenChatKey()`; `throwIfChatChanged()`; `captionExistingMessage()`; `onMessageEvent` of `init()`; `sendCaptionedMessage()` and its `chatKey` parameter; `getCaptionForFile()`] |
| Area | Image Captioning: posting a caption and captioning a picture again. |
| Divergence reason | A caption can take a while. Upstream posts it into the chat that is open when it arrives, and loses the new caption of a picture without a message when the chat of the picture was closed. |
| Target seam | `none: permanent hook` (the check stands between the request and the write). |
| Adapter shape | `getCaptionForFile()` keeps the key of the open chat and compares it before it saves the picture. `sendCaptionedMessage()` compares it after the review. `captionExistingMessage()` checks that the message is still in the open chat, before the review and at its end. Each check throws through `throwIfChatChanged()`, which names another chat only when one is open. Upstream's `catch` shows the error, and the automatic run stops with it. |
| Protecting tests | `tests/unit/extensions/caption-chat-switch.test.js`; `tests/e2e/extensions/caption-results.e2e.js`. |
| Validation | 2027-01-02: both test files, which fail on the code before the change; lint; `upstream-markers`. |
| Rollback path | Remove the two functions, their calls, the `chatKey` parameter, the two test files and this entry. Saved chats keep their format. |
| Last reviewed | 2027-01-02, extension data faults |
| Owner | Extensions integrator. |

### `public/scripts/extensions/translate/index.js` - a translation that fails or comes late

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/translate/index.js` [`canReplaceMessageBoxText()`; `translateImpersonate()`; `onTranslateInputMessageClick()`; `translateOutgoingMessage()`; `isTextUnchanged` parameter of `translateIncomingMessage()` and `translateIncomingMessageReasoning()`, passed by `onTranslateChatClick()`; `isInOpenChat()`; `getOpenChatKey()`; `isAnotherChatOpen()`; `reportLateTranslation()`; `translateReceivedMessage()`] |
| Area | Chat Translation: the message box, single messages and Translate Chat. |
| Divergence reason | Upstream's `translate()` resolves to `undefined` after an error, and its callers do not check. They write "undefined" into the message box and the sent message, and drop translations. They also replace what the user types meanwhile, and write into the chat that is open when a translation arrives. |
| Target seam | `none: permanent hook` (each check belongs to the line that writes the result). |
| Adapter shape | The two message box callers ask `canReplaceMessageBoxText()` before they write. `translateOutgoingMessage()` sets `mes` and `display_text` after the translation, when it is a string and `mes` did not change. A failure in Translate Chat keeps the earlier translation; other callers remove it before the request. Each writer asks `isInOpenChat()` first. Translate Chat goes through the messages that the chat had at the start, calls `saveChatDebounced()` after each one, and stops with a warning when they are gone. `reportLateTranslation()` warns for a single message. A warning names another chat only when one is open. |
| Protecting tests | `tests/unit/extensions/translate-results.test.js`; `tests/e2e/extensions/translate-results.e2e.js`. |
| Validation | 2027-01-02: both test files, which fail on the code before the change; lint; `upstream-markers`. |
| Rollback path | Restore upstream's five functions and remove `canReplaceMessageBoxText()`, the two test files and this entry. Saved chats keep their format. |
| Last reviewed | 2027-01-02, lost data faults |
| Owner | Extensions integrator. |

### `public/scripts/chats.js`, `public/scripts/group-chats.js`, `public/scripts/extensions/attachments/index.js` and `public/script.js` - Data Bank files that are replaced, late or deleted

| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` [`getAttachmentOwner()`; `loadDataBank()`; `lastUploadTime`; `replaceAttachment()`; `editAttachment()`, `moveAttachment()`; `owner` parameter of `deleteAttachment()` and `uploadFileAttachmentToServer()`, `silent` parameter of the first; `renderList()`; `handleBulkAction()`; `dragDropHandler`; `runScraper()`; `verifyAttachmentsForSource()`]; `public/scripts/extensions/attachments/index.js` [`updateDataBankAttachment()`; `deleteDataBankAttachment()`]; `public/script.js` [`queueChatFileChange()`]; `public/scripts/group-chats.js` [`queueGroupChatFileChange()`] |
| Area | Data Bank: Edit, Move, Delete, uploads, and the commands `/db-update` and `/db-delete`. |
| Divergence reason | Upstream deletes the old file before it uploads the new one, so a failed upload loses both. It adds an upload to the chat or character that is open when the upload ends. It does not save a character's list after a deletion. `/db-delete` hides an error of the server. |
| Target seam | `public/scripts/sillybunny-data-bank.js` (`changeAttachments()`, `saveAttachments()`), loaded on first use. |
| Adapter shape | Each action takes the owner of its list once, before it waits, and passes it on. `changeAttachments()` changes the list of that owner. For a closed chat, it changes the chat file in a turn of the save queue that opening a chat waits for (`queueChatFileChange()`, `queueGroupChatFileChange()`). `replaceAttachment()` uploads first, and deletes the old file only when the new list is saved. The notepad of Edit stays open until then. `deleteAttachment()` keeps the file when its list cannot be changed, and takes `silent` as its fifth parameter, with upstream's `confirm === false` as the default. |
| Protecting tests | `tests/unit/data/data-bank-owner.test.js`; `tests/unit/extensions/data-bank-commands.test.js`; `tests/e2e/extensions/data-bank-files.e2e.js`. |
| Validation | 2027-01-02: the three test files, which fail on the code before the change; lint; `upstream-markers`. |
| Rollback path | Restore upstream's order in `editAttachment()`, `moveAttachment()` and `updateDataBankAttachment()`, and its `switch` blocks in the other two functions. Remove the module, the two queue functions, the three test files and this entry. Saved attachments keep their format. |
| Last reviewed | 2027-01-02, lost data faults |
| Owner | Extensions integrator. |

### `public/scripts/extensions/vectors/index.js`, `public/scripts/extensions/expressions/index.js`, `public/scripts/extensions/assets/index.js` and `public/scripts/chats.js` - success after a failure

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/vectors/index.js` [`purgeFileVectorIndex()` result; `purgeFileVectorIndexes()`, called by `onPurgeFilesClick()` and `/db-purge`]; `public/scripts/extensions/expressions/index.js` [`uploadSpriteCommand()`]; `public/scripts/extensions/assets/index.js` [`assetDelete` of `createAssetButton()`; `installAsset()`; `deleteAsset()`]; `public/scripts/chats.js` [`runScraper()`] |
| Area | Results of Purge Files, sprite uploads, the asset catalogue and the Data Bank. |
| Divergence reason | Upstream ignores what these calls return, so it reports files as purged, sprites as stored, files as added, an asset as deleted and a character as installed after the server refused them. |
| Target seam | `none: permanent hook` (each caller reads the result of its own request). |
| Adapter shape | `purgeFileVectorIndex()` returns a boolean, and `purgeFileVectorIndexes()` counts the failures of a run. `uploadSpriteCommand()` returns an empty text when the answer has no `ok`, so the sprite counts and `/expression-upload` follow it. `assetDelete` keeps the installed mark after a failure, `deleteAsset()` returns the result of `deleteExtension()`, and `installAsset()` returns false when no character was imported. `runScraper()` counts the uploads that have an address. |
| Protecting tests | `tests/unit/extensions/vectors-purge-files.test.js`; `tests/unit/extensions/expressions-upload-results.test.js`; `tests/unit/extensions/asset-results.test.js`; `tests/unit/data/data-bank-scrape-results.test.js`; `tests/unit/data/character-import-callers.test.js`. |
| Validation | 2027-01-01: the four new test files, which fail on the code before the change; lint; `upstream-markers`. |
| Rollback path | Restore upstream's calls without their results, and remove `purgeFileVectorIndexes()`, the four new test files and this entry. No saved data changes. |
| Last reviewed | 2027-01-01, extension data faults |
| Owner | Extensions integrator. |

### `public/scripts/extensions/stable-diffusion/index.js` - a picture after Stop, and Cancel in the prompt review

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/stable-diffusion/index.js` [`refinePrompt()`: the error of Cancel; `catch` of `generatePicture()` and `generateMediaSwipe()`; controller of `sdMessageButton()`] |
| Area | Image Generation: the paintbrush of a message and the prompt review. |
| Divergence reason | Upstream keeps the aborted controller of a message button, so after Stop every later picture of that button ends at once. Cancel in the prompt review shows an error of the prompt generation, or an unhandled rejection for the paintbrush. |
| Target seam | `none: permanent hook` (the controller and the error belong to the functions that use them). |
| Adapter shape | `sdMessageButton()` takes a new controller when the last one is aborted. `refinePrompt()` throws an `AbortError` on Cancel. Both `catch` blocks show upstream's "Image generation stopped." for it. Every other error takes upstream's path. |
| Protecting tests | `tests/e2e/extensions/image-generation-stop.e2e.js`. |
| Validation | 2027-01-01: the spec, which fails on the code before the change; lint; `upstream-markers`. |
| Rollback path | Restore upstream's condition in `sdMessageButton()`, the plain `Error` in `refinePrompt()` and the two `catch` blocks, and remove the spec and this entry. No saved data changes. |
| Last reviewed | 2027-01-01, extension data faults |
| Owner | Extensions integrator. |

### `public/scripts/extensions/tts/index.js` - dialogue inside tags when only quotes are narrated

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/tts/index.js` [`prepareTtsText()`: the "Skip tags" step; `stripTtsTaggedBlocks()`; `processTtsQueue()`: the markup step before `joinQuotedBlocks()`] |
| Area | TTS: the text that is narrated. |
| Divergence reason | With "Only narrate quotes", upstream loses dialogue inside formatting tags when "Skip tags" is on, and otherwise also reads the quoted attributes of the tags. |
| Target seam | none: permanent hook (the filters are steps inside an upstream function). |
| Adapter shape | Upstream's functions and its order of the filters, with two marked additions. With "Only narrate quotes", "Skip tags" calls `stripTtsTaggedBlocks()`, which removes tagged blocks and keeps the content of formatting tags. Before the quotes are taken, the remaining markup is removed. |
| Protecting tests | `tests/unit/extensions/tts-quoted-only-filtering.test.js` (formatting tags, attributes, asterisks); `tests/unit/extensions/tts-paragraph-filters.test.js` (each filter by paragraph and as one text); `tests/frontend/TtsParagraphs.e2e.js`. |
| Validation | 2026-12-29: both unit tests. |
| Rollback path | Take upstream's "Skip tags" and quote steps, and remove `stripTtsTaggedBlocks()`. No stored data changes. |
| Last reviewed | 2026-12-29, SillyTavern 1.20.2 sync |
| Owner | Built-in extensions and TTS integrator. |

### `public/scripts/extensions/tts/index.js` - auto narration holds a job while the voice map initialises

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/tts/index.js` [`createTtsVoiceMapInitializer`, `processTtsQueue`, `scheduleTtsQueueWakeup`, imports, `onChatChanged` with `waitForVoiceMapInit`] |
| Area | TTS auto narration after a chat switch while a slow provider's voice map initialises. |
| Divergence reason | Upstream's `processTtsQueue()` awaits the in-flight voice map initialisation. Here that await stops the audio queue under its mutex and could narrate the old job in the new chat. SillyBunny holds the job in `ttsJobQueue` instead, and has no `currentInitVoiceMapPromise`. |
| Target seam | `requestVoiceMapInitialization.pending()` and the hold at the top of `processTtsQueue()`. |
| Adapter shape | `createTtsVoiceMapInitializer()` returns a named function with a `pending()` property that reads the in-flight promise. While `pending()` is set, `processTtsQueue()` returns before it shifts any job, with no time limit (D11). When that initialization rejects, `heldJobsVoiceMapFailed` makes the next pass drop every held job, so nothing plays against the stale voice map. `scheduleTtsQueueWakeup()` runs once per promise when it settles (`voiceMapWakeupAttachedPromises`). `onChatChanged()` keeps upstream's `waitForVoiceMapInit()`. At a sync, drop upstream's `if (currentInitVoiceMapPromise)` hunk in `processTtsQueue()`: it merges cleanly and then throws a `ReferenceError`. |
| Protecting tests | `tests/unit/conversation/tts-conversation-integration.test.js` (`pending()`, the hold of every job, the wake-up, `onChatChanged()` with a hung initialization, and the drop of every held job on rejection). |
| Validation | 2026-12-22: `tts-conversation-integration` passes; the cells describe the code after the SillyTavern 1.20.1 sync. |
| Rollback path | Remove `requestVoiceMapInitialization.pending`, `voiceMapWakeupAttachedPromises`, `heldJobsVoiceMapFailed` and the hold in `processTtsQueue()`; restore `return function requestVoiceMapInitialization(...)`; remove the hold tests. Saved TTS settings and voice maps are unaffected. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync review |
| Owner | Built-in extensions and TTS integrator. |

### `public/scripts/openai.js` and `src/endpoints/backends/chat-completions.js` - Claude Sonnet 5.5 and Haiku 5.5

| Field | Value |
| --- | --- |
| File | `public/index.html` and `public/scripts/extensions/caption/settings.html` [`claude-sonnet-5-5` and `claude-haiku-5-5` rows, identical to upstream's]; `public/scripts/openai.js` [1M-context regex in `onModelChange()`, `claude-haiku-5` in `isImageInliningSupported()`]; `src/endpoints/backends/chat-completions.js` [null-budget thinking branch of `sendClaudeRequest()`, Custom endpoint thinking guard in `handleChatCompletionsGenerate()`] |
| Area | Claude 5.5 model catalogue, 1M context, vision detection, native JSON output, thinking type per model. |
| Divergence reason | Sampling strip and thinking rules differ from upstream. SillyBunny sends an explicit thinking type when no effort is picked; Sonnet 5.5 answers HTTP 400 to `disabled`, so it gets `between_tools`. The Custom endpoint guard also covers Sonnet 5.5 and Haiku 5.5. The default `claude_model` stays `claude-opus-5`. |
| Target seam | `applyClaudeModelParameterConstraints()` in `public/scripts/openai-model-capabilities.js` (SillyBunny-owned; `haiku-5` in `hasRestrictedSampling`); the marked null-budget branch and Custom guard in `src/endpoints/backends/chat-completions.js`. |
| Adapter shape | The 1M-context regex lists `haiku-5`. `isClaude5Model` is `/claude-(opus-5\|sonnet-5\|haiku-5)/`, as upstream. `isOpus55Model` and `isSonnet55Model` choose the null-budget thinking type (`adaptive` for Opus 5.5, `between_tools` for Sonnet 5.5, `disabled` for other Claude 5 models). The Custom guard turns legacy `enabled` or budgeted `thinking` of Sonnet 5.5 and Haiku 5.5 into `adaptive`, keeps `between_tools` for Sonnet 5.5 and `disabled` for Haiku 5.5, and removes `budget_tokens`. |
| Protecting tests | `tests/unit/connections/claude-sonnet5.test.js`; `tests/unit/connections/openai-model-capabilities.test.js`; `tests/unit/connections/openai-static-models.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the two picker rows, `haiku-5` from `openai-model-capabilities.js` and `openai.js`, and the 5.5 patterns from `useNativeJsonOutput` and the Custom guard. Restore the Opus-only null-budget thinking branch and revert the test cases. Saved presets and chats are unaffected. At the sync that carries ST #6129 and #6213, keep the differing lines. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and API compatibility integrator. |

### `src/endpoints/backends/chat-completions.js` - DeepSeek thinking-model detection for deepseek-flash

| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/chat-completions.js` [`isThinkingModel` in `sendDeepSeekRequest()`]; `public/index.html` and `public/scripts/openai.js` [DeepSeek changes of the same PR, identical to upstream's] |
| Area | Forwarding of `reasoning_effort` and tool-call `reasoning_content` for DeepSeek models. |
| Divergence reason | Upstream's `sendDeepSeekRequest()` has no model check. SillyBunny sends `reasoning_effort`, drops `logprobs` and keeps `reasoning_content` only when the model matches `isThinkingModel`, so the default `deepseek-flash` must match. |
| Target seam | `isThinkingModel` in `sendDeepSeekRequest()`. |
| Adapter shape | One alternative in the regex: `/(?:^\|-)reasoner$\|deepseek-v4\|deepseek-flash/i`, under a `SillyBunny:` comment. |
| Protecting tests | `tests/unit/connections/deepseek-reasoning-effort.test.js` (source check of `isThinkingModel`; request test with `deepseek-flash`, tools and `reasoning_effort`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `\|deepseek-flash` from the regex and its test assertions, only together with the `deepseek-flash` picker option and default: a saved `deepseek-flash` selection gets no `reasoning_effort` without it. `deepseek-v4-flash` keeps matching `deepseek-v4`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and API compatibility integrator. |

### `public/scripts/openai.js`, `public/scripts/tool-calling.js` and `src/endpoints/backends/chat-completions.js` - GPT-6.1 Sol and Terra reasoning and tool rules

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`getReasoningEffort()`]; `public/scripts/tool-calling.js` [`ToolManager.isToolCallingSupported()`]; `src/endpoints/backends/chat-completions.js` [GPT-6 dispatch guard in `handleChatCompletionsGenerate()`; `claude-fable-5-2` pattern in `sendClaudeRequest()`, identical to upstream's]; `public/index.html`, `public/scripts/extensions/caption/settings.html`, `public/scripts/tokenizers.js`, `src/constants.js`, `src/endpoints/tokenizers.js` [picker rows, labels, context, vision, verbosity, the `/gpt-6(?:\.\d+)?-/` tests in the two tokenizer files, `OPENAI_VERBOSITY_MODELS` and `OPENAI_REASONING_EFFORT_MODELS` entries, identical to upstream's `staging` branch; `'gpt-5.5-pro'` in `OPENAI_REASONING_EFFORT_MODELS`, which upstream lacks] |
| Area | Reasoning effort, sampling parameters and Chat Completions tool calling for `gpt-6.1-sol` and `gpt-6.1-terra`. |
| Divergence reason | SillyBunny sends effort None as `'none'` and Min as `'minimal'`, where upstream sends Min as `'none'`, so upstream's Terra condition moves to the `none` case. OpenRouter gets `'none'` too. Its server guard, which upstream lacks, applies the GPT-6.1 sampling and tool rules to profile overrides. The default `claude_model` stays `claude-opus-5`. |
| Target seam | `getReasoningEffort()` in `public/scripts/openai.js`; the marked dispatch guard in `src/endpoints/backends/chat-completions.js`; `requestUsesReasoning()` in `public/scripts/generation-request-controls.js` (SillyBunny-owned). |
| Adapter shape | `getReasoningEffort()` lists `gpt-6\.1-terra` in its `none` case, and the case also covers OpenRouter ids without their `openai/` prefix. `isToolCallingSupported()` tests `/^gpt-(?:6-astra\|6\.1-(?:sol\|terra))/` for Responses-only tools. The dispatch guard matches `gpt-(?:6-astra\|6\.1-(?:sol\|terra))`, always moves `max_tokens` to `max_completion_tokens`, keeps Terra's sampling parameters only at effort `'none'`, strips Sol's sampling, penalties, logit bias and stop sequences, and removes tools for `openai` and `azure_openai`. `requestUsesReasoning()` always reasons for `gpt-6\.1-sol`, and for `gpt-6\.1-terra` unless effort is none. `constants.js` lists `gpt-5.5-pro`, which the OpenAI picker offers, as an effort model. |
| Protecting tests | `tests/unit/chat/reasoning-effort-none.test.js`; `tests/unit/connections/upstream-provider-parity.test.js`; `tests/unit/connections/openai-responses.test.js` (Azure OpenAI and OpenRouter GPT-6.1 requests); `tests/unit/chat/story-mode-request-controls.test.js`; `tests/unit/connections/openai-static-models.test.js`; `tests/unit/connections/claude-sonnet5.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `gpt-6\.1-terra` from the `none` case, the 6.1 alternatives from `isToolCallingSupported()`, the dispatch guard and `requestUsesReasoning()`, and the 6.1 test cases. Restore the other upstream-origin lines with the picker rows. Saved presets and chats are unaffected. At the sync that carries ST #6213, keep the lines that differ. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and API compatibility integrator. |

### `default/config.yaml`, `src/config-init.js`, `src/middleware/hostWhitelist.js`, `src/server-main.js` and `Remote-Link.cmd` - default host whitelist and CORS origin hardening

| Field | Value |
| --- | --- |
| File | `default/config.yaml` [`hostWhitelist.enabled: true`, `cors.origin: []`, comments]; `src/config-init.js` [`addMissingConfigValues`, `hostWhitelist.enabled` preservation block, `privateAddressWhitelist.mode` default, key migration that keeps a set new key]; `src/middleware/hostWhitelist.js` [`hostWhitelistEnabled` fallback and `'boolean'` converter]; `src/server-main.js` [`cors.origin` fallback and `"null"` warning]; `Remote-Link.cmd` [`cloudflared.exe` line] |
| Area | Server security defaults: host header validation, default CORS origins, config upgrade, Cloudflare Quick Tunnel launcher. |
| Divergence reason | Early port of upstream SillyTavern PR #6162 (still open upstream). SillyBunny adds three things: an existing `config.yaml` without `hostWhitelist.enabled` keeps the check off; `Remote-Link.cmd` passes `--http-host-header localhost:4444` so a Quick Tunnel passes the check; the `'boolean'` converter lets the environment variable turn the check off. |
| Target seam | `addMissingConfigValues()` in `src/config-init.js`; `hostWhitelistMiddleware` in `src/middleware/hostWhitelist.js`; CORS setup in `src/server-main.js`; `Remote-Link.cmd`. |
| Adapter shape | `default/config.yaml` sets `hostWhitelist.enabled: true` and `cors.origin: []`. `hostWhitelist.js` falls back to `true` with the `'boolean'` converter. `config-init.js` sets `hostWhitelist.enabled: false` before `_.mergeWith()` for an existing object config without the key; an empty or comment-only file gets the defaults. `server-main.js` defaults `cors.origin` to `[]`, normalises it to an array and warns when it lists `"null"`. `Remote-Link.cmd` appends `--http-host-header localhost:4444`. Environment variables `SILLYTAVERN_HOSTWHITELIST_ENABLED` and `SILLYTAVERN_HOSTWHITELIST_HOSTS` override the file. `config-init.js` also sets `privateAddressWhitelist.mode: auto` in an existing config without it or the old key, and a key migration keeps a new key that is already set. |
| Protecting tests | `tests/unit/server/config-init.test.js`; `tests/unit/server/config-key-migration.test.js`; `tests/unit/server/middleware-host-whitelist.test.js`; `tests/unit/server/host-whitelist-enabled-switch.test.js`. |
| Validation | 2026-12-22: `config-init` and `config-key-migration` unit tests, the `mode: auto` pre-step with and without the old key. |
| Rollback path | Restore `hostWhitelist.enabled: false` and `cors.origin: ["null"]` in `default/config.yaml`, remove the preservation block, restore `false` in `hostWhitelist.js` and `getConfigValue('cors.origin', 'null')` without the warning, remove the `Remote-Link.cmd` flag, revert the tests. At the sync that brings ST #6162, keep the preservation block, the flag and the `'boolean'` converter. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server runtime and security integrator. |

### `src/config-init.js` - settings of a config from before SillyTavern 1.20

| Field | Value |
| --- | --- |
| File | `src/config-init.js` [`getWhitelistToTrust()`; the `forwardedHeaders.trustedProxies` copy in `addMissingConfigValues()`; import of `filterValidIpPatterns()`; `migrate` of the `privateAddressWhitelist.enabled` entry of `keyMigrationMap`] |
| Area | Config upgrade: trusted proxies and the private request filter of an existing install. |
| Divergence reason | Before SillyTavern 1.20, SillyBunny believed the forwarded headers of every whitelisted address; upstream's new `trustedProxies` defaults to loopback, which breaks `requireHttps` behind a proxy on another host. Upstream also moves `privateAddressWhitelist.enabled: true` to `auto`, which turns the filter off for a local server. |
| Target seam | `none: permanent hook` (the copy runs where upstream migrates keys, before the defaults fill the config). |
| Adapter shape | `addMissingConfigValues()` copies the valid entries of the config's `whitelist`, or of `SILLYTAVERN_WHITELIST` when it is set, into `forwardedHeaders.trustedProxies` when neither the config nor `SILLYTAVERN_FORWARDEDHEADERS_TRUSTEDPROXIES` sets it, and lists the copy with the migrated keys. An empty config and a fresh install get the loopback default. `getWhitelistToTrust()` reads the list, and `filterValidIpPatterns()` from `src/express-common.js` drops invalid entries. The key migration moves `enabled: true` to `mode: true` and every other value to `auto`; the `mode: auto` default before the migrations skips a config that has the old key. |
| Protecting tests | `tests/unit/server/config-init.test.js` (the copy, also of one entry and of an empty whitelist; the variable, a list that is already set, a fresh install; `enabled: true` and `false`); `tests/unit/server/require-https-client-address.test.js` (a config from before SillyTavern 1.20). |
| Validation | 2026-12-22: `config-init` and `require-https-client-address` unit tests, each new case also run against the code before its fix. |
| Rollback path | Remove `getWhitelistToTrust()`, its import and the copy block, and restore upstream's `migrate: () => 'auto'` and the pre-step condition. A migrated config keeps its `trustedProxies` and `mode`; edit them by hand to return to the defaults. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server runtime and security integrator. |

### `src/config-init.js` - lists of an existing config

| Field | Value |
| --- | --- |
| File | `src/config-init.js` [`_.mergeWith()` in `addMissingConfigValues()`, in place of upstream's `_.defaultsDeep()`] |
| Area | Config upgrade: lists of an existing `config.yaml`, such as `whitelist`. |
| Divergence reason | Upstream merges lists by position, so a list shorter than its default gets the later default entries when a start adds a setting. The default `whitelist` ends with home network ranges, so a user who allowed only loopback opened the server to the home network. |
| Target seam | `none: permanent hook` (one merge call where upstream adds the defaults). |
| Adapter shape | The customizer of `_.mergeWith()` returns `undefined` for two plain objects, so lodash merges sections, and the config's own value for everything else, an empty list and `null` included. A missing key gets its default, a missing list too. |
| Protecting tests | `tests/unit/server/config-init.test.js` (a shorter, an empty, a longer and a missing list, at the top level and inside a section). |
| Validation | 2026-12-22: `config-init` and `config-key-migration` unit tests, the new cases also on the code before the fix; two starts each on Bun and Node.js. |
| Rollback path | Restore `_.defaultsDeep(config, defaultConfig)` and remove the list cases from the test. No data migration is needed. When upstream stops merging lists by position, take its version. |
| Last reviewed | 2026-12-22, `fix/config-list-padding` |
| Owner | Server runtime and security integrator. |

### `public/script.js`, `public/scripts/extensions.js`, and `public/scripts/browser-fixes.js` - mobile 60 FPS drawer, menu-sheet, and viewport-reset fast paths

| Field | Value |
| --- | --- |
| File | `public/script.js` [`.inline-drawer-toggle` click handler, `showMenu()` and `hideMenu()` for `#options`]; `public/scripts/extensions.js` [`#extensionsMenuButton` and outside-click handlers]; `public/scripts/browser-fixes.js` [`resetTransientViewportPosition()`, `scheduleDocumentScrollReset()`, `focusout` handler] |
| Area | Mobile responsiveness: inline drawers, `#options` and `#extensionsMenu` sheets, `focusout` viewport reset. |
| Divergence reason | Upstream's `.slideToggle()` forces layout every frame, its `#options` and `#extensionsMenu` handlers run `.fadeIn()`, `.fadeOut()` and `Popper.update()` while `sheet-gestures.js` shows them as bottom sheets, and `browser-fixes.js` writes 11 empty inline styles and schedules a scroll reset on every `focusout`. SillyBunny skips that work. |
| Target seam | `showMenu()` and `hideMenu()` and the `.inline-drawer-toggle` handler in `public/script.js`; `#extensionsMenuButton` handlers in `public/scripts/extensions.js`; `scheduleDocumentScrollReset()` and `resetTransientViewportPosition()` in `public/scripts/browser-fixes.js`. |
| Adapter shape | `script.js`: `.inline-drawer-toggle` uses instant `.show()` and `.hide()` plus a 180 ms WAAPI `opacity` and `transform` reveal (skipped under reduced motion); `#options` on `(max-width: 768px), (max-height: 360px)` uses `.stop(true, true).css({ display: 'flex', opacity: '' })` and `.css('display', 'none')` without `optionsPopper.update()`. `extensions.js`: the same `.css('display', ...)` fast path for `#extensionsMenu`. `browser-fixes.js`: each of the 11 inline style clears in `resetTransientViewportPosition()` runs only `if (style[property])`; `focusout` from non-editable targets skips `scheduleDocumentScrollReset()`. |
| Protecting tests | `tests/unit/mobile/browser-fixes-viewport.test.js`; `tests/unit/mobile/mobile-shell-lifecycle-document-panning.test.js`; `tests/e2e/dialogs/composer-menu-sheets.e2e.js`; `tests/e2e/mobile/sillybunny-mobile-overlays.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in the three files. No saved data, locale file or settings key changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Mobile shell and UI performance maintainer. |

### `public/scripts/browser-fixes.js` and `public/index.html` - mobile visual-viewport pan anchor and stylesheet cache keys

| Field | Value |
| --- | --- |
| File | `public/scripts/browser-fixes.js` [`resetDocumentScroll()`, `resetTransientViewportPosition()`, `visualViewport` offset checks]; `public/index.html` [`?v=` keys of `sillybunny-tabs.css`, `sillybunny-mobile-shell.css`, `sillybunny-mobile-navigation.css`] |
| Area | Mobile viewport anchoring under `interactive-widget=resizes-visual` when text selection pans `visualViewport.offsetTop`. |
| Divergence reason | With `interactive-widget=resizes-visual`, dragging a selection handle in `#send_textarea` can pan `visualViewport.offsetTop` while document scroll stays 0, and upstream's resets return early. SillyBunny checks the visual-viewport offsets, and bumps stylesheet keys so service workers do not serve stale shell sheets. |
| Target seam | `resetDocumentScroll()` and `resetTransientViewportPosition()` in `public/scripts/browser-fixes.js`; the fork stylesheet `?v=` links in `public/index.html`. |
| Adapter shape | `browser-fixes.js`: `window.visualViewport?.offsetTop` and `offsetLeft` are checked before `window.scrollTo(0, 0)` is skipped on `focusout` or `{ restoreScroll: true }` resets. `index.html`: the `?v=` key of each of the three shell stylesheets changes with that sheet's edits. |
| Protecting tests | `tests/unit/mobile/browser-fixes-viewport.test.js`; `tests/e2e/mobile/mobile-firefox-selection-viewport.e2e.js`; `tests/e2e/mobile/mobile-ios26-keyboard-layout.e2e.js`; `tests/unit/mobile/mobile-shell-lifecycle-document-panning.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `visualViewport` offset checks in the two functions, run `npm run stamp:css` if the paired CSS edits roll back, remove the two visual-viewport cases in `tests/unit/mobile/browser-fixes-viewport.test.js`, and drop `tests/e2e/mobile/mobile-firefox-selection-viewport.e2e.js`. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and mobile integrator. |

### `public/scripts/browser-fixes.js` and `public/index.html` - Android APK host IME keyboard inset guard and stylesheet cache keys

| Field | Value |
| --- | --- |
| File | `public/scripts/browser-fixes.js` [`wouldResetHideFocusedEditable()`, `subscribeViewport()` callback, `getHostKeyboardInset` import]; `public/index.html` [`?v=` keys of `sillybunny-theme.css` and `sillybunny-message-actions.css`] |
| Area | Mobile viewport anchoring with the Android APK host IME inset (`--sb-keyboard-inset`). |
| Divergence reason | The APK keeps the WebView at `systemBars ∪ displayCutout` and streams IME height as `host-ime` events, which avoids per-frame relayout. Without the guard, `browser-fixes.js` treats the `host-ime` height change after `focusout` as a funky viewport (`position = 'fixed'`) and ignores host insets. |
| Target seam | `wouldResetHideFocusedEditable()` and the `subscribeViewport()` callback in `public/scripts/browser-fixes.js`; the fork stylesheet `?v=` links in `public/index.html`. |
| Adapter shape | `browser-fixes.js`: `getHostKeyboardInset()` folds into the visible-height check of `wouldResetHideFocusedEditable()`; on `meta?.types?.has('host-ime')` the callback updates `lastViewportHeight` without running `applyPositionFix()`. `index.html`: the `?v=` keys of `sillybunny-theme.css` and `sillybunny-message-actions.css` change with their edits, so bottom sheets get `--sb-keyboard-inset`. |
| Protecting tests | `tests/unit/android/android-host-bridge.test.js`; `tests/unit/mobile/browser-fixes-viewport.test.js`; `tests/unit/server/stylesheet-cache-keys.test.js`; `tests/unit/mobile/viewport-coordinator-and-tabs-split.test.js`; `android/app/src/test/java/io/github/sillybunnyteam/sillybunny/web/WebHostBridgeTest.kt`; `WebHostInsetsTest.kt`; `WebShellTest.kt` (same folder). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in `browser-fixes.js`, run `npm run stamp:css` with the paired `--sb-keyboard-inset` CSS rules, and revert `WebHostInsets.kt` and `WebScreen.kt` to `WindowInsets.safeDrawing`. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Android APK and mobile shell maintainer. |

### `public/scripts/utils.js` - `runAfterAnimation()` waits for the control's own `animationend`

| Field | Value |
| --- | --- |
| File | `public/scripts/utils.js` [`runAfterAnimation`] |
| Area | Popup opening and exit: `Popup.show()` and `Popup.#hide()` in `public/scripts/popup.js` call it on the `<dialog>`. |
| Divergence reason | Upstream resolves on any `animationend` that reaches the control, and the event bubbles. A descendant's earlier animation (the Extensions manager's delayed spinner) ended the dialog's opening phase early, so `onOpen` ran while the dialog's own animation still ran. |
| Target seam | `runAfterAnimation()` in `public/scripts/utils.js`; no SillyBunny module owns it, because every popup goes through it. |
| Adapter shape | The `animationend` listener ignores events whose `target` is not the control, removes itself and clears the 500 ms fallback timer when the wait ends, and keeps the fallback. A `::backdrop` animation still counts, because its event targets the dialog. The only callers are the two in `popup.js`; both pass the dialog. |
| Protecting tests | `tests/unit/settings/run-after-animation.test.js`; `tests/e2e/dialogs/utility-dialog-first-paint.e2e.js`; `tests/e2e/dialogs/destructive-first-paint.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the upstream `Promise.race` body of `runAfterAnimation()` and remove `tests/unit/settings/run-after-animation.test.js`. No persisted setting or data format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Dialog surfaces integrator. |

### `public/scripts/secrets.js` - API Key Manager Window, View Hidden API Keys Window, and Add/Rename Secret sub-dialogs

| Field | Value |
| --- | --- |
| File | `public/scripts/secrets.js` [lazy adapter import `loadSecretKeyManagerAdapter`; `openKeyManagerDialog` (adapter creation, Add Secret options and `onClose`, `adapter.dialogOptions()`, Rename Secret options, `adapter.decorateRow()`, scroll handling and `adapter.onRendered()` in `renderSecretsList()`); `viewSecrets` (`buildSecretsViewer()`, `viewer.dialogOptions()`)] |
| Area | API Key Manager Window, View Hidden API Keys Window, Add Secret Dialog, Rename Secret Alert. |
| Divergence reason | The API Key Manager, View Hidden API Keys, Add Secret and Rename Secret surfaces follow the shared Window and Dialog patterns: boxed rows with Copy, live search and an action menu. The adapters load on demand, so startup and non-DOM tests carry no UI imports. |
| Target seam | `public/scripts/sillybunny-editor/adapters/secret-key-manager-dialog.js` (`loadSecretKeyManagerStyles`, `createSecretKeyManagerAdapter`, `adaptAddSecretOptions`, `adaptRenameSecretOptions`, `buildSecretsViewer`); `public/css/sillybunny-secrets-manager.css` (deferred). |
| Adapter shape | `secrets.js` keeps the upstream templates (`secretKeyManager.html`, `secretKeyManagerListItem.html`), `public/css/secrets.css`, `/api/secrets/*` and secret isolation unchanged. It lazy-loads `secret-key-manager-dialog.js` and `sillybunny-secrets-manager.css` on demand, so startup and non-DOM tests carry no UI imports. Marked blocks call `createSecretKeyManagerAdapter()` for the key manager rows, `adaptAddSecretOptions()` and `adaptRenameSecretOptions()` for the sub-dialogs, and `buildSecretsViewer()` for the viewer; the seam owns the layout. |
| Protecting tests | `tests/unit/dialogs/secret-key-manager-dialog-adapter.test.js`; `tests/unit/ci/axe-baseline.test.js`; `tests/unit/ci/copy-baseline.test.js`; `tests/unit/settings/libadwaita-surface-layers-css.test.js`; `tests/e2e/dialogs/window-dialogs.e2e.js`; `tests/e2e/dialogs/window-content-dialogs.e2e.js`; `tests/e2e/dialogs/utility-dialogs.e2e.js`; `tests/e2e/dialogs/destructive-first-paint.e2e.js`; `tests/e2e/dialogs/dialog-opening-layout.e2e.js`; `tests/audit/surface-audit.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the lazy `loadSecretKeyManagerAdapter` import and the marked blocks in `openKeyManagerDialog` and `viewSecrets` that call `createSecretKeyManagerAdapter()`, `adaptAddSecretOptions()`, `adaptRenameSecretOptions()` and `buildSecretsViewer()`. Delete the adapter, `sillybunny-secrets-manager.css` and their tests. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `src/users.js`, `src/endpoints/chats.js`, `src/endpoints/characters.js`, `Start.bat` and `start.sh` - Windows `libuv < 1.51` file identity, Windows compile cache folder rule, and `node-development` `--include=dev`

| Field | Value |
| --- | --- |
| File | `src/users.js` [`openBackupFile()` import and calls]; `src/endpoints/chats.js` and `src/endpoints/characters.js` [`file-identity.js` import and the `dev`/`ino` comparisons; `trySaveChatLocked` in `chats.js`; `isSameFile` in `characters.js`]; `Start.bat` and `start.sh` [`--include=dev` on `npm ci` and `npm install`]; `Start.bat` [`NODE_COMPILE_CACHE` capture-and-clear, `:warn_ignored_compile_cache`] |
| Area | Windows file identity on `libuv < 1.51`, Windows `NODE_COMPILE_CACHE` rule, `node-development` dependency install. |
| Divergence reason | Windows `libuv < 1.51` can leave `st_dev === 0` on path-based `stat`, so strict `dev` checks reject chat saves and backups. A Windows `NODE_COMPILE_CACHE` outside `%USERPROFILE%` may be writable by other users. `NODE_ENV=production` makes `npm` omit dev dependencies unless `--include=dev` is passed. |
| Target seam | `src/file-identity.js` (`hasWindowsPathStatZeroDev`, `runtimeHasZeroPathStatDev`, `sameFileDev`, `sameFileIdentity`); `src/user-backup-files.js`; `src/durable-file-write.js`; `isReliablePathStatTuple()` in `src/chat-io-fastpath.js`; `src/chat-recovery.js`; `src/endpoints/chat-archive.js`; Windows branch of `enableNodeCompileCache()` in `src/node-compile-cache.js`; `Start-Node.bat`. |
| Adapter shape | All `fstat`, `lstat` and identity-record `dev`/`ino` comparisons in the two endpoints, `src/user-backup-files.js` and `src/durable-file-write.js` delegate to `src/file-identity.js` (strict `dev === dev`, except Windows `libuv < 1.51` when one side is `0` or `0n` and `ino` is non-zero and equal); `isSameFile` also checks drive root and `birthtimeNs`; `trySaveChatLocked` keeps `activeFileStats.dev` on cross-device symlinks. `Start.bat` and `Start-Node.bat` capture `NODE_COMPILE_CACHE` into `SILLYBUNNY_REQUESTED_COMPILE_CACHE`, clear it before Node.js runs, set the default folder and print one notice when the value differed. `Start.bat`, `Start-Node.bat` and `start.sh` pass `--include=dev` for `node-development`. |
| Protecting tests | `tests/unit/server/file-identity.test.js`; `tests/unit/server/startup-webpack-and-compile-cache.test.js`; `tests/unit/server/cross-platform-launchers.test.js`; `tests/unit/server/launcher-path-legs.test.js`; `tests/unit/server/start-node-bat-syntax.test.js`; `tests/unit/server/sillybunny-launcher-smol.test.js`; `tests/unit/data/util-write-atomic-fallback.test.js`; `tests/unit/chat/chat-save-fastpath-differential.test.js`; `tests/unit/server/prebuilt-lib-and-backup-zip.test.js`; `tests/unit/extensions/sillybunny-chats-archive.test.js`. |
| Validation | 2026-12-29: backup, file identity and CI unit tests. |
| Rollback path | Restore direct `dev`/`ino` checks in the touched server files; remove `src/file-identity.js`, `isReliablePathStatTuple()` and `tests/unit/server/file-identity.test.js`; restore the previous `platform === 'win32'` short-circuit in `src/node-compile-cache.js`; remove the capture-and-clear step, `:warn_ignored_compile_cache` and `--include=dev` from the launchers; revert the companion test changes. No stored data or config schema changes. |
| Last reviewed | 2026-12-29, backup file walk extraction |
| Owner | Server runtime, cross-platform launchers, and data-integrity integrator. |

### `public/scripts/extensions/connection-manager/index.js`, `public/scripts/extensions/shared.js`, `public/scripts/openai.js` and `public/scripts/slash-commands.js` - duplicate profile key rotation and LinkAPI model switching

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [`applyConnectionProfile()`]; `public/scripts/extensions/shared.js` [`ConnectionManagerRequestService.sendRequest()`]; `public/scripts/openai.js` [`saveModelList()` and `toggleChatCompletionForms()` calling `openAIModelSearch.refreshSource()`, `#linkapi_model_id` `input` binding]; `public/scripts/slash-commands.js` [`getModelOptions()` (`modelSelectMap`, `optionsId`), `setApiUrlCallback()`] |
| Area | Connection Manager profile application across API keys, LinkAPI model controls, `/model`, `/api-url`, LinkAPI region forwarding. |
| Divergence reason | Upstream `rotateSecret()` does not await the status fetch, so `/model` runs against the previous key's options and picks a stale model. For LinkAPI, `getModelOptions()` used the wrong control, rebuilding deleted the dynamic optgroup, and `/api-url` and `sendRequest()` omitted `linkapi_endpoint`. |
| Target seam | `public/scripts/sillybunny-connection-state.js` (`waitForPendingStatusCheck`, `isStatusCheckPending`); `public/scripts/sillybunny-model-options.js` (`getInputOptionsFromSelect()`); `public/scripts/openai-preset-utils.js` (`createOpenAIModelSearchController`); `LINKAPI_ENDPOINT` in `public/scripts/linkapi-utils.js`. |
| Adapter shape | `applyConnectionProfile()` awaits `waitForPendingStatusCheck({ timeoutMs: 5000, signal: spinner.abortController.signal })` before `model` and warns once on timeout. `getModelOptions()` maps `chat_completion_sources.LINKAPI` to input `linkapi_model_id` with `optionsId: 'model_linkapi_select'` and lists options through `getInputOptionsFromSelect()`. `setApiUrlCallback()` and `sendRequest()` read and write `linkapi_endpoint`. `createOpenAIModelSearchController` keeps `control.dynamicGroupId` on `From API` optgroups. `saveModelList()` and `toggleChatCompletionForms()` refresh LinkAPI through `openAIModelSearch.refreshSource()` without clobbering `oai_settings.linkapi_model`. `$('#linkapi_model_id').on('input')` calls `onModelChange.call(this)`. |
| Protecting tests | `tests/e2e/connections/connection-profile-key-model-switch.e2e.js`; `tests/unit/connections/sillybunny-connection-state.test.js`; `tests/unit/chat/sillybunny-model-options.test.js`; `tests/unit/connections/openai-model-search.test.js`; `tests/unit/connections/connection-manager-profile-save.test.js`; `tests/unit/connections/connection-profile-request-fields.test.js`; `tests/unit/connections/openai-status-reconnect.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `waitForPendingStatusCheck` from `connection-manager/index.js` and `sillybunny-connection-state.js`; revert the LinkAPI changes in `/model`, `/api-url`, `ConnectionManagerRequestService`, `openai-preset-utils.js`, `openai.js`, and their tests. Saved profiles stay compatible. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Built-in extensions and API compatibility integrator. |

### `public/scripts/extensions/connection-manager/index.js` and `public/scripts/power-user.js` - Undo after Update, unsaved-changes guards, and kept profile values

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [four marked imports; `CONNECT_API_MAP` in the `script.js` import; `updateSelectedProfile()` inside `init()` in place of the Update handler body; `registerProfileDirtySource()` and `watchKeptValues()` calls; keep and restore hooks in the picker `change` listener; `/profile` `<None>` branch; Reload handler (`prepareProfileReload()`, `commitProfileReload()`, `offerProfileReloadUndo()`); `noteUserSwitch()` in the Create handler; `noteScriptedProfileCreated()` in `/profile-create`]; `public/scripts/power-user.js` [`buildCustomCssAiPopup()` preselects `''`; `handleCustomCssAiWandClick()` marks the wand busy and calls `resolveCustomCssAIRequestProfile()`] |
| Area | Connection profile Update, unsaved-changes guards, Reload, and Custom CSS AI profile choice. |
| Divergence reason | Upstream's Update overwrites the saved profile at once and confirms with a 1.5-second toast, with no way back. A switch or Reload also overwrites unsaved profile values silently. SillyBunny offers Undo, asks first, keeps a script's unsaved values, and resolves the Custom CSS AI profile against the live connection. |
| Target seam | `public/scripts/extensions/connection-manager/profile-update-undo.js`, `profile-dirty-state.js`, `profile-dirty-read.js`, `profile-kept-values.js` and `profile-kept-notices.js`; `public/scripts/sillybunny-connections-panel.js`; `public/scripts/sillybunny-custom-css-ai.js`. |
| Adapter shape | `updateSelectedProfile()` holds the Update code, ignores overlapping calls, rolls the record back when saving fails, and hands the toast to `offerProfileUpdateUndo()`. `registerProfileDirtySource()` lends Update's read, the apply state, `main_api`, `CONNECT_API_MAP`, `saveSelected` and `applyValues`. A scripted `/profile` keeps unsaved values and restores them only on scripted return, before `CONNECTION_PROFILE_LOADED`; a user pick calls `noteUserSwitch()`. Reload reads unsaved values before it counts its sequence and offers Undo when it overwrote them. `power-user.js` preselects `''`, marks the wand busy and resolves the profile once. |
| Protecting tests | `tests/unit/connections/connection-profile-update-undo.test.js` (Update, Undo, overlapping calls); `tests/unit/connections/connection-profile-dirty-state-reads.test.js` (dirty source); `tests/unit/connections/connection-profile-kept-values-apply.test.js` (scripted switch, Reload, Create); `tests/unit/connections/connection-profile-change-notice-reporting.test.js`; `tests/unit/settings/theme-custom-css-import.test.js` (wand busy, profile resolved once); `tests/e2e/connections/connection-profile-change-notice.e2e.js` (Update Undo, Reload Undo, scripted round trip). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | In `index.js`, remove the four helper imports, `CONNECT_API_MAP` from the `script.js` import, `registerProfileDirtySource()`, `watchKeptValues()` and the picker, `/profile`, Create and Reload hooks; move `updateSelectedProfile()` back into the Update handler with `toastr.success('Connection profile updated', '', { timeOut: 1500 })`. In `power-user.js`, restore `resolveCustomCssAIProfile()`. No saved profile changes format. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `Update-Instructions.txt` - removed

| Field | Value |
| --- | --- |
| File | `Update-Instructions.txt` [deleted]. |
| Area | Repository documentation for users. |
| Divergence reason | `docs/INSTALLATION.md` owns the update instructions, and the file repeated them. The maintainer decided on 2026-12-06 to remove it. |
| Target seam | `docs/INSTALLATION.md`, section "Updating". |
| Adapter shape | None: the file is absent. At an upstream sync that changes it, keep the deletion. |
| Protecting tests | None. |
| Validation | 2026-12-08: `git grep "Update-Instructions"` finds only `docs/UPSTREAM-TOUCH-LEDGER.md`; document link checks pass. |
| Rollback path | Restore the file from the commit before its removal with `git checkout <commit>^ -- Update-Instructions.txt`. |
| Last reviewed | 2026-12-08. |
| Owner | Documentation maintainer. |

### `default/public/error/url-not-found.html` - 404 error page heading casing

| Field | Value |
| --- | --- |
| File | `default/public/error/url-not-found.html` [`<title>` and `<h1>` casing] |
| Area | Default 404 HTML error page title and heading casing. |
| Divergence reason | Upstream uses lowercase `Not found` while `default/content/errors/url-not-found.html` uses title case `Not Found`. Aligning both avoids inconsistent 404 headings across default error templates. |
| Target seam | `none: permanent hook` (two static HTML text nodes in the default 404 page). |
| Adapter shape | Changes `<title>Not found</title>` and `<h1>Not found</h1>` to `Not Found` with an inline `<!-- SillyBunny: ... -->` comment marker. |
| Protecting tests | `tests/unit/art/art-atomic-write.test.js` (404 heading parity); `tests/unit/ci/upstream-touch-ledger-format.test.js` (ledger contract). |
| Validation | 2026-12-14: root and `tests/` ESLint, `tests/unit/ci/upstream-touch-ledger-format.test.js`, and 44 platform/default unit suites. |
| Rollback path | Restore `Not found` in `default/public/error/url-not-found.html` and remove the inline marker comment. |
| Last reviewed | 2026-12-14, `fix/platform-android-bootstrap-and-defaults`. |
| Owner | Platform and defaults maintainer. |

### `public/scripts/world-info.js` and `src/endpoints/characters.js` - card records of imported lorebooks

| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js` [`world-info-character-book.js` import; `getWIOriginalDataIndex()`; `createCardRecord()`; `duplicateWorldInfoEntry()` target-slot guard; `repairCardRecords()` calls in `loadWorldInfo()`, `mergeWorldInfoData()`, `saveWorldInfo()`, `replaceWorldInfoData()`, `renameWorldInfo()`, `importWorldInfo()`; record filter in `convertCharacterBook()`]; `src/endpoints/characters.js` [`world-info-character-book.js` import; `charaFormatData()`] |
| Area | World Info imported lorebooks: card records, the UID map and the card's lorebook. |
| Divergence reason | Upstream looks for a card record by `uid` while records carry `id`, so it never updates one. SillyBunny keeps `originalData` with card IDs and a UID map. Each entry then needs its own record, and no slot may be empty, or the card loses entries or keeps old text. |
| Target seam | `public/scripts/world-info-character-book.js` (`findCardRecordIndex()`, `repairCardRecords()`, `buildCardEntries()`, `serializeWorldInfoEntry()`, `WORLD_INFO_POSITIONS`), imported by both files. |
| Adapter shape | `getWIOriginalDataIndex()` returns `findCardRecordIndex(data, uid)`. `createCardRecord()` clones `serializeWorldInfoEntry()` with a given card ID. The browser calls `repairCardRecords(data, createCardRecord)` after a load, an import and a merge, and before a save (on a clone), a replace and a rename. `mergeWorldInfoData()` keeps only plain records first. `convertCharacterBook()` drops card entries that are not objects. `duplicateWorldInfoEntry()` checks the target slot. `charaFormatData()` repairs a copy of the book and writes `buildCardEntries()` into `data.character_book`. |
| Protecting tests | `tests/unit/editors/world-info-character-book.test.js` (lookup, repair, card entries, import of `null` records); `tests/unit/editors/world-info-save.test.js` (merge, save, load, duplicate); `tests/unit/editors/world-info-editor-model.test.js` (editor state); `tests/unit/extensions/pathfinder-entry-manager.test.js` (`splitEntry()`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `repairCardRecords()` calls and write the object records into the card in `charaFormatData()` in place of `buildCardEntries()`. Keep the record filters, or a merge saves `null` records again. No saved data changes format. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | World Info and shell integrator. |

### `public/scripts/extensions.js` - script retry, discovery guard, reinstall/XSS hardening, and save resilience

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js` [`saveMetadataDebounced()`, `discoverExtensions()`, `getExtensionSettingsStructureKey()`, `getExtensionSettingsDedupeKey()`, `addExtensionScript()`, `escapeCssAttributeValue()`, `generateExtensionHtml()`, `onToggleAllExtensions()`, `showExtensionsDetails()`, `onReinstallClick()`, `onMoveClick()`, `onUpdateClick()`, `switchExtensionBranch()`, `installExtension()`, `loadExtensionSettings()`, `checkForUpdatesManual()`, `getExtensionVersion()`, `checkForExtensionUpdates()`, `parseCharacterJsonData()`, `writeExtensionField()`, `writeExtensionFieldBulk()`; `.btn_reinstall` handler in `initExtensions()`] |
| Area | Extension script loading, discovery error handling, reinstall/XSS escaping, modal recovery, and field parsing. |
| Divergence reason | Failed script loads hung retries forever, failed discovery wiped `disabledExtensions`, `onReinstallClick` missed `getFullExtensionName()` and injected raw homepage HTML, `showExtensionsDetails` locked open on save errors, names reached HTML/selectors unescaped, drawer dedupe collided on generic wrappers, and version or `json_data` edge cases threw. Reinstall, a SillyBunny addition, clones a broken extension again. |
| Target seam | `public/scripts/utils.js` (`escapeHtml`); `public/scripts/sillybunny-editor/adapters/extensions-manager-dialog.js`. |
| Adapter shape | `inFlightExtensionScripts` deduplicates loads, resolves existing scripts, and removes failed tags. `discoverExtensions()` falls back to `/api/extensions/discover` and returns `null` on failure so `loadExtensionSettings()` preserves `disabledExtensions`. `initExtensions()` binds `.btn_reinstall` to `onReinstallClick()`, which resolves `fullExtensionName`, validates homepage via `getExtensionHomePage()`, escapes popup HTML, strips leading `/` on delete, and checks `installExtension()`. `showExtensionsDetails()`, `onMoveClick()`, and `onUpdateClick()` reset locks/spinners in `finally`; the manager close reads `saveSettings(0, { returnResult: true })` and treats a non-true result as a failed save. `escapeCssAttributeValue()` and `escapeHtml()` protect selectors and templates; drawer dedupe inspects inner IDs/names/headings; version checks and `parseCharacterJsonData()` guard malformed payloads. |
| Protecting tests | `tests/unit/extensions/extensions-module-failure-guards.test.js`; `tests/unit/extensions/extensions-discover.test.js`; `tests/unit/extensions/extensions-disable.test.js`; `tests/unit/extensions/extension-boot-lifecycle.test.js`; `tests/unit/extensions/extension-load-errors.test.js`; `tests/unit/extensions/sillybunny-extension-actions.test.js`; `tests/unit/extensions/sillybunny-extension-settings.test.js`; `tests/unit/server/startup-module-graph.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` marked hunks in `public/scripts/extensions.js` and remove the `extensions.js` tests from `tests/unit/extensions/extensions-module-failure-guards.test.js`. No stored format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Client security, extensions, and reliability integrator. |

### `public/scripts/world-info.js` - timed-effects isolation, XSS hardening, save/editor/unload reliability, and cache bounds

| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js` [`bumpWorldInfoCacheVersion()`, `WorldInfoTimedEffects` (`#timedWorldInfo`, `setTimedEffect()` dry-run return), `setWorldInfoSettings()`, `CHAT_CHANGED`, `reloadEditor()`, `displayWorldEntries()`, `loadWorldInfo()` (`?? 0` version reads), `invalidateWorldInfoCache()`, `_save()`, `cancelPendingWorldInfoSave()`, `blockWorldInfoSaves()`, `settleWorldInfoSave()`, `flushPendingWorldInfoSavesOnUnload()`, `syncWorldInfoUnloadFlushListeners()`, `saveWorldInfo()`, `replaceWorldInfoData()`, `renameWorldInfo()`, `deleteWorldInfo()`, `checkWorldInfo()`, `getTimedEffectCallback()`, `importEmbeddedWorldInfo()`, `importEmbeddedWorldInfoBatch()`, `importWorldInfo()`, `getWIElement()` (non-string guard), `onWorldInfoChange()`, `openWorldInfoEditor()`, `showWorldEditor()`, `#world_editor_select`, `#world_create_button`, `#world_duplicate`, passive scroll listener] |
| Area | World Info timed-effects isolation, HTML escaping, save/unload durability, batch concurrency, and editor stability. |
| Divergence reason | Dry-run and `scanTarget` passes mutated `chat_metadata`, lorebook names reached options and confirms unescaped, batch import crashed on shallow cards and sent unbounded POSTs, unload dropped debounced saves, failed loads stalled editor opens, cache versions kept full books, and scroll listeners were not passive. |
| Target seam | `public/scripts/utils.js` (`escapeHtml`); `public/scripts/sillybunny-world-info-editor.js`. |
| Adapter shape | `WorldInfoTimedEffects` isolates dry-run and `scanTarget` state in `#timedWorldInfo`. `setWorldInfoSettings()` uses `new Option()` and confirms escape book names. `importEmbeddedWorldInfoBatch()` filters with optional chaining and caps concurrency at 5. `blockWorldInfoSaves()` release is idempotent, `settleWorldInfoSave()` absorbs errors, `worldInfoEditorOpenFailures` settles failed opens immediately, and unload listeners flush pending saves with `keepalive` up to 60 KiB. `reloadEditor()` checks load IDs and keeps same-book search state, `bumpWorldInfoCacheVersion()` stores bounded LRU integers, `checkWorldInfo()` skips zero-entry tokenization, and legacy scroll listeners run `{ passive: true }`. |
| Protecting tests | `tests/unit/editors/world-info-failure-guards.test.js`; `tests/unit/editors/world-info-scan-target.test.js`; `tests/unit/editors/world-info-save.test.js`; `tests/unit/editors/world-info-activation.test.js`; `tests/unit/editors/world-info-batch-helpers.test.js`; `tests/unit/editors/world-info-scan-core.test.js`; `tests/unit/editors/sillybunny-world-info-editor.test.js`; `tests/unit/server/startup-module-graph.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` marked hunks in `public/scripts/world-info.js`, restore line 124 in `tests/unit/editors/world-info-scan-target.test.js`, and remove the `world-info.js` tests from `tests/unit/editors/world-info-failure-guards.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Client World Info, security, and performance integrator. |

### `public/scripts/group-chats.js` - avatar XSS, delete/load/edit races, model overrides, focus, popout, and map bounds

| Field | Value |
| --- | --- |
| File | `public/scripts/group-chats.js` [`getGroupAvatar()`, `deleteGroup()`, `restoreGroupMemberFocus()`, `select_group_chats()`, `validateGroup()`, `getGroupChat()`, `getCurrentChatCompletionModelSettingKey()` (unset-source `''` return), `getGroupCharacterBlock()`, `runWithGroupMemberModelOverride()`, `toggleGroupFavoriteById()`, `uploadGroupAvatar()`, `restoreGroupAvatar()`, `renameGroupMember()`, `renameGroupChat()`, `deleteGroupChatByName()` (a failed metadata save keeps the removal and emits `GROUP_CHAT_DELETED`), `deleteGroupChat()`, `openGroupChat()`, `saveGroupBookmarkChat()`, `modifyGroupMember()`, `mountGroupListSearch()`, `filterGroupMemberList()`, `reportGroupList()`, `doCurMemberListPopout()`, `printGroupMembers()`, `reconcileGroupCharacterRows()`, `openGroupEditor()`, `rememberQueuedGroupChatIntegrity()`] |
| Area | Group avatar safety, persistence races, touch focus, popout sync, and render performance. |
| Divergence reason | Upstream interpolates raw group attributes, wipes active chat on unrelated group delete, pops mobile keyboards on member focus, passes `.each()` indexes to `resetScrollHeight`, runs unbounded validation and busy layout polling, misses newer provider keys, duplicates popout filter IDs, and leaves integrity maps unbounded. |
| Target seam | `public/scripts/sillybunny-editor/touch-focus.js` (`focusAutoTarget`); `none: permanent hook` (inline upstream guards). |
| Adapter shape | `group-chats.js` imports eager `focusAutoTarget` and marks each fix with `// SillyBunny:`. Avatars use `.attr()`; `deleteGroup`, chat deletes, and bookmark saves verify HTTP success and roll back; edits serialize via `enqueueGroupEditSave`; member renames sync `disabled_members`, `member_models`, and `groupChatSaveQueue`; `getGroupChat` bounds `/api/chats/group/info` concurrency, drops stale loads and returns whether it loaded; `openGroupChat` flushes pending saves first and saves the group only after a load; `openGroupEditor` observes layout instead of polling; popout renames its filter ID and syncs empty pages; `reconcileGroupCharacterRows` uses O(1) maps; integrity cache caps at 64 entries. |
| Protecting tests | `tests/unit/chat/group-chats-failure-guards.test.js`; `tests/unit/lists/sillybunny-group-list-adapters.test.js`; `tests/unit/lists/sillybunny-character-list-groups.test.js`; `tests/unit/chat/group-member-rename.test.js`; `tests/unit/chat/group-stale-chat-recovery-client.test.js`; `tests/unit/chat/chat-integrity-group-save-queue.test.js`; `tests/unit/server/startup-module-graph.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked `SillyBunny:` blocks in `public/scripts/group-chats.js`, remove the `focusAutoTarget` import, revert `#rm_group_members_filter_popout` updates in `public/scripts/sillybunny-editor/navigation.js`, `tests/support/fixtures/copy-baseline.json`, and `tests/e2e/lists/group-editor-member-lists.e2e.js`, delete `tests/unit/chat/group-chats-failure-guards.test.js`, and restore `tests/unit/lists/sillybunny-group-list-adapters.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI shell and group-chats integrator. |

### `public/scripts/PromptManager.js` - XSS hardening, import truncation, timer/poller/token races, and sortable cleanup

| Field | Value |
| --- | --- |
| File | `public/scripts/PromptManager.js` [`createQuickEdit()`, `updateQuickEdit()`, `loadMessagesIntoInspectForm()`, `renderPromptManager()`, `import()`, `showPopup()`, `hidePopup()`, `clearPopupTimers()`, `render()`, `populateSourcePromptTokenCounts()` (early return clears counts only for the current render), `handleDeletePrompt()`, `getPromptIndexById()`, `handleToggle()`, `destroySortableList()`, `makeDraggable()`] |
| Area | Prompt Manager XSS safety, order import integrity, async render lifecycle, and sortable cleanup. |
| Divergence reason | Upstream interpolates untrusted prompt fields into HTML, keeps stale trailing `prompt_order` entries on shorter imports, leaks popup timers and overlapping `100ms` render pollers, drops unhandled dry-run rejections, overwrites newer token counts, evaluates triggers with `undefined`, returns `-1` from `getPromptIndexById`, and leaks sortable instances. |
| Target seam | `none: permanent hook` (direct guards inside upstream `PromptManager` methods). |
| Adapter shape | Quick-edit and inspect forms build DOM nodes via `textContent` and `.value`; footer options use `escapeHtml()`. `import()` splices `prompt_order` in place. `showPopup()` and `hidePopup()` cancel tracked focus and scroll timers. `render()` coalesces `waitUntilCondition` waiters, re-checks hidden state after waiting, and awaits `tryGenerate()` inside `try/catch/finally`. `populateSourcePromptTokenCounts()` passes `'normal'` to `shouldTrigger()` and verifies `#isRenderCurrent()`. `handleDeletePrompt`, `handleToggle`, `getPromptIndexById()`, and `destroySortableList()` guard null and sortable state. |
| Protecting tests | `tests/unit/editors/prompt-manager-failure-guards.test.js`; `tests/unit/editors/prompt-manager-lifecycle-rendering.test.js`; `tests/unit/editors/prompt-manager-lifecycle.test.js`; `tests/unit/editors/sillybunny-prompt-preset-performance.test.js`; `tests/unit/editors/sillybunny-prompt-editor.test.js`; `tests/unit/server/startup-module-graph.test.js`. |
| Validation | 2026-12-14: root and `tests/` lint, frontend budgets and build, full Jest suite, and Playwright E2E covering settings save. |
| Rollback path | Revert the marked `SillyBunny:` blocks in `public/scripts/PromptManager.js` and remove the `PromptManager.js` suite from `tests/unit/editors/prompt-manager-failure-guards.test.js`. |
| Last reviewed | 2026-12-14, `fix/browser-reliability-security-and-races`. |
| Owner | UI shell and prompt-manager integrator. |

### `public/scripts/extensions/connection-manager/index.js` and `public/scripts/streaming-display.js` - profile switch, reload, delete, and genstream race hardening

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [`deleteConnectionProfile()`; `deleteButton`; `generateStreamCallback()`; `profiles` `change`; `reloadButton`; `/profile` `<None>`]; `public/scripts/streaming-display.js` [the `delay` of `markStopped()`] |
| Area | Connection Manager profile switching, Reload cancellation, delete events, and `/profile-genstream` fallback. |
| Divergence reason | Async scripted keep-reads made `/profile <None>` resolve before `CONNECTION_PROFILE_LOADED`, Reload lacked sequence cancellation checks, the delete handler emitted `CONNECTION_PROFILE_LOADED(NONE)` on cancel or unrelated deletes, `/profile-genstream` fallback dropped `signal` and `onStop`, and its stopped display never left. |
| Target seam | `public/scripts/extensions/connection-manager/profile-dirty-state.js`; `public/scripts/extensions/connection-manager/sillybunny-dialogs.js`; `public/scripts/utils.js`. |
| Adapter shape | Inline `// SillyBunny:` guards await `CONNECTION_PROFILE_LOADED` in `/profile <None>`, check `applySequence !== profileApplySequence` in `reloadButton` and `<None>` change handling, return `{ deleted, clearedSelected }` from the delete helper so events emit only when the active profile was removed, forward `signal` to the `/profile-genstream` fallback request, whose display has its Stop from the start. A stopped display leaves after `delay`, as a finished one. Inside upstream's apply queue (#6101), `selectProfile()` reads the selection before it queues, Reload reads its Undo values before it is queued, and `untilProfileAbort()` ends a superseded apply's wait on its command. |
| Protecting tests | `tests/unit/connections/connection-manager-dialog-cleanup.test.js`; `tests/unit/connections/connection-manager-profile-races.test.js`; `tests/unit/connections/connection-profile-kept-values-apply.test.js`; `tests/unit/connections/connection-profile-dirty-state-reads.test.js`; `tests/unit/connections/connection-profile-change-notice-reporting.test.js`; `tests/unit/connections/connection-manager-dialogs.test.js`; `tests/unit/connections/connection-manager-profile-save.test.js`; `tests/unit/server/startup-module-graph.test.js`; `tests/e2e/extensions/extension-work.e2e.js` (the genstream panel). |
| Validation | 2027-01-01: root and tests lint; `unit/connections/`; `tests/e2e/extensions/extension-work.e2e.js`. |
| Rollback path | Revert the marked `// SillyBunny:` blocks in `public/scripts/extensions/connection-manager/index.js`. No saved profile format changes. |
| Last reviewed | 2027-01-01, notification centre, phase 10 |
| Owner | Built-in extensions and UI overhaul integrator. |

### `public/scripts/extensions/connection-manager/index.js` and `public/scripts/openai.js` - active key and endpoint profile in a profile rollback

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [`rollback` in `applyConnectionProfile()`, from a first-use import; `noteKeyCommand()` in the command loop; `restorePrevious()`; abort toast in the `catch`]; `public/scripts/openai.js` [`restoreCustomEndpointPresetSelection()`] |
| Area | Connection profile rollback after a failed or overtaken apply. |
| Divergence reason | Upstream's rollback restores the Chat Completion settings fields and the API only. Profile commands also change the server's active key, the selected Custom endpoint profile and Text Completion server URLs, so the restored URL went out with the profile's key. |
| Target seam | `public/scripts/extensions/connection-manager/profile-connection-rollback.js` (`captureProfileConnection()`). |
| Adapter shape | `applyConnectionProfile()` captures the connection before its commands and notes each `secret-id` and `custom-endpoint-profile` command. `restorePrevious()` restores the keys inside `beginCustomConnectionTransition()` before `/api`, the endpoint profile after the fields, and calls `connectChatCompletion()` once after an ordinary Chat Completion apply that switched no API. When a key stays changed, the transition covers the whole rollback, `clearUnpinnedUrls()` empties the URL of each source that sends that key without its ID, the status check is cancelled, and an overtaken apply shows the error toast. `restoreCustomEndpointPresetSelection()` selects without a key rotation, key write or reconnect. |
| Protecting tests | `tests/e2e/connections/connection-profile-key-pairs.e2e.js` (Custom, KoboldCpp and Text Completion rollbacks, held rotation, failed restore, Update); `tests/unit/connections/connection-profile-connection-rollback.test.js`; `tests/unit/connections/connection-manager-profile-races.test.js` (rollback order, overtaken apply). |
| Validation | 2026-12-22: root and tests lint; `unit/connections/`; `tests/e2e/connections/` in parts; key pair spec. |
| Rollback path | Remove the `rollback` capture and the `noteKeyCommand()` hook, restore upstream's `restorePrevious()` and `catch`, and delete `restoreCustomEndpointPresetSelection()`, the module and its tests. A rolled-back apply then sends the profile's key to the restored URL again. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync |
| Owner | Built-in extensions and API compatibility integrator. |

### `public/scripts/extensions/connection-manager/index.js`, `public/scripts/openai.js`, `public/scripts/textgen-settings.js`, `public/scripts/slash-commands.js`, `public/scripts/preset-manager.js` and `public/scripts/secrets.js` - one status check per connection profile switch

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [order of `CC_COMMANDS` and `TC_COMMANDS`; `checks` in `applyConnectionProfile()`, from a first-use import]; `public/scripts/openai.js` [`deferStatusCheck()` in `getStatusOpen()` and `onConnectButtonClick()`]; `public/scripts/textgen-settings.js` [`getStatusTextgen()`; click handler of `#api_button_textgenerationwebui`]; `public/scripts/slash-commands.js` [`/api`]; `public/scripts/preset-manager.js` [`waitForConnection()`]; `public/scripts/secrets.js` [`rotateSecret()`] |
| Area | Status checks while an ordinary connection profile applies. |
| Divergence reason | In upstream each profile command starts its own status check. The server adds its active key when a check arrives, so a check between the URL, key and header commands sent one server's credentials to another server. Upstream also leaves Text Completion offline after a key command. |
| Target seam | `public/scripts/extensions/connection-manager/profile-status-checks.js` (`holdProfileStatusChecks()`); `public/scripts/sillybunny-connection-state.js` (`holdStatusChecks()`, `deferStatusCheck()`, `isStatusCheckDue()`). |
| Adapter shape | Both lists set the server, its key and its request headers before `model`. An ordinary `applyConnectionProfile()` opens the hold before its commands, calls `checks.replaceCheck()` before `api-url` and `secret-id`, `checks.connect()` at `model` and `checks.release()` in `finally`. `restorePrevious()` holds before its transition until the connection is restored, then checks it, Text Completion included. `getStatusOpen()`, `getStatusTextgen()` and both Connect handlers return while `deferStatusCheck()` is true, which also cancels the running check. `getStatusTextgen()` keeps its signal, so a canceled check reports nothing. `/api` and `waitForConnection()` wait for no connection while a check is due. `rotateSecret()` empties the key field (`clearTypedSecret()`) before its reconnect. |
| Protecting tests | `tests/e2e/connections/connection-profile-key-pairs.e2e.js` (switches and rollbacks with every request recorded); `tests/unit/connections/connection-profile-status-checks.test.js` (command order, hold, rollback); `tests/unit/connections/sillybunny-connection-state.test.js` (hold); `tests/unit/connections/openai-status-reconnect.test.js` and `tests/unit/connections/textgen-status-check.test.js` (held and canceled checks); `tests/unit/connections/secret-input-datalists.test.js` (typed key); `tests/unit/connections/connection-profile-change-notice.test.js` (command lists). |
| Validation | 2026-12-22: root and tests lint; full unit suite; `tests/e2e/connections/`; the profile specs of `tests/frontend/`; each guard removed once to see its test fail. |
| Rollback path | Restore upstream's command order. Remove the `checks` calls, the guards, the two wait conditions, the key field line, `profile-status-checks.js` and the three hold exports with their tests. A profile switch then checks one server with the key and headers of another again. |
| Last reviewed | 2026-12-22, key leaks in a profile switch |
| Owner | Built-in extensions and API compatibility integrator. |

### `public/scripts/extensions/connection-manager/index.js`, `public/scripts/extensions/shared.js`, `public/scripts/openai.js` and `public/scripts/secrets.js` - no key and no headers of the previous server for a connection profile without its own

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [`credentials` in `applyConnectionProfile()`, from a first-use import; the `waitForKey` parameter of `readProfileFromCommands()` and `updateConnectionProfile()`, and its value in `readNext()` and `readNextInMode()`]; `public/scripts/extensions/shared.js` [`ConnectionManagerRequestService.sendRequest()`]; `public/scripts/openai.js` [`currentCustomSecretId()`; the `SECRET_DELETED` listener that clears deleted endpoint profile bindings]; `public/scripts/secrets.js` [`clearTypedSecret()`; `updateSecretDisplay()`; `deleteSecret()`] |
| Area | Connection profiles that record no usable key or no Additional Parameters. |
| Divergence reason | The servers of one source share one stored key, and a request without a key ID gets the active one. Upstream skips a value that a profile does not hold, so the key and the request headers of the previous server went to the profile's server. |
| Target seam | `public/scripts/extensions/connection-manager/profile-server-credentials.js` (`followProfileCredentials()`, `getRequestConnection()`, `replaceResolvedParameters()`); `public/scripts/openai-preset-utils.js` (`isNoKeyEntry()`). |
| Adapter shape | `applyConnectionProfile()` starts `credentials` beside `rollback`, passes an old Custom connection through `replaceResolvedParameters()` and a missing argument through `replaceParameter()`, calls `noteResult()` after each command, `dropKey()` before `checks.connect()`, with its promise noted in `rollback`, and `notify()` last. `sendRequest()` takes the URL, key ID and parameters from `getRequestConnection()`, or uses `replaceResolvedParameters()`. `currentCustomSecretId()` gives null for the No key entry, and `updateSecretDisplay()` shows it as No key. `rotateSecret()` empties the key fields through `clearTypedSecret()`. `readProfileFromCommands()` waits for the server key before it records `secret-id`; the reads that only compare pass `waitForKeyChange()`. `deleteSecret()` calls `finishDeletedKey()` once the server confirms the delete. |
| Protecting tests | `tests/e2e/connections/connection-profile-key-pairs.e2e.js` (missing and deleted keys, headers, requests without a switch, Update, rollback); `tests/unit/connections/connection-profile-server-credentials.test.js`; `tests/unit/connections/connection-profile-status-checks.test.js` (order in the apply); `tests/unit/connections/connection-profile-request-fields.test.js` (old Custom profiles in requests); `tests/unit/connections/secrets.test.js` (server contract). |
| Validation | 2026-12-23: root and tests lint; `unit/connections/`; key pair spec on the old and the new code. |
| Rollback path | Remove the `credentials` calls, take `secret_id` from the profile again, and delete the module and its tests. Keep `isNoKeyEntry()` for the server-key feature. A profile without a key then sends the active key of another server again. The entry `Connections_ServerParameters` in the account storage stays unused. |
| Last reviewed | 2026-12-23, key leak of profiles without a key |
| Owner | Built-in extensions and API compatibility integrator. |

### `public/scripts/extensions/connection-manager/index.js` - Custom parameters in old profiles of other sources

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [`isForeignCustomParameter()` in the command loop of `applyConnectionProfile()`] |
| Area | Connection profiles saved before SillyTavern 1.20. |
| Divergence reason | Until SillyTavern 1.20, SillyBunny recorded the Custom body parameters and request headers in the profiles of every Chat Completion source. Applying them for another source wrote the headers of one Custom server, which can hold a token, into the live Custom connection. |
| Target seam | `public/scripts/extensions/connection-manager/profile-change-model.js` (`isForeignCustomParameter()`, `isAppliedOnSwitch()`). |
| Adapter shape | The command loop skips `custom-include-body`, `custom-exclude-body` and `custom-include-headers` when the profile names an API other than Custom or KoboldCpp Chat Completion. A profile without an API keeps its values. The details of a profile and its mark of unsaved changes follow the same rule. |
| Protecting tests | `tests/e2e/connections/connection-profile-key-pairs.e2e.js` (the headers of an old profile); `tests/unit/connections/connection-profile-status-checks.test.js` (commands per source); `tests/unit/connections/connection-profile-change-notice.test.js` (rule, unsaved changes). |
| Validation | 2026-12-22: root and tests lint; full unit suite; key pair spec. |
| Rollback path | Remove the check from the loop and from `isAppliedOnSwitch()`, and delete the helper and its tests. An old profile then writes its recorded headers into the live Custom connection again. |
| Last reviewed | 2026-12-22, key leaks in a profile switch |
| Owner | Built-in extensions and API compatibility integrator. |

### `public/scripts/extensions/connection-manager/index.js` and `public/scripts/extensions/shared.js` - endpoint profile of an old Custom profile in mixed mode

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js` [`resolveNamedCustomEndpointProfile` and `custom_endpoint_presets` imports; `legacyProfile` and `unbound` in `applyConnectionProfile()`]; `public/scripts/extensions/shared.js` [`resolveNamedCustomEndpointProfile` import; legacy Custom branch of `ConnectionManagerRequestService.sendRequest()`] |
| Area | Custom profiles saved before Custom providers, applied or sent while a Manual connection is active. |
| Divergence reason | Such a profile can name its Custom endpoint profile instead of recording a URL. Upstream's resolver reads only the profile's fields and paired its key with the live URL. SillyBunny takes the endpoint profile's URL, key, model and Additional Parameters, and unbinds the key when that profile is gone. |
| Target seam | `public/scripts/openai-preset-utils.js` (`resolveNamedCustomEndpointProfile()`). |
| Adapter shape | Both sites pass the profile through `resolveNamedCustomEndpointProfile()` before `resolveLegacyCustomConnection()` and set the credential to `{ mode: 'unbound' }` when it reports `unbound`. `applyConnectionProfile()` also reads `changesLegacyRoot` and the included YAML from the resolved profile. `public/scripts/custom-providers.js` stays equal to upstream. |
| Protecting tests | `tests/unit/connections/openai-preset-utils.test.js` (resolution cases); `tests/unit/connections/connection-manager-profile-save.test.js` (apply); `tests/unit/connections/connection-profile-request-fields.test.js` (background requests). |
| Validation | 2026-12-22: root and tests lint; `unit/connections/`; `tests/e2e/connections/` in parts. |
| Rollback path | Pass the profile itself to `resolveLegacyCustomConnection()` at both sites, drop the unbound override, and delete the helper and its tests. Such profiles then send their key to the live URL in mixed mode again. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync |
| Owner | Built-in extensions and API compatibility integrator. |

### `public/scripts/secrets.js`, `public/scripts/openai.js`, `public/scripts/textgen-settings.js`, `public/scripts/extensions/shared.js` and `public/scripts/extensions/connection-manager/index.js` - one key for each server of a source

| Field | Value |
| --- | --- |
| File | `public/scripts/secrets.js` [`writeSecret()`; `deleteSecret()`; `hasTypedSecret()`; `rotateSecret()`; `initSecrets()`]; `public/scripts/openai.js` [`getEndpointSecretId()` and its uses in `getStatusOpen()`, `createGenerationParameters()` and `currentCustomSecretId()`; the wait in `createGenerationParameters()`; the typed Custom key in `onConnectButtonClick()`; click handler of `#save_custom_endpoint`]; `public/scripts/textgen-settings.js` [the wait in `getTextGenGenerationData()`]; `public/scripts/extensions/shared.js` [the wait in `ConnectionManagerRequestService.sendRequest()`]; `public/scripts/extensions/connection-manager/index.js` [`getCustomEndpointProfileSecretId()`] |
| Area | Stored API keys when the server changes or a key is deleted. |
| Divergence reason | The servers of one source share one list of keys, and each request gets the active one. In upstream, a new address or the delete of the active key sends the key of one server to another. SillyBunny remembers which key each server was used with. |
| Target seam | `public/scripts/sillybunny-server-keys.js`; `public/scripts/sillybunny-connection-state.js` (`guardConnection()`, `waitForServerKey()`, `waitForKeyChange()`); `public/scripts/sillybunny-connection-notices.js` (`watchServerKeys()`, `notifyNoServerKey()`, `replaceDeletedKey()`); `public/scripts/openai-preset-utils.js` (`isSameServer()`, `getServerWithoutPort()`). |
| Adapter shape | `initSecrets()` calls `watchServerKeys()`, so that `deferStatusCheck()` gives the server its key before each check. `deleteSecret()` deletes the ID that `replaceDeletedKey()` returns once another key is active. `rotateSecret()` with `reconnect: false` keeps a typed key and starts no check, and `writeSecret()` empties the key field only for a value. The three functions that build a request await `waitForServerKey()` first. `getEndpointSecretId()` gives the key of the selected endpoint profile for the address of that profile only, also when a connection profile records it. Connect binds a typed key to the endpoint profile, and Save keeps its key, for that address only. |
| Protecting tests | `tests/e2e/connections/server-change-keys.e2e.js` (typed addresses, deletes, endpoint profiles, presets, a message during the change; real key store); `tests/unit/connections/sillybunny-server-keys.test.js`; `tests/unit/connections/sillybunny-connection-state.test.js` (guard); `tests/unit/connections/sillybunny-connection-notices.test.js` (loading, notice); `tests/unit/connections/openai-proxy-presets.test.js` (endpoint profile, Connect, Save); `tests/unit/connections/secret-input-datalists.test.js` (rotate, delete); `tests/unit/connections/connection-profile-request-fields.test.js` (profile request); `tests/unit/connections/connection-manager-profile-save.test.js` (recorded key); `tests/unit/connections/openai-preset-utils.test.js` (addresses); `tests/unit/connections/secrets.test.js` (server contract). |
| Validation | 2026-12-23: root and tests lint; full unit suite; `tests/e2e/connections/`; the new spec on the old and the new code. |
| Rollback path | Remove the calls, and read `selected_custom_endpoint_preset?.secretId` in place of `getEndpointSecretId()`. Delete `sillybunny-server-keys.js`, the guard, the notice and their tests, and give `profile-server-credentials.js` its own copies of the shared functions. Stored keys stay valid. A typed address then gets the active key again. |
| Last reviewed | 2026-12-23, keys of typed servers and deleted keys |
| Owner | Built-in extensions and API compatibility integrator. |

### `src/custom-auth.js` - an empty stored key of a Custom connection

| Field | Value |
| --- | --- |
| File | `src/custom-auth.js` [`isStored` and its two conditions in `resolveCustomAuth()`; the `SecretManager` import]; `tests/unit/server/custom-auth.test.js` [the block `an empty stored key at %s`]; `tests/unit/connections/nanogpt-host.test.js` and `tests/unit/extensions/llamacpp-caption.test.js` [`SecretManager` in the mock of the key store] |
| Area | Custom connections to a server that needs no key. |
| Divergence reason | SillyBunny stores an empty key for an endpoint profile without one, and a connection profile captures its ID. Upstream takes an empty stored key for a deleted one, so the status check and every request of that profile failed. |
| Target seam | `none: permanent hook` (two conditions of an upstream function). |
| Adapter shape | When `readSecret()` gives nothing for the ID of a `legacy-custom` or `reference` binding, `isStored()` looks the ID up in `getAllSecrets()`. A stored ID then resolves as a connection without a key: no key header, redirects followed. An ID that is not stored fails with upstream's message, and so does an empty key where the connection requires one. |
| Protecting tests | `tests/unit/server/custom-auth.test.js` (empty, missing and required keys at the status, generation and caption routes, while another key is active); `tests/e2e/connections/connection-profile-empty-key.e2e.js` (create, leave and select such a profile against the real key store). |
| Validation | 2026-12-23: root and tests lint; server types; full unit suite; `tests/e2e/connections/`; the new spec with Bun and Node.js, and on the old code. |
| Rollback path | Restore upstream's two conditions, and remove `isStored`, the import, the two mock entries and the added tests. Stored keys and profiles stay valid. A connection profile that captured an empty key then fails again. |
| Last reviewed | 2026-12-23, connection profiles of servers without a key |
| Owner | Built-in extensions and API compatibility integrator. |

### `public/index.html` - Claude Opus 4.1 picker options

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#model_claude_select` options `claude-opus-4-1` and `claude-opus-4-1-20250805`] |
| Area | Connections: the Claude model picker. |
| Divergence reason | SillyTavern 1.20 dropped the Claude Opus 4.1 options. The picker turns a saved model that it does not list into the default when settings load, and the next save stores that, so a saved Opus 4.1 choice would become Claude Sonnet 5.5. |
| Target seam | none: permanent hook (static options of upstream markup). |
| Adapter shape | Two `<option>` lines at the end of the Versions optgroup of `#model_claude_select`, under a `SillyBunny:` comment. |
| Protecting tests | `tests/e2e/connections/claude-saved-model.e2e.js` (both ids stay after a load). |
| Validation | 2026-12-22: tests lint; Claude saved model spec; `npm run check:frontend-budgets`. |
| Rollback path | Remove the two options and their comment. A saved Opus 4.1 choice then becomes the default Claude model at the next load. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync |
| Owner | API compatibility integrator. |

### `public/scripts/openai.js` - Custom endpoint profile key read with the URL

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [Custom block of `createGenerationParameters()`: `secret_id` from `selected_custom_endpoint_preset`] |
| Area | Chat Completion requests of a Custom connection with an endpoint profile. |
| Divergence reason | A Custom endpoint profile binds each request to its saved secret, which upstream does not have. The secret is read with the URL, because bias and tool preparation can await, and a profile switch in between paired one endpoint's key with the other endpoint's URL. |
| Target seam | none: permanent hook (upstream's `createGenerationParameters()` builds the request body). |
| Adapter shape | Right after `custom_auth`, the Custom block sets `generate_data.secret_id` from `getEndpointSecretId()` when the settings are the live `oai_settings` and no managed `custom_auth` applies. `sendOpenAIRequest()` sets no `secret_id` of its own. |
| Protecting tests | `tests/e2e/connections/connection-profile-key-pairs.e2e.js` (a profile switch during a held logit bias request). |
| Validation | 2026-12-22: root and tests lint; key pair spec; request-building unit suites. |
| Rollback path | Remove the `secret_id` line, so that requests use the active Custom key. Do not read the secret before the awaits again: that pairs the old key with the new URL after a profile switch. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync |
| Owner | API compatibility integrator. |

### `package.json` - security dependency floors and top-level Zod v4 override

| Field | Value |
| --- | --- |
| File | `package.json` [`@jimp/*` `^1.7.0`; `dompurify` `^3.5.0`; `devDependencies.terser` `^5.51.4`; `overrides.zod` `^4.6.7`] |
| Area | Root package dependency ranges and top-level override for Zod v4. |
| Divergence reason | Security advisories affect `dompurify` below `3.5.0`, `terser` below `5.51.3`, and `zod` below `4.6.6`. `@jimp/*` `1.7.0` migrates Jimp to Zod v4 without Jimp API changes, and a top-level `zod` override prevents npm from nesting duplicate Zod copies under each `@jimp/*` package. |
| Target seam | `package.json`, `package-lock.json`, `bun.lock` (`lockfileVersion: 1`), `tests/package-lock.json` (`ws` `8.23.1`). |
| Adapter shape | All 22 `@jimp/*` entries declare `^1.7.0`, `dompurify` declares `^3.5.0`, `devDependencies.terser` declares `^5.51.4`, and top-level `overrides` adds `"zod": "^4.6.7"`. Both lock files stay synchronised via npm resolution and `bun pm migrate` with `"lockfileVersion": 1`. |
| Protecting tests | `tests/unit/connections/transformers-image.test.js` (Jimp decode); `tests/unit/ci/npm-settings.test.js` (`.npmrc` parity); `npm audit` and `bun audit` (0 high or critical). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore previous `@jimp/*`, `dompurify`, `terser` ranges and remove `overrides.zod` in `package.json`, then regenerate `package-lock.json` and `bun.lock`. No user data format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Dependencies and security integrator. |

### `src/endpoints/characters.js`, `src/endpoints/chats.js`, `src/endpoints/users-public.js`, `src/endpoints/users-private.js`, and `src/endpoints/users-admin.js` - direct-child path containment and auth rate-limit hardening

| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` [calls to `resolveCharacterAvatarPath()`, `resolveDirectChildDirectory()`, `resolveCharacterChatsPath()`; `getPngName()`, `getPreservedName()`, route containment, `POST /create` plain text, static log format]; `src/endpoints/chats.js` [calls to `resolveCharacterChatsDirectory()`; `createChatRecoveryTarget()`, `/search` and sibling routes, static log format]; `src/endpoints/users-public.js` [`/recover-step2` probe consumption and `>=` check]; `src/endpoints/users-private.js` [`/reset-step1` and `/reset-step2` `>=` checks]; `src/endpoints/users-admin.js` [`slugify()` trim regex] |
| Area | Character and chat path containment, create response type, and auth rate-limit enforcement. |
| Divergence reason | Stripping `.png` from `...png` or `..png` re-exposes dot stems that escape into `chats/` or `userRoot` on rename and search. Unauthenticated `/recover-step2` probes bypassed `recoverLimiter`, and `>` lockout checks in `users-private.js` let exhausted clients verify one more reset code. |
| Target seam | `resolveCharacterAvatarPath()`, `resolveDirectChildDirectory()`, `resolveCharacterChatsPath()` and `resolveCharacterChatsDirectory()` in `src/character-paths.js`. |
| Adapter shape | `characters.js` re-sanitises after `.png` stripping in `getPngName()`, rejects dot stems in `getPreservedName()` and through `resolveCharacterAvatarPath()`, enforces direct-child avatar and chat folders on every character route (`hasPathSeparator()` lets a backslash pass in an existing card file name and in a chat folder name off Windows), returns `text/plain` from `POST /create`, and uses static `'%s'` log strings. `chats.js` enforces strict child-directory containment on `/search` (no `avatar_url`: `[]`, as upstream) and sibling routes and uses static `'%s'` log strings. `users-public.js` consumes `recoverLimiter` on unknown or disabled handles in `/recover-step2` and checks `consumedPoints >= points`, as `users-private.js` does. `users-admin.js` trims single boundary hyphens. |
| Protecting tests | `tests/unit/server/security-path-and-auth-limits.test.js` (dot stems, containment, rate limits); `tests/unit/data/character-names-with-backslash.test.js`; `tests/unit/data/chat-folders-with-backslash.test.js`; `tests/unit/chat/chat-search.test.js` (no character answers `[]`); `tests/unit/server/hostile-file-names-characters.test.js`; `tests/unit/server/hostile-file-names-chats.test.js`; `tests/unit/data/character-card-metadata-preservation.test.js`; `tests/unit/server/users-rate-limits.test.js`; `tests/unit/server/users-password-attempts.test.js`; `tests/support/util/hostile-file-names-routes.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` marked hunks in the five files and remove `src/character-paths.js`, `tests/unit/server/security-path-and-auth-limits.test.js` and the added `.png` dot-stem cases from `tests/support/util/hostile-file-names-routes.js`. No stored user data format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server security integrator. |

### `src/endpoints/azure.js`, `src/endpoints/google.js`, `src/vectors/google-vectors.js`, `src/endpoints/backends/chat-completions.js`, `src/endpoints/openai.js`, `src/vectors/openai-vectors.js`, `src/endpoints/minimax.js`, `src/endpoints/stable-diffusion.js`, `src/endpoints/speech.js`, and `src/endpoints/horde.js` - provider URL validation and credential boundary guards

| Field | Value |
| --- | --- |
| File | `src/endpoints/azure.js` [`/list`, `/generate` region]; `src/endpoints/google.js` [`getGoogleApiConfig()`, TTS model check]; `src/vectors/google-vectors.js` [batch model checks]; `src/endpoints/backends/chat-completions.js` [Vertex, Azure, Workers AI ID]; `src/endpoints/openai.js` [OpenRouter proxy guard, Chutes subdomain, Workers AI ID]; `src/vectors/openai-vectors.js` [Chutes subdomain]; `src/endpoints/minimax.js` [`apiHost` allowlist]; `src/endpoints/stable-diffusion.js` [provider segments, Workers AI ID, safe replies]; `src/endpoints/speech.js` [ElevenLabs IDs, linear data-URI parse]; `src/endpoints/horde.js` [`taskId` check, static log format] |
| Area | Provider outbound URL validation, secret boundaries, speech data-URI parsing, and safe response types. |
| Divergence reason | Unvalidated caller regions, subdomains, hosts, and model or resource IDs interpolated into provider URLs could redirect stored API keys or OAuth tokens or traverse provider API paths. Speech voice uploads used a polynomial regex, and error strings defaulted to `text/html`. |
| Target seam | `src/provider-url-validation.js` (`InvalidProviderParameterError`, `isSafeSubdomainLabel`, `isSafeVertexRegion`, `isSafePathSegment`, `encodeSafePathSegment`, `normalizeSafeMultiSegmentPath`). |
| Adapter shape | Each provider route imports validators from `src/provider-url-validation.js` and rejects malformed regions, subdomains, hosts, deployment names, model paths, voice IDs, history IDs, or task IDs with HTTP 400 before attaching secrets or sending requests. `openai.js` skips `SECRET_KEYS.OPENROUTER` when `reverse_proxy` is set in `/caption-image`. `minimax.js` restricts `apiHost` to the three official MiniMax origins. `speech.js` validates `files` as an array and parses data URIs in linear time. `stable-diffusion.js` sends explicit `text/plain` for string error replies, and `horde.js` logs with `'%s'`. |
| Protecting tests | `tests/unit/server/security-ssrf-and-provider-urls.test.js` (validators, secret boundaries, provider traversal, linear data-URI parsing); `tests/unit/connections/google-api-base-url.test.js`; `tests/unit/connections/google-model-request.test.js`; `tests/unit/connections/stable-diffusion.test.js`; `tests/unit/connections/lower-risk-speech-contract.test.js`; `tests/unit/connections/provider-contract-chat-completions.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `src/provider-url-validation.js` imports and marked validation hunks in the ten files, restore prior response calls and speech regex, and remove `tests/unit/server/security-ssrf-and-provider-urls.test.js`. No persisted config or user data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server security integrator. |

### `src/endpoints/content-manager.js`, `src/endpoints/search.js`, `src/endpoints/assets.js`, and `src/middleware/corsProxy.js` - Bun-safe untrusted fetch, import domain checks, and CORS proxy origin checks

| Field | Value |
| --- | --- |
| File | `src/endpoints/content-manager.js` [`ImportUserError`, `parseChubUrl()`, Chub/Pygmalion/AICC/Perchance ID checks, `downloadGenericPng()` and its comment, `fetchCardAvatar()` and the type of its Perchance answer, `isHostMatchingDomain()`, hostname check, safe error reply]; `src/endpoints/search.js` [`assertValidVisitUrl()`, `/visit` `fetchUntrustedUrl()`]; `src/endpoints/assets.js` [`/download` `fetchUntrustedUrl()`]; `src/middleware/corsProxy.js` [HTTP(S) parse, `unmapIpv4Address()`, and normalized circular-origin guard] |
| Area | Untrusted outbound URL fetches, content-import routing, asset downloads, and opt-in CORS proxy boundary. |
| Divergence reason | Under Bun, `node-fetch` aliases built-in `fetch()` and ignores `options.agent`, bypassing `/visit`'s private-IP filter. Asset and generic card downloads fetched without redirect-hop checks, and substring host checks accepted lookalike domains. |
| Target seam | `fetchUntrustedUrl()` and `isHostMatchingDomain()` in `src/provider-url-validation.js`; `requestWithNodeHttp()` in `src/external-media-import.js`; `getUntrustedRequestAgent()` in `src/private-request-filter.js`. |
| Adapter shape | `search.js`, `assets.js`, and `content-manager.js` call `fetchUntrustedUrl()` so Bun routes through `requestWithNodeHttp()` and every redirect hop is validated. `search.js` and `fetchCardAvatar()` (card avatars) keep the strict agent. `assets.js` and `downloadGenericPng()` pass `allowPrivateAddresses: true`, because the operator whitelists their hosts and the per-hop `isHostWhitelisted()` check is the boundary. Upstream's `fetchFromWhitelistedHost()` has no caller; `tests/unit/server/whitelisted-download.test.js` tests only it. `content-manager.js` validates Chub, Pygmalion, AICC, and Perchance IDs, checks domains with `isHostMatchingDomain()`, and returns generic text on unexpected errors via `ImportUserError`. `corsProxy.js` parses `new URL()`, requires `http:` or `https:`, and compares normalized origins including loopback aliases. |
| Protecting tests | `tests/unit/server/security-ssrf-and-provider-urls.test.js` (Bun/Node `fetchUntrustedUrl`, redirect hops, import IDs, the strict agent on each hop of a Pygmalion avatar, CORS proxy); `tests/unit/server/whitelisted-private-host-downloads.test.js` (whitelisted private host, redirect and non-whitelisted refusal, strict default); `tests/unit/server/search-visit.test.js`; `tests/unit/server/route-guards-scenarios.test.js`; `tests/unit/server/hostile-file-names-content.test.js`; `tests/unit/data/file-stamp-caches.test.js`. |
| Validation | 2026-12-22: `security-ssrf-and-provider-urls` unit tests, the avatar case also against `fetch()` with the agent; `whitelisted-download` and `whitelisted-private-host-downloads` unit tests. |
| Rollback path | Restore prior `fetch()` calls (for `fetchCardAvatar()`, upstream's `node-fetch` call with the agent and its import), substring checks, error forwarding, and `corsProxy.js` prefix check in the four files, and remove `tests/unit/server/whitelisted-private-host-downloads.test.js`. Keep `src/provider-url-validation.js` while other routes use it. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server security integrator. |

### `src/endpoints/provider-request.js` - private request filter on Bun

| Field | Value |
| --- | --- |
| File | `src/endpoints/provider-request.js` [import of `checkPrivateRequestUrl()`; the call before the fetch in `POST /send`] |
| Area | Provider requests that the server sends with a saved key. |
| Divergence reason | SillyBunny runs on Bun, where `node-fetch` does not use the agents that the private request filter installs, so on Bun the relay would reach a blocked private address. |
| Target seam | `none: permanent hook` (the check must run in the route, before the fetch that carries the key). |
| Adapter shape | One import and one `await checkPrivateRequestUrl(url)` after the key is read and before the fetch, under a marker. A blocked address falls into the route's general error branch: 502 "The provider could not be reached." and a log line, which is what the agent gives on Node.js. The check does nothing while the filter is off. |
| Protecting tests | `tests/unit/connections/provider-request.test.js` (a blocked address gets nothing; the check is mocked, because on Node.js the agent blocks too). |
| Validation | 2026-12-22: `provider-request` unit test, also against the code without the check; a Bun scratch server blocks a LAN address with the filter on. |
| Rollback path | Remove the import and the call. On Node.js nothing changes; on Bun the relay then reaches private addresses while the filter is on. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server runtime and security integrator. |

### `src/endpoints/chats.js` - Windows retry recovery preservation, delete locking, and import hardening

| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` [`backupFunctions`, `getBackupFunction()`, `importCAIChat()`, `importKoboldLiteChat()`, `resolveGroupChatFile()`, `sendChatLoadResponse()`, `trySaveChat()`, `trySaveChatLocked()`, `updateChatRecords()`, `POST /get`, `POST /delete`, `POST /import`, `POST /group/*`] |
| Area | Chat save retries, async delete and recovery locks, import cleanup, and group ID checks. |
| Divergence reason | Post-mutation Windows retries could re-check stale hashes and delete `.latest.jsonl`. Upstream also lacks async locks on chat deletes and recovery loads, leaves `/import` hanging or leaking temp files, crashes on CAI imports and reserved group IDs, and keeps an unbounded backup throttle map. |
| Target seam | `src/chat-io-fastpath.js`; `src/durable-file-write.js`; `src/chat-recovery.js` (`loadActiveChatWithRecoveryAsync()`, `registerChatLockOwner()`); `src/chat-backup-store.js`. |
| Adapter shape | `trySaveChatLocked()` skips `repairRejectedChatRecoverySnapshot()` when `error.targetMutated` is set. `POST /delete` and `POST /group/delete` run inside `withChatFileLockAsync(..., { createDirectory: false })` and reply after release. `sendChatLoadResponse()` and `POST /group/info` await `loadActiveChatWithRecoveryAsync()`. `resolveGroupChatFile()` rejects reserved device names and dot segments with 400. `POST /import` validates `file_type`, ensures the chat folder exists, and removes temp uploads in `finally`. `importCAIChat()` and `importKoboldLiteChat()` fix reference bugs, and `backupFunctions` uses a 512-entry LRU cap with idle cleanup. |
| Protecting tests | `tests/unit/data/chat-io-windows-retry-and-locks.test.js`; `tests/unit/chat/chat-save-fastpath-differential.test.js`; `tests/unit/data/util-write-atomic-fallback.test.js`; `tests/unit/chat/chat-recovery.test.js`; `tests/unit/chat/chat-recovery-endpoints.test.js`; `tests/unit/server/hostile-file-names-chats.test.js`; `tests/unit/data/chat-backup-ring-prune.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in `src/endpoints/chats.js` and the paired changes in `src/chat-io-fastpath.js`, `src/durable-file-write.js`, `src/chat-recovery.js`, and `src/chat-backup-store.js`, then delete `tests/unit/data/chat-io-windows-retry-and-locks.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server storage and chat reliability maintainer. |

### `src/endpoints/characters.js` - per-character locking, rename integrity, and route hardening

| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` [calls to `withCharacterFileLockAsync()`, `withCharacterFileLocksAsync()` and `toCanonicalLockKey()`, `withLockedCharacterChatsAsync()`, `evictCharacterCaches()`, `rekeyCharacterChatsCachesAndRecovery()`, `sanitiseFilenameForWindows()`, `getCardAssetFolder()`, `getPngName()`, `writeCharacterData()`, `mergeCharacterUpdate()`, `importFromYaml()`, `importFromCharX()`, `importFromByaf()`, `importFromJson()`, `importFromPng()`, `POST /create`, `POST /rename`, `POST /edit*`, `POST /merge-attributes`, `POST /delete`, `POST /all`, `POST /chats`, `POST /import`, `POST /duplicate`] |
| Area | Character card concurrency locking, rename rollback, cache eviction, and input hardening. |
| Divergence reason | Concurrent card edits, merges, renames, and deletes could corrupt PNG metadata, abandon or overwrite chats on rename, leave stale caches or recovery entries, leak temp uploads, accept prototype keys in `/edit-attribute`, drop uppercase `.PNG` files, or throw 500 on non-string names. |
| Target seam | `src/character-file-lock.js`; `src/file-lock.js` (`lockFileAsync()`); `src/chat-file-lock.js`; `src/chat-io-fastpath.js`; `src/chat-recovery.js`; `src/entity-last-chat.js` (`stageEntityLastChatMoveAsync()`, `rollbackEntityLastChatMoveAsync()`); `src/sidecar-json-store.js`. |
| Adapter shape | Per-character async locks serialise card read-modify-writes with `expectedFileHash` checks. `POST /rename` locks both avatars and moved chats, answers 409 on a non-empty target chat, rekeys `_chat_recovery` and caches, and restores `entity-last-chat.json` on rollback. `POST /delete` locks card and chats and evicts `memoryCache` and `characterIndex`. `POST /edit-attribute` checks `Object.hasOwn()` and blocks prototype keys. Upload routes unlink temp files in `finally`; request fields are validated as strings before `sanitize()`; archive names that sanitise to empty are rejected; archive image extensions are checked; edits and deletes invalidate avatar thumbnails. |
| Protecting tests | `tests/unit/data/characters-concurrency-and-hardening.test.js`; `tests/unit/server/sidecar-json-store.test.js`; `tests/unit/chat/entity-last-chat.test.js`; `tests/unit/server/character-route-inputs.test.js`; `tests/unit/server/hostile-file-names-characters.test.js`; `tests/unit/data/character-card-metadata-preservation.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks in `src/endpoints/characters.js` and the paired updates in `src/entity-last-chat.js` and `src/sidecar-json-store.js`, then remove `src/character-file-lock.js`, its `file-lock-use.test.js` row and `tests/unit/data/characters-concurrency-and-hardening.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and data compatibility integrator. |

### `src/server-main.js`, `src/users.js`, `src/middleware/basicAuth.js`, `src/middleware/sessionAuth.js`, `src/endpoints/users-public.js`, `src/endpoints/users-private.js`, and `src/endpoints/users-admin.js` - auth, CSRF, session, and rate-limit hardening

| Field | Value |
| --- | --- |
| File | `src/server-main.js` [`/api/cookies/clear`, `ensureSecureSessionCookies()`, `cookieSession`]; `src/users.js` [`RAW_TRUSTED_PROXIES`, `getCookieSecret()`, `timingSafeEqualStrings()`, `withRateLimitLock()`, `runBasicAuthCheck()`, `hasActiveUserSession()`, `basicUserLogin()`, `setUserDataMiddleware()`, `getAllUsers()`]; `src/middleware/basicAuth.js`; `src/middleware/sessionAuth.js`; `src/endpoints/users-public.js`; `src/endpoints/users-private.js`; `src/endpoints/users-admin.js` |
| Area | Authentication, CSRF order, Bearer revocation, rate limiters, cookies, and account routes. |
| Divergence reason | Upstream allows pre-CSRF cookie clears, stale cookie Basic Auth bypasses, unrevoked unbounded Bearer tokens, rate-limit burst races, off-by-one lockouts, discreet-login handle leaks, unthrottled `/login` Basic Auth, loose secret modes, broken wildcard SSO proxies, reserved handles, and unguarded `/reset-step2`. |
| Target seam | `none: permanent hook` (security boundaries across the upstream Express stack, session middleware, and account routers). |
| Adapter shape | `server-main.js` mounts `/api/cookies/clear` post-CSRF with `request.user` and header caps, applies `Secure` for SSL and trusted HTTPS proxies, and reuses `getSessionCookieExpires()`. `users.js` provides `timingSafeEqualStrings()`, `withRateLimitLock()`, `runBasicAuthCheck()`, `hasActiveUserSession()`, `0o600` cookie secrets, wildcard `sso.trustedProxies` support, and `KEY_PREFIX` filtering in `getAllUsers()`. `basicAuth.js` and `sessionAuth.js` enforce live account checks, bounded Bearer maps, and revocation. `users-public.js`, `users-private.js`, and `users-admin.js` add discreet-login parity, per-IP limiters and Bearer revocation. Only disable ends sessions; promote, demote and enable leave sessions active, and `/reset-step2` cleans folders and indexes. |
| Protecting tests | `tests/unit/server/server-auth-and-security-hardening.test.js`; `tests/unit/server/launch-token.test.js`; `tests/unit/server/middleware-basic-auth.test.js`; `tests/unit/server/middleware-session-auth.test.js`; `tests/unit/server/session-auth-routes.test.js`; `tests/unit/server/users-rate-limits.test.js`; `tests/unit/server/users-password-attempts.test.js`; `tests/unit/server/users-public-routes.test.js`; `tests/unit/server/users-private-routes.test.js`; `tests/unit/server/users-admin-routes.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the marked hunks across the seven server files, restore the prior test assertions in `tests/unit/server/launch-token.test.js`, `tests/unit/server/middleware-basic-auth.test.js`, and `tests/unit/server/users-rate-limits.test.js`, and delete `tests/unit/server/server-auth-and-security-hardening.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server security maintainer. |

### `src/additional-headers.js`, `src/endpoints/tokenizers.js`, `src/prompt-converters.js`, `src/endpoints/extensions.js`, `src/endpoints/volcengine.js`, `src/endpoints/vectors.js`, `src/endpoints/image-metadata.js`, `src/endpoints/thumbnails.js`, and `src/server-main.js` - server input guards, explicit response types, safe redirects, and static log format strings

| Field | Value |
| --- | --- |
| File | `src/additional-headers.js` [`headerGetters` own-property check]; `src/endpoints/tokenizers.js` [integer-array `ids` checks, `/openai/count` array guard]; `src/prompt-converters.js` [`convertClaudePrompt()` array guard]; `src/endpoints/extensions.js` [`/switch` string check, `text/plain` replies]; `src/endpoints/volcengine.js` [`text/plain` error replies]; `src/endpoints/vectors.js` [`REGENERATED_VECTOR_ROUTES`, Workers AI ID, 400 map]; `src/endpoints/image-metadata.js` [`Object.hasOwn` folder guards, static log format]; `src/endpoints/thumbnails.js`, `src/server-main.js` [static `'%s'` log format] |
| Area | Server prototype guards, tokenizer DoS prevention, safe redirects, response content types, and log formatting. |
| Divergence reason | Prototype lookup on `headerGetters` leaked user directory paths on `api_type: "constructor"`. Unvalidated `ids` strings triggered gigabyte TypedArray allocations. Error strings defaulted to `text/html`, vector regeneration echoed `req.originalUrl`, and interpolated console strings parsed percent specifiers. |
| Target seam | `none: permanent hook` for the nine upstream files (input guards and response types); durable-write static `'%s'` log formatting lives in `src/durable-file-write.js`. |
| Adapter shape | `additional-headers.js` and `image-metadata.js` guard lookups with `Object.hasOwn` and `typeof === 'string'`. `tokenizers.js` validates `ids` as integer arrays across Sentencepiece, Tiktoken, and WebTokenizer decode handlers and requires an array body on `/openai/count`. `prompt-converters.js` returns `''` for non-array `messages`. `extensions.js` and `volcengine.js` send `text/plain` errors. `vectors.js` redirects only via a static 5-route map. `thumbnails.js`, `server-main.js`, and `image-metadata.js` pass dynamic values as `'%s'` arguments; durable-write logs live in `src/durable-file-write.js`. |
| Protecting tests | `tests/unit/server/security-server-hardening.test.js` (prototype, tokenizer DoS, redirects, content types of string replies); `tests/unit/data/util-write-atomic-fallback.test.js`; `tests/unit/connections/tokenizers-lazy-loading-and-count-batch.test.js`; `tests/unit/server/extension-endpoint-git-fetch-and-discover.test.js`; `tests/unit/data/thumbnail-content-type-and-generation-caches.test.js`; `tests/unit/data/image-metadata-and-backgrounds-caches.test.js`; `tests/unit/connections/tokenizer-estimated-cache.test.js`; `tests/unit/data/file-stamp-caches.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` marked hunks in the nine files and the static `'%s'` log calls in `src/durable-file-write.js`, restore the two-argument `warnSpy` assertions in `tests/unit/data/util-write-atomic-fallback.test.js`, and delete `tests/unit/server/security-server-hardening.test.js`. No stored data format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server security integrator. |

### `public/script.js`, `public/scripts/utils.js`, `public/scripts/openai.js`, `public/scripts/power-user.js`, `public/scripts/slash-commands.js`, `public/scripts/tags.js`, `public/scripts/extensions/expressions/index.js`, `public/scripts/extensions/quick-reply/src/QuickReply.js`, `public/scripts/extensions/regex/index.js`, `public/scripts/extensions/tts/index.js`, and `public/scripts/extensions/tts/volcengine.js` - client XSS escaping, prototype-pollution guards, and ReDoS removal

| Field | Value |
| --- | --- |
| File | `public/script.js` [`CUSTOM_MODEL_ICON_PATTERNS`, `doOnboarding()` newline strip]; `public/scripts/utils.js` [`setValueByPath()`, `deleteValueByPath()`, `uuidv4()` CSPRNG fallback]; `public/scripts/openai.js` [`updateVertexAIServiceAccountStatus()`]; `public/scripts/power-user.js` [`applyCustomCSS()` `textContent`]; `public/scripts/slash-commands.js` [parser, execution and chat-input error escaping]; `public/scripts/tags.js` [`escapeCssAttributeValue()`, `document.querySelectorAll`]; `public/scripts/extensions/expressions/index.js` [delete confirm escape]; `public/scripts/extensions/quick-reply/src/QuickReply.js` [DOM error nodes]; `public/scripts/extensions/regex/index.js` [debugger error and highlight escape]; `public/scripts/extensions/tts/index.js` [voice map name escape]; `public/scripts/extensions/tts/volcengine.js` [delete confirm escape] |
| Area | Browser XSS prevention, prototype-pollution guards, selector escaping, CSPRNG UUID fallback, and ReDoS removal. |
| Divergence reason | Unescaped speaker names, filenames, Vertex JSON fields, and slash-command or regex errors reached HTML sinks. Dot-path helpers lacked prototype-key guards, `uuidv4()` fell back to `Math.random()` on plain HTTP, and 14 model-icon regexes had exponential backtracking. |
| Target seam | `escapeHtml()` in `public/scripts/utils.js`; `escapeCssAttributeValue()` in `public/scripts/tags.js`. |
| Adapter shape | `openai.js`, `slash-commands.js`, `expressions/index.js`, `regex/index.js`, `tts/index.js`, and `tts/volcengine.js` escape untrusted text with `escapeHtml()` or `.text()`. `QuickReply.js` builds error nodes with `textContent` and `replaceChildren()`. `power-user.js` sets `style.textContent`. `tags.js` escapes attribute values and queries with `document.querySelectorAll`. `utils.js` rejects `__proto__`, `constructor`, and `prototype` in dot-path helpers and uses `crypto.getRandomValues` in `uuidv4()`. `script.js` replaces nested `*` quantifiers with `?` in `CUSTOM_MODEL_ICON_PATTERNS` and strips all newlines in `doOnboarding()`. |
| Protecting tests | `tests/unit/server/security-client-hardening.test.js` (XSS, prototype pollution, CSPRNG UUID, ReDoS); `tests/unit/ci/script-export-surface.test.js`; `tests/unit/conversation/tts-conversation-integration.test.js`; `tests/unit/extensions/expressions-macro-parity.test.js`; `tests/unit/lists/sillybunny-character-list-tags.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` marked hunks in the eleven files, remove added mock exports from the five unit test harnesses, and delete `tests/unit/server/security-client-hardening.test.js`. No stored settings or chat data format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Client security and UI integrator. |

### `src/util.js` - durable file writes, version lookup and LLM payload log summary in their own modules

| Field | Value |
| --- | --- |
| File | `src/util.js` [`export ... from` of `fsyncDirectorySync`, `recoverFileWriteSync`, `recoverFileWritesInDirectorySync`, `tryWriteFileSync` (`./durable-file-write.js`), `getVersion`, `invalidateVersionCache` (`./version-info.js`) and `summarizeLlmPayloadForLog` (`./llm-payload-log.js`); no `write-file-atomic`, `file-identity.js`, `node:child_process`, `server-directory.js` or `node:util` import] |
| Area | Durable file writes, interrupted-write recovery, memoized version lookup, LLM payload log summary. |
| Divergence reason | Upstream's `tryWriteFileSync` is seven lines around `write-file-atomic`, its `getVersion()` starts `simple-git` processes, and it has no payload summary. SillyBunny keeps file identity, recovers interrupted writes, reads git state from files, and logs counts instead of prompt text. |
| Target seam | `src/durable-file-write.js`; `src/version-info.js`; `src/llm-payload-log.js`; `src/file-identity.js`. |
| Adapter shape | Three marked re-exports in `util.js`, so that every importer, and upstream code that imports `tryWriteFileSync` or `getVersion` from `util.js`, keeps its import path. `util.js` holds none of this code. After a sync, delete upstream's `tryWriteFileSync`, `getVersion()` and their imports if they return. |
| Protecting tests | `tests/unit/data/util-durable-write.test.js` (durable, identity-preserving and recovery paths); `tests/unit/data/util-write-atomic-fallback.test.js` (Windows retries and fallbacks); `tests/unit/chat/chat-save-fastpath-differential.test.js` (chat saves); `tests/unit/server/startup-webpack-and-compile-cache.test.js` (version cache); `tests/unit/server/server-admin-android-gate.test.js` (cache invalidation); `tests/unit/server/llm-payload-log.test.js` (payload log summary). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Move the code of each new file back into `src/util.js` in place of its re-export, restore the imports that the code needs (`write-file-atomic`, `file-identity.js`, `node:child_process`, `server-directory.js`, `node:util`), and delete the new files. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime and data-integrity integrator. |

### `public/script.js`, `public/scripts/BulkEditOverlay.js`, `public/scripts/group-chats.js`, `public/scripts/dynamic-styles.js`, and `public/scripts/openai.js` - list and chat-save sync, stylesheet timeout/order, streaming guards, and agent token dedup

| Field | Value |
| --- | --- |
| File | `public/script.js` [`getGroupRowData()`, `clearChat()`, `saveChatImmediately()`, `getStreamingBlockFormatSignature()`, `scheduleCodeElementHighlight()`, `StreamingProcessor`, `isAutoContinueAllowed()`, `countLastMessageForAutoContinue()`]; `public/scripts/BulkEditOverlay.js` [virtualized favorite guards]; `public/scripts/group-chats.js` [`saveGroupChatImmediately()` `sb:chat-saved`]; `public/scripts/dynamic-styles.js` [timeout, late load after it, `WeakMap` link dedup, retry order]; `public/scripts/openai.js` [`buildRuntimeAgentMessages()` dedup and `countUntrackedAsync`] |
| Area | Virtualized list safety, post-save sidebar sync, stylesheet timeout/retry, streaming guards, agent token accounting. |
| Divergence reason | Virtualized favorite toggles crashed on unmounted rows. Recent Chats refreshed before disk save. Stalled deferred stylesheets blocked editors indefinitely and retries lost cascade order. Streaming lacked iOS plain-text latching, macro-escape fallback, dual `#chat`/dialog `hljs` observers, silent auto-continue pre-checks, and untracked deduplicated agent counts. |
| Target seam | `public/scripts/sillybunny-character-list-state.js`; `public/scripts/mobile-streaming.js`; `public/scripts/sillybunny-tabs.js`. |
| Adapter shape | `script.js` delegates `getGroupRowData()` to `resolveGroupRowData()`, dispatches `sb:chat-saved` after `saveChatImmediately()`, returns `null` from `getStreamingBlockFormatSignature()` when `markdown_escape_strings` contains macros, routes `hljs` to `#chat` vs viewport `IntersectionObserver`s and prunes detached entries in `clearChat()`, latches iOS plain-text preview per message, and silences pre-count `isAutoContinueAllowed()` logs. `group-chats.js` dispatches `sb:chat-saved` after group saves. `BulkEditOverlay.js` guards unmounted rows and absent extensions. `dynamic-styles.js` adds a 10 s load timeout (a sheet that loads later ends `loaded`), per-link `WeakMap` promise dedup, and original-position retry insertion. `openai.js` deduplicates identical `{role, content}` counts and prefers `countUntrackedAsync()`. |
| Protecting tests | `tests/unit/lists/bulk-edit-overlay.test.js`; `tests/unit/settings/shell-boot-diet-and-chat-list-cache.test.js`; `tests/unit/settings/dynamic-styles-deferred-adoption.test.js`; `tests/unit/chat/chat-saved-event-character.test.js`; `tests/unit/chat/chat-saved-event-group.test.js`; `tests/unit/mobile/mobile-streaming.test.js`; `tests/unit/chat/streaming-block-format.test.js`; `tests/unit/chat/story-mode-request-controls.test.js`; `tests/unit/extensions/in-chat-agent-runtime-row.test.js`; `tests/unit/chat/code-highlight-observer-routing.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` marked hunks in the five files, restore message-event sidebar refresh listeners in `public/scripts/sillybunny-tabs.js`, delete `tests/unit/chat/code-highlight-observer-routing.test.js`, and remove the added unit assertions. No stored chat, character, or settings format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Client performance and UI integrator. |

### `public/scripts/extensions.js`, `public/scripts/extensions/tts/silerotts.js`, `public/scripts/extensions/tts/xtts.js`, `public/scripts/a11y.js`, and `public/scripts/keyboard.js` - event-driven TTS Extras endpoints, wand-menu visibility observers, and prose control parity

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js` [`showHideExtensionsMenu()`, `watchExtensionsMenu()`, `addExtensionsButtonAndMenu()`, `initExtensions()` (no forced `display: flex` on `#extensionsMenuButton`)]; `public/scripts/extensions/tts/silerotts.js` [`loadSettings()`, `dispose()`]; `public/scripts/extensions/tts/xtts.js` [`loadSettings()`, `dispose()`]; `public/scripts/a11y.js` [`PROSE_BUTTON_SELECTOR`]; `public/scripts/keyboard.js` [`proseCoreSelectors`, `isProseInteractiveCandidate()`, `handleProseNodeChange()`] |
| Area | Event-driven TTS Extras wiring, wand-menu visibility detection, and prose accessibility/keyboard control parity. |
| Divergence reason | Silero and XTTS ran unbounded 2 s `setInterval` pollers when Extras was unused. The wand-menu observer missed items revealed by `body` classes, stylesheets, or `data-*` attributes. Message-prose filters in `a11y.js` and `keyboard.js` diverged on generic button and drawer-toggle controls. |
| Target seam | `public/scripts/events.js` (`EXTRAS_CONNECTED`); none for wand-menu and prose selector lists. |
| Adapter shape | `silerotts.js` and `xtts.js` apply the Extras endpoint immediately if present or subscribe after `checkReady()` to `EXTRAS_CONNECTED` via `eventSource.on()` with `dispose()` and module-level prior-listener cleanup. `extensions.js` attaches `watchExtensionsMenu()` after wand injection, coalesces checks with `requestAnimationFrame`, drops the menu attribute filter, and observes `body` class/style attributes and `head` stylesheets only while hidden wand children exist, disconnecting all observers once visible. `a11y.js` adds `.inline-drawer-toggle` with exclusions to `PROSE_BUTTON_SELECTOR`; `keyboard.js` aligns `proseCoreSelectors` and derives `isProseInteractiveCandidate()` from `getProseControlSelector()`. |
| Protecting tests | `tests/unit/extensions/extensions-wand-menu-watcher.test.js`; `tests/unit/extensions/tts-extras-endpoint-listeners.test.js`; `tests/unit/extensions/extensions-module-failure-guards.test.js` (boot without a flash); `tests/unit/extensions/interval-pollers-removed.test.js`; `tests/unit/settings/message-prose-observers.test.js`; `tests/unit/chat/smooth-streaming-and-observer-firewalls.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert the `SillyBunny:` marked hunks in the five files, remove the TTS and wand-menu blocks from `tests/unit/extensions/extensions-wand-menu-watcher.test.js` and `tests/unit/extensions/tts-extras-endpoint-listeners.test.js`, and remove the added prose-parity test in `tests/unit/settings/message-prose-observers.test.js`. No stored settings or extension data format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Client performance and UI integrator. |

### `src/util.js` - resumable streaming response draining hooks and disconnect polling on Bun

| Field | Value |
| --- | --- |
| File | `src/util.js` [`pollStreamingRequestConnection()`, `forwardResumableFetchBody()`, `forwardFetchResponse()`; `abortOnRequestClose()` and the removed `makeHttp2Request()`] |
| Area | Server-side resumable generation stream forwarding and client disconnect detection. |
| Divergence reason | Upstream `forwardFetchResponse()` and `pollStreamingRequestConnection()` abort the provider stream as soon as the browser socket disconnects; SillyBunny keeps registered resumable generations draining until completion or explicit cancellation so a client reconnect can recover the reply. Bun can miss a disconnect event, so a local backend kept generating. |
| Target seam | `src/resumable-generations.js`; `src/request-cancellation.js` (`observeRequestCancellation()`). |
| Adapter shape | `pollStreamingRequestConnection()` returns a no-op stop function when `getResumableGeneration(request)` is active, and `forwardFetchResponse()` delegates active resumable streams to `forwardResumableFetchBody()` (wiring `generation.onCancel()` and mirroring writes to the Express response until upstream ends or cancels). On Bun, `abortOnRequestClose()` passes `pollConnection` to `observeRequestCancellation()`. Upstream's unused, deprecated `makeHttp2Request()` is removed. |
| Protecting tests | `tests/unit/chat/resumable-generations.test.js` (`forwardFetchResponse` resumable drain and cancel cases); `tests/unit/server/util.test.js` (`abortOnRequestClose` close events, not the Bun poll); `tests/unit/server/connection-state-checker.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `SillyBunny:` marked resumable guards in `pollStreamingRequestConnection()` and `forwardFetchResponse()`, remove `forwardResumableFetchBody()`, and remove the `getResumableGeneration` import from `src/util.js`. Drop `pollConnection` from `abortOnRequestClose()`. No stored user data format changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime and streaming maintainer. |

### `src/endpoints/chats.js`, `src/endpoints/characters.js`, `src/endpoints/groups.js`, and `src/endpoints/users-private.js` - non-blocking async file and sidecar locks

| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` [`trySaveChat()`, `updateChatRecordsAt()`, `POST /rename`]; `src/endpoints/characters.js` [`writeCharacterData()`, `POST /rename`, `POST /last-chat`, `POST /delete`, `POST /all`, `POST /get`, `POST /duplicate`]; `src/endpoints/groups.js` [`migrateGroupChatsMetadataFormat()`, `POST /all`, `POST /create`, `POST /edit`, `POST /delete`]; `src/endpoints/users-private.js` [`copyAllowedFolderContents()`, `importZipContents()` `finalize()`] |
| Area | Chat file locking and entity metadata sidecar concurrency. |
| Divergence reason | Synchronous lock waits use `Atomics.wait`, stalling the event loop across all requests when concurrent saves, renames, or metadata updates contend on the same file. SillyBunny routes async handlers through FIFO non-blocking locks while keeping sync locks for sync-only stores. A check made before an await is repeated under the lock. |
| Target seam | `src/file-lock.js` (`lockFileAsync()`, `activeAsyncLockCounts`, `hasPendingAsyncLock()`); `src/chat-file-lock.js` (`withChatFileLockAsync()`, `withChatFileLocksAsync()`); `src/character-file-lock.js`; `src/sidecar-json-store.js` (`withLockAsync()`, `updateAsync()`); `src/entity-date-added.js` (`*Async`); `src/entity-last-chat.js` (`*Async`). |
| Adapter shape | `chats.js` wraps `trySaveChat()` in `withChatFileLockAsync()` forwarding `createDirectory` and running `options.beforeSave` under the lock. `updateChatRecordsAt()` passes `createDirectory: false` and a `beforeSave` that maps a gone file to `missing`; only a pre-lock `ENOENT` maps to `missing`. `POST /rename` uses `withChatFileLocksAsync()` with `createDirectory: false`, maps a pre-callback `ENOENT` to 400, sends after release, and logs a failed release after a committed rename. `characters.js` awaits async sidecar helpers. `groups.js` handlers are `async` with `try/catch`, and `/edit` re-checks the file after its await. `users-private.js` awaits both metadata imports. |
| Protecting tests | `tests/unit/chat/chat-save-interprocess-lock.test.js`; `tests/unit/chat/chat-recovery-endpoints.test.js`; `tests/unit/server/hostile-file-names-chats.test.js`; `tests/unit/conversation/conversation-chat-create-messages.test.js`; `tests/unit/conversation/conversation-chat-delete-save-race.test.js` (save and delete); `tests/unit/chat/chat-rename-lock-release-error.test.js`; `tests/unit/chat/groups-edit-delete-race.test.js`; `tests/unit/data/entity-date-added-endpoints.test.js`; `tests/unit/chat/entity-last-chat-endpoints.test.js`; `tests/unit/server/users-import-metadata-lock.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the sync helpers of `entity-date-added.js` and `entity-last-chat.js`, and `update()` and `withLock` of `src/sidecar-json-store.js`, from git. Then restore the synchronous calls in the four endpoint files, remove `beforeSave`, and restore `acquireChatFileLocks()` from git if rolling back `POST /rename`. On-disk lock files and JSON sidecar formats are unchanged. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime and data-integrity integrator. |

### `public/index.html`, `public/login.html`, `public/style.css`, `public/css/popup.css`, `public/script.js`, `public/scripts/power-user.js`, `public/scripts/swipe-picker.js` and `package.json` - stylesheet cache keys

| Field | Value |
| --- | --- |
| File | `public/index.html` [`?v=` keys of the two `<link>` groups, including `css/sillybunny-tabs.css` for the settings sidebar, and a marker above each; the deferred `<link data-sb-deferred-style data-sb-panel-style>` of `css/sillybunny-settings.css` after the tabs sheet, and a marker]; `public/login.html` [the same, two groups]; `public/style.css` [`@import` keys]; `public/css/popup.css` [two `@import` keys and a marker]; `public/script.js` [`DEFERRED_STARTUP_STYLESHEETS` hrefs and a marker]; `public/scripts/power-user.js` [`NATIVE_CHAT_STYLE_STYLESHEET_HREF` and a marker]; `public/scripts/swipe-picker.js` [`ENTITY_LIST_STYLESHEET` href and a marker]; `package.json` [`stamp:css` script] |
| Area | Frontend stylesheet caching and the settings sidebar. |
| Divergence reason | The service worker caches `/lib/`, `/css/`, `/img/` and `/webfonts/` by the full URL, so a changed sheet under an unchanged URL ships stale. The settings sidebar needs the current tabs sheet for its separators. The settings-only rules load late, so the start blocks on fewer CSS bytes. |
| Target seam | `scripts/stamp-css-cache-keys.js` (`npm run stamp:css`); `public/sw.js` (the cached paths); `scripts/compose-stylesheets.js` (the tabs, theme and settings sheets); `public/scripts/sillybunny-tabs.js` (`SB_SETTINGS_STYLESHEET`, `holdSettingsUntilStyled()`); `tests/unit/server/stylesheet-cache-keys.test.js`. |
| Adapter shape | A reference to a sheet under those four paths ends in `?v=` and 10 hex digits, the SHA-256 of the sheet with LF line ends. A sheet that imports others holds their keys. Sheets elsewhere, such as `style.css` and `scripts/**`, and `css/user.css` carry no key. Keep a `SillyBunny:` marker above each keyed group. At an upstream sync, on a conflict in a keyed line take upstream's line, then run `npm run stamp:css`. Never merge a key by hand. The placeholder of the settings sheet has no `href` and no `rel`, so it is not a blocking sheet and the idle activation skips it; it sits directly after the tabs `<link>`, which is the place of the sheet in the cascade, and its key equals the one in `SB_SETTINGS_STYLESHEET`. |
| Protecting tests | `tests/e2e/settings/page-limits.e2e.js` (sidebar separators); `tests/unit/server/stylesheet-cache-keys.test.js` (every key current, none on an uncached sheet); `tests/unit/ci/stamp-css-cache-keys.test.js` (the script, and the cached paths equal the list in `public/sw.js`); `tests/unit/ci/stylesheet-parts.test.js` (the placeholder, its place and its key); `tests/e2e/settings/settings-stylesheet-first-open.e2e.js` (no request at start, no frame before the sheet applies, a failed load). |
| Validation | 2026-12-30: stylesheet cache key and CI unit tests, dialog unit tests, computed styles of sheet handles in Chromium at desktop and phone widths. |
| Rollback path | Revert the part and run `npm run stamp:css`. For full rollback, restore the seven upstream files and remove the scripts and tests. To load settings rules at start, fold `css/sillybunny-settings/` into theme/tabs and remove the placeholder, `SB_SETTINGS_STYLESHEET`, `holdSettingsUntilStyled()` and `aria-busy` rule. |
| Last reviewed | 2026-12-30, shared sheet handles |
| Owner | Frontend build and settings maintainers. |

### `public/index.html` and `public/scripts/power-user.js` - Select Following Messages on Delete setting

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#delete_messages_select_to_end` checkbox row in `#ChatMessageHandlingSection`]; `public/scripts/power-user.js` [`power_user.delete_messages_select_to_end` default, `loadPowerUserSettings()`, `#delete_messages_select_to_end` input listener] |
| Area | Customize ▸ Messages ▸ Chat History toggle for select-to-end vs manual message deletion. |
| Divergence reason | Upstream SillyTavern's delete mode always selects the clicked message and every message after it. SillyBunny's shared selection mode switched to manual picking. Adding a `power_user` toggle defaulting to `true` restores upstream's select-to-end behavior by default while keeping manual multi-select available in both Roleplay and Conversation mode. |
| Target seam | `public/scripts/sillybunny-settings-content.js` (`chat-history` rows); `public/scripts/sillybunny-editor/selection-mode.js` (`selectToEnd`, dynamic `actions`); `public/scripts/sillybunny-editor/message-selection.js` (`selectToEndOnPick`, `getRangeKeys`); `public/scripts/sillybunny-message-selection.js`; `public/scripts/sillybunny-conversation/selection.js`. |
| Adapter shape | One marked checkbox row right after `#confirm_message_delete` in `public/index.html`, and three marked hunks in `public/scripts/power-user.js` (default `true`, load sync defaulting to `true` unless `false`, and `input` persistence via `saveSettingsDebounced()`). All selection behavior lives in SillyBunny-owned modules. |
| Protecting tests | `tests/unit/lists/sillybunny-selection-mode.test.js`; `tests/unit/chat/sillybunny-message-selection-races.test.js`; `tests/unit/settings/sillybunny-settings-content.test.js`; `tests/unit/ci/sillybunny-label-capitalisation.test.js`; `tests/e2e/chat/message-selection-roleplay.e2e.js`; `tests/e2e/chat/message-selection.e2e.js`; `tests/foundation/message-actions.e2e.js`; `tests/audit/settings-inventory.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked `#delete_messages_select_to_end` row from `public/index.html`, remove the three marked hunks in `public/scripts/power-user.js`, remove `#delete_messages_select_to_end` from `sillybunny-settings-content.js` and `tests/support/fixtures/settings-inventory.json`, and revert `selectToEnd` / `selectToEndOnPick` wiring in the selection modules. Existing `settings.json` files ignore the extra boolean key safely. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI and settings integrator. |

### `public/index.html` - character editor Role row is a div

| Field | Value |
| --- | --- |
| File | `public/index.html` [`.ds-inline-control` row around `#depth_prompt_role`, with `#depth_prompt_role_label`] |
| Area | Character editor, the depth prompt Role control. |
| Divergence reason | Upstream's Role heading is an `h4` beside the select. SillyBunny's row was a `<label>` with no `for`, whose text joined the name of the first radio of the Role segment ("Role Role System"). The row is a `div`; the text names the group. |
| Target seam | `_mountRoleSegment` in `public/scripts/sillybunny-character-editor.js` (sets `aria-labelledby` on the segment). |
| Adapter shape | The row is `<div class="ds-inline-control">` with `<span id="depth_prompt_role_label">Role</span>` and the hidden `#depth_prompt_role` select. A `SillyBunny:` comment marks it. Upstream release has none of this row. Ids and the select's options stay. |
| Protecting tests | `tests/e2e/settings/focus-ring-character-editor.e2e.js` (one group named Role; each radio named by its own option). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the marked row in `index.html` and the `aria-labelledby` line in `_mountRoleSegment()`. Stored `depth_prompt` data stays. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/extensions/regex/index.js` - chat reload after a regex change

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/regex/index.js` [`reloadChatIfOpen()`; its six uses in place of `reloadCurrentChat()`: delete a script, allow embedded scripts, delete every script of a type, reorder, and the scoped and preset toggles; `notifyReloadCurrentChat()`: the click on its message] |
| Area | Regex extension: redrawing the chat after a script change. |
| Divergence reason | Upstream reloads the chat after these changes even when none is open, which refetches the whole character list and redraws the neutral screen for nothing. Upstream guards only `applyPreset`. The message about a preset with scripts stays in the notification centre, and a late click must not reload another chat. |
| Target seam | None: one local helper in the file. |
| Adapter shape | `reloadChatIfOpen()` calls `reloadCurrentChat()` only when `getCurrentChatId()` returns a chat. The call sites that already check for an open chat stay as they are. `notifyReloadCurrentChat()` keeps the preset, the character or group and the chat of its message. Its click reloads only while all are the same, and offers the reload again while a reply is written. |
| Protecting tests | `tests/unit/extensions/regex-preset-reload-guard.test.js`. |
| Validation | 2026-12-29: root and tests lint, full unit suite. |
| Rollback path | Replace each `reloadChatIfOpen()` call with `reloadCurrentChat()`, delete the helper and the `SillyBunny:` comments of its calls, and give `notifyReloadCurrentChat()` upstream's `onclick`. No saved data changes. |
| Last reviewed | 2026-12-29, notification centre, phase 3. |
| Owner | UI overhaul integrator. |

### `public/script.js`, `public/scripts/openai.js`, `public/scripts/textgen-settings.js`, `public/scripts/kai-settings.js`, `public/scripts/nai-settings.js`, `public/scripts/horde.js`, `public/scripts/custom-request.js`, `src/util.js`, `src/endpoints/backends/chat-completions.js`, `src/endpoints/backends/text-completions.js`, `src/endpoints/anthropic.js`, and `src/endpoints/google.js` - provider request errors

| Field | Value |
| --- | --- |
| File | `public/script.js` [`onError`; error branch of `Generate`]; `public/scripts/openai.js` [failure paths; `getChatCompletionErrorMessage()`; `tryParseStreamingError()` returns a boolean]; `public/scripts/textgen-settings.js`, `public/scripts/kai-settings.js`, `public/scripts/nai-settings.js` [failure paths; `tryParseStreamingError()`]; `public/scripts/horde.js`, `public/scripts/custom-request.js` [failure paths]; `src/util.js` [`getRelayedStatus()`; `forwardFetchResponse`: `X-Upstream-Status`]; `src/endpoints/backends/chat-completions.js` [non-streaming error bodies; `getRelayedStatus()` on every non-streamed error status, in `sendClaudeRequest()`, `forwardResponsesApiStream()`, `forwardInteractionStream()`]; `src/endpoints/backends/text-completions.js`, `src/endpoints/anthropic.js`, `src/endpoints/google.js` [`getRelayedStatus()` on the error status] |
| Area | Generation lifecycle: failed provider requests. |
| Divergence reason | Upstream shows only the HTTP reason phrase, so a bad key, a missing model, a rate limit and an outage look alike. SillyBunny shows the provider's message with a hint for 401/403, 404, 429 and 5xx, and keeps the provider's status in `X-Upstream-Status` when a 401 maps to 400. |
| Target seam | `public/scripts/sillybunny-request-errors.js` (error toast and hints); `public/scripts/sillybunny-provider-message.js` (`extractProviderMessage`, `isProviderErrorPayload`; shared with the server, `openai.js` and `nai-settings.js`). |
| Adapter shape | Browser: one import and one `showRequestError(...)` or `createFailedResponseError(...)` call at each failed-response site in the seven browser files; `openai.js` (`getChatCompletionErrorMessage()` trims `message`, `detail` or `detail[0].msg`) and `nai-settings.js` gate `tryParseStreamingError()` with `isProviderErrorPayload(data)`, and it returns a boolean. Server: `getRelayedStatus()` in `src/util.js` maps a provider 401 to 400 and sends the provider's status in `X-Upstream-Status`; `forwardFetchResponse` and every route that sends a provider's error status call it (`chat-completions.js`, `text-completions.js`, `anthropic.js`, `google.js`); `chat-completions.js` puts the provider's message, at most 300 characters, in non-streaming error bodies. |
| Protecting tests | `tests/unit/connections/sillybunny-request-errors.test.js`; `tests/unit/connections/sillybunny-request-error-sites.test.js`; `tests/unit/server/util.test.js`; `tests/unit/connections/nai-settings.test.js`; `tests/unit/conversation/sillybunny-conversation-core-generation-regressions.test.js`; `tests/e2e/connections/request-errors.e2e.js`; `tests/unit/connections/provider-contract-chat-completions.test.js`; `tests/unit/connections/provider-contract-text-completions.test.js`; `tests/unit/connections/provider-contract-anthropic.test.js`; `tests/unit/connections/lower-risk-speech-contract.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the original failure handling at each `showRequestError()` or `createFailedResponseError()` site, and the inline `tryParseStreamingError` checks and `getChatCompletionErrorMessage()` in `openai.js` and `nai-settings.js`. Remove `getRelayedStatus()` and its calls, and the provider message from `chat-completions.js` error bodies. Delete the two seam files. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Generation lifecycle owner. |

### `public/scripts/openai.js` - Chutes and Electron Hub model sort and group helpers

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [`chutesSortBy`, `appendElectronHubOptions`, `electronHubSortBy`, `electronHubGroupByVendor`; their calls in `saveModelList()`] |
| Area | Chat Completion model lists of Chutes and Electron Hub. |
| Divergence reason | This file keeps the sort, group and append helpers that SillyTavern had before #5536. Upstream (`82b64a45c`) replaced them with `sortModelsBy()`, `groupModelsByVendor()` and the shared `sort_models` and `group_models` settings. This file has not taken that change; history does not say why. |
| Target seam | `none yet` |
| Adapter shape | The four helpers equal upstream's before #5536 and have not changed since the first SillyBunny commit. `saveModelList()` calls them with `chutes_sort_models`, `electronhub_sort_models` and `electronhub_group_models`. A sync that takes #5536 replaces helpers, calls and per-source settings together. |
| Protecting tests | None. No test loads these helpers. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Replace the four helpers and their calls with upstream's `sortModelsBy()` and `groupModelsByVendor()`, and move the three per-source settings to the shared ones so saved presets keep working. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/script.js` - a chat reload keeps its group target while the speaking member changes

| Field | Value |
| --- | --- |
| File | `public/script.js` [`drawCurrentChatAgain()`: `isReloadCharacterChanged()` and its three uses at the target checks after the abort, the flush and the fetch] |
| Area | Chat lifecycle: reloading the open chat while a group turn runs. |
| Divergence reason | A reload that stops a group turn sees `this_chid` go from the speaking member to `undefined`. Compared with the value read at the start, that looked like navigation and the reload was dropped without a message. A group is identified by its id. |
| Target seam | `public/scripts/chat-reload-guard.js` holds the other reload checks. |
| Adapter shape | `isReloadCharacterChanged()` is `!targetGroup && this_chid !== targetChid`. The three target checks that can run in a group use it in place of `this_chid !== targetChid`; `selected_group !== targetGroup` and the chat id check stay. The neutral-chat check is unchanged. |
| Protecting tests | `tests/unit/chat/reload-current-chat-data-preservation.test.js` (a group reload asked for while a member speaks; navigation during abort still discards the reload). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Replace each `isReloadCharacterChanged()` by `this_chid !== targetChid` and delete the function. A reload that stops a group turn is then dropped again. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Generation lifecycle owner. |

### `public/script.js` and `public/scripts/extensions/quick-reply/index.js` - a command or a listener can reload the chat while the reply waits for it

| Field | Value |
| --- | --- |
| File | `public/script.js` [`Generate()`: fields of the run, `startWriting()`, the check after `GENERATION_AFTER_COMMANDS`, `deleteLastMessage()` after a tool call; `reloadCurrentChatUnsafe()`, `drawCurrentChatAgain()`, `isReplyKeptByReload()`, `isGenerationRunActive()`; `clearChat({ keepsReply })`; `saveReply()`; `StreamingProcessor` `#followMessage()`; `swipe()` `endSwipe()`, `announcedSwipe`]; `public/scripts/extensions/quick-reply/index.js` [`handleCharChange()`] |
| Area | Chat lifecycle: a chat reload by a typed command, a Quick Reply or another listener. |
| Divergence reason | SillyBunny's reload stops an active run and waits for its end. A run that waited for the command or listener that asked for the reload was stopped, and no reply came. Upstream's reload reads the file, which loses a new reply and overwrites the last swipe. |
| Target seam | `public/scripts/chat-reload-guard.js` (`resolveReloadDuringReply()`). |
| Adapter shape | A reload stops a run only while `writesReply` is true: from `startWriting()`, right before the request, to the last word. Otherwise `drawCurrentChatAgain()` takes the messages from memory, `clearChat()` keeps prompts and waiting saves, and `isReplyKeptByReload()` is true during `CHAT_CHANGED`. `announcedSwipe` stands for a run while the listeners of a swipe work. `awaitsCommand` surrounds `processCommands()`; that reload reads the file. `saveReply()`, `#followMessage()` and `endSwipe()` look the message up again after the events, `saveReply()` draws it once, and a swipe or continuation whose message is gone ends. `handleCharChange()` counts a group as no character. |
| Protecting tests | `tests/e2e/chat/quick-reply-reload.e2e.js` (triggers, swipe, a listener of a swipe, regenerate, group, other listeners, agents); `tests/e2e/chat/typed-reload-commands.e2e.js` (typed commands; a reload while a reply streams); `tests/unit/chat/reload-current-chat-data-preservation.test.js` (each event, prompts, moved and deleted messages, a throw, Stop); `tests/unit/chat/reload-chat-safeguard.test.js` (the decision); `tests/unit/chat/server-generations-frontend.test.js`; `tests/unit/extensions/in-chat-agents-runner.test.js`. |
| Validation | 2027-01-01: root and tests lint; full unit suite; budgets; the related Chromium specs; the new spec fails on staging. |
| Rollback path | Make `resolveReloadDuringReply()` stop every run. The reply of a Quick Reply that reloads the chat is then cancelled again. No saved data changes. |
| Last reviewed | 2027-01-02, lost data faults |
| Owner | Generation lifecycle owner. |

### `public/script.js`, `public/scripts/slash-commands.js` and `public/scripts/power-user.js` - `/go` and `/random` select the character, and a reload sets its name

| Field | Value |
| --- | --- |
| File | `public/script.js` [`drawCurrentChatAgain()`: the `setCharacterName()` call after `commitChatStaging()`]; `public/scripts/slash-commands.js` [`openChat()`; the check of its result in `goToCharacterCallback()`]; `public/scripts/power-user.js` [`doRandomChat()`; import of `selectCharacterById`] |
| Area | Chat lifecycle: opening a character with a command, and reloading the open chat. |
| Divergence reason | Upstream's reload calls `getChat()`, which sets name, greeting and editor. SillyBunny's reload only replaces the messages of an open chat. After `/go` it kept the last character's name, and it failed without a chat file. |
| Target seam | none: permanent hook (each command calls the function that a click calls, and the reload sets the name where it commits the messages). |
| Adapter shape | `openChat()` returns `selectCharacterById(Number(chid), { switchMenu: false })`, and `goToCharacterCallback()` returns `''` on false. `doRandomChat()` makes the same call, returns `''` on false, and sets the active character after it. Neither calls `setCharacterId()`, `resetSelectedGroup()` or `reloadCurrentChat()`. `drawCurrentChatAgain()`, which the reload calls, runs `setCharacterName()` with the name of the target character right after the commit, not in a group. |
| Protecting tests | `tests/e2e/chat/open-character-commands.e2e.js` (prompt, reply name, chat file and editor after both commands); `tests/unit/chat/reload-current-chat-data-preservation.test.js` (the name after a reload, a failed one, one that was overtaken, a rename and a group); `tests/unit/chat/temporary-chat-navigation-go.test.js`; `tests/unit/chat/temporary-chat-navigation-commands.test.js`. |
| Validation | 2026-12-30: root and tests lint; full unit suite; the related Chromium specs. The full browser suites are pending. |
| Rollback path | Use upstream's `openChat()` and `doRandomChat()` only when `reloadCurrentChatUnsafe()` calls `getChat()` again. Then remove the `setCharacterName()` call too. No saved data changes. |
| Last reviewed | 2026-12-30, hotfix v2.0.1 (#1281) |
| Owner | Generation lifecycle owner. |

### `tests/frontend/frontent-test-utils.js` - Welcome and app-ready waits in `testSetup`

| Field | Value |
| --- | --- |
| File | `tests/frontend/frontent-test-utils.js` [import of `../helpers/welcome-dialog.js`; `baseURL`; `keepWelcomeClosed` in `goST` and `awaitST`; `waitForAppReady` and its call at the end of `awaitST`] |
| Area | Test infrastructure: first-run start-up in the upstream browser tests. |
| Divergence reason | SillyBunny's first run holds the start-up on a Welcome dialog until the persona has a name, and its preloader goes before the async start-up ends. Upstream's `awaitST` returns at the preloader, so a test would start under Welcome or on a half-built app. |
| Target seam | `tests/support/helpers/welcome-dialog.js` (`keepWelcomeClosed`, `answerFirstRunWelcome`). SillyBunny's own specs start the app with `bootApp()` of `tests/support/app/boot.js` and import nothing from this file. |
| Adapter shape | The file imports the two Welcome helpers. `baseURL` reads `SILLYBUNNY_TEST_BASE_URL` first and defaults to port 4444. `goST` and `awaitST` call `keepWelcomeClosed(page.context())` before `page.goto('/')`. `awaitST` ends in `testSetup.waitForAppReady({ page })`, a SillyBunny method that answers Welcome and waits for `app_ready`. |
| Protecting tests | `tests/frontend/MacroEnvBuilder.e2e.js`, `tests/frontend/MacrosParser.e2e.js` and `tests/frontend/MessageFormatter.e2e.js`, which start the app with `testSetup.awaitST`; the other upstream specs of `tests/frontend/` that import this file. |
| Validation | 2026-12-11: root and `tests/` lint; `MacroEnvBuilder`, `MacrosParser` and `MessageFormatter` on a fresh data root. |
| Rollback path | Delete the SillyBunny import, `keepWelcomeClosed` calls, `waitForAppReady` and its call, and restore the `8000` default of `baseURL`. The upstream specs then meet Welcome on a fresh profile. No app data changes. |
| Last reviewed | 2026-12-11, Phase 10 preparation. |
| Owner | Test and release integrator. |

### `tests/frontend/ChatCompletionSource.e2e.js`, `ContinueHiddenMessage.e2e.js`, `DefaultOpenAIModel.e2e.js` and `MessageEditSource.e2e.js` - specs that serve their own settings

| Field | Value |
| --- | --- |
| File | `tests/frontend/ChatCompletionSource.e2e.js` [settings routes; `openPage(page, 'left:connections')`]; `tests/frontend/ContinueHiddenMessage.e2e.js` [`setupContinue()` settings routes; Getting Started hidden]; `tests/frontend/DefaultOpenAIModel.e2e.js` and `tests/frontend/MessageEditSource.e2e.js` [settings routes] |
| Area | Test infrastructure: upstream browser tests that answer `/api/settings/get` and `/api/settings/save` themselves. |
| Divergence reason | These routes bypass the context route of `keepWelcomeClosed`, so Welcome opens. `saveSettingsInner()` throws on a save answer without a newer version, and its toast covers controls. The shell hides upstream's connection drawer, and the Getting Started notification can cover Confirm. |
| Target seam | `tests/support/helpers/welcome-dialog.js` (`applyWelcomeSettings`); `tests/support/app/open.js` (`openPage`); `tests/support/helpers/getting-started-state.js`. |
| Adapter shape | Marked lines. Each settings route calls `applyWelcomeSettings()`, and each save stub answers `version: _version + 1`. `ChatCompletionSource` opens Connections with `openPage()`. `ContinueHiddenMessage` stores Getting Started as hidden by the account. |
| Protecting tests | The four specs; `tests/unit/ci/welcome-helper-coverage.test.js`. |
| Validation | 2026-12-21: the four specs pass with one Chromium worker; root and tests lint. |
| Rollback path | Remove the marked lines. The specs then meet Welcome, the save error toast, the hidden drawer and the Getting Started notification. No app data changes. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.1 sync |
| Owner | Test and release integrator. |

### `tests/frontend/PopupText.e2e.js` - Welcome, and the name in the lorebook popup

| Field | Value |
| --- | --- |
| File | `tests/frontend/PopupText.e2e.js` [the settings route of `open()`; the last line of 'lore import popup shows the book name as text'] |
| Area | Test infrastructure: upstream browser test of names in popups. |
| Divergence reason | The spec serves its own settings, which bypasses `keepWelcomeClosed`, so Welcome could open. The popup names the lorebook that the import writes, so it leaves out the characters that a file name cannot hold. Upstream shows the raw name. |
| Target seam | `applyWelcomeSettings()` in `tests/support/helpers/welcome-dialog.js`; `importEmbeddedWorldInfo()` in `public/scripts/world-info.js` (`persistedBookName`). |
| Adapter shape | The settings route calls `applyWelcomeSettings()`. One marked line expects the name without those characters. The check that no script ran stays. |
| Protecting tests | The spec itself; `tests/unit/ci/welcome-helper-coverage.test.js`. |
| Validation | 2026-12-29: the spec passes in Chromium; the unit test. |
| Rollback path | Remove the marked lines. The spec can then meet Welcome, and it needs a popup that shows the raw name. No app data changes. |
| Last reviewed | 2026-12-28, SillyTavern 1.20.2 sync |
| Owner | Test and release integrator. |

### `tests/frontend/DeleteToolCalls.e2e.js` - Delete messages through the selection mode

| Field | Value |
| --- | --- |
| File | `tests/frontend/DeleteToolCalls.e2e.js` [the end of the first test, where upstream's fourth case was; the test 'the selection mode selects and deletes a tool call with its assistant message'] |
| Area | Test of the Delete messages flow for tool calls. |
| Divergence reason | Upstream's last case clicks Delete messages, a message and the confirmation bar. SillyBunny opens the selection mode there, where a tool call is a row and the message it belongs to is chosen with it. |
| Target seam | `public/scripts/sillybunny-message-selection.js` (`openMessageSelection`), reached through `openMessageDelete()` of `public/script.js`. |
| Adapter shape | The first test ends after its range case, with a `SillyBunny:` comment where upstream's fourth case was, and returns `{ automatic, disabled, range }`. A second test, under a `SillyBunny:` comment, opens Delete messages, chooses the tool call, checks the count and the selected rows, and confirms the deletion. |
| Protecting tests | `tests/frontend/DeleteToolCalls.e2e.js` itself; `tests/e2e/chat/message-selection-roleplay.e2e.js`, the selection mode of roleplay. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's fourth case and delete the second test, once `openMessageDelete()` of `public/script.js` is back to upstream's checkbox bar. No app data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Test and release integrator. |

### `tests/frontend/ReasoningHiddenBlocks.e2e.js` - no second `initReasoning()` in three edit tests

| Field | Value |
| --- | --- |
| File | `tests/frontend/ReasoningHiddenBlocks.e2e.js` [the three tests 'collapses whitespace-only reasoning after confirming message edit with reasoning edit open', 'keeps reasoning expanded after changing whitespace-only reasoning to visible content' and 'collapses reasoning after changing whitespace-only reasoning to different whitespace'] |
| Area | Test of the reasoning edit flow with hidden blocks. |
| Divergence reason | The app has set its reasoning handlers at start-up. Upstream's tests call `initReasoning()` again, and in these three the second edit-done handler then saves "undefined", because the first one has removed the textarea. |
| Target seam | `public/scripts/reasoning.js` (`setReasoningEventHandlers`, the `.mes_reasoning_edit_done` handler), which `initReasoning()` of `public/script.js` starts. |
| Adapter shape | The three tests omit the import of `reasoning.js` and the `initReasoning()` call, each under a `SillyBunny:` comment. The first of them imports only `script.js`. The other tests of the file stay as upstream has them. |
| Protecting tests | `tests/frontend/ReasoningHiddenBlocks.e2e.js` itself; its three marked tests fail when the call comes back. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Put the import and the `initReasoning()` call back in the three tests. They then fail until the edit-done handler is idempotent, so roll back only with that change. No app data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Test and release integrator. |

### `tests/frontend/OriginalPromptMacro.e2e.js` - the test reads the data of its own dry run

| Field | Value |
| --- | --- |
| File | `tests/frontend/OriginalPromptMacro.e2e.js` [the `GENERATE_AFTER_DATA` listener and the options of `Generate()` in the two 'builds both Chat Completion overrides' tests] |
| Area | Test of the original macro in character prompt overrides. |
| Divergence reason | SillyBunny's top bar counts the context with a dry run of its own, shortly after the start-up and after a chat change. That run can read the card before the test sets the overrides and still end first. Upstream's `once()` listener takes the first event, whichever run sent it. |
| Target seam | none: permanent hook (the listener is part of the test). `refreshTopbarContextTokens()` in `public/scripts/sillybunny-tabs.js` starts the other dry run. |
| Adapter shape | The test passes a `cacheScope` of its own to `Generate()`, which puts it into the Chat Completion data. The listener is `eventSource.on()` in place of `once()`, and it keeps only the prompt of the data with that scope. The overrides, the base prompts and the assertions are upstream's. |
| Protecting tests | `tests/frontend/OriginalPromptMacro.e2e.js` itself. |
| Validation | 2026-12-23: root and tests lint; the spec in Chromium, plain, with a slowed CPU, and with the top bar's dry run held into the test. |
| Rollback path | Put `once()` and the empty options back. The test then fails when the top bar's dry run ends first. No app data changes. |
| Last reviewed | 2026-12-23, flaky browser tests of the 1.20.1 sync |
| Owner | Test and release integrator. |

### `public/scripts/power-user.js` - placeholder and destructive text contrast shares

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`applyThemeColor()`: a `setProperty` of `--sb-placeholder-body-share` and one of `--sb-destructive-text-share`; `getPlaceholderBodyShare` and `getDestructiveTextShare` imports] |
| Area | Customize, Appearance: the colours of every theme. |
| Divergence reason | The search placeholder and the secondary text of lists use `--sb-input-placeholder`, and destructive labels on rows use `--sb-color-danger-text`. Both must keep 4.5:1 on the surfaces of any theme, including a user's own. A fixed share of the body colour, or a fixed Destructive Red, cannot do that. |
| Target seam | `getPlaceholderBodyShare()` and `getDestructiveTextShare()` in `public/scripts/sillybunny-theme-css.js`; the tokens in `public/css/sillybunny-theme.css`. |
| Adapter shape | After `applyAccentContrastPalette()`, `applyThemeColor()` sets both shares from the body, blur tint and chat tint colours. The stylesheet mixes the placeholder with its share and falls back to 78%, and mixes Destructive Red toward white (dark tone) or black (light tone) with its share and falls back to 0%. No new stored key. |
| Protecting tests | `tests/unit/settings/sillybunny-theme-css.test.js`; `tests/unit/settings/destructive-text-and-nested-rows-contrast.test.js`; `tests/unit/dialogs/sillybunny-emoji-chooser-theme-contrast.test.js`; `tests/unit/conversation/sillybunny-conversation-theme-contrast.test.js`. |
| Validation | 2026-12-21: root and tests lint; focused unit tests run; full unit suite and related browser specs run. |
| Rollback path | Remove the two `setProperty` lines and the two imports in `power-user.js`, then the `var()` in `--sb-input-placeholder` and in `--sb-color-danger-text`. |
| Last reviewed | 2026-12-21, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/index.html` - the settings page block

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#sb-settings-page`: the sidebar (title, search toggle, Close, search row, tab list), the content header (Back, title, subtitle, Close) and the body with `#sb-settings-shell-host`] |
| Area | Settings page: the full-screen page that holds the settings panels. |
| Divergence reason | Upstream shows settings as drawers in the top bar. SillyBunny shows them in one page with a sidebar of tabs, so the markup for that page is new and upstream has no counterpart. |
| Target seam | `public/scripts/sillybunny-tabs.js` (fills the tab list, mounts each panel in `#sb-settings-shell-host`, opens and closes the page); `public/css/sillybunny-tabs.css` (layout and phone views). |
| Adapter shape | Static markup, hidden until the page opens, with `role="region"` named by `#sb-settings-sidebar-title` (`aria-labelledby`) and no `aria-modal`. The ids are the contract for the script and the styles. The two sub-entries below cover the search input and the sidebar Close. |
| Protecting tests | `tests/e2e/settings/settings-page-region.e2e.js`; `tests/e2e/dialogs/sillybunny-overlays.e2e.js`; `tests/e2e/settings/sillybunny-settings-consistency.e2e.js`; `tests/e2e/settings/sillybunny-settings-pane-focus.e2e.js`; `tests/e2e/settings/sillybunny-settings-search.e2e.js`; `tests/unit/mobile/mobile-shell-lifecycle-document-panning.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the block, `initSettingsPageClose()` and the page code in `sillybunny-tabs.js`, and the page rules in `sillybunny-tabs.css`. The upstream drawers open as before. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/keyboard.js` - Enter on native controls, and Space

| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` [`handleGlobalKeyDown()`: early return for native controls, and a Space branch; `handleGlobalKeyUp()`; `findActivatableInteractable()`] |
| Area | Keyboard activation of `.interactable` controls, by Enter and by Space. |
| Divergence reason | Upstream turns Enter on any `.interactable` into a synthetic `click()`, and answers no other key. A real `<button>` ran its handler twice on one press. A `div` did nothing on Space. A click can move the focus, and the same Enter then clicked the control that took it. |
| Target seam | `handleGlobalKeyDown()` and `handleGlobalKeyUp()` in `public/scripts/keyboard.js`. |
| Adapter shape | One early return, under one `// SillyBunny:` marker, skips the synthetic click when the focused element is a native `button`, `summary`, `a[href]`, or a button, submit, reset or image `input`. Space on an interactable prevents the scroll on keydown and clicks on keyup. It leaves every native control, text field, contenteditable, modifier key and key that a handler already took. After the synthetic click of Enter the key's default action is prevented, except on a form field. |
| Protecting tests | `tests/unit/settings/sillybunny-keyboard-enter.test.js`; `tests/unit/settings/sillybunny-keyboard-space.test.js`; `tests/e2e/settings/keyboard-space-activation.e2e.js`; `tests/e2e/dialogs/dialogs-accessibility.e2e.js` (Enter on a real button activates once); `tests/e2e/dialogs/native-dialog-replacements.e2e.js`. |
| Validation | 2026-12-11: Jest keyboard tests; `keyboard-space-activation` and `window-dialogs` (Bulk Edit by key) in Chromium. |
| Rollback path | Delete the Space branch, `handleGlobalKeyUp()` and its listener, and the `preventDefault()` after the synthetic click of Enter. Keep the marked early return in `handleGlobalKeyDown()`, or first remove `.interactable` from the SillyBunny `<button>` controls, because a native button then activates twice. Drop the tests. |
| Last reviewed | 2026-12-11, Enter keeps the default of a field. |
| Owner | UI overhaul integrator. |

### `public/scripts/keyboard.js` - Tab stops for the rows of two menus

| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` [`interactableSelectors`: `#sd_dropdown .list-group-item` and `.actionButtonsModal > .actionButton`] |
| Area | Keyboard focus for the image-generation drop-down and the Data Bank Add menu. |
| Divergence reason | Upstream's rows in these two menus are bare `li` and `div` elements that no key reaches. SillyBunny gives each a Tab stop so that the arrow keys of the menu presenter have rows to move between. |
| Target seam | `presentMenuAsSheet()` and `getMenuKeyTarget()` in `public/scripts/sillybunny-editor/sheet-gestures.js`. |
| Adapter shape | Two selectors after `'#options a'` in `interactableSelectors`, under one `// SillyBunny:` marker. |
| Protecting tests | `tests/e2e/dialogs/composer-menu-sheets.e2e.js` (arrow keys in the drop-down, desktop and phone); `tests/e2e/dialogs/window-dialogs.e2e.js` (the Data Bank Add menu by keyboard). |
| Validation | 2026-12-11: both specs in Chromium, WebKit and Firefox at 1440×900 and 390×844 (Firefox desktop only). |
| Rollback path | Remove the two selectors. The rows leave the Tab order again and the arrow keys find no row in these two menus. |
| Last reviewed | 2026-12-11, Phase 6 keyboard menus. |
| Owner | UI overhaul integrator. |

### `public/scripts/keyboard.js`, `public/scripts/a11y.js`, `public/scripts/templates/snapshotsView.html` and the Quick Reply context menu - keyboard routes for controls that only a click reached

| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` [`interactableSelectors`: `#mes_stop`, `.nGY2GThumbnail` and `.ctx-menu > .ctx-item`]; `public/scripts/a11y.js` [`.nGY2GThumbnail` in `buttonSelectors`; `:not(.ctx-menu)` in `listSelectors` and `listItemSelectors`; the button rule leaves a chip that holds a shown remove control without a role]; `public/scripts/templates/snapshotsView.html` [`interactable` on `.snapshotExpandButton`]; `public/scripts/tags.js` [`appendTagToList()`: every removable chip has a named remove button]; `public/scripts/extensions/gallery/index.js` [`keydown` listener in `initGallery()`; `showCharGallery()` hands the focus to the gallery only when the wand item or the dropdown opens it, and `initGallery()` takes an `onThumbnailsShown` callback that it runs when the first thumbnail is in the page (at once for a gallery with no picture); `makeDragImg()` to a picture]; `public/scripts/extensions/quick-reply/src/ui/ButtonUi.js` [the Popout button hands the focus to the popout]; `public/scripts/group-chats.js` [`doCurMemberListPopout()` hands the focus to the popout]; `public/scripts/extensions/quick-reply/src/ui/ctx/ContextMenu.js` [import, `findItem()`, `findOwnerOfSubMenu()`, `handleKey()`, `show()`, the Escape handler, `hide()`]; `public/scripts/extensions/quick-reply/src/ui/ctx/MenuItem.js` [`role`, `tabIndex`, `aria-haspopup`, `aria-expanded`]; `public/scripts/extensions/quick-reply/src/ui/ctx/MenuHeader.js` [`role`]; `public/scripts/extensions/quick-reply/src/ui/ctx/SubMenu.js` [`role`, `aria-expanded` of its parent]; `public/scripts/extensions/quick-reply/src/QuickReply.js` [`bindContextMenuKeys()` call and `isEcho()`] |
| Area | Keyboard access to controls that only a click reached, and focus into floating panels. |
| Divergence reason | Upstream gives these controls a click handler and no Tab stop or key. A keyboard user could not stop a reply, open a gallery image or a snapshot, choose from the Quick Reply menu or remove a tag chip, and a floating panel left the focus behind. |
| Target seam | `getMenuKeyTarget()` in `public/scripts/sillybunny-editor/sheet-gestures.js` for the arrow keys; the keyboard layer of `keyboard.js` for Enter and Space; `focusFloatingPanel()` in `side-panel.js` for the focus into a floating panel. |
| Adapter shape | Three selectors in `interactableSelectors` and one in `buttonSelectors`, each under a `// SillyBunny:` marker. In the gallery, Enter and Space on a thumbnail send a whole mouse click, because nanogallery2 reads a Hammer tap and ignores a lone `click`. The two list selectors skip `.ctx-menu`. A chip with a shown remove control and no action of its own is no button. The snapshot header takes `interactable`, because the layer leaves out `.inline-drawer-toggle` with `aria-expanded`. The menu takes the focus when shown, walks its rows with the arrow keys, Home and End, opens and closes a submenu with Right, Left and Escape, and gives the focus back. The Menu key and Shift+F10 on a button open it, through `bindContextMenuKeys()` in `sillybunny-editor.js`. |
| Protecting tests | `tests/e2e/settings/keyboard-gap-routes.e2e.js` (abort button, a real gallery thumbnail opens its image); `tests/e2e/extensions/quick-reply-context-menu.e2e.js` (the context menu, three engines); `tests/e2e/dialogs/window-content-dialogs.e2e.js` (snapshot header and Make a Snapshot); `tests/e2e/extensions/quick-reply-popout-focus.e2e.js` (the popout takes the focus, three engines); `tests/e2e/dialogs/sillybunny-overlays.e2e.js` (bulk tag chips); `tests/unit/settings/sillybunny-keyboard-enter.test.js`; `tests/unit/settings/sillybunny-entity-tag-accessibility.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Revert each marked hunk of the files in File, and in `tags.js` restore the `.sb-editor-sheet, .sb-character-list` condition. Delete `tests/e2e/extensions/quick-reply-popout-focus.e2e.js` and the added cases of the other specs. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/extensions/quick-reply/src/QuickReply.js` and `public/scripts/extensions/quick-reply/html/qrEditor.html` - leaving the message field with the keyboard

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/quick-reply/src/QuickReply.js` [`bindLeaveFieldKeys()` call and `leaveKeys.claimed()` in the message field's `keydown` handler; `bindContextMenuKeys()` call in `render()`]; `public/scripts/extensions/quick-reply/html/qrEditor.html` [`#qr--modal-leaveHint` and `aria-describedby` on `#qr--modal-message`] |
| Area | Quick Reply keyboard: leaving the editor's message field, and opening a button's context menu. |
| Divergence reason | Upstream makes Tab and Shift+Tab indent in the message field, so a keyboard user could never reach the controls below it. Ctrl+Tab belongs to the browser tab bar and may never reach the page. |
| Target seam | `bindLeaveFieldKeys()` in `public/scripts/extensions/quick-reply/src/sillybunny-editor.js`. |
| Adapter shape | One call before the field's `keydown` listener and one early return on `leaveKeys.claimed()`. Escape arms the field, and the next Tab or Shift+Tab moves the focus as usual. Ctrl+Tab and Ctrl+Shift+Tab move it where the page sees them. Any other key, a click, a change of text and a blur disarm it. The hint names the keys, and the field takes it as its description. |
| Protecting tests | `tests/e2e/extensions/quick-reply-editor.e2e.js` (Escape then Tab and Shift+Tab, the hint, Ctrl+Tab, and the ways to disarm). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Delete the `bindLeaveFieldKeys()` call and the early return in `QuickReply.js`, the hint and `aria-describedby` in `qrEditor.html`, and the tests. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `public/scripts/tokenizers.js` and `src/endpoints/tokenizers.js` - server-estimated token counts stay out of the cache

| Field | Value |
| --- | --- |
| File | `public/scripts/tokenizers.js` [`parseServerTokenCount()`, `isSingleCountEstimated()`, `isBatchEntryEstimated()`, `resolveServerCountResponse()`, `callTokenizerWithMeta()`, `getEstimatedTokenCount()`, `rememberEstimatedTokenCount()`, `storeTokenCount()`, `ESTIMATED_TOKEN_COUNT_TTL_MS`; the cache writes of `getTokenCountAsync()`, `getTokenCount()`, `countTokensOpenAI()`, `countTokensOpenAIAsync()`, `primeOpenAITokenCache()`, the batch flushers and the three `countTokensFrom*()` functions]; `src/endpoints/tokenizers.js` [`estimated` on the `/openai/count` and `/openai/encode` replies and on the fallback replies of the SentencePiece, Tiktoken and web tokenizer `/encode` handlers] |
| Area | Token count cache of the client and the fallback replies of the tokenizer routes. |
| Divergence reason | Upstream caches every count that the server returns, so a length estimate that replaces an unavailable tokenizer stays in memory and IndexedDB as an exact count. SillyBunny flags such replies, keeps them out of the cache, and bounds their repeat requests with a short in-memory memo. |
| Target seam | none yet (the helpers sit in the two upstream-origin modules). |
| Adapter shape | Server: fallback and error replies of `/openai/count` (total and per message), `/openai/encode` and the `/*/encode` routes carry `estimated`; exact replies keep upstream's shape. Client: `parseServerTokenCount()` accepts only finite non-negative counts; an estimated or malformed reply is returned as a fallback count and never cached; a server-flagged estimate is remembered in memory for `ESTIMATED_TOKEN_COUNT_TTL_MS` under the key of the real cache, never in IndexedDB; a failed request is not remembered. Return values and the sync or async nature of each exported function stay. |
| Protecting tests | `tests/unit/connections/tokenizer-estimated-cache.test.js` (client cache, memo, HTTP flow); `tests/unit/connections/tokenizers-lazy-loading-and-count-batch.test.js` (reply shape); `tests/unit/connections/tokenizers-openai-count-fallback.test.js`; `tests/unit/connections/tokenizer-cache-priming.test.js`; `tests/unit/connections/tokenizer-cache-and-boot-waterfall.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `estimated` fields from the marked replies in `src/endpoints/tokenizers.js`. In `public/scripts/tokenizers.js`, restore `Number()` parsing, remove `callTokenizerWithMeta()`, the `syncMeta` argument and the memo, and cache every count as upstream does. Drop `tests/unit/connections/tokenizer-estimated-cache.test.js`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Frontend runtime integrator. |

### `src/endpoints/stable-diffusion.js` - provider image URL downloads and upstream error forwarding

| Field | Value |
| --- | --- |
| File | `src/endpoints/stable-diffusion.js` [`nanogpt`, `together`, `bfl`, `falai`, `aimlapi` and `zai` image and video download, `bfl` and `falai` job URL checks, `falai` error answer, `downloadProviderImage` and `isProviderJobUrl` imports] |
| Area | Image Generation backend: image URLs that NanoGPT, TogetherAI, BFL, fal.ai, AI/ML API and Z.AI return. |
| Divergence reason | Early port of upstream SillyTavern PR #6107, adapted. Upstream downloads the returned URL with a bare `fetch()`. SillyBunny treats the URL as remote data: HTTPS only, no credentials, every redirect checked, no API key sent, 30 s and 25 MiB limits. |
| Target seam | `downloadProviderImage()` in `src/provider-image-download.js` (with `readResponseBufferBounded()` and `requestWithNodeHttp()` from `src/external-media-import.js`). |
| Adapter shape | NanoGPT non-OK error text is forwarded with status 500, as upstream does. A returned download `url` goes through `downloadProviderImage()`; failure answers 500 as `text/plain` with `<Provider> <message>.`, where the message holds only the reason, never the URL or remote text. TogetherAI, BFL, fal.ai, AI/ML API and Z.AI do the same. Z.AI retries a 404 through `error.status`. fal.ai no longer sends its key to the image URL. BFL and fal.ai request only job URLs that `isProviderJobUrl()` accepts (`bfl.ai`, `queue.fal.run`), else 500. Z.AI video downloads through the helper with its own limits. The fal.ai error answer drops an `Error` cause. |
| Protecting tests | `tests/unit/connections/nanogpt-image-generation.test.js` (route); `tests/unit/connections/provider-image-url-downloads.test.js` (other routes); `tests/unit/connections/provider-image-download.test.js` (helper); `tests/unit/connections/stable-diffusion.test.js` (as upstream); `tests/unit/data/external-media-import.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore upstream's blocks (bare `fetch()` of each returned URL), remove the `downloadProviderImage` import, delete `src/provider-image-download.js` and its two tests, and drop the two `export` keywords on `discardResponseBody()` and `readResponseBufferBounded()` in `src/external-media-import.js`. At the sync that brings ST #6107, keep the `downloadProviderImage()` call. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and image-generation provider integrator. |

### `src/endpoints/stable-diffusion.js` - Custom image links to another host

| Field | Value |
| --- | --- |
| File | `src/endpoints/stable-diffusion.js` [`downloadCustomImage()`, `downloadCustomImageFromOtherHost()`, `CUSTOM_IMAGE_MAX_BYTES`, `CUSTOM_IMAGE_TIMEOUT_MS`; imports of `fetchUntrustedUrl()`, `discardUntrustedResponseBody()` and `readResponseBufferBounded()` in place of `getUntrustedRequestAgent()`] |
| Area | Image Generation backend: image links that a Custom OpenAI-compatible endpoint returns. |
| Divergence reason | Upstream passes its untrusted agent to `node-fetch` for a link or a redirect to another host. Bun ignores that agent, so on Bun such a hop reached loopback and private addresses, and the answer came back as the image. Upstream also reads any size, for any time. |
| Target seam | `fetchUntrustedUrl()` in `src/provider-url-validation.js`; `readResponseBufferBounded()` in `src/external-media-import.js`. |
| Adapter shape | `downloadCustomImage()` keeps upstream's loop over the redirects of the endpoint's own host, and discards the body of each redirect and non-OK response. The first hop to another host goes to `downloadCustomImageFromOtherHost()` with the redirects that are left, in place of upstream's fetch with the agent: `fetchUntrustedUrl()` (strict agent, every redirect hop checked, `http:` still allowed as upstream allows it), then `readResponseBufferBounded()` with 25 MiB, and a timer that destroys the body when 30 s from the start have passed. |
| Protecting tests | `tests/unit/connections/provider-image-url-downloads.test.js` (Custom: strict agent, manual redirects, no key; refuses more than 25 MiB); `tests/unit/connections/stable-diffusion.test.js` (upstream's cases, one redirect limit for both hosts, error-body disposal). |
| Validation | 2026-12-29: both unit test files; servers on Bun and Node.js: a redirect from the endpoint to another loopback port answers 500. |
| Rollback path | Restore upstream's `fetch()` with `getUntrustedRequestAgent()` in the loop and its import, and remove the helper, both `discardUntrustedResponseBody()` calls, the two constants and the three helper imports. |
| Last reviewed | 2026-12-29, SillyTavern 1.20.2 sync |
| Owner | Server and image-generation provider integrator. |

### `src/endpoints/stable-diffusion.js` - failed backend answers, last Fal.ai page and job time-outs

| Field | Value |
| --- | --- |
| File | `src/endpoints/stable-diffusion.js` [`/get-model`, `drawthings` `/get-model` and `/get-upscaler`, `falai` `/models`, `bfl` and `falai` `/generate`] |
| Area | Image Generation backend: option reads, Fal.ai model list, BFL and fal.ai jobs. |
| Divergence reason | Upstream parses an error answer as options and answers 200 with an empty body, skips the last Fal.ai model page, and leaves the client request open when a BFL or fal.ai job stays pending after the last poll. |
| Target seam | Express routes under `/api/sd`; the fake upstream server of `tests/support/util/lower-risk-contract-harness.js`. |
| Adapter shape | The three option reads throw on a non-OK answer, so the existing `catch` answers 500. The Fal.ai loop runs while `page <= pages`. After the last poll, BFL and fal.ai answer 504, as Horde does. |
| Protecting tests | `tests/unit/connections/lower-risk-image-gen-contract.test.js` (option reads, last page, 504, Electron Hub `/sizes`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the three `ok` checks, restore `page < modelsResponse.pages`, and remove the two `sendStatus(504)` lines. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and image-generation provider integrator. |

### `src/endpoints/backends/text-completions.js` - Ollama stream framing and error answers

| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/text-completions.js` [`parseOllamaStream()`, Ollama streaming branch of `handleTextCompletionsGenerate()`] |
| Area | Text Completion backend: Ollama streaming generation. |
| Divergence reason | Upstream parses the whole receive buffer as one JSON value, so two lines in one chunk stop the stream, and it parses an error answer as a generation. SillyBunny frames by newline and relays an error answer. |
| Target seam | `POST /api/backends/text-completions/generate` with `api_type` Ollama and `stream`; `forwardFetchResponse()` in `src/util.js`. |
| Adapter shape | `parseOllamaStream()` splits the buffer on newlines, writes each complete line, and keeps the tail until it completes. A non-OK Ollama answer goes through `forwardFetchResponse()`, as for the other stream sources. |
| Protecting tests | `tests/unit/connections/provider-contract-text-completions.test.js` (error cases, `Ollama NDJSON framing`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the single `JSON.parse(partialData)` loop and remove the `stream.ok` check before `parseOllamaStream()`. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and provider integrator. |

### `src/endpoints/horde.js` - NSFW flag of Horde image requests

| Field | Value |
| --- | --- |
| File | `src/endpoints/horde.js` [`/generate-image`] |
| Area | Image Generation backend: `POST /api/horde/generate-image`. |
| Divergence reason | Upstream reads `request.body.nfsw`, a misspelling that no client sends, so the NSFW setting never reached Horde. SillyBunny reads `request.body.nsfw`, which the Image Generation extension sends. |
| Target seam | `POST /api/horde/generate-image` and the job request it sends to the Horde `generate/async` endpoint. |
| Adapter shape | The `nsfw` field of the job request is the `nsfw` field of the client request. |
| Protecting tests | `tests/unit/connections/lower-risk-image-gen-contract.test.js` (`Horde image NSFW flag`). |
| Validation | 2026-12-09: root and `tests/` lint; unit run of `lower-risk-image-gen-contract`. |
| Rollback path | Read `request.body.nfsw` again. Drop this entry at the sync that brings the upstream fix. |
| Last reviewed | 2026-12-09, phase 5 fix s1. |
| Owner | Server and provider integrator. |

### `src/endpoints/stats.js` - meridiem date months and save timer

| Field | Value |
| --- | --- |
| File | `src/endpoints/stats.js` [`convertFromMeridiemBased()`, `init()`] |
| Area | Statistics backend: chat date parsing and the periodic save. |
| Divergence reason | Upstream builds `2023-6-19T14:20:00` for a `June 19, 2023 2:20pm` date, which `new Date()` rejects, so `date_first_chat` becomes `NaN` for months January to September. It also leaves the save timer ref'd. |
| Target seam | `POST /api/stats/recreate` and `init()` of `src/endpoints/stats.js`. |
| Adapter shape | `convertFromMeridiemBased()` pads the month to two digits. `init()` calls `unref?.()` on the five-minute save timer. |
| Protecting tests | `tests/unit/data/lower-risk-stats-contract.test.js` (recreate across timestamp formats; `init does not keep the process alive`). |
| Validation | 2026-12-09: root and `tests/` lint; unit run of `lower-risk-stats-contract`. |
| Rollback path | Remove the `padStart` on `monthNum` and the `unref?.()` call. Drop this entry at the sync that brings the upstream fix. |
| Last reviewed | 2026-12-09, phase 5 fix s1. |
| Owner | Server and provider integrator. |

### `src/endpoints/google.js` - missing Google AI Studio key and non-JSON TTS errors

| Field | Value |
| --- | --- |
| File | `src/endpoints/google.js` [`getGoogleApiConfig()` Google AI Studio branch, `/generate-native-tts` and `/caption-image` error branches] |
| Area | Google backend: key check for AI Studio requests, TTS and captioning error answers. |
| Divergence reason | Upstream sends a Google AI Studio request with no key, or with the header `undefined`, and throws from `JSON.parse()` on a TTS error body that is not JSON, which hides the upstream status. `/caption-image` calls `json()` on an error body of any kind. |
| Target seam | `getGoogleApiConfig()`; `POST /api/google/generate-native-tts`. |
| Adapter shape | `getGoogleApiConfig()` throws when no key is stored and no reverse proxy is set, as chat completions answer 400 for it, and sets `x-goog-api-key` only when a key exists. The TTS route parses the error body with `tryParse()` and keeps the upstream status. `/caption-image` reads the error body as text. |
| Protecting tests | `tests/unit/connections/lower-risk-speech-contract.test.js` (`Gemini /generate-native-tts` cases); `tests/unit/server/security-ssrf-and-provider-urls.test.js` (`/caption-image` error body). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the key check and the `if (apiKey)` guard, and restore `JSON.parse(errorText)`. Drop this entry at the sync that brings the upstream fix. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and provider integrator. |

### `src/endpoints/files.js` - missing fileName of the sanitize route

| Field | Value |
| --- | --- |
| File | `src/endpoints/files.js` [`/sanitize-filename`] |
| Area | Data Bank files backend: `POST /api/files/sanitize-filename`. |
| Divergence reason | Upstream turns `request.body.fileName` into text before it checks for an empty value, so a missing name becomes the text `undefined` and the route answers 200. |
| Target seam | `POST /api/files/sanitize-filename`. |
| Adapter shape | The route answers 400 `No fileName specified` for a missing, null or empty `fileName` before it converts the value to text. |
| Protecting tests | `tests/unit/data/data-bank-files-contract.test.js` (`POST /api/files/sanitize-filename`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore `String(request.body.fileName)` before the empty check. Drop this entry at the sync that brings the upstream fix. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and provider integrator. |

### `src/endpoints/translate.js` - failed Lingva answer

| Field | Value |
| --- | --- |
| File | `src/endpoints/translate.js` [`/lingva`] |
| Area | Translate backend: `POST /api/translate/lingva`. |
| Divergence reason | Upstream reads the body of a failed Lingva answer as text and then as JSON, so the second read throws `body used already` and the log shows a translation error. |
| Target seam | `POST /api/translate/lingva`. |
| Adapter shape | After the failed answer is logged, the route answers 500 and does not read the body again, as `/yandex` and `/onering` do. |
| Protecting tests | `tests/unit/connections/lower-risk-translate-contract.test.js` (`reads a failed answer once`). |
| Validation | 2026-12-09: root and `tests/` lint; unit run of `lower-risk-translate-contract`. |
| Rollback path | Remove the `return response.sendStatus(500)` line. Drop this entry at the sync that brings the upstream fix. |
| Last reviewed | 2026-12-09, phase 5 fix s1. |
| Owner | Server and provider integrator. |

### `src/endpoints/minimax.js` - error body of a failed MiniMax TTS request

| Field | Value |
| --- | --- |
| File | `src/endpoints/minimax.js` [`/generate-voice` error branch] |
| Area | MiniMax TTS backend: error answers of `POST /api/minimax/generate-voice`. |
| Divergence reason | Upstream reads the error body with `json()` and, when that fails, with `text()`. The body is already consumed, so a body that is not JSON always ends as `Unable to read error details`. |
| Target seam | `POST /api/minimax/generate-voice` with a failed MiniMax answer. |
| Adapter shape | The route reads the error body once as text, parses it with `tryParse()`, and keeps the JSON and text messages of the earlier branches. |
| Protecting tests | `tests/unit/connections/lower-risk-speech-contract.test.js` (`reports the HTTP error of`). |
| Validation | 2026-12-19: root lint; unit run of `lower-risk-speech-contract`; the upstream-markers repository check. |
| Rollback path | Restore the `json()` then `text()` reads. Drop this entry at the sync that brings the upstream fix. |
| Last reviewed | 2026-12-19, PR #1170 review fixes. |
| Owner | Server and provider integrator. |

### `src/endpoints/backends/chat-completions.js` - token bias helper before its loop

| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/chat-completions.js` [`POST /bias`: `getEntryTokens`] |
| Area | Logit bias route: the token ids of each bias entry. |
| Divergence reason | Upstream declares `getEntryTokens()` as a function after the `return` inside the route's `try` block. ESLint's `no-inner-declarations` rule, which the root config is to enable, refuses a function declaration inside a block. |
| Target seam | `none: permanent hook` (the declaration form of a helper inside an upstream route). |
| Adapter shape | `POST /bias` declares `const getEntryTokens = (text, encode) => { ... };` after it picks the tokenizer, then runs upstream's loop over the request body and its `return`. The JSDoc and the body of the helper are upstream's. |
| Protecting tests | none: no behaviour depends on the declaration form; `no-inner-declarations` in `.eslintrc.cjs` catches a return to upstream's form once the rule is on. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Put upstream's order back: the loop over the request body and its `return` first, then `function getEntryTokens(text, encode)` after the `return`. Remove the `SillyBunny:` comment above the JSDoc. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and provider integrator. |

### `src/endpoints/vectors.js` - batches of the webllm and koboldcpp sources

| Field | Value |
| --- | --- |
| File | `src/endpoints/vectors.js` [`getBatchVector()`] |
| Area | Vector backend: embeddings of the inline webllm and koboldcpp sources. |
| Divergence reason | Upstream adds the embeddings of all texts in every batch of ten, so an insert of more than ten items collects `texts.length` entries for each batch. |
| Target seam | `POST /api/vector/insert` with `source` webllm or koboldcpp. |
| Adapter shape | The two cases map the current batch, as the other sources do. |
| Protecting tests | `tests/unit/connections/lower-risk-vectors-contract.test.js` (`inline local vector sources with more than one batch`). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Map `texts` again in both cases. Drop this entry at the sync that brings the upstream fix. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and provider integrator. |

### `src/endpoints/anthropic.js` - image check and empty content of the caption route

| Field | Value |
| --- | --- |
| File | `src/endpoints/anthropic.js` [`/caption-image`] |
| Area | Anthropic backend: `POST /api/anthropic/caption-image`. |
| Divergence reason | Upstream calls `split()` on `request.body.image` and reads `content[0].text` without a check, so a missing image or an empty content array throws and the route answers a generic 500. |
| Target seam | `POST /api/anthropic/caption-image`. |
| Adapter shape | A missing or non-string `image` answers 400 before any request. A reply with no `content[0].text` answers 500 `No caption found`. |
| Protecting tests | `tests/unit/connections/provider-contract-anthropic.test.js` (image check; empty content array). |
| Validation | 2026-12-09: root and `tests/` lint; unit run of `provider-contract-anthropic`. |
| Rollback path | Remove the `typeof` check and restore `generateResponseJson.content[0].text`. Drop this entry at the sync that brings the upstream fix. |
| Last reviewed | 2026-12-09, phase 5 fix s1. |
| Owner | Server and provider integrator. |

### `public/scripts/slash-commands.js` - `/model` for Azure OpenAI, Gemini Interactions and KoboldCpp

| Field | Value |
| --- | --- |
| File | `public/scripts/slash-commands.js` [`getModelOptions()` (four rows of `modelSelectMap`, `exactOnly`), `modelCallback()` (exact-only match and the wait for the files)] |
| Area | The model of a connection profile for backends whose form `/model` did not read. |
| Divergence reason | Upstream has no row for these sources, so Update recorded no model and the unsaved-changes mark ignored it. A change of a KoboldCpp select makes KoboldCpp reload, so a fuzzy guess there would load the wrong file. |
| Target seam | None yet. |
| Adapter shape | `modelSelectMap` names `azure_openai_model`, `makersuite_model_id` (Gemini Interactions shows the Google form), `koboldcpp_chat_model` and `koboldcpp_model`. The two KoboldCpp rows are `exactOnly`: only an option value that equals the name sets the select, and an empty select is awaited for up to 5 s, as the status check fills it. |
| Protecting tests | `tests/unit/connections/connection-profile-backend-reads.test.js`; `tests/e2e/connections/connection-profile-model-backends.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the four rows, `exactOnly` and the wait; profiles that hold a model stay valid, and `/model` answers as before for these backends. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Built-in extensions and API compatibility integrator. |

### `public/scripts/RossAscends-mods.js` and `public/scripts/extensions/quick-reply/src/ui/ctx/ContextMenu.js` - Escape on floating panels and the Quick Reply menu

| Field | Value |
| --- | --- |
| File | `public/scripts/RossAscends-mods.js` [Escape handler: the moving-panel loop and the draggable fallback]; `public/scripts/extensions/quick-reply/src/ui/ctx/ContextMenu.js` [`show()`, `hide()`, `escapeHandler`] |
| Area | Escape on moving panels and the Quick Reply context menu. |
| Divergence reason | Upstream closes a moving panel on Escape and leaves the focus on the page body, never closes the group members popout, which names its Close button by id, and gives the Quick Reply context menu no Escape key. |
| Target seam | `returnFocusAfterFloatingClose()` in `public/scripts/sillybunny-editor/side-panel.js`, which reads the activation history and calls `returnFocusTo()`. |
| Adapter shape | The loop also clicks `#groupMemberListPopoutClose`. A panel that held the focus hands it to `returnFocusAfterFloatingClose()` after it closes, in the loop and in the draggable fallback. The menu listens for Escape in the capture phase while it is shown, closes itself, and stops the key. |
| Protecting tests | `tests/e2e/dialogs/floating-panels-escape.e2e.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `returnFocusAfterFloatingClose` calls and the `#groupMemberListPopoutClose` selector in `RossAscends-mods.js`, and the `escapeHandler` in `ContextMenu.js`. Drop the spec. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `src/endpoints/settings.js` - a failed settings autosave

| Field | Value |
| --- | --- |
| File | `src/endpoints/settings.js` [`triggerAutoSave()`: the callback of the throttled function] |
| Area | Settings: the autosave backup that a settings save requests. |
| Divergence reason | Upstream's callback runs on a timer at the end of a 10-minute window, and it throws when the folder of the user is gone by then. A throw on that timer is uncaught and ends the server, which the supervisor starts again. |
| Target seam | `backupUserSettings()` in `src/endpoints/settings.js`, which keeps its upstream body. |
| Adapter shape | The callback wraps its `backupUserSettings(handle, true)` call in `try` and `catch`, and logs the error with `console.error`. A settings save still answers `ok` when its backup fails. |
| Protecting tests | `tests/unit/settings/settings-autosave-missing-backups.test.js`; `tests/unit/chat/chat-integrity-rotation.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the `try` and `catch`. A failed autosave then throws out of the timer and stops the server. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Settings and conversation integrator. |

### `public/scripts/textgen-settings.js`, `public/scripts/kai-settings.js`, `public/scripts/nai-settings.js`, and `public/index.html` - sampler order locks

| Field | Value |
| --- | --- |
| File | `public/scripts/textgen-settings.js` [`initSamplerOrderLock()`]; `public/scripts/kai-settings.js` [`initKoboldSamplerOrderLock()`]; `public/scripts/nai-settings.js` [`initNovelSamplerOrderLock()`]; `public/index.html` [the `[data-sampler-order-lock]` buttons beside each sampler order list] |
| Area | Sampler order lock buttons: a locked list neither drags nor moves by keys. |
| Divergence reason | Upstream's sampler order lists drag at once. SillyBunny locks each until the user opens the lock, so a stray drag cannot reorder samplers. |
| Target seam | none yet. |
| Adapter shape | Each file builds its lock in its own `init…SamplerOrderLock()`: `setLocked()` sets `is-locked`, `aria-pressed`, the label and `sortable('disable')` or `sortable('enable')`, and a click handler flips it. The lock is a `.menu_button`, so `keyboard.js` clicks it on Enter and Space; the file adds no keydown handler, which would click twice on Enter. `index.html` holds the buttons. |
| Protecting tests | `tests/e2e/lists/sortable-keys.e2e.js` (each lock opens by Enter and Space; an unlocked list moves by Alt+Arrow and keeps its order after a reload); `tests/unit/lists/sillybunny-sortable-keys.test.js` (the keys attach to the listed lists). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the three `init…SamplerOrderLock()` functions and their calls, the `[data-sampler-order-lock]` buttons in `index.html` and the `.sampler-order-lock` rules in `public/css/sillybunny-theme.css`. The lists then drag at once. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | UI overhaul integrator. |

### `.github/workflows/docker-publish.yml` - Docker image publish and staging tag

| Field | Value |
| --- | --- |
| File | `.github/workflows/docker-publish.yml` [the `SillyBunny:` header comment, the `concurrency` block, the `smoke`, `publish-release` and `publish-staging` jobs] |
| Area | Docker image build, smoke test and publish to the SillyBunny registry path. |
| Divergence reason | Upstream builds one image job. SillyBunny publishes to `ghcr.io/sillybunnyteam/sillybunny`, drops the nightly schedule, smoke-tests each platform on a native runner before any publish, and refreshes the `:staging` tag on a push to `staging`. |
| Target seam | `scripts/docker-smoke.js` and `.github/workflows/docker-smoke.yml`, which share the smoke steps and the path filter. |
| Adapter shape | The file is fork-owned: its triggers are `release` and a `staging` push with a `paths` filter that mirrors the `pull_request` filter of `docker-smoke.yml`. Each fork job carries a `SillyBunny:` comment, and a new push cancels an older run of the same ref. Restore the comments and the filter after a sync. |
| Protecting tests | `tests/unit/ci/docker-smoke.test.js` (filters and smoke steps match `docker-smoke.yml`); `tests/unit/ci/release-workflows.test.js` (release triggers and pinned actions). |
| Validation | 2026-12-11: root and `tests/` lint, `tests/unit/ci/docker-smoke.test.js`, `tests/unit/ci/release-workflows.test.js`. |
| Rollback path | Restore upstream's single build job and remove the fork jobs. The `:staging` tag and the smoke gate then go away. |
| Last reviewed | 2026-12-11, merge of `staging` into the E2E clean-up branch. |
| Owner | CI and release maintainer. |

### `public/scripts/authors-note.js`, `public/scripts/world-info.js` and `public/script.js` - the Author's Note prompt composed from its parts

| Field | Value |
| --- | --- |
| File | `public/scripts/authors-note.js` [`noteParts`, `writeNotePrompt()`, `setNoteWorldInfo()`, `setNotePersonaDescription()`; `setFloatingPrompt()` stores the base]; `public/scripts/world-info.js` [the Author's Note step of `checkWorldInfo()`]; `public/script.js` [`addPersonaDescriptionExtensionPrompt()`] |
| Area | The Author's Note prompt that World Info entries and the persona description are added to. |
| Divergence reason | Upstream adds to the note by reading its prompt back and writing a longer one. A dry run of the top bar overlaps a real generation, and the second build reads what the first wrote, so the entries went into the prompt twice. |
| Target seam | `none: permanent hook` (the parts live in `authors-note.js`, and the other two files only hand theirs over). |
| Adapter shape | `setFloatingPrompt()` stores the note as the base and clears the other parts. The World Info scan calls `setNoteWorldInfo(top, bottom)`, and the persona step calls `setNotePersonaDescription(text, top)`. Each rewrites the whole prompt from the parts. Nothing reads the prompt back. A `SillyBunny:` comment above `noteParts` states the divergence. |
| Protecting tests | `tests/unit/editors/authors-note-chat-metadata.test.js` (overlapping builds, persona once); `tests/unit/editors/authors-note-persona-prompt.test.js`; `tests/unit/editors/world-info-scan-target.test.js`; `tests/e2e/chat/golden-prompts.e2e.js` (World Info positions, 24 runs). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the read-and-write of the note prompt in `checkWorldInfo()` and `addPersonaDescriptionExtensionPrompt()`, and drop the parts and their `SillyBunny:` comment. A dry run can then add entries twice again. No stored data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Prompt assembly integrator. |

### `src/endpoints/backends/chat-completions.js` - reverse-proxy URL trailing-slash normalization

| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/chat-completions.js` [`sendClaudeRequest()`, `sendMistralAIRequest()`, `sendDeepSeekRequest()`, `sendXaiRequest()`, `sendAimlapiRequest()`, `sendElectronHubRequest()`, `sendChutesRequest()`, `sendMinimaxRequest()`, `handleChatCompletionsGenerate()`] |
| Area | Outbound Chat Completions provider and reverse-proxy URL construction. |
| Divergence reason | Upstream concatenates `apiUrl + '/messages'` or `'/chat/completions'` directly, and `new URL(reverse_proxy).toString()` appends a trailing slash to origin-only URLs, causing double-slash paths like `v1//messages` or `//chat/completions` that proxies reject with 404. |
| Target seam | none: permanent hook (normalizes base URL before outbound fetch using existing `trimTrailingSlash()` in `src/util.js`). |
| Adapter shape | Marked `trimTrailingSlash(apiUrl)` calls before appending `'/messages'` in `sendClaudeRequest()`, before appending `'/chat/completions'` in the eight sibling handlers, and once as `normalizedApiUrl` before appending `'/completions'` or `'/chat/completions'` in `handleChatCompletionsGenerate()`. |
| Protecting tests | `tests/unit/connections/provider-contract-chat-completions.test.js` (Claude `.../v1/` and sibling `.../chat/completions` trailing-slash normalization). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove the marked `trimTrailingSlash(apiUrl)` calls and `normalizedApiUrl` local in `chat-completions.js` to restore direct string concatenation. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Provider connections integrator. |

### `public/scripts/openai.js` and `src/endpoints/backends/chat-completions.js` - Send over model rules, Custom exclusion scope and wire reasoning effort

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` [YAML and policy imports; `getReasoningEffort()` `none` case; `createGenerationParameters()`: GPT-5.x block, Sonnet and Haiku 4.5 call, legacy and forwarded exclusions; `getSamplingParameterViewModel()`]; `src/endpoints/backends/chat-completions.js` [`constants.js` import without the effort maps; `sendClaudeRequest()` disable order; `sendMakerSuiteRequest()` and `sendGeminiInteractionsRequest()` missing effort; AIMLAPI, ElectronHub and Chutes builders; Azure OpenAI, OpenAI Responses, OpenRouter, Perplexity, Fireworks, Pollinations and LinkAPI effort lines; default OpenAI effort block]; `src/constants.js` [`OPENAI_REASONING_EFFORT_MAP`, `OPENAI_FIXED_REASONING_EFFORT` and `NANOGPT_REASONING_EFFORT_MAP` removed]; `src/prompt-converters.js` [`xhigh` cases of `calculateClaudeBudgetTokens()` and of the three budget functions of `calculateGoogleBudgetTokens()`] |
| Area | Chat Completion sampler rules, Sampling badges, forwarded exclusions and wire `reasoning_effort`. |
| Divergence reason | Send must override model rules and source-specific Custom and KoboldCpp exclusions. Proxies can reject Claude penalties, Opus 4.7 samplers and simultaneous Sonnet 4.5 samplers. Providers must not receive literal `'auto'` or `'min'`. Builders must retain length limits and Gemini must not receive `'undefined'`. |
| Target seam | `public/scripts/sampling-parameter-policy.js` (`resolveEffectiveParameterDecision`, `getChatLegacyExclusions`, `createSamplingTargetKey`); `public/scripts/openai-model-capabilities.js` (`applyClaude45SamplerExclusion`); `src/reasoning-effort.js` (`toOptionalWireReasoningEffort`). |
| Adapter shape | `openai.js` keeps upstream model blocks. GPT-5.x drops `temperature` and `top_p` at a set effort except `none` or `auto`. Both request and badge read `getChatLegacyExclusions()`. `applyClaude45SamplerExclusion()` applies except on Claude. The user's Custom and KoboldCpp exclude lists go out unchanged. In `chat-completions.js`, effort lines use `toOptionalWireReasoningEffort()`, `claude_disable_*` precedes limited sampling, three builders read `max_tokens ?? max_completion_tokens`, and missing Gemini effort means `'auto'`. Send cannot change server rules: GPT-6 dispatch guard, Kimi K3, LinkAPI Grok, Claude no-sampling and limited-sampling, Gemini no-sampling. `constants.js` has no effort maps. `prompt-converters.js` budgets `xhigh` as `max`. |
| Protecting tests | `tests/unit/connections/chat-completion-sampling-exclusions.test.js` (Claude penalties, Send, exclusion scope); `tests/unit/connections/upstream-provider-parity.test.js` (profile forwarding); `tests/unit/connections/sampling-parameter-policy.test.js`; `tests/unit/connections/openai-model-capabilities.test.js`; `tests/unit/connections/provider-contract-chat-completions.test.js` (wire exclusions); `tests/unit/connections/claude-sonnet5.test.js`; `tests/unit/connections/google-model-request.test.js`; `tests/unit/connections/gemini-interactions.test.js`; `tests/unit/chat/reasoning-effort-none.test.js`; `tests/unit/connections/prompt-converters.test.js` (`xhigh` budgets). |
| Validation | 2026-12-22: root and tests lint; `unit/connections/`; `tests/e2e/connections/` in parts. |
| Rollback path | Remove the YAML and exclusion imports and calls, the GPT-5.x effort check, the `applyClaude45SamplerExclusion()` call, the OpenRouter `none` case, the `toOptionalWireReasoningEffort()` lines in `chat-completions.js` and the `xhigh` cases in `prompt-converters.js`. Restore the base `max_tokens`, effort and Claude lines. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync |
| Owner | Chat Completion and server API compatibility integrator. |

### `src/util.js`, `src/additional-parameters.js` - Exclude Body Parameters as a plain list

| Field | Value |
| --- | --- |
| File | `src/util.js` [`excludeKeysByYaml()`: string branch; import of `splitExclusionKeyList`]; `src/additional-parameters.js` [`applyAdditionalBodyParameters()`: string case of `removals`; import of `splitExclusionKeyList`; `exclude_body` typedef] |
| Area | Custom and KoboldCpp Exclude Body Parameters as a comma list or one key per line. |
| Divergence reason | YAML reads a comma list or one key per line as one string, so upstream removes nothing for such a list, while the browser reads both forms. SillyBunny splits that string with the browser's function in both server passes, so the final Additional Parameters pass keeps removing those keys. |
| Target seam | `public/scripts/sampling-parameter-policy.js` (`splitExclusionKeyList()`, which `parseLegacySamplingExclusions()` also uses). |
| Adapter shape | In `src/util.js`, one marked import of `splitExclusionKeyList`; in the string branch of `excludeKeysByYaml()`, after `delete obj[parsedObject]`, a marked loop deletes each key that `splitExclusionKeyList(yamlString)` returns. In `src/additional-parameters.js`, one marked import of `splitExclusionKeyList`; a marked string case of `removals` that adds the split keys, deduplicated, each removed by `removePath()`. YAML lists, mappings and a single key keep their old branches. |
| Protecting tests | `tests/unit/server/util-pure.test.js` (comma, line and Windows line-end lists, quoted single key); `tests/unit/connections/additional-parameters.test.js` (single key, comma and line lists after the include body); `tests/unit/connections/provider-contract-chat-completions.test.js` (Custom Exclude Body Parameters as a YAML, comma and line list); `tests/unit/connections/sampling-parameter-policy.test.js` (the browser parser). |
| Validation | 2026-12-20: root and tests lint; unit/connections and unit/server suites pass; server type check 534; browser tests pending. |
| Rollback path | Remove both imports, the loop in `excludeKeysByYaml()` and the split keys in `applyAdditionalBodyParameters()`, and move the split back into `parseLegacySamplingExclusions()`. Comma and line lists then remove nothing on the server again. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and API compatibility integrator. |

### `public/script.js` - Roleplay composer and message edit drafts kept in `sessionStorage`

| Field | Value |
| --- | --- |
| File | `public/script.js` [`messageEdit` (`draftText` option); `createDeferredModule` in the import of `deferred-module.js`; the `wakeRoleplayDrafts` block in the `jQuery(async function ()` ready handler] |
| Area | Roleplay composer text and unsaved inline message edits across a reload of the tab. |
| Divergence reason | Upstream keeps one composer text for the account in `localStorage`, shared by all tabs, and no edit. SillyBunny also keeps a text for each chat and the unsaved edit in `sessionStorage`, and leaves upstream's text alone. A restored edit opens without focus, so the phone keyboard stays closed. |
| Target seam | `public/scripts/sillybunny-roleplay-drafts.js` (`startRoleplayDrafts`); `public/scripts/sillybunny-roleplay-draft-store.js` (`createDraftStore`). |
| Adapter shape | `messageEdit(id, { draftText })` shows `draftText` in place of the message text and skips the focus and caret lines when it is set. The ready handler holds an `input` listener and a `CHAT_CHANGED` listener that load the module through `createDeferredModule` when `sb_roleplay_drafts` exists, or on the first input in `#send_textarea` or `.edit_textarea` while a chat is open. `startRoleplayDrafts(input)` takes that input. |
| Protecting tests | `tests/unit/chat/sillybunny-roleplay-draft-store.test.js` (account, caps, throttle, no write when unchanged); `tests/unit/chat/sillybunny-roleplay-drafts.test.js` (which chat a text belongs to, no `input` at a restore, the message of an edit, deleted and renamed chats, a page that hides); `tests/e2e/chat/roleplay-drafts.e2e.js` (restore after a reload, upstream's text kept, gone after send, save, cancel and a changed message, desktop and phone; no load at a start without a draft). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Remove `createDeferredModule` from the import and the `wakeRoleplayDrafts` block, restore `messageEdit` to one parameter with its unconditional focus, and delete the two modules and their tests. Put the block `7ad60b9cbfca` (`notifyCardScriptStripped` in `messageEditAuto`) back into `upstream-marker-baseline.json`. The stored key ends with the tab. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Chat composer integrator. |


### `default/content/settings.json` - Claude Sonnet 5.5 fresh-install default

| Field | Value |
| --- | --- |
| File | `default/content/settings.json` [`claude_model`] |
| Area | Fresh-install Claude model setting. |
| Divergence reason | SillyBunny seeds Claude Sonnet 5.5 for fresh installs and missing settings, while upstream 1.20.0 keeps `claude-sonnet-5` in its bundled settings file. |
| Target seam | `none: permanent hook` (bundled setting value). |
| Adapter shape | Keep `claude_model` as `claude-sonnet-5-5`. Saved user settings remain unchanged; the runtime fallback uses the same Sonnet 5.5 model. |
| Protecting tests | `tests/unit/connections/openai-static-models.test.js` (Claude model defaults and catalogue). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Set the bundled `claude_model` back to `claude-sonnet-5`; saved settings need no migration. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Defaults and API compatibility integrator. |

### Upstream agent instructions are removed while SillyBunny instructions stay

| Field | Value |
| --- | --- |
| File | `AGENTS.md` [SillyBunny file kept]; `public/AGENTS.md` [deleted]; `src/AGENTS.md` [deleted]; `public/scripts/extensions/AGENTS.md` [deleted]; `.agents/skills/st-documentation/SKILL.md` [deleted]; `.agents/skills/st-generation/SKILL.md` [deleted]; `.agents/skills/st-macros/SKILL.md` [deleted]; `.agents/skills/st-stscript/SKILL.md` [deleted]; `.agents/skills/st-testing/SKILL.md` [deleted]; `.agents/skills/st-ui-text/SKILL.md` [deleted]; `.agents/skills/st-world-info/SKILL.md` [deleted]; `.agents/skills/st-writing-extensions/SKILL.md` [deleted]; `.claude/skills` [deleted] |
| Area | Repository instructions and agent skills. |
| Divergence reason | Upstream's nested instructions do not match SillyBunny's project rules. SillyBunny keeps selected upstream skills unchanged as references; `st-testing` and `st-documentation` stay dropped in favour of the compatible `sb-*` skills. |
| Target seam | `AGENTS.md`, `.agents/skills/` and the unchanged references in `.agents/sillytavern-skills/`. |
| Adapter shape | Keep the root `AGENTS.md`; omit nested `AGENTS.md`, `st-testing`, `st-documentation` and `.claude/skills`. Keep the six listed upstream skills byte-identical in `.agents/sillytavern-skills/`; SillyBunny docs govern interface text where `st-ui-text` advice differs. |
| Protecting tests | partial: `tests/unit/ci/agent-skills.test.js` (kept copies match their source commit; dropped skills stay absent). |
| Validation | 2027-01-01: agent-skills, devin-wiki-config and check-copy-placeholders unit tests; tests lint. |
| Rollback path | Remove the unchanged copy; remove `st-ui-text` from `.agents/sillytavern-skills/README.md` and `tests/unit/ci/agent-skills.test.js`, restore its dropped status in `docs/UPSTREAM-SYNC.md` and `.agents/skills/sb-ui-text/SKILL.md`, and update this ledger entry. |
| Last reviewed | 2027-01-01, maintainer decision to keep `st-ui-text`. |
| Owner | Repository maintainers. |

### SillyBunny keeps its comment automation configuration

| Field | Value |
| --- | --- |
| File | `.github/issues-auto-comments.yml` [kept]; `.github/pr-auto-comments.yml` [kept]; `.github/issues-auto-comments.json` [deleted]; `.github/pr-auto-comments.json` [deleted]; `.github/scripts/post-label-comment.cjs` [deleted] |
| Area | GitHub issue and pull-request comment automation. |
| Divergence reason | SillyBunny's retained automation workflows consume the YAML comment configuration. The upstream JSON files and helper are not part of the retained workflow design. |
| Target seam | `.github/workflows/issues-auto-manager.yml` and `.github/workflows/pr-auto-manager.yml`. |
| Adapter shape | Keep both YAML comment files and their existing keys; omit upstream's JSON comment files and `post-label-comment.cjs`. The retained workflows continue to read the YAML files. |
| Protecting tests | `tests/unit/ci/pr-size-labels.test.js` (reads pull-request comment configuration); `tests/support/fixtures/upstream-marker-baseline.json` (markers for retained workflow files). |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore the upstream JSON files and helper only with matching workflow changes; otherwise keep the YAML files and retained workflow references together. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | CI maintainers. |

### `.github/pr-auto-labels-by-branch.yml` - release branch allowlist and Android label

| Field | Value |
| --- | --- |
| File | `.github/pr-auto-labels-by-branch.yml` [the `❗ Against Release Branch` rule; the Android rule] |
| Area | Pull request labels by branch name. |
| Divergence reason | Upstream labels every pull request into `release`. SillyBunny warns only when the head branch may not target `release`, and gives branches that name Android an Android label. |
| Target seam | `.github/workflows/pr-auto-manager.yml` (the clear-label script) and `.github/workflows/pr-metadata.yml` (allowed release branches). |
| Adapter shape | The `❗ Against Release Branch` rule requires the base branch `release` and a head branch outside `releases/v*`, `hotfix/*`, `rollback/v*` and `actions/*`. The Android rule matches a branch that names Android. Upstream's other label rules stay. |
| Protecting tests | `tests/unit/ci/pr-auto-manager-workflow.test.js` (the release prefixes match the clear-label script). |
| Validation | 2026-12-25: `tests/unit/ci/upstream-markers.test.js`, `tests/unit/ci/upstream-touch-ledger-format.test.js`, `tests/unit/ci/pr-auto-manager-workflow.test.js`. |
| Rollback path | Restore upstream's `base-branch: 'release'` rule and remove the Android rule. The labeler then warns on every pull request into `release` and adds no Android label. |
| Last reviewed | 2026-12-25, v2.0.0 release preparation. |
| Owner | CI maintainers. |

### Retained repository automation workflows - GitHub App token fallback, triggers and pinned actions

| Field | Value |
| --- | --- |
| File | `.github/workflows/issues-auto-manager.yml` [triggers, YAML comment config, `app-config` fallback, pinned SHAs]; `.github/workflows/issues-updates-on-merge.yml` [push `gh api` lookup, `app-config` fallback, pinned SHAs]; `.github/workflows/job-close-stale.yml` [no upstream repo guard, `app-config` fallback, stale copy, pinned SHAs]; `.github/workflows/pr-check-merge-conflicts.yaml` [schedule trigger, `app-config` fallback, conflict comment, pinned SHAs] |
| Area | Issue, pull request and stale-item repository automation workflows. |
| Divergence reason | Upstream workflows expect a mandatory GitHub App token, and some add a `SillyTavern/SillyTavern` repository guard or use `pull_request_target`. SillyBunny runs without that repo guard, falls back to `github.token` when app credentials are unset, keeps its YAML comment config and scheduled conflict scan, and pins newer action SHAs. |
| Target seam | `none: permanent hook` (GitHub Actions reads workflow files directly from `.github/workflows/`). |
| Adapter shape | Each workflow starts its changed block with a `# SillyBunny:` comment, checks `vars.ST_BOT_CLIENT_ID` and `secrets.ST_BOT_PRIVATE_KEY` before minting an app token, falls back to `github.token`, and pins every action to a single full commit SHA across the repository. `issues-auto-manager.yml` reads `.github/issues-auto-comments.yml`, `issues-updates-on-merge.yml` queries merged PR references through `gh api`, `job-close-stale.yml` keeps SillyBunny's stale text and exemptions, and `pr-check-merge-conflicts.yaml` clears conflicts on schedule and manual dispatch. |
| Protecting tests | `tests/unit/ci/upstream-markers.test.js` (workflow markers and baseline); `tests/unit/ci/workflows-common.test.js` (full-SHA pinning and single SHA per action); `tests/unit/ci/upstream-touch-ledger-format.test.js` (ledger paths and limits). |
| Validation | 2026-12-28: `upstream-markers`, `workflows-common` and `upstream-touch-ledger-format` unit tests. |
| Rollback path | Replace these workflows with upstream copies only after matching GitHub App secrets, JSON comment configs and repository guards are adopted. |
| Last reviewed | 2026-12-28, PR #1246 action update. |
| Owner | CI maintainers. |

### SillyBunny route errors replace the unused upstream middleware

| Field | Value |
| --- | --- |
| File | `src/middleware/routeErrors.js` [unused upstream implementation]; `src/route-errors.js` [SillyBunny route error seam used by `src/server-main.js`] |
| Area | Express route rejection and error responses. |
| Divergence reason | SillyBunny's route-error module also handles error-handler rejections, benign stream aborts, started responses and client-safe CSRF messages. The upstream middleware remains unused because it does not provide those fork guarantees. |
| Target seam | `src/route-errors.js` (`forwardAsyncRouteErrors`, `handleRouteError`, `answerWithErrorMessage`). |
| Adapter shape | `src/server-main.js` imports and registers `src/route-errors.js`; it does not import or call `src/middleware/routeErrors.js`. Keep the upstream file unused until a later replacement preserves the complete seam. `tests/unit/server/route-errors-middleware.test.js` tests only the unused file, not the mounted handler. |
| Protecting tests | `tests/unit/server/route-errors.test.js`; `tests/unit/server/csrf-refusal-retry.test.js`; `tests/unit/server/server-main-route-order.test.js`. |
| Validation | 2026-12-22: no `src/` file imports `src/middleware/routeErrors.js`; `route-errors` and `route-errors-middleware` unit tests. |
| Rollback path | Switch `src/server-main.js` to the upstream middleware only after its missing error-handler, abort and CSRF behavior is ported; otherwise delete the unused upstream file in a later sync. |
| Last reviewed | 2026-12-22, PR #1195 server review |
| Owner | Server runtime integrator. |

### `src/endpoints/backups.js` - canonical inspected chat backups

| Field | Value |
| --- | --- |
| File | `src/endpoints/backups.js` [`isCanonicalChatBackupName`, `inspectChatBackupFile`, `/chat/delete`, `/chat/download`] |
| Area | Chat backup listing, download and deletion. |
| Divergence reason | Backup routes must reject path aliases, symlinks, non-files and names that are not canonical `.jsonl` chat backups before inspecting or unlinking a path. |
| Target seam | `isCanonicalChatBackupName()` and `inspectChatBackupFile()` in `src/endpoints/backups.js`. |
| Adapter shape | Validate the prefix, `.jsonl` suffix, basename and sanitized filename; inspect with `lstat`; reject symlinks and non-files; use the inspected path for delete and download. |
| Protecting tests | `tests/unit/server/prebuilt-lib-and-backup-zip.test.js`; `tests/unit/server/route-guards-scenarios.test.js`. |
| Validation | 2026-12-20: root and tests lint; focused unit tests run; full unit suite and browser tests pending. |
| Rollback path | Restore direct path handling only with route tests for traversal, symlink and non-file requests; no backup data migration is needed. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server storage and security integrator. |

### Custom CSS has one global switch and a hidden upstream compatibility input

| Field | Value |
| --- | --- |
| File | `public/index.html` [`#customCSSEnabled` hidden compatibility input; marker where upstream's second-column `#CustomCSS-block` is dropped]; `public/scripts/sillybunny-appearance.js` [Custom CSS Window switch row]; `public/scripts/power-user.js` [`custom_css_enabled`, `applyCustomCSS`, switch handler] |
| Area | Appearance Custom CSS enable state and per-theme saved CSS. |
| Divergence reason | SillyBunny stores CSS per theme but needs upstream's global enable state. The Appearance Window exposes one switch while preserving the hidden `#customCSSEnabled` element for extensions and upstream handlers. |
| Target seam | `public/scripts/sillybunny-appearance.js` and `public/scripts/power-user.js`. |
| Adapter shape | Keep `power_user.custom_css_enabled` defaulting to true. The Appearance adapter moves `#customCSSEnabled` into the Window switch row, which stays in the hidden home beside the `#customCSS` row while the Window is closed, so `applyCustomCSS()` keeps it current; `applyCustomCSS()` applies saved theme CSS only when enabled and keeps it when disabled. `index.html` drops upstream's `#CustomCSS-block` at the end of the second User Settings column, where the marker stands. |
| Protecting tests | `tests/unit/settings/theme-custom-css-import.test.js`; `tests/e2e/dialogs/custom-css-window.e2e.js` (the switch after `/custom-css` and a theme switch while the Window is closed). |
| Validation | 2026-12-22: root and tests lint; `custom-css-window`, `toast-surface` and `sillybunny-theme-text-repair` specs at 1440 and 390 width. |
| Rollback path | Remove the switch row and handler while retaining per-theme CSS; restore the compatibility input to its prior hidden stub location. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync review |
| Owner | UI and settings integrator. |

### `public/scripts/extensions/caption/settings.html` - Claude Opus 4.1 ids in the Caption model picker

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/caption/settings.html` [`claude-opus-4-1` and `claude-opus-4-1-20250805` options of `#caption_multimodal_model`] |
| Area | Caption extension: multimodal model picker. |
| Divergence reason | Upstream lists no Claude Opus 4.1 ids, but SillyBunny's Claude picker keeps them. The caption extension shows a saved model with `.val()` and never writes it back, so a saved Opus 4.1 caption model without its option shows a blank picker. |
| Target seam | `none: permanent hook` (the option list is markup of the upstream template). |
| Adapter shape | Two `<option data-type="anthropic">` rows for the Opus 4.1 ids after `claude-haiku-4-5-20251001`, under a `SillyBunny:` comment. |
| Protecting tests | `tests/unit/extensions/caption-model-options.test.js` (both options exist). |
| Validation | 2026-12-22: root and tests lint; caption options, static model and marker tests. |
| Rollback path | Remove the two options and their comment, together with the Opus 4.1 rows of the main Claude picker. Saved settings keep their model. |
| Last reviewed | 2026-12-22, SillyTavern 1.20.1 sync review |
| Owner | Built-in extensions integrator. |

### World Info character filters use the upstream array format

| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js` [`characterFilter` migration, `migrateWorldInfoData()`, editor handlers, filter option list and scan evaluator] |
| Area | World Info character, tag and persona filters. |
| Divergence reason | SillyBunny's entry editor and card-book bridge must read and write upstream 1.20.0's `characterFilter` array, while preserving legacy filters through the upstream migration. Conversation scans also evaluate the target character, tags and persona. |
| Target seam | `public/scripts/sillybunny-world-info-model.js`, `public/scripts/sillybunny-world-info-entry.js`, `public/scripts/sillybunny-world-info-filter-names.js` and `public/scripts/world-info-character-book.js`. |
| Adapter shape | Migrate legacy filters on load; keep array items with type, name and state; write the array to `character_filter`; preserve unknown items and drop empty editor rows; give Conversation scans the target character, tags and persona. `migrateWorldInfoData()` saves a book only when a filter was migrated. The filter option list takes a character without an avatar and unset personas. The entry editor stores what that list stores (avatar file name without extension, tag ID, persona avatar ID) and shows the name; a typed name of one item, ignoring case, is stored as that item, and a type change empties the name. |
| Protecting tests | `tests/unit/editors/world-info-editor-model.test.js`; `tests/unit/editors/sillybunny-world-info-entry.test.js`; `tests/unit/editors/world-info-filter-names.test.js` (names both ways, a real scan per type and state); `tests/unit/editors/world-info-character-book.test.js`; `tests/unit/editors/world-info-scan-target.test.js`; `tests/e2e/editors/world-info-editor.e2e.js` (a tag filter typed by name, saved, reopened and scanned). |
| Validation | 2026-12-22: lint; World Info unit suites; the World Info editor spec in Chromium and WebKit; a list of 600 characters and a phone sheet in a scratch browser spec. |
| Rollback path | Restore the legacy filter object editor only with a migration that preserves current arrays; do not write arrays through the old object fields. |
| Last reviewed | 2026-12-22, PR #1196 review fixes |
| Owner | World Info and shell integrator. |

### `src/endpoints/backends/chat-completions.js` - request controls of in-chat agent and Story mode requests on Custom

| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/chat-completions.js` [`handleChatCompletionsGenerate()` Custom step after the final `applyAdditionalBodyParameters()` pass: `delete requestBody.request_controls`, reasoning-switch detection, `applyGenerationRequestControls()`; `generation-request-controls.js` import] |
| Area | Custom response limits of in-chat agent and Story mode requests. |
| Divergence reason | The browser sends the token budget of an in-chat agent or Story mode request as `request_controls`. The budget must cap that request after the user's Additional Parameters, while the user's values win for every other key. The annotation must never reach the provider. |
| Target seam | `public/scripts/generation-request-controls.js` (`applyGenerationRequestControls()`, `requestUsesReasoning()`). |
| Adapter shape | After upstream's final `applyAdditionalBodyParameters()` call, a marked Custom block deletes `requestBody.request_controls`, also one that the user's YAML adds. It reads the configured reasoning switch (`boolean`, `string`, `thinking_object` or `openai` format) from the final body, then calls `applyGenerationRequestControls()` with the host's controls and that reasoning state. A request without `request_controls` is unchanged. |
| Protecting tests | `tests/unit/chat/story-mode-custom-request.test.js` (cap after YAML overrides, excluded budgets, the annotation, reasoning switches); `tests/unit/chat/story-mode-request-controls.test.js` (the browser hands the controls to the server). |
| Validation | 2026-12-20: `story-mode-custom-request`, `upstream-markers` and `upstream-touch-ledger-format` unit tests; root and tests lint. |
| Rollback path | Remove the marked Custom block and the import. The user's YAML then decides the response limit of in-chat agent and Story mode requests, and `request_controls` reaches the provider unless deleted. No saved data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server and API compatibility integrator. |

### `src/middleware/multerMonkeyPatch.js` and `src/server-main.js` - upload storage and field size

| Field | Value |
| --- | --- |
| File | `src/middleware/multerMonkeyPatch.js` [`getUploadMiddleware(uploadsPath, storage)`: `storage` argument, `fieldSize` as the smaller of the file limit and `MAX_FIELD_SIZE`]; `src/server-main.js` [`createUploadStorage()` import and `uploadStorage` passed to `getUploadMiddleware()`] |
| Area | File uploads: the upload folder storage and the text field limit. |
| Divergence reason | Multer's `dest` mkdir fails under Bun on read-only Windows folders, so uploads use SillyBunny's own storage. A text field takes the smaller of the file limit and 500 MB: a lower `uploads.maxFileSizeMb` also limits fields, and `0` keeps a field limit, because multer holds fields in memory. |
| Target seam | `src/middleware/uploadStorage.js` (`createUploadStorage()`). |
| Adapter shape | `getUploadMiddleware()` takes an optional second argument, `storage`. With it, multer gets `{ storage }`; without it, upstream's `{ dest: uploadsPath }`. `limits` is `{ fieldSize: Math.min(fileSize, MAX_FIELD_SIZE), fileSize }`, where upstream has a fixed 500 MB field limit. `server-main.js` makes the storage with `createUploadStorage(uploadsPath)` and passes it. The JSDoc carries the `SillyBunny:` marker. |
| Protecting tests | `tests/unit/data/upload-storage.test.js` (the storage); `tests/unit/server/upload-middleware-limits.test.js` (file and field limits for the default, a lower limit, `0` and a limit above 500 MB); `tests/unit/server/upload-backup-import-limit.test.js` (the `storage` argument). |
| Validation | 2026-12-20: `upload-middleware-limits`, `upstream-markers` and `upstream-touch-ledger-format` unit tests; root lint. |
| Rollback path | Remove the `storage` argument and pass `{ dest: uploadsPath }`; restore `fieldSize: 500 * MEGABYTE`. Remove the storage from `server-main.js`. Uploads then fail again under Bun on read-only Windows folders. No data changes. |
| Last reviewed | 2026-12-20, SillyTavern 1.20.0 sync |
| Owner | Server runtime and provider backend integrator. |

### `src/middleware/multerMonkeyPatch.js`, `src/endpoints/users-private.js` and `default/config.yaml` - size of a backup import and a full disk

| Field | Value |
| --- | --- |
| File | `src/middleware/multerMonkeyPatch.js` [`getUploadMiddleware()`: `createUpload()`, `uploadAnySize`, `ENOSPC` branch]; `src/endpoints/users-private.js` [`ENOSPC` branch of `/import-sillytavern/folder`, `/import-sillytavern/extensions` and `/import-sillytavern/zip`]; `default/config.yaml` [comment on `uploads.maxFileSizeMb`] |
| Area | File uploads: the file limit of a backup import. |
| Divergence reason | Upstream limits every upload to 500 MB, so a large SillyTavern backup could not be imported. An admin can change the limit, so for an admin it only blocked their own restore. It still protects a shared server from its other accounts. |
| Target seam | `src/middleware/uploadStorage.js` (`mayExceedUploadLimit()`, `STORAGE_FULL_MESSAGE`). |
| Adapter shape | A second multer with `fileSize: Infinity` takes the requests that `mayExceedUploadLimit()` accepts: a `POST` to `/api/users/import-sillytavern/zip` from an admin. The text field limit stays. An `ENOSPC` error of an upload or of any of the three import routes is answered with 507 and `STORAGE_FULL_MESSAGE`. |
| Protecting tests | `tests/unit/server/upload-backup-import-limit.test.js` (an admin and a member above the limit, another route, a full disk); `tests/unit/data/users-backup-zip-failures.test.js` and `tests/unit/server/users-import-sillytavern.test.js` (a full disk during an import). |
| Validation | 2026-12-27: the unit tests; root lint; ZIP imports of 0.6 and 2.5 GB and a full disk on Bun and Node.js. |
| Rollback path | Remove `uploadAnySize`, `mayExceedUploadLimit()`, the three `ENOSPC` branches, `STORAGE_FULL_MESSAGE` and the comment in `default/config.yaml`. Backups above the limit are then refused again. No data changes. |
| Last reviewed | 2026-12-27, PR #1250 |
| Owner | Server runtime and provider backend integrator. |

### `src/endpoints/extensions.js` - bundled global extensions without `.git`

| Field | Value |
| --- | --- |
| File | `src/endpoints/extensions.js` [`BUNDLED_THIRD_PARTY_EXTENSIONS`; `ensureExtensionRepo()` import and binding; `isBundledThirdPartyExtension()` and `rejectBundledThirdPartyExtension()`; `ensureExtensionRepo()` calls in `/update`, `/branches`, `/switch` and `/version`; refusals in `/update`, `/branches`, `/switch`, `/move` and `/delete`; the `/version` answer] |
| Area | Extension updater for global extensions that SillyBunny ships. |
| Divergence reason | SillyBunny ships some third-party extensions as global extensions without a `.git` folder, so upstream's git routes cannot read them. The updater must also not change, move or delete them, because the install owns their files. |
| Target seam | `src/extension-repo-bootstrap.js` (`ensureExtensionRepo()`); the endpoint supplies `openRepository`, `getManifest` and `prepareOriginRemote`. |
| Adapter shape | `ensureExtensionRepo()` makes an extension without `.git` a shallow checkout of its manifest homepage, on the remote's default branch, and commits the shipped files on top. The four git routes call it before they read the repository. `rejectBundledThirdPartyExtension()` answers 400 in `/update`, `/branches`, `/switch`, `/move` and `/delete` for a name in `BUNDLED_THIRD_PARTY_EXTENSIONS`; `/version` reports such an extension as up to date. Upstream's git remote checks stay. |
| Protecting tests | `tests/unit/extensions/extensions-bundled-third-party.test.js` (classification and refused mutations, also for a case variant); `tests/unit/server/extension-repo-bootstrap.test.js` (checkout, snapshot recovery and remote refusal through `/version`). |
| Validation | 2026-12-29: extension bootstrap, bundled extensions, Android git environment and CI unit tests. |
| Rollback path | Remove the bootstrap module, its import and binding, the `ensureExtensionRepo()` calls and the bundled extension checks and refusals. A bundled extension without `.git` then fails in the git routes, and the updater can change its files. No user data changes. |
| Last reviewed | 2026-12-29, extension repository bootstrap extraction |
| Owner | Server security integrator. |

### `public/scripts/extensions/tts/index.js` - groups, rows and key fields for image sources and TTS providers

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/tts/index.js` [`adoptTtsProviderSettings` import and call in `loadTtsProviderInternal()`, inside a `try` that logs a failure]; `public/scripts/extensions/tts/voxsherpa.js` [`updateStatus()`: `data-state` in place of fixed colours]; `public/scripts/secrets.js` [`EXTENSION_KEY_INPUTS` after `INPUT_MAP`: Image Generation and TTS selectors, including shared Connections keys and both Volcengine fields; `input#api_key_minimax`; `EXTENSION_ONLY_KEYS` and its check in `updateInputDataLists()`] |
| Area | Extensions: Image Generation source settings and TTS provider settings. |
| Divergence reason | The normaliser cannot turn raw key headings into fields. The added fields need the stored-key placeholder and clearing that Connections uses, including when providers share a secret. VoxSherpa used fixed status colours. |
| Target seam | `public/scripts/sillybunny-editor/adapters/utility-dialogs.js` (`adoptImageGenerationSettings`, `adoptTtsProviderSettings`, `keyEntryRow`); `public/css/sillybunny-settings/250-extension-provider-groups.css`; `public/css/sillybunny-tabs/200-entry-rows.css` (Apply and manager). |
| Adapter shape | `index.js` imports `adoptTtsProviderSettings` and calls it, in a `try` that logs a failure, on `#tts_provider_settings` after `append(nextProvider.settingsHtml)` and before `loadSettings()`. `voxsherpa.js` `updateStatus()` sets `data-state` (`success` or `error`) on `#voxsherpa_tts_status` instead of an inline colour. In `secrets.js` a marked block after `INPUT_MAP` adds each `keyEntryRow` input id to the selector of the same `data-key`, so upstream's map lines stay; `input#api_key_minimax` excludes the TTS manager with that id. The inputs take placeholders from `updateSecretDisplay()` and clear on `writeSecret()`. `updateInputDataLists()` does not warn for `EXTENSION_ONLY_KEYS`, whose rows exist only with their page. |
| Protecting tests | `tests/unit/extensions/tts-provider-settings-adapter.test.js` (groups, controls, Volcengine secrets, status glyphs); `tests/unit/extensions/extension-rest-adapters.test.js` (source gates, hints, key saves); `tests/unit/settings/provider-status-contrast.test.js`; `tests/unit/extensions/tts-provider-load.test.js` (a layout that throws); `tests/unit/connections/secret-input-datalists.test.js` (warnings, datalists); `tests/e2e/extensions/extension-settings-rows.e2e.js` (phone width, saves, stored state); `tests/e2e/extensions/extension-key-rows.e2e.js` (Apply tapped in every engine, kept and failed keys, no key carried to another provider or source). |
| Validation | 2026-12-22: lint; settings, dialogs, extensions and World Info unit suites; extension settings, key row and settings consistency specs; key row spec in WebKit; captures at 1280 and 390 px. |
| Rollback path | Remove the import and the guarded call in `index.js`, restore VoxSherpa's inline colour, and delete the marked `EXTENSION_KEY_INPUTS` block after `INPUT_MAP`, `EXTENSION_ONLY_KEYS` and its check in `updateInputDataLists()`, together with the rows. Keep the Connections selectors and stored secrets. |
| Last reviewed | 2026-12-22, PR #1196 extension key rows (review fixes) |
| Owner | Extensions settings integrator. |

### `public/css/streaming-display.css` - generation stream floating panel vocabulary

| Field | Value |
| --- | --- |
| File | `public/css/streaming-display.css` [`.streaming-display` surface, `.streaming-display-led` states, `.streaming-display-btn` rules] |
| Area | Floating generation stream panel. |
| Divergence reason | SillyBunny's floating panel is an opaque Popover layer with the shared overlay radius and shadow. Its status colours and flat controls follow the shell tokens. |
| Target seam | `none: permanent hook` (the panel's look is CSS of the upstream sheet); `public/css/sillybunny-theme/350-dialog-states-and-forced-colours.css` draws its edge under forced colours. |
| Adapter shape | The panel keeps upstream generation, stop, minimize and close behaviour. `.streaming-display` takes the Popover layer, overlay radius and Popover Shadow and has no border, because the shadow's ring is its edge. The lights take `--color-warning`, `--color-success` and `--color-danger` with no glow. Buttons are flat, sized by `--sb-control-min-height`, with a hover fill only under `(hover: hover)` and a press fill; Stop keeps the body colour, so upstream's 10px size and orange hover stay out. Gaps and padding use the spacing scale. |
| Protecting tests | `tests/unit/settings/streaming-display-surface.test.js` (Popover layer, radius and shadow; no border and the forced-colours edge; status lights without glows; hover fill only with a hover pointer; press fill); `tests/unit/settings/focus-contrast-css.test.js` (a ring surface without a border is in the forced-colours edge list). |
| Validation | 2026-12-22: `streaming-display-surface`, `focus-contrast-css`, `upstream-markers` and `upstream-touch-ledger-format` unit tests; Chromium captures at 1440 and 390 px in both tones. |
| Rollback path | Restore upstream's tint, border, light colours, glows and button rules in `public/css/streaming-display.css`, and remove `.streaming-display` from the forced-colours edge list. Streaming state, generation requests and saved settings remain unchanged. |
| Last reviewed | 2026-12-22, PR #1205 review fixes |
| Owner | UI shell and streaming integrator. |

### `public/scripts/power-user.js` - isolated `sortEntitiesList` opt-out from global search sort

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` [`sortEntitiesList()`: `forceSearch === null` check] |
| Area | Entity sorting for isolated lists such as the Quick Switcher. |
| Divergence reason | Upstream `sortEntitiesList()` falls back to `#character_sort_order option[data-field="search"]` whenever `forceSearch` is falsy, which makes isolated callers sort by the character panel's active search scores. |
| Target seam | `public/scripts/sillybunny-switcher/library.js` (`sortEntitiesList(items, null, null, sortSettings)`). |
| Adapter shape | Passing `forceSearch === null` skips reading `#character_sort_order option[data-field="search"]` while `true` and `false` keep upstream behaviour for the character list and group sorts. |
| Protecting tests | `tests/unit/lists/sillybunny-character-list-sort.test.js`; `tests/unit/dialogs/sillybunny-switcher-library.test.js`. |
| Validation | 2026-12-27: unit tests (`sillybunny-character-list-sort`, `sillybunny-switcher-library`, `upstream-markers`, `upstream-touch-ledger-format`) and Quick Switcher E2E passed. |
| Rollback path | Restore upstream's fallback to `#character_sort_order option[data-field="search"]` when `forceSearch` is falsy, and pass `false` in `library.js`. No user data changes. |
| Last reviewed | 2026-12-27, PR #1245 review fixes |
| Owner | UI shell and quick switcher integrator. |

### `src/server-main.js`, `src/server-startup.js`, `src/users.js`, `src/plugin-loader.js`, `src/endpoints/chats.js`, `src/endpoints/settings.js`, `src/endpoints/users-admin.js`, `src/endpoints/users-private.js` and `public/scripts/user.js` - server notification list

| Field | Value |
| --- | --- |
| File | `src/server-main.js` [ping route]; `src/server-startup.js` [mount]; `src/users.js` [`migrateUserData()`, `countFilesLeft()`, `createBackupArchive()`]; `src/plugin-loader.js` [`loadPlugins()`, `loadFromDirectory()`, `loadFromPackage()`]; `src/endpoints/chats.js` [`backupChat()`, recovery snapshot in `trySaveChat()`, `loadChatOf()`]; `src/endpoints/settings.js` [`tryBackupUserSettings()`]; `src/endpoints/users-admin.js` [create, delete]; `src/endpoints/users-private.js` [backup]; `public/scripts/user.js` [ping] |
| Area | Notification centre: events that happen on the server. |
| Divergence reason | Upstream writes failed backups, plugins and migrations to the server console only. SillyBunny keeps a small list for each account in memory, and the session ping carries its unseen number. |
| Target seam | `src/sillybunny-notifications.js`; `src/sillybunny-backup-health.js`; `createLeftOutCounter()` in `src/user-backup-files.js`; `src/endpoints/sillybunny-notifications.js`; `src/middleware/sillybunny-page-headers.js`; `public/scripts/sillybunny-server-notifications.js`. |
| Adapter shape | `server-main.js` puts `addUnseenNotifications` on the ping, which also names the start of the server, and `server-startup.js` mounts the router. `users.js` raises `migration-incomplete` with the files that `countFilesLeft()` finds outside their new place. `createLeftOutCounter()` counts what a backup lacks while the archive is made, and `onIncomplete` runs after the archive ended. The loader's functions return false for a plugin that failed and null for a folder without one. Each automatic backup, and each load that has to write a recovery copy (`loadChatOf()`), reports success and failure through `reportAutomaticBackup()`; one failed settings backup does not stop the next account's. Deleting an account forgets its list and the state of its backups, and so does creating one, because work of the deleted account can end later. The backup route raises `backup-incomplete` for the account that asked. `user.js` pings without accounts too, once when the app is ready, and passes the number to the function that `notificationStore.expectUnloaded()` gave it before the request. |
| Protecting tests | `tests/unit/server/sillybunny-notifications.test.js`; `tests/unit/data/automatic-backup-notification.test.js`; `tests/unit/server/users-folder-guards.test.js`, `tests/unit/server/prebuilt-lib-and-backup-zip.test.js` and `tests/unit/data/users-backup-restore-names.test.js` (incomplete backup); `tests/unit/server/users-admin-routes.test.js` (create, delete); `tests/unit/extensions/plugin-loader.test.js`; `tests/unit/data/user-data-migrations.test.js`; `tests/unit/dialogs/sillybunny-server-notifications.test.js`; `tests/e2e/dialogs/server-notifications.e2e.js`. |
| Validation | 2026-12-29: unit suite, lint, server types, `notification-centre`, `server-notifications`, `signed-out-account` and `server-generation-commit` e2e specs, starts under Bun and Node.js. |
| Rollback path | Remove the marked calls, the mount, the middleware on the ping and the seam modules. Restore upstream's return values in the plugin loader. Nothing is stored on disk. |
| Last reviewed | 2026-12-29, notification centre, server messages |
| Owner | Notification centre integrator. |

### `src/endpoints/chats.js`, `src/endpoints/characters.js`, `src/endpoints/avatars.js`, `public/script.js`, `public/scripts/group-chats.js` and `public/scripts/personas.js` - facts in answer headers

| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` [`sendChatLoadResponse()`, `/group/info`]; `src/endpoints/characters.js` [rename, delete]; `src/endpoints/avatars.js` [delete]; `public/script.js` [`getChat()`, `reloadCurrentChat()`, `renamePastChats()`, `getChatsFromFiles()`, `loadChatForAutoLabel()`, `renameCharacter()`, `deleteCharacter()`]; `public/scripts/group-chats.js` [`loadGroupChat()`, `groupChatExists()`, `getGroupPastChats()`]; `public/scripts/personas.js` [`deletePersona()`] |
| Area | Notifications about a recovered chat and about conversations that a rename or deletion missed. |
| Divergence reason | The page must learn that a chat came from its recovery copy, or that conversations kept an old name or were not deleted. A header leaves the bodies that upstream code and extensions read as they are. |
| Target seam | `src/middleware/sillybunny-page-headers.js`; `noteServerAnswer()` in `public/scripts/sillybunny-request-errors.js`; `public/scripts/sillybunny-server-notifications.js`. |
| Adapter shape | `chats.js` sets `X-Chat-Recovered` on the answer of each route that can restore a chat. A restored chat says so once, so every reader in the page passes its answer on, also one that only lists or checks chats. The rename and the two delete routes pass the result of the conversation clean-up to `setFailedConversations()`. In the page, each of these requests hands its answer to `noteServerAnswer(response, subject)` right after its success check, before a check for a load that is out of date. The subject is the chat, character or persona; `getChatName()` finds the name for the message. |
| Protecting tests | `tests/unit/chat/chat-recovery-endpoints.test.js` (once, character and group); `tests/unit/conversation/conversation-cleanup-routes.test.js` (rename, delete); `tests/unit/connections/sillybunny-request-errors.test.js` (`noteServerAnswer`); `tests/unit/dialogs/sillybunny-server-notifications.test.js` (words). |
| Validation | 2026-12-29: unit suite, lint, server types, `notification-centre`, `server-notifications`, `signed-out-account` and `server-generation-commit` e2e specs, starts under Bun and Node.js. |
| Rollback path | Remove the marked calls on both sides and the header helpers. The routes answer as before. |
| Last reviewed | 2026-12-29, notification centre, server messages |
| Owner | Notification centre integrator. |

### `src/server-main.js`, `src/users.js`, `public/script.js`, `public/scripts/group-chats.js`, `public/scripts/openai.js`, `public/scripts/preset-manager.js`, `public/scripts/user.js`, `public/scripts/login.js`, `public/scripts/world-info.js` and `public/scripts/extensions/quick-reply/src/QuickReplySet.js` - an account that was signed out

| Field | Value |
| --- | --- |
| File | `src/server-main.js` [`markSignedOut` before the CSRF check, `/csrf-token`]; `src/users.js` [`setUserDataMiddleware()`, stale account version; `setSessionUser()`]; `public/script.js` [`firstLoadInit()`, `refreshCsrfToken()`, chat save, settings save, `renamePastChats()`, `createOrEditCharacter()`]; `public/scripts/group-chats.js` [`saveGroupChatImmediately()`, `_save()`, `renameGroupMember()`]; `public/scripts/login.js` [`csrf-token-refresh.js` import, `performLogin()`, `sendRecoveryPart1()`, `sendRecoveryPart2()`]; `public/scripts/openai.js` [`saveOpenAIPreset()`, `onPresetImportFileChange()`]; `public/scripts/preset-manager.js` [`savePreset()`]; `public/scripts/user.js` [`extendUserSession()`]; `public/scripts/world-info.js` [`_save()`]; `public/scripts/extensions/quick-reply/src/QuickReplySet.js` [`performSave()`] |
| Area | Accounts: a session that ends, or changes its account, while the page is open. |
| Divergence reason | The server refuses an ended session and a stale CSRF token with the same 403, and the page blamed the connection and lost its saves. Upstream also keeps the token when another account signs in, so an old tab went on saving into that account. |
| Target seam | `src/middleware/sillybunny-page-headers.js`; `noteRefusedSave()` in `public/scripts/sillybunny-request-errors.js`; `isChatHeldForSignIn()` in `public/scripts/chat-save-guard.js`; `isTokenForThisPage()`, `announceSignIn()` and `fetchSave()` in `public/scripts/csrf-token-refresh.js`; `public/scripts/sillybunny-signed-out.js`. |
| Adapter shape | `server-main.js` mounts `markSignedOut` between `setUserDataMiddleware` and the CSRF protection; it adds `X-Signed-Out` to answers other than GET without an account. `setUserDataMiddleware()` sets the header on its own 403. `setSessionUser()` gives the session a new CSRF token when its account changes; the answer to the sign-in carries it, because tabs that each fetch one overwrite each other's cookie. `/csrf-token` names the account and, with accounts on, the time of its creation. `refreshCsrfToken()` takes a token only for the account of the first one, and gives null otherwise. A chat, a group chat and the settings go out once more with a new token (`fetchWithCsrfRetry()`), then ask `isChatHeldForSignIn()` or `noteRefusedSave()` why the save was refused; `sillybunny-signed-out.js` saves them after the sign-in. The other saves go through `fetchSave()`, which waits for the sign-in and keeps their order. `login.js` takes a new token right before a sign-in or a recovery request, because a sign-in in another tab ends the one of an open login page. After a sign-in `login.js` and the start of the app call `announceSignIn()`, so the waiting saves of other tabs go at once and not over what the user changes next. |
| Protecting tests | `tests/unit/server/sillybunny-notifications.test.js` (the mark); `tests/unit/dialogs/sillybunny-signed-out.test.js` (one message, sign-in here and in another tab, another account); `tests/unit/server/csrf-token-refresh.test.js`; `tests/unit/server/login-page.test.js` (the recovery token); `tests/unit/server/user-sessions.test.js` (`setSessionUser()`); `tests/unit/chat/save-csrf-retry.test.js` (one more try); `tests/unit/chat/unsaved-chat-notice.test.js` (one message for all chats); `tests/unit/dialogs/safe-reload.test.js`; `tests/e2e/dialogs/signed-out-account.e2e.js` (two accounts and an old tab, real saves; no save over a later change; two login pages). |
| Validation | 2026-12-30: unit suite, lint, server types, `notification-centre`, `server-notifications`, `signed-out-account` and `server-generation-commit` e2e specs, starts under Bun and Node.js. |
| Rollback path | Remove the middleware, the header in `setUserDataMiddleware()`, the marked calls, `fetchSave()` and `sillybunny-signed-out.js`. Keep the change in `setSessionUser()`: without it an old tab writes into another account. |
| Last reviewed | 2026-12-30, notification centre, phase 4 |
| Owner | Notification centre integrator. |

### `src/users.js` - security risks for the Server page

| Field | Value |
| --- | --- |
| File | `src/users.js` [`getSecurityRisks()`] |
| Area | Server settings: notes on protections that are off. |
| Divergence reason | Upstream warns of an open network, missing CSRF protection and accounts without a password in the server console only. |
| Target seam | `src/endpoints/server-admin.js` (`/security-risks`); `refreshSecurityNotes()` in `public/scripts/sillybunny-server-tools.js`. |
| Adapter shape | One exported function beside `verifySecuritySettings()`. It reads the same command-line values and account records, and changes nothing. It stays in this file because the accounts setting is private to it. |
| Protecting tests | `tests/unit/server/security-risks.test.js` (accounts); `tests/unit/server/server-admin-routes.test.js` (no accounts, administrators only); `tests/unit/server/sillybunny-server-tools-branch-switch.test.js` (the notes). |
| Validation | 2026-12-29: unit suite, lint, server types, `notification-centre`, `server-notifications`, `signed-out-account` and `server-generation-commit` e2e specs, starts under Bun and Node.js. |
| Rollback path | Remove the function, the route and the notes. The console warnings stay. |
| Last reviewed | 2026-12-29, notification centre, server messages |
| Owner | Notification centre integrator. |

## Review Checklist
- Does the upstream-origin file contain only adapter wiring and concise comments?
- Does the target seam have a small interface and concentrated implementation?
- Does at least one test protect the divergence?
- Does the rollback path avoid user data changes?
- Does the PR keep upstream sync work separate from fork feature work?
- Did validation name the lifecycle affected: fresh install, restart after update, stale assets, mobile viewport, long chat, streaming, swipe, or settings save?
