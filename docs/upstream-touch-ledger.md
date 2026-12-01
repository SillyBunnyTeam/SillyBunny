# Upstream Touch Ledger

This ledger tracks intentional SillyBunny divergence in upstream-origin files. Its purpose is to keep fork behavior mechanically protected during upstream syncs.

## Rules
- Add or update an entry whenever an upstream-origin file is modified for SillyBunny behavior.
- Keep entries concise and test-backed.
- Do not use the ledger to justify broad inline fork logic. Prefer moving behavior behind a SillyBunny module and keeping upstream-origin files as thin adapters.
- If a seam absorbs the divergence later, update the entry rather than leaving stale notes.

## Entry Template
| Field | Value |
| --- | --- |
| File | `path/to/file.js` |
| Area | Chat lifecycle, mobile shell, preset/API sync, generation lifecycle, extension boot, settings, cache, or other named area. |
| Divergence reason | Why SillyBunny must differ from upstream here. |
| Target seam | The SillyBunny module that should own this behavior, or `none yet` if the seam still needs to be created. |
| Adapter shape | The smallest call or hook that should remain in the upstream-origin file. |
| Protecting tests | Unit/e2e/budget checks that fail if this divergence regresses. |
| Validation | Commands or manual checks used for the latest change. |
| Rollback path | How to revert safely if the divergence breaks upstream compatibility. |
| Last reviewed | Date, issue, PR, or upstream sync reference. |
| Owner | Person or role responsible for keeping the entry current. |

## Active Entries

### `public/script.js`, `public/scripts/reasoning.js`, and `public/index.html` - mobile inline message edit framing and Android Back dismissal
| Field | Value |
| --- | --- |
| File | `public/script.js` (`applyChatMessageResizeAction`, `messageEdit`, `messageEditCancel`, `messageEditDone`, `Escape` keydown focus guard); `public/scripts/reasoning.js` (`.mes_reasoning_edit`, `.mes_reasoning_edit_done`, `.mes_reasoning_edit_cancel`, `.mes_reasoning_delete`); `public/index.html` (cache key bump on `sillybunny-mobile-navigation.css`). |
| Area | Mobile inline message editing, virtual-keyboard scroll framing, and Android Back gesture dismissal. |
| Divergence reason | Upstream's `messageEdit()` focuses `#curEditTextarea` with `preventScroll: true` and runs `restoreChatScroll()` synchronously, on `requestAnimationFrame`, and after 200ms while leaving `#form_sheld` visible above the virtual keyboard. On mobile viewports, the keyboard plus `#form_sheld` shrinks `#chat` enough that the edited message's textarea stays hidden off-screen until manually scrolled, and `chatMessageResizeObserver`'s `PRESERVE_ANCHOR` undoes scroll framing when the textarea height changes. SillyBunny hides the bottom composer while an inline edit is active on mobile, caps edit textarea height against `--sb-shell-available-height`, frames the editor into view across keyboard resizes, wires active editors into Android Back dismissal, and keeps desktop fine-pointer behavior unchanged. |
| Target seam | `public/scripts/sillybunny-mobile-message-edit.js` (`beginInlineMessageEdit`, `endInlineMessageEdit`, `shouldFrameInlineMessageEditor`) and `public/scripts/sillybunny-android-bridge.js` (`resolveTopmostBackTarget`, `INLINE_EDIT_BACK_DISMISS_SYMBOL`). |
| Adapter shape | Thin `// SillyBunny:`-marked calls in `public/script.js` and `public/scripts/reasoning.js`: yield `chatMessageResizeObserver` anchor restoration for the actively edited block on mobile, replace `messageEdit`'s mobile `restoreChatScroll()` snap-back with `beginInlineMessageEdit(...)` / `endInlineMessageEdit('roleplay')` (carrying the dirty-discard / auto-save Android Back dismiss handler), guard `Escape`'s `#send_textarea` refocus behind `!avoidsAutoTextFocus()`, and mirror `beginInlineMessageEdit` / `endInlineMessageEdit` around `.reasoning_edit_textarea`. Desktop fine-pointer editing stays unchanged. |
| Protecting tests | `tests/unit/sillybunny-mobile-message-edit.test.js`; `tests/android-host-bridge.test.js`; `tests/mobile-message-edit.e2e.js`; `tests/chat-scroll-regressions.e2e.js`; `tests/mobile-css-budgets.test.js`; `tests/audit-design-rules.test.js`; `tests/css-has-scope.test.js`. |
| Validation | 2026-12-01: root and `tests/` lint, `npm run check:frontend-budgets`, full Jest unit suite (`npm run test:unit`), `tests/mobile-message-edit.e2e.js`, and affected Chromium E2E specs against an isolated server. |
| Rollback path | Remove the marked `sillybunny-mobile-message-edit.js` imports and calls in `public/script.js` and `public/scripts/reasoning.js` (restoring `restoreChatScroll()` on mobile, the unconditional `applyChatMessageResizeAction` path, and the unguarded `Escape` focus call), revert the editor wiring in `public/scripts/sillybunny-conversation/generation.js`, remove Priority 9 (`inline-message-edit`) and the `#sheld` edit attribute observation in `public/scripts/sillybunny-android-bridge.js`, delete the mobile edit rules in `public/css/sillybunny-mobile-navigation.css` and `public/css/sillybunny-conversation.css`, delete `public/scripts/sillybunny-mobile-message-edit.js`, `tests/unit/sillybunny-mobile-message-edit.test.js`, and `tests/mobile-message-edit.e2e.js`, and drop the new test in `tests/android-host-bridge.test.js`. No saved user data changes. |
| Last reviewed | 2026-12-01, PR #918 (`feat/android-apk`). |
| Owner | UI shell and mobile integrator. |

### `public/script.js`, `public/scripts/popup.js`, `public/scripts/PromptManager.js`, `public/scripts/swipe-picker.js`, `public/scripts/power-user.js`, and `public/scripts/system-messages.js` - coarse-pointer manual text focus
| Field | Value |
| --- | --- |
| File | `public/script.js` (`getChat`, `getTemporaryChat`, `displayPastChats`, `callPopup`, `initCharacterSearch`, `#send_but`/composer action click handler); `public/scripts/popup.js` (custom input `[autofocus]`, `show()`/`closeListener` `showModalWithoutTextAutoFocus`, `setAutoFocus`, `popup.lastFocus` restore); `public/scripts/PromptManager.js` (delayed textarea focus); `public/scripts/swipe-picker.js` (`swipeIdInput` focus and `[autofocus]`); `public/scripts/power-user.js` (`#custom_css_ai_instruction` focus); `public/scripts/system-messages.js` (slash-command and macro browser search focus). |
| Area | Mobile and coarse-pointer virtual-keyboard focus management during screen, tab, dialog, and chat transitions. |
| Divergence reason | Upstream programmatically focuses text inputs and sets native `autofocus` attributes when opening dialogs, popups, chats, and search or editor panes. On coarse-pointer devices and Android WebView (`adjustResize`), those programmatic focus calls open the virtual keyboard mid-transition without a user tap and jolt the viewport. SillyBunny skips automatic text-entry focus on coarse pointers while preserving manual field taps and desktop fine-pointer keyboard auto-focus. |
| Target seam | `public/scripts/sillybunny-editor/touch-focus.js` (`avoidsAutoTextFocus`, `shouldSkipAutoFocus`, `showModalWithoutTextAutoFocus`, `blurActiveTextEntry`). |
| Adapter shape | Each upstream auto-focus site imports the thin guard from `touch-focus.js` and skips automatic text-entry focus (or runs `showModalWithoutTextAutoFocus` in `popup.js`) only when `avoidsAutoTextFocus()` is true, keeping desktop fine-pointer behavior unchanged. Every hunk is marked `// SillyBunny:`. |
| Protecting tests | `tests/unit/sillybunny-touch-focus.test.js`; `tests/unit/sillybunny-picker.test.js`; `tests/unit/sillybunny-dialog.test.js`; `tests/temporary-chat-navigation.test.js`; `tests/temporary-chat-seams.test.js`; `tests/mobile-touch-autofocus.e2e.js`; `tests/character-folders.e2e.js`; `tests/colour-picker-dismissal.e2e.js`; `tests/roleplay-composer-visibility.e2e.js`; `tests/swipe-picker.e2e.js`. |
| Validation | 2026-11-30: root and `tests/` lint, `npm run check:frontend-budgets`, focused Jest unit suites (8 suites, 299 passed), `tests/mobile-touch-autofocus.e2e.js` (3/3 passed on 390x844 touch and 1440x900 desktop), and affected Chromium E2E specs against an isolated server. |
| Rollback path | Remove the marked `touch-focus.js` imports and guards in `public/script.js`, `public/scripts/popup.js`, `public/scripts/PromptManager.js`, `public/scripts/swipe-picker.js`, `public/scripts/power-user.js`, and `public/scripts/system-messages.js` (restoring direct `showModal()`, `autofocus`, and `.focus()`/`.trigger('focus')` calls), revert the touch-focus assertions in `tests/temporary-chat-navigation.test.js` and `tests/character-folders.e2e.js`, and drop `tests/mobile-touch-autofocus.e2e.js`. No saved user data changes. |
| Last reviewed | 2026-11-30, PR #918 (`feat/android-apk`). |
| Owner | UI shell and mobile integrator. |

### `public/style.css`, `public/scripts/dynamic-styles.js` and `public/index.html` - Settings style-recalc diet and batched dynamic focus styles
| Field | Value |
| --- | --- |
| File | `public/style.css` (removed `:root { interpolate-size: allow-keywords }` and replaced the two `body:has(.drawer-content...)` selectors with `body.sb-drawer-maximized #top-settings-holder` / `body.sb-drawer-open #top-settings-holder`, each marked `SillyBunny:`); `public/scripts/dynamic-styles.js` (deferred initial scan to idle / first `Tab`, coalesced stylesheet scans into batched `<style>` `textContent` writes, skipped hover-free icon/webfont sheets with `data-sb-source-href` awareness, narrowed `<head>` observer to `subtree: false`, marked `SillyBunny:`); `public/index.html` (cache key bumps only for modified stylesheets). |
| Area | Settings style recalculation, CSS `:has()` scope, and startup/lazy stylesheet focus-mirror batching. |
| Divergence reason | Document-wide `body:has(...)` selectors and global `:root { interpolate-size: allow-keywords }` trigger full-document style invalidation when drawers or settings open, and `dynamic-styles.js` eagerly scans every stylesheet with per-rule `insertRule()` writes during boot. SillyBunny replaces the document-wide `:has()` selectors with observer-managed body classes and defers/batches `:focus-visible` stylesheet generation to idle or first keyboard navigation. |
| Target seam | `bindBodyStateClassObservers()` in `public/scripts/sillybunny-tabs.js` (owns `body.sb-drawer-maximized`, `body.sb-drawer-open`, `body.sb-slide-toggle-shown`); batched `:focus-visible` writer in `public/scripts/dynamic-styles.js`. |
| Adapter shape | Two marked rules in `public/style.css`; deferred/batched flush pipeline inside `public/scripts/dynamic-styles.js` preserving `initDynamicStyles()`, `loadStylesheetAsync()`, `prefetchAsset()`, and `#dynamic-styles` / `#dynamic-extension-styles` `<style>` outputs. |
| Protecting tests | `tests/css-has-scope.test.js`; `tests/unit/perf-css-diet.test.js`; `tests/unit/perf-shell-css-and-large-lists.test.js`; `tests/sillybunny-backend-settings.e2e.js`. |
| Validation | 2026-11-26: root and tests lint, frontend budgets/contracts/design-rules, and Jest unit suites (`css-has-scope`, `perf-css-diet`, `perf-large-lists`, `perf-shell-css-and-large-lists`, and related shell/editor/CSS suites). |
| Rollback path | Restore the two `body:has(...)` rules and `:root { interpolate-size: allow-keywords }` in `public/style.css`, revert the marked batching/deferral blocks in `public/scripts/dynamic-styles.js`, relax `DOCUMENT_WIDE_HAS_ALLOWED` in `tests/css-has-scope.test.js`, and remove `tests/unit/perf-css-diet.test.js`. No saved user data changes. |
| Last reviewed | 2026-11-26, PR #1035 (Performance Optimization Series: PR 7). |
| Owner | UI shell and performance integrator. |

### `public/script.js` and `public/scripts/bookmarks.js` - shared chat-list cache invalidation signal
| Field | Value |
| --- | --- |
| File | `public/script.js` (`importCharacterChat` dispatches `window` event `sb:chat-list-mutated` when imported chats succeed); `public/scripts/bookmarks.js` (`createBranch` and `createNewBookmark` dispatch `sb:chat-list-mutated` when a branch or checkpoint chat file is written). |
| Area | Shared chat-file list cache invalidation across Recent Chats sidebar and bottom chat picker. |
| Divergence reason | Upstream's `importCharacterChat`, `createBranch`, and `createNewBookmark` write new chat files without emitting `CHAT_CREATED` or switching chats. SillyBunny caches per-context chat file listings in `sillybunny-tabs.js` to eliminate redundant `/api/chats` POST storms, so those three file-creating paths emit `sb:chat-list-mutated` to invalidate the cache immediately. |
| Target seam | `bindChatFilesCacheInvalidation()` / `sbChatFilesCache` in `public/scripts/sillybunny-tabs.js`. |
| Adapter shape | One marked `CustomEvent('sb:chat-list-mutated')` dispatch after each file-creating path (`importCharacterChat`, `createBranch`, `createNewBookmark`) that does not emit `CHAT_CREATED` or switch chats; existing upstream return values and `eventSource` events are unchanged. |
| Protecting tests | `tests/unit/perf-shell-css-and-large-lists.test.js`. |
| Validation | 2026-11-26: root and tests lint, Jest unit suites (`perf-shell-css-and-large-lists.test.js`). |
| Rollback path | Delete the three marked `window.dispatchEvent(new CustomEvent('sb:chat-list-mutated', ...))` calls in `public/script.js` and `public/scripts/bookmarks.js` along with the matching listeners in `public/scripts/sillybunny-tabs.js`. No saved user data changes. |
| Last reviewed | 2026-11-26, PR #1035 (Performance Optimization Series: PR 7). |

### Shared `ViewportCoordinator` subscription in `browser-fixes.js` and `power-user.js`
| Field | Value |
| --- | --- |
| File | `public/scripts/browser-fixes.js`; `public/scripts/power-user.js`. |
| Area | Mobile and desktop viewport resize, visualViewport scroll/resize and orientationchange handling. |
| Divergence reason | Upstream registers separate `window` and `visualViewport` resize/scroll listeners across modules, which repeats layout reads on every viewport event. SillyBunny funnels viewport listeners through one single-rAF `ViewportCoordinator` with `>= 1px` delta flags. The `documentElement.style.position = 'fixed'` re-layout of `browser-fixes.js` is kept and runs on the same events as before, one frame later because the coordinator batches them. |
| Target seam | `public/scripts/viewport-coordinator.js` (`subscribeViewport`) and `public/scripts/moving-ui-viewport.js` (`subscribeMovingUIViewport`). |
| Adapter shape | Routes the `browser-fixes.js` viewport and orientation listeners through `subscribeViewport()` (the fixed-position re-layout and its edit-focus guard are unchanged; a rotation still forces it) and replaces `$(window).on('resize', ...)` in `power-user.js` with `subscribeMovingUIViewport()`, each marked `SillyBunny:`. |
| Protecting tests | `tests/perf-viewport-template-tabs-split.test.js`; `tests/browser-fixes-viewport.test.js`; `tests/mobile-shell-lifecycle-wiring.test.js`; `tests/mobile-keyboard-focused-input-scroll.test.js`; `tests/mobile-shell-lifecycle-viewport-sync.test.js`; `tests/moving-ui-viewport.test.js`. |
| Validation | 2026-11-26: root and tests lint, frontend budgets, frontend contracts, design rules, and focused Jest suites (PR #1043). |
| Rollback path | Revert the marked `subscribeViewport` / `subscribeMovingUIViewport` hunks in `public/scripts/browser-fixes.js` and `public/scripts/power-user.js` (and the SillyBunny-owned subscribers in `mobile-shell-lifecycle`, `chat-render-lifecycle/mobile-viewport.js`, `moving-ui-viewport.js`, and `sillybunny-tabs.js`) and remove `public/scripts/viewport-coordinator.js`. No saved user data changes. |
| Last reviewed | 2026-11-26, PR #1043 (large lists, viewport coordinator, tabs split). |
| Owner | UI shell and performance integrator. |

### `public/scripts/backgrounds.js` - O(1) background indexes and keyed thumbnail reconciliation
| Field | Value |
| --- | --- |
| File | `public/scripts/backgrounds.js`. |
| Area | System and chat background gallery lookup, highlight tracking, folder thumbnails and re-sort rendering. |
| Divergence reason | Upstream tears down and rebuilds every background tile via jQuery `.clone()` and scans the images array linearly on each lookup, causing noticeable jank with large background libraries. SillyBunny maintains O(1) `Map` indexes and reconciles existing DOM tiles in place with `DocumentFragment` batching and lazy folder thumbnails. |
| Target seam | `public/scripts/sillybunny-background-gallery.js` (`buildBackgroundImageMap`, `reconcileBackgroundGrid`). |
| Adapter shape | Maintains `Map` indexes (`systemBackgroundsByFilename`, `systemBackgroundsByUrl`, `thumbnailsByUrl`), reconciles flat thumbnail lists by filename via `DocumentFragment` without jQuery `.clone()` or full DOM teardown, sets `loading="lazy" decoding="async"` on Folder Manager thumbnails, and exposes `getImageMap` / `getImageByUrl` gallery hooks, each marked `SillyBunny:`. |
| Protecting tests | `tests/perf-large-lists-virtualization.test.js`; `tests/unit/sillybunny-background-sections.test.js`. |
| Validation | 2026-11-26: root and tests lint, frontend budgets, frontend contracts, design rules, and focused Jest suites (PR #1043). |
| Rollback path | Revert the marked `SillyBunny:` `Map` index and keyed reconciliation hunks in `public/scripts/backgrounds.js` (and matching gallery hook consumers in `public/scripts/sillybunny-background-gallery.js`). All indexes are in-memory only and no background files or metadata change. |
| Last reviewed | 2026-11-26, PR #1043 (large lists, viewport coordinator, tabs split). |
| Owner | UI shell and performance integrator. |

### Extension row action overflow adapter
| Field | Value |
| --- | --- |
| File | `public/css/extensions-panel.css` |
| Area | Extensions manager row layout and action overflow. |
| Divergence reason | Upstream renders every extension action as an inline button, so rows with many actions crowd out the title on narrow screens. SillyBunny keeps the actions at the row end and moves the ones that do not fit into one overflow menu. |
| Target seam | `public/scripts/sillybunny-extension-actions.js`. |
| Adapter shape | Keep upstream action buttons and delegated handlers in the row; the owned adapter measures the row, hides crowded inline controls, and exposes their existing clicks through one shared action menu. Since 2026-11-17 (UI polish sweep, task 10.2): one marked rule gives the assets connect glyph (`.sb-assets-section #assets-connect-button.redOverlayGlow`) the `--sb-warning-fg` ink at full opacity, because the extension's own `#800` at 80% was under 2:1 on the entry row. |
| Protecting tests | `tests/extensions-row-actions.e2e.js`; `tests/extensions-discover.test.js`; `tests/extensions-disable.test.js`; `tests/extensions-bundled-third-party.test.js`.; the `settings.customize.extensions` surface of `tests/audit/surface-audit.e2e.js`. |
| Validation | 2026-10-24: root/tests lint, extension unit specs, `git diff --check`, and Chromium E2E at 1440×900 and 390×844. |
| Rollback path | Delete the marked rules in `public/css/extensions-panel.css` that keep actions trailing, limit title width and hide the transport buttons. Remove the `import './sillybunny-extension-actions.js'` line from `public/scripts/sillybunny-tabs.js`. The upstream buttons and handlers stay in each row, so no data changes. Then drop `tests/extensions-row-actions.e2e.js`. |
| Last reviewed | 2026-11-17, UI polish sweep (task 10.2). |
| Owner | UI overhaul integrator. |

### Extensions manager Window adapter
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js`; `public/css/extensions-panel.css` |
| Area | Extensions manager Window header, preference groups and extension rows. |
| Divergence reason | Upstream shows the Extensions manager as a full-screen popup with a sticky toolbar of loose buttons. SillyBunny shows it in the shared Window, with the toolbar actions in header menus and each extension as a preference row, so it scrolls and fits phones like every other pop-out. |
| Target seam | `public/scripts/sillybunny-editor/adapters/extensions-manager-dialog.js` and `public/css/sillybunny-extensions-manager.css`; shared Window frame, action menus and preference rows. |
| Adapter shape | Preserve the upstream update, sort, bulk-toggle, restore, extension-row and status handlers; move their existing controls into shared header menus and group suffixes without replacing source nodes. Load manager-only layout rules after the user opens the Window, and release row observers when the Window closes. |
| Protecting tests | `tests/window-tools-dialogs.e2e.js`; `tests/extensions-row-actions.e2e.js`; `tests/extensions-discover.test.js`; `tests/extensions-disable.test.js`; `tests/extensions-bundled-third-party.test.js`; `tests/utility-dialog-first-paint.e2e.js`. |
| Validation | Root/tests lint, frontend budget check, diff check, and Chromium E2E at 1440×900 and 390×844. |
| Rollback path | In `public/scripts/extensions.js`, remove the dynamic import of `extensions-manager-dialog.js`, the `adaptExtensionsManager()` call and the `tier: 'window'` and `size: 'fill'` options. Restore the `extensions_toolbar` block and the `sb-popup-fullscreen` class from `git show db00f583e:public/scripts/extensions.js`. Delete `sillybunny-extensions-manager.css`, the marked manager rules in `extensions-panel.css` and `extensions-manager-dialog.js`. Then drop the Extensions manager cases in `tests/window-tools-dialogs.e2e.js`. |
| Last reviewed | 2026-11-05, PR #870 (opening layout). |
| Owner | UI overhaul integrator. |

### `public/scripts/power-user.js` and `public/index.html` - character editor Quick Edit and Spoiler Free Mode
| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` (`applyCharacterEditorQuickEdit` and `applyCharacterEditorSpoilerFree` toggle one class each on `#form_create`; the Customize checkbox `#spoiler_free_mode` writes only upstream's `power_user.spoiler_free_mode`; the migration from `spoiler_free_mode` into `characterEditorQuickEdit` is removed); `public/index.html` (the reveal row `#sb_character_spoiler_reveal` in the character editor). |
| Area | The character editor's Quick Edit view (Essentials, Character Fields, the first message and Metadata) and upstream's Spoiler Free Mode (Character Fields, Advanced Fields and Greetings hidden behind a Show Definitions row, for the open character only). |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/css/sillybunny-character-editor.css` (the two classes' hidden sets); `createDefinitionsReveal()` in `public/scripts/sillybunny-editor/rows.js`; `public/scripts/sillybunny-character-editor.js` (the toolbar toggle and the reveal reset). |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 5.8): the two class toggles and the checkbox handler in `power-user.js`, and one marked reveal row in `index.html`. Upstream's `spoiler_free_mode` key keeps its meaning; no new stored key. |
| Protecting tests | `tests/character-editor-quick-edit.test.js`; `tests/unit/sillybunny-definitions-reveal.test.js`; `tests/character-editor-modes.e2e.js`; `tests/frontend-performance.e2e.js` (the reveal lives in an existing module, so the startup count holds). |
| Validation | 2026-11-17: root and tests lint, the full unit run, budgets, contracts and design rules, `tests/character-editor-modes.e2e.js` at 1440x900 and 390x844, the coder's related run (44 tests) and the merge's (`e2e-related --since 50619e454`). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-17, UI polish sweep (task 5.8). |
| Owner | `TODO(copy)` |

### `public/index.html` - character editor Group-only greetings expander
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Character editor, the Group-only greetings expander. |
| Divergence reason | `TODO(copy)` |
| Target seam | `adoptExpanderRow` in `public/scripts/sillybunny-editor/rows.js` (called from `_bindGreetingExpanders` in `public/scripts/sillybunny-character-editor.js`) and the `.ds-row-expander*` rules in `public/css/sillybunny-tabs.css`. |
| Adapter shape | The block `#sb_character_group_greetings` is the shared expander row markup: a header row with a toggle button and an arrow, and content that is `hidden` while closed, in place of `details` and `summary`. Its id, the count badge and the greeting list inside are kept; a `SillyBunny:` comment marks it. |
| Protecting tests | `tests/unit/sillybunny-editor-rows.test.js`; `tests/foundation/shared-ui.e2e.js`; `tests/character-editor-rendering.e2e.js`; `tests/helpers/surfaces/editor.js` (the group greetings state). |
| Validation | 2026-11-13: root and tests lint, the full unit run, the foundation config, the e2e specs that name the changed classes. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-13, UI polish sweep (task 2.13). |
| Owner | `TODO(copy)` |

### `public/script.js` - keyboard moves for upstream sortable lists
| Field | Value |
| --- | --- |
| File | `public/script.js` |
| Area | Keyboard moves for the jQuery UI sortable lists of upstream code. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-editor/reorder-menu.js` (`adoptUpstreamSortables`, `attachSortableKeys`). |
| Adapter shape | One import and one `adoptUpstreamSortables()` call after `batchSortableHandleClasses()` in `firstLoadInit`, both marked `SillyBunny:`. The seam wraps the sortable widget's `_create` and attaches Alt+Arrow moves to the lists named in `UPSTREAM_SORTABLES`; each list's own `stop` handler saves, so no list file changes. |
| Protecting tests | `tests/unit/sillybunny-sortable-keys.test.js`; `tests/sortable-keys.e2e.js`; `tests/frontend-performance.e2e.js`. |
| Validation | 2026-11-13: root and tests lint, the full unit run, `sortable-keys.e2e.js`, `frontend-performance.e2e.js`, the specs that create the lists. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-13, UI polish sweep (task 2.7). |
| Owner | `TODO(copy)` |

### Shared header icon-button markup
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Character and group editor header controls. |
| Divergence reason | Upstream editor header controls carry their own hover and pressed styling, so they differ from the list and settings headers. SillyBunny adds one shared class so every visible header icon button looks and responds the same. |
| Target seam | `public/css/sillybunny-editor-shell.css`; shared header-icon-button class. |
| Adapter shape | Preserve existing IDs, handlers, transport nodes and icon geometry; add the shared state class to visible editor header controls. Since 2026-11-13 (UI polish sweep, task 2.11) the character and group editor headers follow the shared editor header order: Back is a chevron; the item menu (⋮) sits in the header before Cancel; Cancel is an icon with an `.sb-editor-action__label`; the Back and ⋮ `title` attributes are removed, and `sillybunny-editor/chrome.js` sets their tooltips. A `SillyBunny:` comment before the character Back button marks it. The item menu's accessible name is "Character Actions" and "Group Actions" (2026-11-14, worded with the user), and the chrome sets the same tooltip. Since 2026-11-15 (task 5.3) the editor title spans also carry `sb-dialog__title`, the pencil is `sb-editor-pencil`, and the group Members heading's help link and pop-out button carry `sb-header-icon-button`. |
| Protecting tests | `tests/header-icon-button-parity.e2e.js`; `tests/character-list.e2e.js`; `tests/world-info-editor.e2e.js`; `tests/unit/sillybunny-editor-chrome-navigation.test.js`; `tests/character-editor-rendering.e2e.js`. `tests/audit/surface-audit.e2e.js` (parity check) (`header.editor.*`). |
| Validation | 2026-10-24: root/tests lint, header parity E2E in both bundled themes, and `git diff --check`. 2026-11-13: root and tests lint, the full unit run, the e2e specs that name the editor header. 2026-11-15: lint, the full unit run, the related e2e specs, parity, axe and registry smoke of the editor surfaces. |
| Rollback path | Remove the `sb-header-icon-button` class from the character and group editor header controls in `public/index.html`. Leave its rules in `public/css/sillybunny-editor-shell.css`, because list and settings headers use them too. IDs, handlers and icons do not change. Then drop `tests/header-icon-button-parity.e2e.js`. |
| Last reviewed | 2026-11-15, UI polish sweep (task 5.3). |
| Owner | UI overhaul integrator. |

### Dialog frame surface and layer adjustments
| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js`; `public/scripts/extensions/regex/index.js`; `public/scripts/extensions/stable-diffusion/index.js`; `public/scripts/extensions/expressions/index.js`. |
| Area | View-surface document windows and Visual Novel sprite layering. |
| Divergence reason | A maximized text editor, the expanded Regex output and the ComfyUI workflow are documents, so their Window body needs the View surface instead of the form surface. Upstream gives Visual Novel sprites a bare layer index as z-index, which hides them behind the chat once the shared layer ladder exists. |
| Target seam | The `sb-document` surface check in `public/scripts/sillybunny-editor/popup-frame.js` and the `--sb-z-sprites` layer token in `public/css/sillybunny-theme.css`. |
| Adapter shape | Mark the maximized editor, the expanded Regex output and the ComfyUI workflow editor with `sb-document`; retain source controls and handlers. Put expression sprites on the sprite layer so they stay above chat and below zoomed avatars. |
| Protecting tests | `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`; `tests/window-media-dialogs.e2e.js`; `tests/window-dialogs.e2e.js`; `tests/libadwaita-surface-layers-css.test.js`. |
| Validation | 2026-10-24: root and tests lint; full unit suite; dialog-tier, popup-scroll, side-panel-adapters, tag-manager, and swipe-picker Chromium E2E on port 4457. |
| Rollback path | Remove the `sb-document` class additions in `chats.js`, `regex/index.js` and `stable-diffusion/index.js`, so those windows use the default form surface. In `visualNovelUpdateLayers()` in `expressions/index.js`, put back `element.css('z-index', layerIndex)`. The layer token can stay in the theme. |
| Last reviewed | 2026-10-27, PR #870 (paths, markers and unit tests re-checked). |
| Owner | UI overhaul integrator. |

### Account windows and profile presentation
| Field | Value |
| --- | --- |
| File | `public/scripts/user.js`; `public/scripts/templates/userProfile.html`; `public/scripts/templates/admin.html`; `public/scripts/templates/snapshotsView.html`; `public/css/accounts.css`. |
| Area | Account profile, administrator user list and settings snapshots. |
| Divergence reason | Upstream shows the account profile, administrator panel and settings snapshots as loose popup markup with buttons in a row. SillyBunny shows the profile in a content-sized Dialog and the user and snapshot lists as shared Window rows, so the actions fit on phones and match the other windows. |
| Target seam | `public/scripts/sillybunny-editor/adapters/window-content-dialogs.js`; shared dialog frame, rows and action menu. |
| Adapter shape | Preserve source nodes, IDs, classes, request handlers and confirmation results; present profile properties in a content-sized Dialog, user and snapshot collections in shared Window rows, and expose existing administrator actions through the row overflow menu. Load the user and snapshot lists before `callGenericPopup()`, so these content-sized Windows open at their final height. `openAdminPanel()` also waits for the entity list sheet (`loadAdminPanelStyles()` in the adapter), which styles the user rows and which no other surface loads for this panel; a failed load still opens the Window. |
| Protecting tests | `tests/unit/window-content-dialogs.test.js`; `tests/unit/admin-panel-styles.test.js`; `tests/window-content-dialogs.e2e.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`; `tests/window-dialogs.e2e.js`; `tests/dialog-opening-layout.e2e.js`; `tests/utility-dialog-first-paint.e2e.js`. |
| Validation | 2026-10-25: focused unit and Chromium account-window E2E at 1440×900, 390×844 and 844×390. 2026-11-04: `tests/window-content-dialogs.e2e.js` and the Account, Admin and Snapshots checks in `tests/dialog-opening-layout.e2e.js` pass in Chromium at 1440×900 and 390×844. |
| Rollback path | In `public/scripts/user.js`, remove the `accountProfileOptions()`, `adminPanelOptions()` and `snapshotsOptions()` spreads and the `tier: 'window'` option that goes with them, and move the `renderUsers()` and `renderSnapshots()` calls back after `callGenericPopup()`, and drop the `loadAdminPanelStyles()` import and its entry in the `Promise.all` of `openAdminPanel()`. Revert the marked hunks in `admin.html`, `snapshotsView.html` and `accounts.css`. In `userProfile.html`, revert only the layout changes and keep the removal of the two popup buttons that the Data & Security Export entry needs. Then drop the account cases in `tests/unit/window-content-dialogs.test.js` and `tests/window-content-dialogs.e2e.js`. |
| Last reviewed | 2026-11-28, PR #1033 (the Admin Window waits for the entity list sheet). |
| Owner | UI overhaul integrator. |

### Swipe Selection Window
| Field | Value |
| --- | --- |
| File | `public/scripts/swipe-picker.js`. |
| Area | Swipe selection and swipe actions. |
| Divergence reason | Upstream builds its own header and restyles the close button inside the popup, which does not resize or scroll well on phones. SillyBunny hands the title, Close and mobile sheet to the shared Window, and confirms swipe deletion with the shared Cancel-first Alert. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js`; shared destructive Alert in `public/scripts/sillybunny-editor/dialog.js`. |
| Adapter shape | Keep swipe data, IDs, selection, branch/copy/delete handlers, preview expansion, input bounds, and swipe result semantics; request the shared Window tier and use the shared Alert for the existing preference-gated delete confirmation. Give the cloned div controls and rows button roles and keyboard activation that run the same click paths. The footer label, and the focus and selection of the index field, are set in `onOpening`. It calls `contentChanged()` so that the list has its final height, then scrolls to the current swipe and divides the scroll distance by the opening scale, so the first frame already shows the current swipe. Since 2026-11-17 (UI polish sweep, task 9.5b): each row ends in one ⋮ button that opens the shared action menu (Expand/Collapse; Copy and Create Branch; Delete Swipe alone, in Destructive Red, left out when the swipe cannot be deleted); the four upstream row controls stay in the row, hidden (`data-sb-forwarded`), and the menu clicks them; Shift+F10 and the Menu key on a row open it. Since 2026-11-17 (task 9.5c): the row is a plain container, not a `role=button`; its activating area is a `button.swipe_picker_select` (the first child, `aria-label="#N"`, `aria-describedby` pointing at the row's preview, id `swipe_picker_preview_<messageId>_<index>`, covering the row), a sibling of the ⋮ button, so no control nests inside another; click, Enter and Space on it select the swipe and commit it when it can be jumped to, and Shift+F10 and the Menu key on it open the row menu. Since 2026-11-18 (UI polish sweep, task 14.6i, F-153): each row is a shared entity row built on the cloned chat-file block (title, details subtitle and preview in `ds-entity-row__text`, the ⋮ as the suffix), keeping the ids, `file_name`, `data-swipe-id` and the select button, with the upstream controls in a hidden store; the picker loads the entity list sheet first, and `is-selected` with `aria-current` mark the selected row. Since 2026-11-19 (task 14.6p, F-360): the rows are one Tab stop with the arrow keys through `bindListFocus()` (`public/scripts/sillybunny-editor/list-focus.js`). Since 2026-11-19 (task 14.6r, F-368): the row carries `not_focusable`, so `keyboard.js` gives it no `tabindex`, and the select button is the row's one Tab stop. |
| Protecting tests | `tests/swipe-picker.e2e.js` (including `with motion on`); `tests/libadwaita-swipe-styling.test.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`; `tests/sillybunny-overlays.e2e.js`; `tests/utility-dialog-first-paint.e2e.js`. `tests/list-keyboard.e2e.js`; `tests/audit/list-keyboard.e2e.js`. `tests/audit/list-keyboard-followups.e2e.js`. |
| Validation | 2026-10-24: root/tests lint; full Jest (437 suites, 6,634 passed, 2 skipped); frontend budgets; diff check; Swipe Picker E2E at 1440×900 and 390×844 (2/2, including 52-row scrolling, current marker, copy, branch save interception, destructive Alert safety, Go navigation and Escape); AddSwipeNoReload + dialog tiers + Popup scroll + conversation message actions Chromium (27/27). 2026-11-04: `tests/swipe-picker.e2e.js`, including the `with motion on` opening check, passes in Chromium at 1440×900 and 390×844. |
| Rollback path | In `public/scripts/swipe-picker.js`, restore the in-body `Swipe Selection` header and the restyled close button, restore the original `okButton` value that shows Go only when `canJumpToSwipe` is true, and drop `tier`, `title` and `customButtons` from the `Popup` options. Put the `callGenericPopup()` delete confirmation back in place of `openAlert()` and remove the `openAlert` import. Remove the button roles and key handlers if keyboard support is dropped too. Rename `onOpening` to `onOpen`, remove the `contentChanged()` call and remove the `scale` division in `scrollToSelectedSwipe()`. Then update `tests/swipe-picker.e2e.js` and `tests/libadwaita-swipe-styling.test.js`. |
| Last reviewed | 2026-11-19, UI polish sweep (tasks 14.6p and 14.6r). |
| Owner | UI overhaul integrator. |

### The remaining built-in extensions - settings rows, the Quick Reply set controls and the regex editor
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/regex/index.js`, `public/scripts/extensions/regex/dropdown.html`, `public/scripts/extensions/regex/style.css` (the editor adapter loads on editor open; the Presets bar's gap; the toolbar's label-only buttons); `public/scripts/extensions/quick-reply/src/QuickReply.js`, `src/QuickReplySet.js`, `src/QuickReplySetLink.js`, `src/ui/SettingsUi.js`, `style.css`, `html/settings.html` (quick replies and set links as entity rows, the set select's six actions in one ⋮ menu that runs the hidden buttons, list roles); `public/scripts/extensions/memory/index.js` (the Summarize sliders and the Prompt builder toggle row); `public/scripts/extensions/stable-diffusion/index.js` and `style.css` (the swap button as a button row, the style select titled Preset); `public/scripts/extensions/tts/style.css`; `public/css/extensions-panel.css` (the nested-row geometry and `.failure`'s warning ink, scoped to the Extensions page). `public/index.html` changes a cache key only. |
| Area | Built-in extension settings not reached by 10.1a, the Quick Reply set controls, and the Regex editor's body. |
| Divergence reason | `TODO(copy)` |
| Target seam | The extension pass of `public/scripts/sillybunny-settings-presentation.js` (labelled text areas as text-area fields, ranges as slider rows, side hints as captions, TTS provider forms adopted); `adoptSummarizeSettings`, `adoptQuickReplyRow` and `adoptImageGenerationSettings` in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`; `adaptRegexEditor` in `public/scripts/extensions/regex/sillybunny-editor.js`; `optionLabel()` in `public/scripts/sillybunny-editor/select-row.js` (option brackets dropped in the display). |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 10.1c): the adapters move upstream nodes into shared rows and boxed groups and keep every id and handler; the regex editor keeps Cancel and Save in its header; marked one-line calls and rules in the files above. |
| Protecting tests | `tests/unit/extension-rest-adapters.test.js`; `tests/unit/sillybunny-extension-settings.test.js`; `tests/window-dialogs.e2e.js`; the settings inventory (`qr_container`, `sd_container` and the other extension sections); the audit surfaces `list.quick-replies`, `list.regex-scripts`, `editor.regex`, `editor.quick-reply`, `settings.customize.extensions`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, `frontend-performance.e2e.js` (startup at 863), the coder's related run (296 tests), the five audit surfaces, the extensions inventory and `window-dialogs.e2e.js` on the merge. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 10.1c). |
| Owner | `TODO(copy)` |

### The Regex, Quick Reply, Summarize and Vector Storage extensions - settings rows and script rows
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/regex/index.js` (`loadRegexScripts` hands each script row to the entity-row adapter; one import and two calls, marked); `public/scripts/extensions/regex/style.css` (the script row styling the adapter replaces is deleted; the remaining overrides marked); `public/scripts/extensions/regex/editor.html` (checkbox labels in sentence case, `data-i18n` keys unchanged); `public/scripts/extensions/quick-reply/html/qrEditor.html` (row titles in header capitalisation, keys unchanged); `public/scripts/extensions/memory/index.js` and `public/scripts/extensions/vectors/index.js` (one call each to `adoptPositionRadios`, marked); `public/scripts/extensions/vectors/settings.html` (the `vectors_score_threshold` label typo). `public/index.html` changes a cache key only. |
| Area | Built-in extension settings: Regex script rows, Quick Reply's apply-at-once options, the Summarize and Vector Storage injection positions. |
| Divergence reason | `TODO(copy)` |
| Target seam | The entity-row and position-radio adapters in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`; the extension pass of `public/scripts/sillybunny-settings-presentation.js` (it skips `.regex-script-label` and takes a trailing `small` in a title as the subtitle); one tab stop per sortable list in `public/scripts/sillybunny-editor/reorder-menu.js`. |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 10.1a): a Regex script row is a shared entity row (grip, name, switch, ⋮ menu whose items click the template's hidden buttons, so every id and handler runs); the injection-position radios are select rows whose radios stay hidden as the saved state, with depth and role as rows of their own. |
| Protecting tests | `tests/unit/extension-row-adapters.test.js`; `tests/unit/quick-reply-editor.test.js`; `tests/sortable-keys.e2e.js`; `tests/window-dialogs.e2e.js`; the audit surfaces `list.regex-scripts`, `list.quick-replies`, `editor.quick-reply`, `editor.regex`; the settings inventory sections `qr_container`, `summarize_container`, `vectors_container`. |
| Validation | 2026-11-17: root and tests lint, the full unit run, budgets, contracts and design rules, `frontend-performance.e2e.js` (startup at 863), the coder's related runs and the merge's (`e2e-related --since f1d500152`), the four audit surfaces and the extensions inventory. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-17, UI polish sweep (task 10.1a). |
| Owner | `TODO(copy)` |

### `public/script.js` and `public/style.css` - toasts
| Field | Value |
| --- | --- |
| File | `public/script.js` (`toastr.options`: `timeOut` and `extendedTimeOut` 5000, fades of 300ms; the `toastr.subscribe` handler holds a toast while it is pressed on touch and starts its timer again when focus leaves it, both through toastr's own hover handlers); `public/style.css` (the unused toast tokens and the per-type fills are deleted; the toast rule keeps only `opacity`, `filter` and `font-size`). |
| Area | Toasts. |
| Divergence reason | `TODO(copy)` |
| Target seam | The toast rules in `public/css/sillybunny-theme.css`, keyed on the marker of each form (`#toast-container > .sb-form-notification` for the card of an in-app notification, `#sb-toast-overlay > .sb-form-toast` for the pill of a toast): the surfaces, the status colour and glyph, Dismiss, the button row of a notification and the `prefers-contrast` ring. The behaviour of the two forms is in `public/scripts/sillybunny-toast-motion.js`, `sillybunny-toast-notification.js`, `sillybunny-toast-placement.js` (which also makes an open dialog that is a bottom sheet a bar for the toasts) and `sillybunny-toast-form.js`. The rules of `public/style.css` and `public/css/popup.css` for `#toast-container` are kept, and `public/css/sillybunny-theme.css` overrides them where a form needs another value: a focused Dismiss (upstream dims it to 70% on `:focus`) and an anchor with no href (upstream gives it the link colour). |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 9.4b): marked option values and handler lines in `script.js`, and one marked rule in `style.css`. On 2026-11-23 only a cache key moved in `style.css` (the `sillybunny-home.css` import) and no upstream rule changed; `popup.css` is unchanged. |
| Protecting tests | `tests/toast-surface.e2e.js`; `tests/toast-notification-layout.e2e.js`; `tests/toast-form-layout.e2e.js`; `tests/toast-composer-cover.e2e.js`; `tests/toast-over-dialog.e2e.js`; `tests/unit/sillybunny-toast-notification.test.js`; `tests/unit/sillybunny-toast-placement.test.js`; `tests/toast-sheet-css.test.js`; `tests/request-errors.e2e.js`. |
| Validation | 2026-11-23, Phase 4 (call sites and the upstream rules for `#toast-container`) and Phase 5 (records): root lint (0 problems) and tests lint (0 errors), the full unit run (717 suites, 15,154 tests passed, 4 skipped), `npm run check:frontend-budgets`, `npm run check:design-rules` (the off-scale spacing count of `sillybunny-home.css` went from 45 to 42 with the removed rules and the baseline was locked in), `e2e-related --run 48f91614b` (15 specs, 372 tests: 369 passed, and the three that failed under the load of eight servers, two in `editor-styles-first-frame.e2e.js` and one in `toast-composer-cover.e2e.js`, passed alone), the call-site specs (Getting Started, connection notices, toast surface, request errors, Home windows, the in-chat agents editor, Welcome slide restyles and the toast position setting: 470 passed), `tests/frontend-performance.e2e.js` (passes at a limit of 871 and fails at 870, so no module was added or removed), and the toast, Getting Started and connection specs in Firefox and WebKit (606 tests in one run at 64 workers: 554 passed, 7 skipped and 45 failed, one in Firefox and 44 in WebKit, and every one of them passed in a rerun at 1 to 3 workers: 84, 15 and 15 tests in WebKit and the one in Firefox). Ten call sites with a button or a link were captured before and after the removal of the surface rules (`581fe195f`) at 1440 and 390 in Libadwaita light and dark, and the pixels of every toast and card were identical; the only difference was the animated Home art. 2026-11-23, after the toast above an open dialog (at its place in the window, above a dialog that is a bottom sheet): root and tests lint (0 errors), the full unit run (715 suites, 15,054 tests passed, 4 skipped), `npm run check:frontend-budgets`, `npm run check:design-rules`, `tests/toast-over-dialog.e2e.js` (29 tests, 23 of which fail on the code before the change), `e2e-related --run d2d4bb668` (14 specs, 335 tests: 334 passed, and the one that timed out at a machine load of about 130 passed alone), the 51 specs that name a toast in Chromium (1,632 passed, 5 skipped; the failures were 30s timeouts at a load of 137 to 143, and the 9 spec files that held them passed in a rerun with 2 servers and 2 workers each, 299 tests), and `toast-*.e2e.js` in Firefox and WebKit (402 tests: 399 passed, 3 skipped). Earlier, after the docked bars (sheets, centring on the bar, the dimming of a dialog, a floating composer): root and tests lint (0 errors), the full unit run (715 suites, 15,023 tests passed, 4 skipped), `npm run check:frontend-budgets`, `npm run check:design-rules`, the 50 specs that name a toast in Chromium (1,649 tests: 1,636 passed, 5 skipped; 8 failed, of which 6 timed out at a machine load of about 130 and passed alone, and 2 fail on this branch since `1513f8cd4` and pass at its merge base `d30a65077`: `home-windows.e2e.js` at 390×844 "a window that fails to load logs the error, toasts, and can be opened again", where the Dismiss button of the error card covers the Home menu button, and `welcome-slide-restyles.e2e.js` at 1440×900), `e2e-related --run 6a98edebd` (12 specs, 302 tests passed), and `toast-*.e2e.js` in Firefox and WebKit (358 tests: 348 passed, 3 skipped; 2 WebKit timing and subpixel tests passed alone, and the glide tests of `toast-composer-cover.e2e.js`, which counted frames that WebKit does not draw while a panel opens, now read `transitionrun` and pass in both engines, 50 tests). Earlier, after the review of the in-app notification (Phase 3): root and tests lint (0 errors), the full unit run (715 suites, 14,957 tests passed, 4 skipped), `npm run check:frontend-budgets`, `npm run check:design-rules`, `e2e-related --run 46b070c85` (1,295 passed; 66 timeouts at a machine load of about 120, none a toast spec, and the 10 spec files that held them passed in a rerun with 2 servers and 2 workers each, 787 tests), and the toast specs in Firefox and WebKit (302 passed, 3 skipped; a timing test of `toast-queue.e2e.js` failed once in WebKit under load and passed alone twice). 2026-11-17: the sweep that made the first toast rules (the dialog family audit, 85 tests, and the merge's related run `e2e-related --since 891947cea`). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-23, toast and notification forms, Phase 4 and 5 (call sites; the upstream rules for `#toast-container`). |
| Owner | `TODO(copy)` |

### `public/script.js`, `public/scripts/popup.js`, `public/scripts/power-user.js`, `public/scripts/a11y.js` and `public/index.html` - toast overlay and notification position
| Field | Value |
| --- | --- |
| File | `public/script.js` (the click-away handler of the drawers lists `#sb-toast-overlay` among the targets that do not close a drawer); `public/scripts/popup.js` (`fixToastrForDialogs()` also calls `placeToastContainers()`, and the class of a container that it makes or moves back to the body is the notification position instead of `toastr.options.positionClass`); `public/scripts/power-user.js` (`applyToastrPosition()` also calls `setNotificationPosition()`); `public/scripts/a11y.js` (the toast rule that gives `role="status"` matches every child of `#toast-container` and of `#sb-toast-overlay`, whatever its `toastClass`, and not the hidden clone that measures a toast); `public/index.html` (the cache keys of `sillybunny-theme.css` and `sillybunny-tabs.css` only). |
| Area | Toasts and in-app notifications. |
| Divergence reason | SillyBunny shows a plain message as a toast in a container of its own, `#sb-toast-overlay`, and a structured message as an in-app notification in toastr's `#toast-container`. The overlay has to follow the open dialog as toastr's container does, a toast has to get its accessible role, and the position of in-app notifications has to come from the setting, because an extension that writes `toastr.options.positionClass` must not move either container. |
| Target seam | `placeToastContainers()`, `setNotificationPosition()` and `getNotificationPosition()` in `public/scripts/sillybunny-toast-motion.js`; the classification in `public/scripts/sillybunny-toast-form.js`. |
| Adapter shape | One import and one call each in `popup.js` and `power-user.js`, two uses of `getNotificationPosition()` in `popup.js`, and one selector in `a11y.js`, and one entry in the target list of `script.js`, each marked `SillyBunny:`. |
| Protecting tests | `tests/unit/sillybunny-toast-queue.test.js` (the overlay, the dialogs, the positions); `tests/toast-over-dialog.e2e.js` (the overlay above every kind of dialog); `tests/unit/sillybunny-toast-queue-fallback.test.js`; `tests/toast-forms.e2e.js`; `tests/toast-queue.e2e.js`; `tests/toast-surface.e2e.js`; `tests/toast-notification-layout.e2e.js`; `tests/unit/sillybunny-toast-notification.test.js`; `tests/toast-sheet-css.test.js`; `tests/focus-contrast-css.test.js`; `tests/dialogs-accessibility.e2e.js`. |
| Validation | 2026-11-22, after review: root and tests lint (0 errors), the full unit run (712 suites, 14,794 tests passed), `npm run check:frontend-budgets`, `npm run check:design-rules`, `e2e-related --run 1e7ab6d4b` (42 tests), `tests/toast-forms.e2e.js` (27 tests), the dialog family, request errors, connection notices and Getting Started specs (645 tests), and the three toast specs in Firefox and WebKit (82 passed, the Chromium-only touch test skipped). Earlier, the first Part B related runs: every failure passed when its spec ran alone or in a smaller batch, and the same specs fail at the base commit under the same load. |
| Rollback path | In `popup.js`, remove the `sillybunny-toast-motion.js` import and the `placeToastContainers()` call, and put `toastr.options.positionClass` back where `getNotificationPosition()` is. In `power-user.js`, remove the import and the `setNotificationPosition()` call. In `a11y.js`, restore the single selector `#toast-container .toast`. In `script.js`, remove the `#sb-toast-overlay` target. These hooks alone leave toasts in an overlay that does not follow the dialogs, so remove the overlay from `sillybunny-toast-motion.js` in the same change. |
| Last reviewed | 2026-11-23, toast and notification forms, Phase 4 (the cache keys of `style.css`, `sillybunny-theme.css` and `sillybunny-tabs.css` in `public/index.html` moved; no upstream line changed). |
| Owner | The toast and notification forms work. |

### `public/scripts/power-user.js` and `public/index.html` - Toasts position setting
| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` (one import; `toast_position` in the `power_user` defaults; `applyPositionsEarly()` right after the saved settings are assigned in `loadPowerUserSettings()`, before its first await; `applyToastPosition()` at the end of `loadPowerUserSettings()`; `bindToastPositionSelect()` after the `#toastr_position` handler); `public/index.html` (the subtitle of the Notifications row, and a new Toasts row after it with the select `#toast_position`). |
| Area | Customize ▸ Appearance, Chat Display: where toasts and in-app notifications show. |
| Divergence reason | Toasts and in-app notifications are two forms of message with a position each. Upstream's `toastr_position` stays the position of in-app notifications, and `toast_position` is the position of toasts. The Notifications subtitle names the form that its position moves. |
| Target seam | `public/scripts/sillybunny-toast-position.js` (the default, the validation, the apply and the select binding); `setToastPosition()` in `public/scripts/sillybunny-toast-motion.js` moves the overlay. |
| Adapter shape | One import, one default, two calls at load (the early one moves the overlay and the notification container to the saved positions as soon as `power_user` is assigned, and the later one also shows the position in the select) and one call that binds the select, each marked `SillyBunny:`, and the markup of the row. `toast_position` is a global `power_user` key, absent means `toast-bottom-center`, and no theme carries it. |
| Protecting tests | `tests/unit/sillybunny-toast-position.test.js`; `tests/toast-position-setting.e2e.js`; the Appearance section of the settings inventory (`tests/audit/settings-inventory.e2e.js`, `tests/fixtures/settings-inventory.json`); `tests/unit/sillybunny-lexicon-coverage.test.js` for the entry that describes both controls. |
| Validation | 2026-11-22: root and tests lint (0 errors), the full unit run (713 suites, 14,824 tests passed, 4 skipped), `npm run check:frontend-budgets`, `npm run check:design-rules`, `e2e-related --run c95d3293a` (`tests/toast-position-setting.e2e.js`, 10 tests at 1440 and 390; also 10 of 10 in Firefox and in WebKit), the Appearance section of the settings inventory (it passes, and fails when the `#toast_position` entry is removed or when the select does not save by itself), the Lexicon tests (coverage, shipped managed content, scan target), and the Toasts and Notifications rows seen at 1440 and 390. |
| Rollback path | In `power-user.js`, remove the import, the `toast_position` default and the three calls. In `index.html`, remove the Toasts row and put the earlier Notifications subtitle back. Leave `sillybunny-toast-position.js` in place or delete it; nothing else imports it. A saved `toast_position` is ignored once nothing reads it. |
| Last reviewed | 2026-11-22, toast and notification forms, Phase 2. |
| Owner | The toast and notification forms work. |

### Confirm response labels
| Field | Value |
| --- | --- |
| File | `public/script.js`; `public/scripts/popup.js`; `public/scripts/PromptManager.js`; `public/scripts/backgrounds.js`; `public/scripts/chat-backups.js`; `public/scripts/chats.js`; `public/scripts/data-maid-dialog.js`; `public/scripts/extensions/regex/index.js`; `public/scripts/group-chats.js`; `public/scripts/preset-manager.js`; `public/scripts/reasoning.js`; `public/scripts/secrets.js`; `public/scripts/world-info.js`; `public/scripts/extensions/vectors/index.js` (the purge-all-vectors response, 2026-11-17, task 9.2); since 2026-11-17 (task 9.1b) also `public/scripts/BulkEditOverlay.js`, `public/scripts/RossAscends-mods.js`, `public/scripts/bookmarks.js`, `public/scripts/extensions.js`, `public/scripts/macros/engine/MacroDiagnostics.js`, `public/scripts/openai.js`, `public/scripts/personas.js`, `public/scripts/power-user.js`, `public/scripts/slash-commands.js`, `public/scripts/sysprompt.js`, `public/scripts/tags.js`, `public/scripts/utils.js`, `public/scripts/welcome-screen.js`, `public/scripts/templates/themeImportWarning.html` and `public/scripts/templates/migrateInstructPrompt.html` (their bodies no longer name the buttons; `sysprompt.js` passes the template name), and the Assets, Connection Manager, Expressions, Gallery, Quick Reply (`src/QuickReply.js`, `src/ui/SettingsUi.js`), Translate and TTS (`volcengine.js`) extensions' `index.js` files where named. |
| Area | Confirmation response labels and destructive confirmation defaults. |
| Divergence reason | Upstream confirmations use the generic OK button, and the default result is the affirmative one. SillyBunny names the affirmative response with the action's own verb and labels the default negative response Cancel, so each confirmation reads clearly and a destructive one does not default to the affirmative. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js`. |
| Adapter shape | Keep upstream confirmation handlers and result values, name affirmative responses with existing action strings, and map the default negative response to Cancel in the shared frame. Destructive confirmations add `is-destructive` to `popup.okButton` in `onOpening`, so OK is red from the first frame. Since 2026-11-17 (task 9.1b), an upstream confirm that showed the generic Yes spreads ``confirmVerb(t`Verb`, { destructive, negative })`` from `public/scripts/sillybunny-delete-confirm.js` into its options under a `SillyBunny:` marker: `negative` passes `cancelButton`, so the frame keeps a negative that is not a cancel; `destructive` sets the negative default and the destructive class. Third-party confirms keep the frame's default Yes. `callPopup` marks `#dialogue_popup_ok` `is-destructive` for the types that delete. Since 2026-11-17 (task 9.4b, F-320), `popup.js` keeps each default caption's template key as its `data-i18n` (`popup-button-yes`, `-no`, `-save`, `-crop`, and `popup-button-cancel` for the default Cancel), so a later locale pass translates by that key instead of by "OK". |
| Protecting tests | `tests/unit/popup-contract.test.js`; `tests/unit/sillybunny-popup-frame.test.js`; `tests/world-info-editor.e2e.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`; `tests/native-dialog-replacements.e2e.js`; `tests/character-list.e2e.js`; `tests/tag-manager.e2e.js`; `tests/destructive-first-paint.e2e.js`; `tests/unit/native-dialog-replacements.test.js`; `tests/unit/confirm-verbs.test.js` (every upstream CONFIRM sets a verb, and the verb and style per file).; `tests/unit/popup-default-captions.test.js`. |
| Validation | Root lint; tests lint; focused and full unit suites; frontend budgets; Chromium confirmation and dialog regressions. |
| Rollback path | In each listed file, remove the `okButton` verb strings and `defaultResult: POPUP_RESULT.NEGATIVE` options that sit under a `SillyBunny:` marker. In `public/scripts/popup.js`, remove the `cancelButtonProvided` argument passed to `framePopup()`. In `public/scripts/sillybunny-editor/popup-frame.js`, remove `replaceDefaultNegativeLabel()`. Then update `tests/unit/popup-contract.test.js` and `tests/unit/sillybunny-popup-frame.test.js`. |
| Last reviewed | 2026-11-17, UI polish sweep (tasks 9.2, 9.1b and 9.4b). |
| Owner | UI overhaul integrator. |

### Native browser dialog replacements
| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js`; `public/scripts/extensions/vectors/index.js`; `public/scripts/extensions/tts/speecht5.js`. |
| Area | Server config reload, vector index purge and SpeechT5 speaker deletion confirmations. |
| Divergence reason | Upstream calls the browser's native confirm box for these destructive actions. That box cannot be themed or focus Cancel, and Return can confirm it. SillyBunny awaits the shared Alert instead, which puts Cancel first and focuses it. |
| Target seam | `public/scripts/sillybunny-editor/dialog.js`. |
| Adapter shape | Keep the existing action handlers and messages; await `openAlert()` for confirmations, focus Cancel and avoid Return confirmation for destructive actions. |
| Protecting tests | `tests/unit/native-dialog-replacements.test.js`; `tests/unit/sillybunny-dialog.test.js`; `tests/unit/tts-voices-dialog.test.js`; `tests/native-dialog-replacements.e2e.js`; `tests/sillybunny-backend-settings.e2e.js`. |
| Validation | 2026-10-23: root lint, ESLint for changed test files, and `git diff --check` pass; the broader tests-package lint command remains blocked by existing errors in unrelated test files. Frontend budgets pass (16 blocking stylesheets / 1005.0 KiB; 24 startup scripts / 2025.0 KiB). Full Jest: 426 suites passed; 6,442 tests passed, 2 skipped; 1 snapshot passed. Chromium on port 4455: native-dialog replacements 4/4, Chat Archive 15/15, dialog tiers 18/18, Popup scroll 2/2, startup-on-demand 8/8, and backend settings 21/22. The remaining backend-settings failure is the existing unsaved-template discard assertion at line 729. Visually reviewed four desktop/mobile Alert captures in `/tmp/opencode/phase7-dialog-shots/`; message wrapping and action visibility are clear. |
| Rollback path | Replace each `await openAlert(...)` call under a `SillyBunny:` marker with the original native call: `confirm('Are you sure you want to delete this speaker?')` in `speecht5.js`, `confirm('Are you sure?')` in `vectors/index.js`, and `window.confirm(...)` for the server config reload in `openai.js`. Remove the `openAlert` imports. Then drop the matching cases in `tests/unit/native-dialog-replacements.test.js`, `tests/unit/tts-voices-dialog.test.js` and `tests/native-dialog-replacements.e2e.js`. |
| Last reviewed | 2026-10-27, PR #870 (paths, markers and unit tests re-checked). |
| Owner | UI overhaul integrator. |

### Chat History Window and saved-chat deletion
| Field | Value |
| --- | --- |
| File | `public/script.js`; `public/style.css`; `public/css/mobile-styles.css`; `public/css/popup-safari-fix.css`; `public/css/chat-backups.css`. |
| Area | Chat History and saved-chat deletion. |
| Divergence reason | Upstream shows Chat History as a legacy popup with a fixed mobile size and its own cleanup tray. SillyBunny moves the same nodes into the shared Window, so the list scrolls and the cleanup tools sit on their own page. Deleting a saved chat uses a Cancel-first destructive Alert. |
| Target seam | `public/scripts/sillybunny-chat-dialogs.js`; `public/scripts/sillybunny-editor/dialog.js`. |
| Adapter shape | Move existing Chat History nodes into the shared Window, adopt the existing cleanup controls as preference rows, proxy frame-search changes through the existing input handler, and restore every source node on close. Keep the wrapper's legacy display state observable while the frame owns the visible surface. Remove upstream mobile sizing that conflicts with the Window frame. Use a Cancel-first destructive Alert for `.PastChat_cross`. Since 2026-11-16 (UI polish sweep, task 6.5b) each row is a list item on the shared entity row with one menu (Rename, Export, Delete) that clicks the hidden upstream action nodes kept in `.sb-chat-history-legacy-actions`; the frame search starts collapsed. `openChatHistoryDialog()` is async: it waits for the entity list sheet, which styles those rows, before it reads the source nodes and opens the Window, and a failed load still opens it. The call in `public/script.js` awaits it. |
| Protecting tests | `tests/unit/sillybunny-chat-dialogs.test.js` (including the sheet wait); `tests/sillybunny-overlays.e2e.js`; `tests/mobile-shell-smoke.e2e.js`; `tests/mobile-character-toggle-and-panels.e2e.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`; `tests/chat-backups.test.js`; `tests/chat-backup-sequence.test.js`; `tests/backups-hardening.test.js`. Rows and their menu: `tests/sillybunny-overlays.e2e.js` (rename, export, delete; selected and resting fills). |
| Validation | Chat History cleanup and backup-page regression coverage, focused/full overlay E2E, mobile shell checks, chat-dialog unit tests, root/tests lint, `git diff --check`, and frontend budget validation. 2026-11-16: lint, the full unit run, the related e2e specs, parity, axe and registry smoke of `list.chat-history`. |
| Rollback path | In `public/script.js`, remove the `openChatHistoryDialog` import and call, and restore the upstream Chat History popup flow. In the `.PastChat_cross` handler, put the upstream `Popup` confirmation back in place of `openAlert()`. Restore the removed `#select_chat_popup` sizing in `public/css/mobile-styles.css` and `public/css/popup-safari-fix.css`. Delete the `#shadow_select_chat_popup.sb-chat-history-compat-open` rule in `public/style.css` and the marker comment in `public/css/chat-backups.css`. Then drop `tests/unit/sillybunny-chat-dialogs.test.js` and update `tests/sillybunny-overlays.e2e.js`. |
| Last reviewed | 2026-11-28, PR #1033 (the Window waits for the entity list sheet). |
| Owner | UI overhaul integrator. |

### Bulk Tag Editor Dialog
| Field | Value |
| --- | --- |
| File | `public/scripts/BulkEditOverlay.js`; `public/css/character-group-overlay.css`. |
| Area | Bulk character and group tag editing. |
| Divergence reason | Upstream appends the bulk tag editor to the page as a custom overlay with its own heading and close control. SillyBunny moves the same markup into the shared Dialog, so it gets the standard title, Close action and phone sheet, and the tag search input matches the other framed searches. |
| Target seam | `public/scripts/sillybunny-editor/dialog.js`. |
| Adapter shape | Parse the existing bulk-tag markup into a fragment, move its wrapper into a Dialog, use the frame title and Close action, and keep existing action controls and IDs in the content. Add the shared `sb-dialog__entry` class to the tag search input without changing its handlers. |
| Protecting tests | `tests/unit/bulk-edit-overlay.test.js`; `tests/sillybunny-overlays.e2e.js`; `tests/character-list.e2e.js`. |
| Validation | 2026-10-23: root lint, `git diff --check`, and frontend budgets pass (16 blocking stylesheets / 1005.4 KiB). Full Jest: 425 suites passed; 6,425 tests passed, 2 skipped; 1 snapshot passed. Chromium on port 4455: overlays, character-list, mobile-shell smoke, dialog tiers, and Popup scroll 103/103. Bulk tag add/remove persisted through intercepted settings saves; the surface screenshot pair was reviewed in `/tmp/opencode/dialogs-phase6-shots/`. |
| Rollback path | In `public/scripts/BulkEditOverlay.js`, restore `document.body.insertAdjacentHTML('beforeend', this.#getHtml())` in `show()` and the `document.body.removeChild()` call in `hide()`. Remove the `openDialog` import, the `#dialog` field and the `sb-dialog__entry` class. Revert the marked rules in `public/css/character-group-overlay.css`. Then update the bulk-tag cases in `tests/unit/bulk-edit-overlay.test.js`, `tests/sillybunny-overlays.e2e.js` and `tests/character-list.e2e.js`. |
| Last reviewed | 2026-10-27, PR #870 (paths, markers and unit tests re-checked). |
| Owner | UI overhaul integrator. |

### Side-panel engine and MovingUI seam
| Field | Value |
| --- | --- |
| File | `public/scripts/RossAscends-mods.js`; `public/scripts/power-user.js`. |
| Area | MovingUI and side-panel layout. |
| Divergence reason | Upstream MovingUI lets any floating panel be dragged anywhere, including over the chat. SillyBunny docks registered panels in the gaps beside the chat, so MovingUI must skip them and save only the side each panel sits on. |
| Target seam | `public/scripts/sillybunny-editor/side-panel.js`. |
| Adapter shape | Keep MovingUI calls compatible while guarding registered panel descendants; route their existing state entries through the side controller and persist only `{ left, right }`. Reset and MovingUI off restore declared defaults. |
| Protecting tests | `tests/unit/side-panel.test.js`; `tests/side-panel-engine.e2e.js`; `tests/mobile-shell-smoke.e2e.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`. |
| Validation | 2026-10-23: root lint and `git diff --check` pass; frontend budgets pass at 16 blocking stylesheets / 1005.3 KiB and 24 startup scripts / 2030.3 KiB. Full Jest: 424 suites passed; 6,420 tests passed, 2 skipped; 1 snapshot passed. Chromium on port 4455: side-panel engine 9/9, MovingUI shell smoke 17/17, dialog tiers 18/18, and Popup scroll 2/2 passed (46/46). Desktop 1440×900 and phone 390×844 screenshots were visually reviewed in `/tmp/opencode/side-panel-engine-shots/`. |
| Rollback path | In `public/scripts/RossAscends-mods.js`, remove the three `.sb-side-panel` early returns in `dragElement()` and the `closeTopmostSidePanelOnEscape` call in the Escape handler. In `public/scripts/power-user.js`, remove the `side-panel.js` import, the `configureMovingUIState()` call, the `resetSidePanelSides()` call and the `applyMovingUIState()` guards. Panels then fall back to free dragging. Then drop `tests/unit/side-panel.test.js` and `tests/side-panel-engine.e2e.js`. |
| Last reviewed | 2026-10-27, PR #870 (paths, markers and unit tests re-checked). |
| Owner | UI overhaul integrator. |

### Side-panel adapters
| Field | Value |
| --- | --- |
| File | `public/scripts/authors-note.js`; `public/scripts/cfg-scale.js`; `public/scripts/logprobs.js`; `public/scripts/extensions/expressions/index.js`. |
| Area | Author's Note, CFG, and Token Probabilities presentation. |
| Divergence reason | Upstream shows Author's Note, CFG and Token Probabilities as free-floating panels that can cover the chat. SillyBunny docks them beside the chat, or in a bottom sheet on phones, so they stay usable while the chat stays readable. Visual Novel sprites follow the docked canvas width. |
| Target seam | `public/scripts/sillybunny-editor/adapters/side-panels.js`; `public/scripts/sillybunny-editor/side-panel.js`. |
| Adapter shape | Keep source inputs, IDs, names, values, events, and save handlers; adopt controls into preference rows, route existing triggers and Escape close targets through the dock controller, and keep the logprob token DOM and keyboard handlers intact. Recent Chats uses the same controller from `sillybunny-tabs.js`; Visual Novel sprites follow docked canvas geometry. Since 2026-11-16 (UI polish sweep, task 7.5) Token Probabilities passes its view render to `registerSidePanel` as `onOpen`, because the render skips a hidden view, so the panel showed nothing until a later chat event; `logprobs.js` drops its own render of the hidden panel. |
| Protecting tests | `tests/unit/side-panel-adapters.test.js`; `tests/side-panel-adapters.e2e.js`; `tests/side-panel-engine.e2e.js`; `tests/mobile-shell-smoke.e2e.js`; `tests/authors-note-chat-metadata.test.js`. No other suite covers the docked CFG or Token Probabilities panels. The Token Probabilities notice and its render on open: `tests/side-panel-adapters.e2e.js`. |
| Validation | 2026-10-23: root lint, touched-test ESLint, and `git diff --check` pass. Frontend budgets pass at 16 blocking stylesheets / 1005.3 KiB and 24 startup scripts / 2030.3 KiB. Full Jest: 424 suites passed; 6,420 tests passed, 2 skipped; 1 snapshot passed. Chromium on port 4455: side-panel adapters 11/11; side-panel engine 9/9, MovingUI shell smoke 17/17, dialog tiers 18/18, and Popup scroll 2/2 (57/57 requested cases total). Refreshed and visually reviewed Author's Note and Recent Chats at 1440×900 and 390×844 in `/tmp/opencode/side-panel-shots-final/`; Recent Chats shows populated previews and its actual scroll list reaches the final fixture entry. 2026-11-16: root and tests lint, the full unit run, the related e2e specs (893 tests), the audit of the `panel.side.*` surfaces and `menu.side-panel.header`. |
| Rollback path | In `authors-note.js`, `cfg-scale.js` and `logprobs.js`, remove the `side-panels.js` imports and the `register...Panel()`, `toggle...Panel()` and `close...Panel()` calls, and restore the upstream show and hide code. In `expressions/index.js`, remove the `sb:side-panel-layout` listener. Then drop `tests/unit/side-panel-adapters.test.js` and `tests/side-panel-adapters.e2e.js`. |
| Last reviewed | 2026-11-16, UI polish sweep (task 7.5). |
| Owner | UI overhaul integrator. |

### Window-tier tools
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/token-counter/index.js`; `public/scripts/extensions/token-counter/style.css`; `public/scripts/samplerSelect.js`; `public/scripts/power-user.js`; `public/scripts/data-maid-dialog.js`; `public/scripts/templates/dataMaidCategory.html`; `public/scripts/templates/dataMaidDialog.html`; `public/css/data-maid.css`. |
| Area | Token Counter, sampler visibility, Data Maid and viewer, Debug Menu. |
| Divergence reason | Upstream opens these tools as popups with loose checkboxes and buttons. SillyBunny presents them as Windows with shared rows, so long lists scroll, switches sit at the row end and destructive Data Maid actions default to Cancel. `data-maid-dialog.js` holds the Data Maid dialog code that was split out of upstream's `data-maid.js`, so upstream changes to that dialog must be ported there. |
| Target seam | `public/scripts/sillybunny-editor/adapters/window-tools-dialogs.js`; shared Popup frame and row factories. |
| Adapter shape | Keep Token Counter, sampler visibility, debug actions and Data Maid results on their existing sources of truth; adopt sampler checkboxes and delegated debug action nodes, set explicit Window tiers, and let the Popup frame push nested Window/Dialog pages. Data Maid retains its upstream drawer classes, IDs, action nodes and toggle event path while using shared boxed rows; its category toggle is named `Show or Hide Files` through `data-i18n` on `aria-label` and `title`; delete confirmations default to Cancel. The Extensions manager keeps its existing Window tier and row identities; its shared frame body owns scrolling. |
| Protecting tests | `tests/unit/window-tools-dialogs.test.js`; `tests/window-tools-dialogs.e2e.js` at 1440×900 and 390×844; `tests/dialog-opening-layout.e2e.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`; existing `tests/sillybunny-backend-settings.e2e.js` and `tests/startup-on-demand.e2e.js`. Destructive Data Maid and debug actions are intercepted and never executed. |
| Validation | 2026-10-22: `npm run lint`, test-file ESLint, and `git diff --check` pass. `npm run check:frontend-budgets` passes (16 blocking stylesheets / 1003.9 KiB; 24 startup scripts / 2029.3 KiB). From `tests/`, full Jest: 421 suites passed; 6,404 tests passed, 2 skipped; 1 snapshot passed. Chromium: new surface E2E + `sillybunny-dialog-tiers` + `popup-scroll` 30/30; the temporary screenshot suite 3/3; misc-form-dialogs + startup-on-demand + dialog tiers + Popup scroll 50/50; Data Maid and all remaining Chat Archive cases 14/14 when excluding its pre-existing close-target failure at line 246. Backend settings: 21/22 pass; its pre-existing unsaved-template discard alert failure at line 729 remains. Original archive run: the line 246 close target is 24px (expected ≥44px), 1 passed and 13 did not run; excluding that test yields 14/14. All destructive routes/actions are intercepted. Visually reviewed 29 desktop, phone, and landscape screenshots. 2026-11-04: `tests/window-tools-dialogs.e2e.js` and the Extensions and Data Maid checks in `tests/dialog-opening-layout.e2e.js` pass in Chromium at 1440×900 and 390×844. |
| Rollback path | Remove the `tokenCounterOptions()` spread in `extensions/token-counter/index.js`, the `adaptSamplerSelectList()` call in `samplerSelect.js` and the `adaptDebugMenu()` call in `power-user.js`. In `data-maid-dialog.js`, the two Data Maid templates and `data-maid.css`, revert the marked hunks. Delete the Token Counter rules in `token-counter/style.css`. Then drop `tests/unit/window-tools-dialogs.test.js` and `tests/window-tools-dialogs.e2e.js`. |
| Last reviewed | 2026-11-04, PR #870 (dialog opening layout). |
| Owner | UI overhaul integrator. |

### Window-tier account, override, editor and prompt adapters
| Field | Value |
| --- | --- |
| File | `public/scripts/user.js`; `public/script.js`; `public/scripts/chats.js`; `public/scripts/itemized-prompts.js`; `public/scripts/openai.js`; `public/scripts/secrets.js`. |
| Area | Settings Snapshots, Account Profile, Admin, character settings overrides, maximized editor and Creator's Notes, Prompt Itemization/raw prompt, Custom Endpoint parameters, exposed secrets viewer. |
| Divergence reason | Upstream shows these editors and viewers as plain popups that do not fit small screens. SillyBunny presents them in the shared Window with shared rows, so they scroll, fit phones and keep the on-screen keyboard clear of the text. |
| Target seam | `public/scripts/sillybunny-editor/adapters/window-content-dialogs.js`; shared Popup frame, rows and `bindKeyboardInset()`. |
| Adapter shape | Adopt existing profile/admin/snapshot/scenario/YAML controls into explicit Window content while preserving IDs and native attributes; pass Window tiers to expanded text and itemization surfaces; use the visual viewport inset already bound by the frame. Never execute snapshot restore or account writes in tests, and keep exposed secret fixtures out of logs, storage, screenshots and video. Since 2026-11-16 (UI polish sweep, task 6.9) the maximized editor's title (the source field's label, then its `h4` or `.ds-field-header`, then the heading of the group that holds it) also names its text area (`aria-label`), which had none. |
| Protecting tests | `tests/unit/window-content-dialogs.test.js`; `tests/window-content-dialogs.e2e.js` at 1440×900 and 390×844; `tests/expanded-editor-touch.e2e.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`; existing `tests/misc-form-dialogs.e2e.js`, `tests/character-editor-rendering.e2e.js`, `tests/world-info-editor.e2e.js`, `tests/prompt-manager-characterization.e2e.js`, `tests/mobile-shell-smoke.e2e.js`, `tests/sillybunny-backend-settings.e2e.js`, `tests/sillybunny-connections-layout.e2e.js`, and `tests/window-dialogs.e2e.js`. The maximized editor's name: the `field-expanded` states of the audit spec. |
| Validation | 2026-10-22: `npm run lint`, `git diff --check`, and `npm run check:frontend-budgets` pass (16 blocking stylesheets / 1005.3 KiB; 24 startup scripts / 2029.8 KiB). From `tests/`, full Jest: 422 suites passed; 6,409 tests passed, 2 skipped; 1 snapshot passed. Chromium on port 4455: `in-chat-agents-editor.e2e.js` 50/51 (only the known missing saved tracker fixture at line 204); `window-content-dialogs.e2e.js` 24/24; `expanded-editor-touch.e2e.js` 3/3; `sillybunny-dialog-tiers.e2e.js` 18/18; `popup-scroll.e2e.js` 2/2. Combined, 97 passed and 1 known failure. The four 159.75px regex textarea failures were caused by this phase's unscoped stacked-textarea rule; `8lh` is now limited to adapter-owned scenario/YAML rows, with the focused four-viewport regression passing 4/4. Earlier shell/Connections/Window regression batch: 78/78; focused in-chat editor checks: 2/2. Existing backend settings: 21/22, with the known unsaved-template alert assertion at line 729; Quick Edit fade check passes on isolated retry after restarting port 4455. Account, snapshot, settings and secret requests are intercepted; restore and user mutations are not confirmed. Secret suite screenshots and video are disabled. Seven non-secret screenshots were reviewed in `/tmp/opencode/window-content-shots/`. |
| Rollback path | Remove the `scenarioOverrideOptions()` spread in `script.js`, the `customEndpointParametersOptions()` spread in `openai.js`, and the `accountProfileOptions()`, `adminPanelOptions()` and `snapshotsOptions()` spreads in `user.js`. Remove the `tier: 'window'` options and titles under a `SillyBunny:` marker in `itemized-prompts.js`, `chats.js` and `secrets.js`. Then drop `tests/unit/window-content-dialogs.test.js` and `tests/window-content-dialogs.e2e.js`. |
| Last reviewed | 2026-11-16, UI polish sweep (task 6.9, the maximized editor's accessible name). |
| Owner | UI overhaul integrator. |

### Window-tier media adapters
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/assets/index.js`; `public/scripts/extensions/assets/style.css`; `public/scripts/extensions/stable-diffusion/index.js`; `public/scripts/extensions/stable-diffusion/style.css`. |
| Area | Assets character browser and ComfyUI workflow editor. |
| Divergence reason | Upstream opens the asset browser and the ComfyUI workflow editor as popups sized for desktop. SillyBunny gives them explicit Window tiers, so their long content scrolls in the shared frame and fits phones. |
| Target seam | Shared Popup frame plus feature-local editor styles. |
| Adapter shape | Set explicit Window tiers without replacing source content or changing results; reuse the existing Characters title; constrain asset card titles within their cards; keep ComfyUI workflow saves on the existing route and retain the JSON textarea as the editor scroller. |
| Protecting tests | `tests/window-media-dialogs.e2e.js` at 1440×900, 390×844 and 844×390; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`; existing `tests/character-import.e2e.js`, `tests/utility-dialogs.e2e.js`, and `tests/mobile-shell-smoke.e2e.js`. Asset downloads and ComfyUI workflow reads/saves are intercepted. |
| Validation | 2026-10-22: `npm run lint`, test-file ESLint, `git diff --check`, and `npm run check:frontend-budgets` pass (16 blocking stylesheets / 1005.3 KiB; 24 startup scripts / 2029.8 KiB). Full Jest: 422 suites passed; 6,409 tests passed, 2 skipped; 1 snapshot passed. Chromium E2E: window media + Chat Archive + dialog tiers + Popup scroll 38/38; previously validated character import + utility dialogs 41/41 and mobile shell smoke 17/17. Assets install success and failure responses are intercepted and their UI states are checked; ComfyUI workflow routes are intercepted; Prompt Inspector response styling and save, discard and cancel-generation results are checked. Chat Archive's framed coarse-pointer close target is measured at 44px or larger in both media and archive suites. Screenshots at desktop, phone, and landscape sizes were visually reviewed in `/tmp/opencode/window-media-shots/`. |
| Rollback path | Remove the `tier: 'window'` and `title` options from the `callGenericPopup()` call in `assets/index.js` and the `Popup` call for the ComfyUI workflow editor in `stable-diffusion/index.js`. Delete the marked rules in `assets/style.css` and `stable-diffusion/style.css`. Then drop `tests/window-media-dialogs.e2e.js`. |
| Last reviewed | 2026-10-27, PR #870 (paths and markers re-checked). |
| Owner | UI overhaul integrator. |

### Quick Reply editor window
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/quick-reply/src/QuickReply.js`; `public/scripts/extensions/quick-reply/src/QuickReplySetLink.js`; `public/scripts/extensions/quick-reply/src/ui/SettingsUi.js`; `public/scripts/extensions/quick-reply/style.css`. |
| Area | Quick Reply editor, context-set rows, execution debugger and minimized debugger. |
| Divergence reason | Upstream lays the Quick Reply editor out for desktop only. SillyBunny shows it in the shared Window with shared rows, so it scrolls and fits phones, and the execution debugger stacks on narrow screens. |
| Target seam | `public/scripts/extensions/quick-reply/src/sillybunny-editor.js`; shared rows and `public/scripts/sillybunny-editor/popup-frame.js`. |
| Adapter shape | Keep the existing template, control identities, IDs, input/change/click listeners, live mutation/persistence, parser, debug controller, Popup callbacks and results. Pass Window/Quick Reply title options, use the shared select/switch/entry/spin rows for adopted controls, and let the existing Popup frame stack the icon picker. Feature CSS is loaded by Quick Reply's manifest, so QR-only layout and minimized-debugger rules stay in `style.css`; the earlier QR container-query workaround is gone from the global theme. Since 2026-11-18 (UI polish sweep, task 14.6i, F-036): Title, Label and Automation ID are floating entry rows in their template order; in `style.css` the `.qr--labels` row rule skips floating rows, an entry input fills its field, the group does not clip the switcher list while it is open, and the `.qr--inputGroup` rules are removed. Since 2026-11-18 (task 14.6j, F-321 and F-330): the editor's group box takes the boxed-list group, and the set list's empty line (`.qr--setListEmpty` in `SettingsUi.js`) takes the row inset. |
| Protecting tests | `tests/unit/quick-reply-editor.test.js`; `tests/quick-reply-editor.e2e.js` at 1440×900, 390×844 and 844×390; `tests/utility-dialogs.e2e.js`; `tests/quick-reply-bar-layout.e2e.js`; `tests/mobile-shell-smoke.e2e.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/popup-scroll.e2e.js`. The editor suite verifies live/persisted fields, options, context selection, icon page, execute/error/debugger controls, Ctrl+Enter, F9, Ctrl+Backslash, scrolling, split/stack debugger widths and minimization. |
| Validation | 2026-10-22: HEAD characterization `tests/quick-reply-editor.e2e.js` 6/6 at 1440×900 and 390×844. Full Jest: 420 suites, 6,400 passed, 2 skipped, 1 snapshot passed. Root lint, test-file ESLint, and `git diff --check` pass; frontend budget passes at 16 blocking stylesheets / 1,002.9 KiB. Chromium: editor 16/16; requested editor + dialog tiers + Popup scroll + utility dialogs 62/62. Narrow debugger result width is asserted ≥90% of body at 390×844 and 844×390; desktop retains the side-by-side debugger split. Generation calls are intercepted; test slash commands use local fixtures. Refreshed 390/844 debug screenshots and 1440 desktop split were visually reviewed in `/tmp/opencode/quick-reply-layout-review/`. |
| Rollback path | Remove the `adaptQuickReplyEditor()` call and the Window and title options in `QuickReply.js`, and revert the marked hunks in `QuickReplySetLink.js`. Delete the marked rules in `quick-reply/style.css`. Then drop `tests/unit/quick-reply-editor.test.js` and `tests/quick-reply-editor.e2e.js`. |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6i). |
| Owner | UI overhaul integrator. |

### Window-tier Data Bank, Regex and API Keys adapters
| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js`; `public/scripts/scrapers.js`; `public/scripts/secrets.js`; `public/scripts/extensions/regex/index.js`; `public/scripts/extensions/regex/debugger.css`; `public/scripts/extensions/regex/debugger.html`. |
| Area | Data Bank manager, attachment viewer/notepad, scraper notepad, Regex editor/debugger/expanded views and API Keys manager. |
| Divergence reason | Upstream opens the Data Bank, attachment and scraper notepads, the Regex editor and debugger, and the API Keys manager as desktop-sized popups. SillyBunny gives them explicit Window tiers and titles and lets nested pages stack in one frame, so each one scrolls, fits phones and keeps one Back path. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js`; `public/scripts/sillybunny-editor/dialog.js`; feature-local shared frame CSS. |
| Adapter shape | Keep Popup content, IDs, listeners, drop target, result values and persistence unchanged; pass explicit Window tiers and titles, let nested Dialog/Window Popups use the existing page presentation, route expanded Regex navigation to the frame body, and preserve the debugger's internal result lists. Scope headings remain shared group headings outside each boxed sortable list, while every rule keeps its upstream identity and handlers. Since 2026-11-17 (UI polish sweep, task 9.5a): `regex/debugger.css` drops the Run Test button row's `min-height: 44px` (marked), so the row takes the shared row metrics. |
| Protecting tests | `tests/window-dialogs.e2e.js` with `tests/helpers/window-dialogs.js` exercises production Data Bank/viewer/notepad/scraper, Regex editor/debugger/expanded views, and API Keys manager/Add/Rename surfaces at 1440×900 and 390×844. Regression suites: `tests/sillybunny-dialog-tiers.e2e.js`, `tests/popup-scroll.e2e.js`, `tests/utility-dialogs.e2e.js`; unit contracts: `tests/unit/popup-contract.test.js`, `tests/unit/sillybunny-popup-frame.test.js`, `tests/secrets.test.js`, `tests/secret-inputs.test.js`. |
| Validation | 2026-10-22: `npm run lint` and `git diff --check` pass. `npm run check:frontend-budgets` passes (16 blocking stylesheets, 1003.8 KiB; 24 startup scripts, 2029.3 KiB). From `tests/`, `npm run test:unit -- --runInBand`: 419 suites pass; 6,392 tests pass, 2 skipped; 1 snapshot passes. Chromium `npx playwright test <suite>.e2e.js --browser=chromium --workers=2`: `window-dialogs` 12 pass; `sillybunny-dialog-tiers` 18 pass; `popup-scroll` 2 pass; `utility-dialogs` 26 pass. File uploads/deletes, settings saves and every secrets endpoint are intercepted in the Window suite; assertions cover decoded upload payloads, actual scraper File returns, saved Regex settings, transient DOM/console secret leaks, parent identity, result equality and the shared frame scroller. `PHASE4_SCREENSHOTS=/tmp/opencode/phase4a-shots` captures 22 screenshots (11 desktop/phone pairs), visually reviewed. |
| Related validation | With `SILLYBUNNY_TEST_BASE_URL=http://127.0.0.1:4455`, `npx playwright test <suite>.e2e.js --browser=chromium --workers=2 --grep-invert 'in firefox\|in webkit'`: `tests/sillybunny-connections-layout.e2e.js` 49 pass; `tests/sillybunny-editor-rows-layout.e2e.js` 11 pass; `tests/sillybunny-debugger.e2e.js` 11 pass; `tests/in-chat-agents-editor.e2e.js` 50 pass, 1 fails its explicit saved-tracker prerequisite at line 204 (the isolated server has no saved tracker). A single-test rerun with `--workers=1 --grep 'real saved long tracker'` reproduces that prerequisite failure; no saved agents or unrelated tests are changed to mask it. |
| Coverage notes | Transactional attachment/scraper notepads keep the existing Cancel/Save header; Cancel and Escape return without saving. Viewer and expanded Regex pages exercise literal Back and Escape. The expanded Steps last-link test exposed a jQuery/DOM mismatch; unwrap `.closest('.popup-content')` with `.get(0)` before native `scrollTo`. Mobile screenshots retain the existing narrow Data Bank name wrapping and expanded Steps metric clipping; no layout redesign is claimed. |
| Rollback path | Remove the `tier: 'window'` and `title` options at the marked `callGenericPopup()` and `Popup` calls in `chats.js`, `scrapers.js`, `secrets.js` and `regex/index.js`. Revert the marked hunks in `regex/debugger.css` and `regex/debugger.html`. Then drop `tests/window-dialogs.e2e.js` and `tests/helpers/window-dialogs.js`. |
| Last reviewed | 2026-11-17, UI polish sweep (task 9.5a). |
| Owner | UI overhaul integrator. |

### Dialog action rows
| Field | Value |
| --- | --- |
| File | `public/scripts/personas.js`; `public/scripts/tags.js`; `public/scripts/slash-commands.js`; `public/scripts/extensions/tts/index.js`. |
| Area | Persona and tag actions, slash-command buttons and TTS voice previews. |
| Divergence reason | Upstream shows persona choices, tag actions, `/buttons` results and TTS voice previews as Alerts full of loose buttons. SillyBunny puts them in the Dialog tier as shared action rows, so long lists scroll and the actions line up. |
| Target seam | Shared Popup frame and `public/scripts/sillybunny-editor/rows.js`. |
| Adapter shape | Keep persona/tag data, slash-command result mapping and TTS preview IDs/audio unchanged; adopt only the presentation, give the voice list an explicit `Available voices` Dialog title, and pass explicit Dialog/destructive options. |
| Protecting tests | `tests/tag-manager.e2e.js`; `tests/persona-editor.e2e.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/unit/tts-voices-dialog.test.js`; `tests/unit/sillybunny-editor-rows.test.js`. No test covers the `/buttons` slash command Dialog. |
| Validation | Root lint; focused and full Jest; diff check; frontend budgets; Chromium desktop/phone dialog screenshots. |
| Rollback path | Remove the `tier`, `title` and destructive options under a `SillyBunny:` marker in `personas.js`, `tags.js`, `slash-commands.js` and `tts/index.js`. These popups then return to their default Alert presentation. Then drop `tests/unit/tts-voices-dialog.test.js`. |
| Last reviewed | 2026-10-27, PR #870 (paths, markers and unit tests re-checked). |
| Owner | UI overhaul integrator. |

### Tag Manager deletion alert and member callbacks
| Field | Value |
| --- | --- |
| File | `public/scripts/tags.js` |
| Area | Tag Manager destructive deletion confirmation and member page data. |
| Divergence reason | Upstream confirms tag deletion with a generic Popup where Return can confirm. SillyBunny uses the shared destructive Alert with Cancel focused and keeps the merge-target control inside it. The Tag Manager also needs avatar and member callbacks from this file for its member pages. |
| Target seam | `public/scripts/sillybunny-editor/dialog.js` (`openAlert`); `public/scripts/sillybunny-tag-manager.js`. |
| Adapter shape | Preserve the existing tag reference merge control and deletion persistence; replace only the confirmation surface and response IDs. Pass avatar getters and add/remove member callbacks to `openTagManager()`, which call the existing tag functions. The merge-target select is read through a held reference (`mergeSelect`, the template's top-level `select`, which `popupContent.find()` cannot reach) and adopted into a select row (`createSelectRow` in `createPrefGroup`). Since 2026-11-16 (UI polish sweep, task 6.7) the tag-removal loop is `removeTagById(id, mergeTagId)`, which the row's Delete and the Tag Manager's bulk Delete share (`deleteTagsById`, passed to the manager as `actions.deleteMany`; the bulk path confirms once in the manager, then deletes), with an `index >= 0` guard before the `splice`. |
| Protecting tests | `tests/tag-manager.e2e.js` (with `Delete Tag offers its merge target as a select row and merges into the tag picked there`); `tests/unit/sillybunny-dialog.test.js`. Bulk Delete: `tests/unit/sillybunny-tag-manager.test.js`, `tests/tag-manager.e2e.js`. |
| Validation | Root lint; tests lint; focused and full unit tests; tag-manager Chromium E2E at desktop and phone widths (2026-11-13, UI polish sweep task 2.5). |
| Rollback path | In `public/scripts/tags.js`, replace the `openAlert()` call in the tag-deletion handler with `callGenericPopup(popupContent, POPUP_TYPE.CONFIRM)` and the `POPUP_RESULT.AFFIRMATIVE` check, and remove the `openAlert` import. Remove `getAvatar`, `getGroupAvatar`, `addMember` and `removeMember` from the `openTagManager()` call, and the two imports they need. The merge control and deletion code stay as they are. Then update the delete case in `tests/tag-manager.e2e.js`. |
| Last reviewed | 2026-11-16, UI polish sweep (task 6.7, the shared removal and bulk Delete). |
| Owner | UI overhaul integrator. |

### Tag filter chip expansion
| Field | Value |
| --- | --- |
| File | `public/scripts/tags.js` |
| Area | `showHiddenTags` in `printTagList()`: the expander chip of a filter list that `printTagFilters()` prints without emptying it (#945). |
| Divergence reason | Upstream's `showHiddenTags` prints again with the `empty` option of the print that made the expander. `printTagFilters()` prints the tag chips with `empty: false`, so the expander chip stays in the list and the skipped tags come after it, out of sort order. SillyBunny's tag filter picker reads its options from these chips and clicks the expander when it opens, so it needs a list without the expander and in sort order. |
| Target seam | `public/scripts/sillybunny-editor/tag-filter-menu.js` (`TAG_SELECTOR` skips `.placeholder-expander`; `open()` clicks the expander before it reads the chips). |
| Adapter shape | Gated by `!empty`, so only a list that is not emptied is changed. Before the repeat print, `showHiddenTags` removes the direct `.tag` children whose ID is the expander's or one of the tags of its own print. Chips that other prints added to the same list (the action chips of `printTagFilters()`) stay. The tag data, the filter state, `expanded_tags_cache` and the `tags-expanded` class are unchanged, and the repeat print restores each chip state from the filter helper. |
| Protecting tests | `tests/unit/sillybunny-tag-filter-expander.test.js` (the real `printTagList()` and the real menu); `tests/unit/sillybunny-tag-filter-menu.test.js`; `tests/unit/sillybunny-character-list-state.test.js` (the 50-chip limit); `tests/character-list.e2e.js` "tag filter picker lists every tag past the 50-chip limit in order…" (real browser, 65 seeded tags). |
| Validation | Root lint; tests lint; focused Jest (menu, expander, character list state, Tag Manager); frontend budgets. The focused tests fail with only the `public/` change reverted, and pass with it applied (2026-11-22). The `character-list.e2e.js` case fails at 1440px and 390px with `public/` reverted (an extra "..." option), and passes at both with it applied (Chromium, Node.js runtime, 2026-11-22). 2026-11-23, after the removal was limited to the chips of its own print: root and tests lint; full Jest (709 suites); frontend budgets; the case "the expansion removes only the chips of its own print…" fails with the earlier `.tag:not(.actionable)` removal and passes with this one; Chromium run of the seven specs that `e2e-related` lists, including the `character-list.e2e.js` case at 1440px and 390px (192 passed, 1 skipped). |
| Rollback path | In `public/scripts/tags.js`, remove the `if (!empty)` block under the `SillyBunny:` marker in `showHiddenTags`. The picker still skips the expander through `TAG_SELECTOR`, but the expander chip stays in the filter list after the first open, each later open clicks it again, and an active tag beyond the 50th is listed out of order. No saved data changes, because the block only removes chips that the repeat print draws again. Then remove the cases of `tests/unit/sillybunny-tag-filter-expander.test.js` that expect no expander and the sorted order, and the expander and order checks of the `tests/character-list.e2e.js` case. |
| Last reviewed | 2026-11-23, #1010 review (the removal is limited to the chips of its own print). |
| Owner | UI overhaul integrator. |

### Utility dialogs - shared content rows
| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js`; `public/scripts/personas.js`; `public/scripts/secrets.js`; `public/scripts/scrapers.js`; `public/scripts/utils.js`; `public/scripts/extensions/regex/index.js`; `public/scripts/extensions/quick-reply/src/QuickReplySet.js`; `public/scripts/extensions/quick-reply/style.css`; `public/scripts/extensions/stable-diffusion/index.js`. Templates remain unchanged. |
| Area | Recent Chats settings, persona creation, Add Secret, regex import target, Quick Reply transfer/copy, image prompt review, web/wiki/transcript scrapers, icon picker. |
| Divergence reason | Upstream builds these small forms as popups with loose labels, checkboxes and numeric inputs that overflow on phones. SillyBunny adopts the same inputs into shared rows, so each form scrolls in one body and keeps its IDs, values and validation. |
| Target seam | `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`; shared rows, toggle-row, select-row and Popup frame. |
| Adapter shape | Keep source control identities, IDs/names/values, native handlers, Popup mainInput/inputResults and upstream validation. Adopt numeric inputs without adding normalization. Copy uses an existing custom response appended after the main response so Transfer remains the default; forward select-trigger shortcuts. Load the transfer adapter lazily to keep the set model free of UI-only imports. Icon search stays in the body because Popup has no search option; icon buttons gain keyboard activation and share the body scroller. Add Secret retains Popup's source textarea (upstream has neither a password input nor autocomplete-off), and `clearContent` keeps its Alert heading because `aria-labelledby` points at it. Preserve YouTube's existing post-close language-listener timing. The adapters reshape the Popup in `onOpening`, so the first frame already shows the rows. |
| Protecting tests | `tests/unit/utility-dialogs.test.js`; `tests/utility-dialogs.e2e.js`; `tests/dialog-opening-layout.e2e.js`; full Jest; dialog-tier, popup-scroll, misc-form-dialogs, persona-editor, character-list, welcome-starter-pack-actions and quick-reply-bar-layout E2E; `tests/utility-dialog-first-paint.e2e.js`. |
| Validation | Root lint; full Jest; diff check; frontend budgets; Chromium desktop/mobile E2E with intercepted settings, secret, avatar, Quick Reply, scraper and image routes. Utility E2E blocks service workers so request interception also covers extension modules. 2026-11-04: `tests/utility-dialogs.e2e.js` and the utility checks in `tests/dialog-opening-layout.e2e.js` pass in Chromium at 1440×900 and 390×844. |
| Rollback path | Remove the `utilityFormOptions()`, `regexImportOptions()`, `quickReplyTransferOptions()`, `scraperDialogOptions()` and `iconPickerOptions()` spreads and their `onClose` calls in the listed files. Delete the marked rules in `quick-reply/style.css`. Then drop `tests/unit/utility-dialogs.test.js` and `tests/utility-dialogs.e2e.js`. |
| Last reviewed | 2026-11-05, PR #870 (opening layout). |
| Owner | UI overhaul integrator. |

### Miscellaneous form dialogs - shared content rows
| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js`; `public/scripts/power-user.js`; `public/script.js`; `public/scripts/extensions.js`; `public/scripts/user.js`. Templates remain unchanged. |
| Area | Creator Notes CSS scope, external media, AI Custom CSS, message screenshot range, extension install/branch selection, account forms. |
| Divergence reason | Upstream builds the Creator Notes CSS choice, external media, AI Custom CSS, message screenshot, extension install and account forms as popups with raw radios and inputs. SillyBunny adopts the same controls into shared rows, so they fit phones and scroll in one body while keeping their IDs, values and native events. |
| Target seam | `public/scripts/sillybunny-editor/adapters/misc-dialogs.js`; shared rows, toggle-row, select-row and Popup frame. |
| Adapter shape | Preserve source inputs, native events, IDs/names/values, password types and autocomplete. Adopt radio inputs rather than mirror them. Move Popup-owned URL/branch and screenshot inputs into the scrolling body; retain mainInput and inputResults. Screenshot rows retain text input/parseInt semantics without new clamping. Dispose select observers while retaining source selects for post-close reads. Reset and delete affirmatives default to Cancel. The screenshot caller in `script.js` composes the adapter's `onOpening` with its own focus and selection of the start field. Since 2026-11-18 (UI polish sweep, task 7.16): `promptForMessageScreenshotRange` in `public/script.js` waits for the previous screenshot dialog's `show()` to resolve before it builds the next, because a closing Popup stays in the document until its exit animation ends and the form's fixed IDs would exist twice. |
| Protecting tests | `tests/unit/misc-dialogs.test.js`; `tests/misc-form-dialogs.e2e.js`; existing row/Popup contract, message-screenshot, dialog-tier, popup-scroll, preset/lorebook and Connection Manager suites; `tests/utility-dialog-first-paint.e2e.js`. `tests/message-screenshot.e2e.js` ("never holds two screenshot forms when reopened while the first dialog is closing"). |
| Validation | Root lint; full Jest; frontend budgets; Chromium E2E at 1440×900 and 390×844 with intercepted settings, extension and account writes. |
| Rollback path | Remove the `creatorStylesPreferenceOptions()`, `externalMediaOptions()`, `customCssAiOptions()`, `messageScreenshotOptions()`, `installExtensionOptions()`, `switchBranchOptions()` and `accountFormOptions()` spreads in `chats.js`, `power-user.js`, `script.js`, `extensions.js` and `user.js`. Remove the Cancel defaults on the reset and delete confirmations. Then drop `tests/unit/misc-dialogs.test.js` and `tests/misc-form-dialogs.e2e.js`. |
| Last reviewed | 2026-11-18, UI polish sweep (task 7.16: the screenshot dialog's reopen). |
| Owner | UI overhaul integrator. |

### Preset and lorebook dialogs - shared content rows
| Field | Value |
| --- | --- |
| File | `public/scripts/preset-manager.js`; `public/scripts/world-info.js`; `public/scripts/personas.js`; `public/script.js`. Templates and `index.html` remain unchanged. |
| Area | Master settings import/export, preset deletion, embedded lorebook batch import, sorting, character/persona/chat lorebook assignment. |
| Divergence reason | Upstream shows preset import, export and deletion choices, lorebook sorting and lorebook assignment as popups with raw checkboxes and selects. SillyBunny builds shared rows from the same controls, with Select All only for long lists, so they fit phones while writes and persistence stay upstream. |
| Target seam | `public/scripts/sillybunny-editor/adapters/preset-lorebook-dialogs.js`; shared row, select-row and Popup-frame modules. |
| Adapter shape | Prepare native choices before Popup construction; show Select All only above five candidates and exclude it from preset results. Move custom sorting inputs into the content in `onOpening` without changing inputResults; nullable spin rows preserve empty values while retaining default numeric clamping. Mirror existing lorebook selects, reuse the auxiliary Select2 placeholder and hide only its picker sentinel, retain desktop Select2 initialization, release observers/IDs onClose. Keep section writes, sorting, imports and assignment persistence upstream. Final preset deletion also defaults to Cancel. The character lorebook dialog in `script.js` still sets up Select2 in `onOpen`: the shared select row hides the Select2 container, so the late setup changes nothing visible. |
| Protecting tests | `tests/unit/preset-lorebook-dialogs.test.js`; `tests/unit/sillybunny-editor-rows.test.js`; `tests/unit/popup-contract.test.js`; `tests/preset-lorebook-dialogs.e2e.js`; WorldInfoSorting, world-info-editor, persona-editor, sillybunny-preset-autosave, character-list, sillybunny-dialog-tiers and popup-scroll E2E; `tests/dialog-opening-layout.e2e.js`; `tests/utility-dialog-first-paint.e2e.js`. |
| Validation | Root lint; full Jest; frontend budgets; Chromium E2E at 1440×900 and 390×844 with intercepted writes. 2026-11-04: `tests/preset-lorebook-dialogs.e2e.js` and the Preset and Lorebook checks in `tests/dialog-opening-layout.e2e.js` pass in Chromium at 1440×900 and 390×844. |
| Rollback path | Remove the `presetChoicesOptions()` spread in `preset-manager.js`, the `embeddedLorebookOptions()` and `lorebookSortingOptions()` calls in `world-info.js`, and the `lorebookSelectOptions()` calls in `script.js`, `personas.js` and `world-info.js`. Remove the Cancel default on the final preset deletion. Then drop `tests/unit/preset-lorebook-dialogs.test.js` and `tests/preset-lorebook-dialogs.e2e.js`. |
| Last reviewed | 2026-11-05, PR #870 (opening layout). |
| Owner | UI overhaul integrator. |

### `public/scripts/extensions/connection-manager/index.js` and `style.css` - profile dialog rows
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/connection-manager/index.js`; `public/scripts/extensions/connection-manager/style.css`. Templates remain unchanged. |
| Area | Connection profile forms, deletion selection, folders, and details. |
| Divergence reason | Upstream shows Connection Profile creation, deletion, folder and detail popups with raw checkboxes and lists that overflow on phones. SillyBunny builds shared rows from the same template nodes, so they scroll and fit phones, and final deletions default to Cancel. |
| Target seam | `public/scripts/extensions/connection-manager/sillybunny-dialogs.js`; shared row and Popup-frame modules. |
| Adapter shape | Prepare template rows before Popup construction; forward tier/title/defaultResult and lifecycle options. Final destructive confirmations default to Cancel and mark the affirmative destructive in `onOpening`. Save and Update keeps its result/action as a neutral footer response. Keep exclusion events, folder-item ancestry, profile saving, and results upstream. Release row IDs on refresh/close. Extension CSS only scopes adapter content. |
| Protecting tests | `tests/unit/connection-manager-dialogs.test.js`; `tests/unit/sillybunny-editor-rows.test.js`; `tests/connection-manager-dialogs.e2e.js`; connection-profile-change-notice, sillybunny-connections-layout, popup-scroll, and sillybunny-dialog-tiers E2E; `tests/utility-dialog-first-paint.e2e.js`; `tests/destructive-first-paint.e2e.js`. |
| Validation | Root lint; full Jest; frontend budgets; Chromium E2E at desktop, portrait, and landscape sizes. |
| Rollback path | In `index.js`, remove the imports and calls of `profileDialogOptions()`, `adaptProfileDeletion()`, `adaptProfileFolders()` and `adaptProfileDetails()`, and the tier, title and `defaultResult` options that go with them. Delete the marked rules in `style.css`. Saved profiles are not touched. Then drop `tests/unit/connection-manager-dialogs.test.js` and `tests/connection-manager-dialogs.e2e.js`. |
| Last reviewed | 2026-11-05, PR #870 (opening layout). |
| Owner | UI overhaul integrator. |

### `public/scripts/popup.js` and `public/css/popup.css` - shared dialog frame hook
| Field | Value |
| --- | --- |
| File | `public/scripts/popup.js`; `public/css/popup.css` (cascade overrides only; this work leaves it unchanged); `public/css/popup-safari-fix.css` (only the Chat History height rules; see the Chat History entry). |
| Area | Popup lifecycle and dialog presentation. |
| Divergence reason | Upstream Popup clips its content with fixed heights and hidden overflow, so long dialogs cannot scroll, and every popup has the same size and look. SillyBunny frames each Popup as an Alert, Dialog or Window through one small hook, with a single scrolling body and a sheet on phones, while the Popup API and results stay the same. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js`; `public/scripts/sillybunny-editor/dialog.js`; tier CSS in `public/css/sillybunny-theme.css`. |
| Adapter shape | `popup.js` imports `framePopup`, forwards optional `tier`/`title`/`size`, calls `opened()` after `showModal()`, `closing()` when hiding, and `dispose()` after removal. All response buttons remain descendants of `buttonControls`; custom responses use a measured footer wrapper inside it and do not grow to fill it. Cascade overrides correct upstream sizing and hidden overflow, including Safari. Window framing locks content-sized height after first layout and uses one fill opt-in for list-heavy and editor surfaces. A framed Dialog or Window opened over another framed surface becomes a page with Back and Close. `framePopup` registers each frame as a level in `public/scripts/sillybunny-editor/page-chain.js`, so Close walks the chain one level at a time. It wraps `complete` on the Popup instance, not in `popup.js`, so a chain Close can wait for a completion that is already running. `popup.js` also stores the `onOpening` option. `opened()` ends with it, in the same task as `showModal()`, through `runOpening()` in `popup-frame.js`, which logs a throw so the dialog still opens, calls `contentChanged()` so that the frame lays out again (the height lock and the response bar), and finishes the CSS transitions the handler started. `onOpen` keeps its upstream timing, after the opening animation. |
| Protecting tests | `tests/unit/popup-contract.test.js`, `tests/unit/sillybunny-popup-frame.test.js`, `tests/unit/sillybunny-dialog.test.js`, `tests/unit/sillybunny-page-chain.test.js`, `tests/popup-scroll.e2e.js`, `tests/sillybunny-dialog-frame.e2e.js` (including `page chains`), `tests/window-dialogs.e2e.js`, `tests/dialog-opening-layout.e2e.js`, and the popup-touching dialog suites; `tests/utility-dialog-first-paint.e2e.js` (every frame from the first, motion on, 1440×900 and 390×844, also in the WebKit config). |
| Validation | `npm run lint`; focused Jest suites for Popup contract/frame/dialog/rows and Tag/Folder Managers; `popup-scroll`, dialog-frame, Tag Manager and Folder Manager Chromium E2E; frontend budget check. WebKit is unavailable on this host because Playwright's system dependencies are missing. 2026-10-27 (`4ef8c438b`, page chains): the full Jest suite had 448 suites and 6,807 tests passed; 239/239 Chromium E2E passed across the dialog, Window, tier, scroll, overlay, Tag Manager, Folder Manager and Chat Archive suites. `popup.js` is unchanged. 2026-11-05 (first paint, `onBeforePaint` before it was unified with `onOpening`): two review rounds; the first-paint spec failed on the old sources (21 of 21, then 16 of 16 with only the newer adapters reverted) and passes 39 of 39 in Chromium and in the WebKit container; the affected dialog specs pass in Chromium on two shards; full unit, lint and frontend budgets pass. 2026-11-04 (`onOpening`): the full Jest suite had 446 suites and 6,924 tests passed; 11 server and file-system suites (36 tests) failed on this Windows host and read no changed file. 357/357 Chromium E2E passed across the dialog, Window, tier, scroll, swipe, accessibility and opening suites; 71/71 WebKit E2E passed across `dialog-opening-layout` and `sillybunny-dialog-frame`. The real Moonlit Echoes stylesheet, injected into `tests/dialog-opening-layout.e2e.js` and the swipe opening check, passed 20/21: the Admin Window grows 2 px on that theme at 390×844. Firefox was not run. |
| Rollback path | In `public/scripts/popup.js`, remove the `framePopup` import, the `tier`, `title` and `size` options with their typedef lines, the `this.sbFrame = framePopup(...)` call, and the `opened()`, `closing()` and `dispose()` calls. Remove the `onOpening` option with its typedef line and field, and rename `onOpening` to `onOpen` in its callers. Popups then use the upstream layout, and callers that still pass `tier` or `title` have those options ignored. Delete `popup-frame.js` and `page-chain.js` only after every adapter that uses them is removed. Then drop `tests/unit/sillybunny-popup-frame.test.js` and `tests/sillybunny-dialog-frame.e2e.js`, and update `tests/unit/popup-contract.test.js`. |
| Last reviewed | 2026-11-05, PR #870 (opening layout). |
| Owner | UI overhaul integrator. |

### `public/script.js` and `public/scripts/user.js` - destructive Popup defaults
| Field | Value |
| --- | --- |
| File | `public/script.js`; `public/scripts/user.js`. |
| Area | Character and user deletion confirmations. |
| Divergence reason | Upstream confirms character and user deletion with the affirmative response as the default. SillyBunny makes Cancel the default result and marks the delete button as destructive, so a stray Return cannot delete. |
| Target seam | `public/scripts/sillybunny-editor/popup-frame.js`. |
| Adapter shape | Pass the negative defaultResult and add `is-destructive` to `okButton` in `onOpening`. |
| Protecting tests | `tests/unit/popup-contract.test.js`; `tests/unit/sillybunny-popup-frame.test.js`; `tests/sillybunny-dialog-tiers.e2e.js`; `tests/destructive-first-paint.e2e.js`. |
| Validation | Root lint; full Jest suite; Chromium dialog-tier and mobile template checks. |
| Rollback path | Remove the `defaultResult: POPUP_RESULT.NEGATIVE` option and the `onOpening` callback that adds `is-destructive` from the marked confirmations in `public/script.js` and `public/scripts/user.js`. Then update the destructive-default cases in `tests/sillybunny-dialog-tiers.e2e.js` and `tests/unit/popup-contract.test.js`. |
| Last reviewed | 2026-11-05, PR #870 (opening layout). |
| Owner | UI overhaul integrator. |

### `public/script.js`, `public/scripts/RossAscends-mods.js` and `public/style.css` - chat render lifecycle
| Field | Value |
| --- | --- |
| Area | Chat lifecycle. |
| Divergence reason | SillyBunny adds mobile batching, bottom pinning, manual-scroll suppression, long-chat anchoring, streaming DOM throttles, issue `#167` scroll stability behavior, and issue `#911` off-screen message skipping (`content-visibility` on laid-out history in `public/style.css`, plus swipe refreshes that only touch buttons whose display changes). |
| Target seam | `public/scripts/chat-render-lifecycle/`.; `public/scripts/sillybunny-home/greeting-art-opening.js` (`shouldHoldChatAtTop`) for the greeting picture's opening hold |
| Adapter shape | Keep exported compatibility functions in `public/script.js`; delegate initial-load bottom landing, bottom-scroll decisions, scheduling, scroll intent/state, anchor preservation, replacement/media anchoring, off-screen message tracking, and update batching to the lifecycle module. `scrollChatElementToBottom` returns early while `shouldHoldChatAtTop()` holds a freshly opened, greeting-only Reisen or Tewi chat at its top, so the greeting picture and name row are in view on open; the hold is not skipped for `force`, because a chat load's own pins are forced. The resize compensation in `RossAscends-mods.js` skips while held, so a banner that shrinks the chat cannot push it off the top. The hold ends on a second message, user scroll input, a native scroll away from the top, or 3 s (longer than the load lock at `script.js` 2400 + 250 ms). |
| Protecting tests | `tests/chat-scroll-edges.test.js`, `tests/mobile-streaming.test.js`, `tests/chat-render-lifecycle-index.test.js`, `tests/chat-render-lifecycle-bottom-scroll.test.js`, `tests/chat-render-lifecycle-rollout-guard.test.js`, `tests/chat-render-lifecycle-anchor.test.js`, `tests/chat-render-lifecycle-scheduler.test.js`, `tests/chat-render-lifecycle-scroll-intent.test.js`, `tests/chat-render-lifecycle-scroll-state.test.js`, `tests/chat-render-lifecycle-offscreen-messages.test.js`, `tests/chat-render-lifecycle-script-wiring.test.js`, `tests/chat-scroll-state-machine.e2e.js`, `tests/chat-send-scroll.e2e.js`, `tests/chat-scroll-regressions.e2e.js`, future lifecycle unit tests.; `tests/unit/sillybunny-greeting-art-opening.test.js` (the predicate, every release path, the per-opening refusal, wiring checks that the sink and the resize compensation are guarded and not skipped for `force`, and the hold outlasting the load lock), `tests/greeting-art.e2e.js` (Start New Chat and Temporary Chat open at the top with no frame painted elsewhere; sending, Go to bottom by mouse and keyboard, wheel and PageDown end the hold) |
| Validation | 2026-11-14 (chat-load bottom pin, `#993`): `npm run lint`, `npm run lint` in `tests/`, lifecycle Jest (`chat-render-lifecycle-script-wiring.test.js`, the other `chat-render-lifecycle-*` suites, `chat-scroll-edges.test.js`, `mobile-streaming.test.js`), `npm run check:frontend-budgets`, e2e `chat-scroll-regressions.e2e.js`, `chat-send-scroll.e2e.js` and `chat-scroll-state-machine.e2e.js`. 2026-11-03 (greeting picture opening hold): unit 87 greeting-picture tests, full unit 8,799 (one environment-only failure); e2e `--workers=1` `greeting-art` 47, `chat-scroll-regressions` 14, `chat-send-scroll` 1, `chat-scroll-state-machine` 1, `temporary-chat` 76, `home-assistants` 130, `home-mode-memory` 36; `check:frontend-budgets`. |
| Rollback path | Disable affected lifecycle routes with the permanent device-local kill switch while correcting the routed implementation. |
| Last reviewed | 2026-11-14 chat-load bottom pin frames that end with the bottom lock (nightly issue `#993`); 2026-11-03, PR #870 greeting picture opening hold. |
| Owner | Refactor integrator. |

### `public/script.js` - generation lifecycle
| Field | Value |
| --- | --- |
| Area | Generation lifecycle. |
| Divergence reason | SillyBunny generation flow needs explicit UI lock, stop, agent-generation, and unblock decisions while preserving provider calls, prompt assembly, token accounting, and persistence in the existing generation path. |
| Target seam | `public/scripts/generation-lifecycle/`. |
| Adapter shape | Keep exported generation functions in `public/script.js`; delegate send-button lock state, stop-generation request state, and unblock cleanup decisions to the lifecycle module. `Generate()` also asks the module whether to buffer and intercept the main output: `shouldBufferMainGenerationOutput()` and `applyMainGenerationOutputInterceptors()` call `resolveGenerationOutputBufferState()`. After interception, `Generate()` reads `messageChunk` again from the intercepted text only for a reply that is not a continuation. A continuation keeps the chunk of text that the model added, as in SillyTavern, so that auto-continue stops on a continuation that adds no text. |
| Protecting tests | `tests/generation-lifecycle.test.js`, `tests/generation-lifecycle-wiring.test.js`, `tests/in-chat-agents-generation-ui-wiring.test.js`, `tests/story-mode-request-controls.test.js` (auto-continue after a continuation with and without new text, and the chunk after an interceptor rewrite), existing export-surface coverage. |
| Validation | `npm run test:unit --prefix tests -- story-mode-request-controls.test.js generation-lifecycle.test.js generation-lifecycle-wiring.test.js pathfinder-generation-wiring.test.js script-export-surface.test.js`, full `npm run test:unit --prefix tests`, `npm run lint`, `npm run lint --prefix tests`, `npm run check:frontend-budgets`, and a Chromium run of the app against a local stub of a Chat Completion model that answers each continuation with no text: 2 requests with the `if (!isContinue)` conditions, and requests that repeat until Stop without them. |
| Rollback path | Revert lifecycle calls in `public/script.js` while keeping existing provider and prompt paths intact. For the auto-continue chunk, remove the two `if (!isContinue)` conditions after the `applyMainGenerationOutputInterceptors()` calls. Auto-continue then repeats a non-streamed or buffered continuation that adds no text until the user stops it. The conditions write no persistent data, so no cleanup is needed. |
| Last reviewed | 2026-11-12 issue #972 auto-continue after a continuation that adds no text. |
| Owner | Refactor integrator. |

### `public/script.js`, `public/scripts/openai.js`, `public/scripts/textgen-settings.js`, `public/scripts/kai-settings.js`, `public/scripts/nai-settings.js`, `public/scripts/horde.js`, `public/scripts/custom-request.js`, `src/util.js`, and `src/endpoints/backends/chat-completions.js` - provider request errors
| Field | Value |
| --- | --- |
| File | `public/script.js`, `public/scripts/openai.js`, `public/scripts/textgen-settings.js`, `public/scripts/kai-settings.js`, `public/scripts/nai-settings.js`, `public/scripts/horde.js`, `public/scripts/custom-request.js`, `src/util.js`, `src/endpoints/backends/chat-completions.js`. |
| Area | Generation lifecycle: failed provider requests. |
| Divergence reason | Upstream shows only the HTTP reason phrase when a request fails, so a bad key, a missing model, a rate limit and an outage look alike. SillyBunny shows the provider's own message with a one-line hint for 401 and 403, 404, 429 and 5xx, and the server keeps the provider's status in `X-Upstream-Status` when it maps a 401 to 400 so the browser does not reset its Basic auth. |
| Target seam | `public/scripts/sillybunny-request-errors.js` (the error toast: the provider's own message, plus a hint for 401/403, 404, 429 and 5xx) and `public/scripts/sillybunny-provider-message.js` (finds the provider's sentence in a response body; the server imports it too). |
| Adapter shape | Browser: one import and a `showRequestError(...)` or `createFailedResponseError(...)` call at each failed-response site (`onError` and the error branch of `Generate` in `public/script.js`; the failure paths of `openai.js`, `textgen-settings.js`, `kai-settings.js`, `nai-settings.js`, `horde.js` and `custom-request.js`); `tryParseStreamingError` in `openai.js` returns a boolean. Server: `forwardFetchResponse` in `src/util.js` sends the provider's status in `X-Upstream-Status` when it maps a 401 to 400; `chat-completions.js` puts the provider's message, at most 300 characters, in non-streaming error bodies. |
| Protecting tests | `tests/sillybunny-request-errors.test.js`, `tests/sillybunny-request-error-sites.test.js`, `tests/util.test.js`, `tests/nai-settings.test.js`, `tests/sillybunny-conversation-core-generation-regressions.test.js`, `tests/request-errors.e2e.js`. |
| Validation | `npm run lint`; the focused unit tests and the full unit suite with `--maxWorkers=3`; `npm run check:frontend-budgets`; `request-errors.e2e.js` 10/10 on a Bun server; code review 2026-11-04. |
| Rollback path | Put the original failure handling back at each site that calls `showRequestError()` or `createFailedResponseError()`: `onError` and the error branch of `Generate` in `public/script.js`, and the failure paths in `public/scripts/openai.js`, `textgen-settings.js`, `kai-settings.js`, `nai-settings.js`, `horde.js` and `custom-request.js`. Restore the three `toastr.error` branches in `tryParseStreamingError`, remove the `X-Upstream-Status` header from `forwardFetchResponse` in `src/util.js` and the provider message from non-streaming error bodies in `src/endpoints/backends/chat-completions.js`, then delete `sillybunny-request-errors.js` and `sillybunny-provider-message.js` with their tests. No saved data changes. |
| Last reviewed | 2026-11-04, `feat/home-mascot-overhaul` (#870). |
| Owner | Generation lifecycle owner. |

### `public/script.js` and `public/scripts/openai.js` - Send and Connect feedback without a connection
| Field | Value |
| --- | --- |
| File | `public/script.js`, `public/scripts/openai.js`. |
| Area | Generation lifecycle and API connection: Send with no connection, Connect with an empty key. |
| Divergence reason | SillyBunny must say why Send and Connect do nothing without a connection, and keep the draft. Upstream posts the message with no reply and no explanation, and Connect with an empty key field does nothing visible. |
| Target seam | `public/scripts/sillybunny-connection-notices.js` (`notifyNotConnected`, `flagMissingKey`). |
| Adapter shape | `public/script.js`: one import; `sendTextareaMessage` returns before any chat change when `online_status` is `no_connection` or not yet known and the draft is not a slash command, and calls `notifyNotConnected()`; the Send button handler calls it where it already refused offline activation. Upstream behaviour change: Enter with no connection no longer posts the user's message without a reply. `public/scripts/openai.js`: `onConnectButtonClick` calls `flagMissingKey(...)` for a user's press (`e.originalEvent` present) when the key field is empty. |
| Protecting tests | `tests/sillybunny-connection-notices.test.js`, `tests/connection-notices.e2e.js`, `tests/roleplay-composer-visibility.e2e.js`, `tests/conversation-composer-connection.e2e.js`, `tests/sillybunny-conversation-core-roleplay-queue.test.js`. |
| Validation | `npm run lint`; the focused unit tests; `npm run check:frontend-budgets`; the four e2e specs on a Bun server; code review 2026-11-04. |
| Rollback path | Remove the `notifyNotConnected` import and its two calls in `public/script.js` (`sendTextareaMessage` and the Send button handler), and the `flagMissingKey` import and call in `onConnectButtonClick` in `public/scripts/openai.js`. Enter with no connection then posts the message with no reply again, and Connect with an empty key field does nothing visible. No saved data changes. |
| Last reviewed | 2026-11-04, `feat/home-mascot-overhaul` (#870). |
| Owner | Generation lifecycle owner. |

### `public/script.js`, `public/scripts/group-chats.js`, `public/scripts/reasoning.js`, and `src/endpoints/chats.js` - server-owned chat generations
| Field | Value |
| --- | --- |
| File | `public/script.js`, `public/scripts/group-chats.js`, `public/scripts/reasoning.js`, `src/endpoints/chats.js` |
| Area | Generation lifecycle and chat persistence. |
| Divergence reason | SillyBunny lets the server finish a chat reply when the page that asked for it goes away, because phones freeze and close background tabs during a generation. `Generate()` must send a commit plan with each committable request, mark its streaming message so the server replaces only an unfinished reply, and skip its own save when the server kept its copy. Upstream stops the stream on `beforeunload`, which a leave-site prompt can cancel, so the hand-off and the stop run on `pagehide`. A group reply written this way must carry the rest of its round so the round can go on, and the server must save chats with the same locking, integrity and backup handling as a browser save. |
| Target seam | `public/scripts/server-generations.js`, `public/scripts/resumable-generation.js`, `public/scripts/generation-commit-plan.js`, `src/generation-commit.js`, and for conversation replies `public/scripts/conversation-commit-plan.js`, `src/conversation-generation-commit.js`, and in `public/scripts/sillybunny-conversation/` `reply-commit-plan.js`, `reply-steps.js`, `reply-finalizer.js`, `reply-finalizer-browser.js`, `rounds.js`, `round-resume.js`, `round-resume-browser.js`, `reply-events.js` and `reply-events-browser.js`. |
| Adapter shape | `Generate()` registers a commit plan before each committable request (`registerGenerationCommitPlan()`), then awaits `settleGenerationCommit()` before it saves the finished reply; on `committed` it unblocks and calls `reloadServerCommittedReply()` instead of saving. `StreamingProcessor.onStartStreaming()` sets `extra[GENERATION_PLACEHOLDER_KEY]` on the streaming message, and `finalizeIntermediaryMessage()` and `finalizeStoppedMessage()` delete it. The window `pagehide` handler stops the stream unless the page goes into the back/forward cache; the `beforeunload` handler no longer stops it. `generateGroupWrapper()` records the members still to speak in `groupRoundRemaining`, read by `getGroupRoundRemaining()`, and `resumeGroupRound()` runs them. `parseAutoReasoningFromString()` exposes the live reasoning parse. `generateRaw()` and `generateRawData()` take a `commit` option, `{ plan, state }`: `generateRawData()` registers `commit.plan` on its own abort signal, the one that reaches `fetchResumable()`, right before the request (`registerGenerationCommitPlan(abortController.signal, commit?.plan ?? null)`), and sets `commit.state` from `settleGenerationCommit()` when the data is in. Only a conversation reply passes it (`generateConversationRaw()` in `public/scripts/sillybunny-conversation/generation.js`); every other caller leaves it null, and a null plan registers nothing. `updateChatRecords()` saves through `trySaveChat()`, whose `integrity` option restores a chat's earlier slug when a commit is taken back. |
| Protecting tests | `tests/story-mode-request-controls.test.js`, `tests/resumable-generation-frontend.test.js`, `tests/server-generations-frontend.test.js`, `tests/server-generation-commit.test.js`, `tests/server-generation-commit.e2e.js`, `tests/pathfinder-streaming-origin.test.js`, `tests/chat-render-lifecycle-script-wiring.test.js`, and for the seam in `generateRaw()` and `generateRawData()` `tests/conversation-reply-script-seam.test.js`, `tests/sillybunny-conversation-core-generation-regressions.test.js` and `tests/conversation-server-replies.e2e.js`. |
| Validation | `npm run test:unit --prefix tests -- story-mode-request-controls.test.js resumable-generation-frontend.test.js server-generations-frontend.test.js server-generation-commit.test.js pathfinder-streaming-origin.test.js pathfinder-generation-wiring.test.js`, `npm run test:e2e --prefix tests -- server-generation-commit.e2e.js` against Bun 1.3.14 and Node servers, `conversation-reply-script-seam.test.js` and `tests/conversation-server-replies.e2e.js` for the conversation seam, `npm run lint`, `npm run check:frontend-budgets`. |
| Rollback path | Remove the `registerGenerationCommitPlan()` and `settleGenerationCommit()` calls, the `GENERATION_PLACEHOLDER_KEY` lines in `onStartStreaming()`, `finalizeIntermediaryMessage()` and `finalizeStoppedMessage()`, and the `pagehide` handler, then put `streamingProcessor.onStopStreaming()` back in the `beforeunload` handler. Requests then carry no commit plan, so the server never writes replies, and `fetchResumable()` still resumes dropped streams. `getGroupRoundRemaining()`, `resumeGroupRound()` and `parseAutoReasoningFromString()` are used only by `public/scripts/server-generations.js` and `src/generation-commit.js`, so they go with those modules; `updateChatRecords()` is also called by `src/conversation-cleanup.js`, so it stays while conversation storage does. To take out only the conversation seam, remove the `commit` option of `generateRaw()` and `generateRawData()` with its `registerGenerationCommitPlan()` and `settleGenerationCommit()` calls. A conversation reply that goes through `generateRaw()`, which is every reply of a user who has no conversation connection profile, then carries no commit plan, and a page that closes loses it; a reply through a connection profile still carries one. |
| Last reviewed | 2026-11-25, `feat/conversation-mode-improvements` (conversation replies through the server-owned path). |
| Owner | Generation lifecycle owner. |

### `public/script.js` - stopped streaming replies
| Field | Value |
| --- | --- |
| File | `public/script.js` |
| Area | Generation lifecycle and chat persistence. |
| Divergence reason | SillyBunny must finish and save a reply that Stop interrupts. Stop clears `streamingProcessor` before `Generate()` reaches `onFinishStreaming()`, the only path that ends the reasoning, records its duration, removes the server-generation placeholder mark and saves the chat, so a reply stopped during reasoning would stay on Thinking with no duration and a reply stopped during its text would be lost on reload. |
| Target seam | `none yet`: the steps use private `StreamingProcessor` state, so they stay in `public/script.js`; `public/scripts/generation-lifecycle/` keeps the stop decision. |
| Adapter shape | `stopGeneration()` calls `StreamingProcessor.finalizeStoppedMessage()` after `onStopStreaming()` and does not await it. The method removes `extra[GENERATION_PLACEHOLDER_KEY]`, applies the stream's pending reasoning and calls `reasoningHandler.finish()`, which persists `extra.reasoning`, `extra.reasoning_duration` and `extra.reasoning_type` and emits `STREAM_REASONING_DONE`. Then it calls `syncMesToSwipe()`, `updateMessageBlock()` and `saveChatConditional()`. It does not emit `MESSAGE_RECEIVED`. `#isOriginMessage()`, split out of `#isCurrent()`, stops it when the chat or the message changes, because Stop has already cleared `streamingProcessor` and the run. The `pagehide` handler calls only `onStopStreaming()`, so a page that goes away still hands its reply to the server. |
| Protecting tests | `tests/story-mode-request-controls.test.js` (Stop during streamed reasoning, a chat change after Stop, explicit cancellation), `tests/server-generation-commit.e2e.js` (Stop during streamed reasoning on desktop and mobile), `tests/generation-lifecycle-wiring.test.js`, `tests/pathfinder-streaming-origin.test.js`, `tests/resumable-generation-frontend.test.js`. |
| Validation | `npm run lint`, `npm run lint --prefix tests`, `npm run test:unit --prefix tests -- story-mode-request-controls.test.js pathfinder-streaming-origin.test.js pathfinder-generation-wiring.test.js generation-lifecycle resumable-generation-frontend.test.js`, full `npm run test:unit --prefix tests`, `npm run check:frontend-budgets`, `npm run test:e2e --prefix tests -- server-generation-commit.e2e.js` against a Bun 1.4.4 server at 1440x900 and at 390x844 with an iPhone user agent. |
| Rollback path | Remove the `finalizeStoppedMessage()` call from `stopGeneration()` and the method. Stop then leaves the stopped reply unsaved and its reasoning in the thinking state, with a null `extra.reasoning_duration`. `#isOriginMessage()` can stay, because `#isCurrent()` returns the same result through it. Saved chats need no change, because the method writes only existing message fields. |
| Last reviewed | 2026-10-29 Stop during streamed reasoning fix. |
| Owner | Generation lifecycle owner. |

### `public/script.js` - temporary response lengths
| Field | Value |
| --- | --- |
| File | `public/script.js` |
| Area | Generation lifecycle and settings. |
| Divergence reason | SillyBunny runs requests with their own `responseLength` at the same time. Conversation Mode sends the replies of a group DM together, and In-Chat Agents, Summarize and Conversation Mode's memory summary and schedule pass their own lengths through `generateRaw()` and `generateQuietPrompt()`. SillyTavern's `TempResponseLength` keeps one saved value. When two such calls overlap, the second call saves the temporary length of the first as the original, and that length stays in `amount_gen` or `oai_settings.openai_max_tokens`, where the next settings save stores it as the user's Response (tokens) or Chat Completion max tokens. Each call must remove only its own change, so that the setting returns to the user's value in every order. |
| Target seam | `public/scripts/generation-response-length-overrides.js`. |
| Adapter shape | `TempResponseLength` keeps its name and holds one `createResponseLengthOverrides()` object that reads and writes `oai_settings.openai_max_tokens` and `amount_gen`. `save()` returns the override of its call. `generateQuietPrompt()` and `generateRawData()` keep it in `responseLengthOverride`, pass it to `restore()` and `setupEventHook()`, and restore it in their `finally` blocks. `restore(null)`, which `saveSettingsInner()` calls, removes every override. `setupEventHook()` makes the override wait for its event and registers one listener for each of `CHAT_COMPLETION_SETTINGS_READY` and `GENERATE_AFTER_DATA`, and an event removes the override of its setting that started to wait last. `removeEventHook()` and the `eventHook` variables of the two callers are removed. |
| Protecting tests | `tests/generation-response-length-overrides.test.js`, `tests/story-mode-request-controls.test.js` (`overlapping temporary response lengths`). |
| Validation | `npm run lint`, `npm run lint --prefix tests`, `npm run test:unit --prefix tests -- story-mode-request-controls.test.js generation-response-length-overrides.test.js`, full `npm run test:unit --prefix tests`, `npm run check:frontend-budgets`, and a Chromium run of the app with stubbed generation routes: two `generateRaw()` calls with a `responseLength` that start together or nest, on Chat Completion, Text Completion and KoboldAI, leave both settings as they were. With the `script.js` of `4e82939a7` the setting ends at the length of the first call and the next settings save sends that length. Linux: full `npm run test:unit --prefix tests`. |
| Rollback path | Put back SillyTavern's `TempResponseLength` class and its calls in `generateQuietPrompt()` and `generateRawData()`, remove the import, and delete the module and `tests/generation-response-length-overrides.test.js`. In `tests/story-mode-request-controls.test.js`, remove the import of the module, the `createResponseLengthOverrides` line of the context and the `overlapping temporary response lengths` block, because the suite does not load without the module. Generations that overlap then leave a temporary length in the Response (tokens) preset or in the Chat Completion max tokens again. The overrides write no persistent data, so no cleanup is needed. |
| Last reviewed | 2026-11-12 overlapping temporary response lengths. |
| Owner | Generation lifecycle owner. |

### `public/script.js`, `src/endpoints/backends/chat-completions.js`, and `src/prompt-converters.js` - Gemini replies that end early
| Field | Value |
| --- | --- |
| File | `public/script.js`, `src/endpoints/backends/chat-completions.js`, `src/prompt-converters.js`. |
| Area | Generation lifecycle (Gemini finish reporting, fetch idle timeout and thinking levels). |
| Divergence reason | SillyBunny must tell the user when a Gemini reply stops at a token limit, because thinking counts against the output limit and each request has its own cap, so a stopped reply looks finished or is saved blank. It must also keep long thinking from hitting Bun's fetch idle timeout, and send `high` for the `xhigh` and `max` levels on Gemini 4, which documents no level above it. |
| Target seam | `public/scripts/generation-request-controls.js` owns the finish checks. The server changes are `none yet`: they sit on the Gemini request handlers and in `calculateGoogleBudgetTokens()`, and no SillyBunny module wraps those. |
| Adapter shape | `public/script.js`: `StreamingProcessor.providerLengthFinish`, set first in `#applyProseLimit()`, and one `warnsOnGenerationLengthFinish()` branch ahead of each reasoning-only toast in `Generate()`. `chat-completions.js`: `timeout: 0` on the generateContent and Interactions fetches; `finish_reason: 'length'` and a separate empty-reply error for `MAX_TOKENS` and `CONTINUATION` in `sendMakerSuiteRequest()`; `INTERACTION_CUT_OFF_STATUSES` in `transformInteractionToChatCompletion()`; a final length chunk from `finishStream()` in `forwardInteractionStream()`. `prompt-converters.js`: `xhigh` and `max` send `high` on Gemini 4 in `getGemini3ThinkingLevel()`. |
| Protecting tests | `tests/story-mode-request-controls.test.js`, `tests/google-model-request.test.js`, `tests/gemini-interactions.test.js`, `tests/prompt-converters.test.js`. |
| Validation | `npm run lint`, `npm run lint --prefix tests`, `npm run test:unit --prefix tests -- story-mode-request-controls.test.js google-model-request.test.js gemini-interactions.test.js prompt-converters.test.js pathfinder-generation-wiring.test.js`, full `npm run test:unit --prefix tests`, `npm run check:frontend-budgets`, `npm run test:e2e --prefix tests -- server-generation-commit.e2e.js`, Bun and Node.js boots, and a browser replay of each finish against a local stub of the Gemini API at desktop and mobile widths. |
| Rollback path | Remove the two `warnsOnGenerationLengthFinish()` branches, `providerLengthFinish`, the cut-off handling in `chat-completions.js`, the two `timeout: 0` options and the Gemini 4 branch in `getGemini3ThinkingLevel()`. The changes do not write persistent data, so no cleanup is needed. |
| Last reviewed | 2026-11-04 Gemini long decode reporting fix. |
| Owner | Generation lifecycle owner. |

### `src/endpoints/backends/chat-completions.js` - Gemini long decode
| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/chat-completions.js`. |
| Area | Generation lifecycle (Gemini replies across several requests). |
| Divergence reason | SillyBunny must continue a Gemini reply across several requests until it finishes, because Gemini 4 can write one reply over several requests and a single request stops at its per-request cap. The client sees one reply, streamed or not. |
| Target seam | `src/gemini-long-decode.js` owns the continuation loop, the stream stitching and the request rules. |
| Adapter shape | `sendMakerSuiteRequest()`: `sendRequest()` around the fetch, `capFirstGenerateContentBody()` for the first request, `continueGenerateContentStream()` around the response that `forwardFetchResponse()` receives, `collectGenerateContentHops()`, `mergeGenerateContentHops()` and `getGenerateContentText()` on the non-streaming path, and `getVertexApiVersion()` in the Vertex URLs. `sendGeminiInteractionsRequest()`: `continueInteractionStream()` around the response that `forwardInteractionStream()` receives, and `collectInteractionHops()` with `mergeInteractionHops()` on the non-streaming path. In both handlers, `sendHop()` calls `extendLifetime()` on the resumable generation before each later request. |
| Protecting tests | `tests/gemini-long-decode.test.js`, `tests/google-model-request.test.js`, `tests/gemini-interactions.test.js`, `tests/resumable-generations.test.js`. |
| Validation | `npm run lint`, `npm run lint --prefix tests`, `npm run test:unit --prefix tests -- gemini-long-decode.test.js google-model-request.test.js gemini-interactions.test.js resumable-generations.test.js`, full `npm run test:unit --prefix tests`, `npm run check:frontend-budgets`, `npm run test:e2e --prefix tests -- server-generation-commit.e2e.js`, Bun and Node.js boots, a browser replay of multi-request replies against a local stub of the Gemini API at desktop and mobile widths, and live replies of up to 70,000 tokens through a local relay to Vertex AI. |
| Rollback path | Put the direct `fetch()` calls, `generateResponse.json()` results and the text expression back in the two handlers, put `v1` back in the Vertex URLs, delete `src/gemini-long-decode.js` and remove `extendLifetime()` from `src/resumable-generations.js`. The changes do not write persistent data, so no cleanup is needed. |
| Last reviewed | 2026-11-05 Gemini long decode. |
| Owner | Generation lifecycle owner. |

### `src/endpoints/chats.js` - chat save, load, search, and recent fast paths
| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js` |
| Area | Chat persistence, recovery fast paths, backup deduplication/pruning, chat search, and recent chats. |
| Divergence reason | Upstream's chat save, load, search, and recent endpoints re-read, re-parse, and re-hash the full JSONL file multiple times per save, issue seven `fsync` barriers with full-file pre-write copies, and perform O(M^2) buffer rescans during chat search. SillyBunny delegates bounded stat-tuple caching, row-level diffs, hard-linked pre-write backups, raw-row load responses, and O(M*F) incremental search to `src/chat-io-fastpath.js` while preserving all crash-recovery and zero-data-loss invariants. |
| Target seam | `src/chat-io-fastpath.js` and `src/chat-recovery.js`. |
| Adapter shape | Delegate bounded stat-tuple caching (`chatStateCache`, `chatInfoCache`, `backupDedupeCache`), durable and backup atomic writers, crash-safe in-place writes with Barriers #1 to #3 (`writeChatFileInPlaceFast`), hard-linked pre-write backups (`tryHardLinkPreWriteBackupSync`), and Schwartzian 1-stat backup pruning (`pruneBackupsByPrefix`) to `src/chat-io-fastpath.js` and `writeLatestChatSnapshotTrusted()` in `src/chat-recovery.js`. In `src/endpoints/chats.js`, keep row-level header/message comparison (`isSameChatSaveContentFast`, `isChatSaveExtensionFast`), raw-row `/api/chats/get` response assembly (`sendChatLoadResponse`), O(M*F) incremental fragment search (`createFragmentSearchMatcher`), O(1) `Set` pinned-chat sorting in `/recent`, `bigint` `fs.promises.stat` in `getChatInfo()`, and cache invalidation on save/rename/delete/import routes, each marked `SillyBunny:`. |
| Protecting tests | `tests/chat-save-fastpath-differential.test.js`, `tests/chat-recovery.test.js`, `tests/chat-recovery-endpoints.test.js`, `tests/chat-integrity-rotation.test.js`, `tests/chat-save-destructive-write.test.js`, `tests/chat-backups.test.js`, `tests/chat-backup-sequence.test.js`, `tests/chat-info.test.js`, `tests/prove-368-differential.test.js`. |
| Validation | `npm run lint`, `npm run lint --prefix tests`, `npm run test:unit --prefix tests -- --maxWorkers=2 chat-save-fastpath-differential.test.js`, `bun test chat-save-fastpath-differential.test.js`, and existing chat/recovery Jest suites. |
| Rollback path | Revert the marked `SillyBunny:` fast-path hunks in `src/endpoints/chats.js` and `writeLatestChatSnapshotTrusted()` in `src/chat-recovery.js`, and delete `src/chat-io-fastpath.js` and `tests/chat-save-fastpath-differential.test.js`. On-disk chat JSONL, recovery `.latest.jsonl`, and backup formats remain 100% identical to upstream, so rollback requires no data migration. |
| Last reviewed | 2026-11-26, PR #1036. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/chats.js`, `public/script.js`, `public/scripts/group-chats.js`, and `public/scripts/extensions.js` - chat save integrity
| Field | Value |
| --- | --- |
| Area | Chat persistence and data-loss prevention. |
| Divergence reason | SillyBunny must reject stale cross-device chat saves instead of allowing last-write-wins overwrites that destroy newer messages. |
| Target seam | None yet; keep the save-contract adapter minimal until chat persistence has a dedicated fork seam. |
| Adapter shape | Rotate chat metadata integrity in `trySaveChat()`, return the new token from normal and group save routes, store the returned token in the active client metadata after successful saves, and bind debounced metadata saves to the active chat generation. |
| Protecting tests | `tests/chat-integrity-rotation.test.js`; manual two-instance stale-save smoke before release. |
| Validation | `npm run test:unit --prefix tests -- chat-integrity-rotation.test.js chat-save-guard.test.js`, `node --check src/endpoints/chats.js`, `node --check public/script.js`, `node --check public/scripts/group-chats.js`, `node --check public/scripts/extensions.js`, `npm run lint`, Node/Bun server smoke. |
| Rollback path | Revert the integrity rotation response contract and client adoption to the prior per-load integrity behavior. |
| Last reviewed | 2026-08-11 PR #754 remote-save integrity fix. |
| Owner | Bugfix integrator. |

### `src/endpoints/files.js`, `src/endpoints/chats.js`, `src/endpoints/groups.js`, `src/endpoints/vectors.js`, and `src/endpoints/assets.js` - user folder paths and route errors
| Field | Value |
| --- | --- |
| File | `src/endpoints/files.js`, `src/endpoints/chats.js`, `src/endpoints/groups.js`, `src/endpoints/vectors.js`, `src/endpoints/assets.js`. |
| Area | Data Bank file delete and verify, group chat lists, chat export, chat info, group delete, vector indexes and purge, asset delete and download, and character asset lists. |
| Divergence reason | SillyBunny must keep user-supplied file, group chat, vector and asset paths inside their folders and answer bad input from the route itself. Paths there were checked with a string prefix, which also accepts sibling folders that start with the same name, or not at all, and a throw in a stream or readline event crashes the server. |
| Target seam | none yet. |
| Adapter shape | `files.js`: `/delete` and `/verify` check the joined path with `isPathUnderParent()` instead of `startsWith()`. `chats.js`: the new `getGroupChatPath()` returns the chat file path for a string or number ID whose path stays inside the group chats folder, and null otherwise; `/search` and `/recent` skip an ID that it refuses. `/export` runs its whole body inside one `try` block, answers 400 for a `file` that is not a string or that sanitizes to an empty name, and awaits a promise that its read stream and readline settle, with `error` listeners on both; its `line` listener skips a line that throws and logs one warning with the count. `getChatInfo()` reads `mes` only when it is a string. `groups.js`: `hasValidChatIds()` makes `/create` and `/edit` answer 400 for a chat list with an ID that `getGroupChatPath()` refuses, and `/delete` answers 400 for an `id` that is not a string or a number. `vectors.js`: `getIndex()` throws `InvalidVectorFolderError` for a source or collection ID that sanitizes to an empty name, `regenerateCorruptedIndexErrorHandler()` answers 400 for that error and catches errors from its own regeneration, and `/purge` answers 400 for a collection ID that sanitizes to an empty name. `assets.js`: `validateAssetFileName()` refuses a value that is not a string; `/download`, `/delete` and `/character` compare the category with `===`; `/character` answers 400 for a `name` that is not a string; `/download` writes through `pipeline()` instead of `pipe()` and `finished()`, and its catch block answers only when `response.headersSent` is false. |
| Protecting tests | `tests/route-guards-scenarios.test.js` and `tests/route-guards-rows.test.js`; the rows use the hostile file name harness in `tests/util/hostile-file-names-*.js`. `tests/base64-atomic-writes.test.js` mocks `util.js` with `isPathUnderParent`, which `files.js` imports. |
| Validation | `npm run test:unit --prefix tests -- route-guards-scenarios.test.js route-guards-rows.test.js` (each test fails with the base commit's version of the files it covers: all 31 with the first four files, and the 12 asset tests with `assets.js`), the suites that load these routers, `npm run lint`, `npm run lint --prefix tests`, one request for each guard on Bun 1.4.4 and Node 24.22.1 scratch servers, and the new suites on Linux with Node 24. |
| Rollback path | Revert the hunks in the five files, delete `tests/route-guards-scenarios.test.js` and `tests/route-guards-rows.test.js`, and remove `isPathUnderParent` from the `util.js` mock in `tests/base64-atomic-writes.test.js`. No stored data or settings change. |
| Last reviewed | 2026-11-05 user folder paths and route errors, with the asset routes. |
| Owner | Server and data compatibility integrator. |

### `public/index.html`, `public/style.css`, `public/css/mobile-styles.css`, `public/script.js`, and `public/scripts/group-chats.js` - group chat branch creation
| Field | Value |
| --- | --- |
| Area | Chat lifecycle and mobile shell. |
| Divergence reason | SillyBunny's Start new chat menu path already flushes pending saves and clears the active chat before delegating to group chat creation, so the group branch creator must not run a second navigation-save guard that can abort and repaint the current chat. New group branches also need fresh integrity metadata and a member greeting before the first save, plus a compact group-greeting action beside Speak Now on desktop and mobile. |
| Target seam | None yet; group chat branch creation still lives in the upstream-origin chat modules. |
| Adapter shape | Keep `doNewChat()` as the stock menu adapter and pass a narrow `chatAlreadyPrepared` option; keep standalone group creation guarded, and tell `getGroupChat()` when the chat id was freshly created so validation trusts the active empty branch until its JSONL exists. Initialize empty, untainted group chats as fresh, seed one member greeting before the first save, emit first-message events after the chat-changed event, and keep the Add New Greeting button in the existing group speaker control row. |
| Protecting tests | `tests/group-chat-greetings-qol.test.js`, `tests/group-chat-info.test.js`, static validation in `tests/chat-integrity-rotation.test.js`. |
| Validation | `node --check public/scripts/group-chats.js`, `npm run test:unit --prefix tests -- group-chat-greetings-qol.test.js chat-integrity-rotation.test.js group-chat-info.test.js`, `npm run lint`, `git diff --check`. |
| Rollback path | Revert the state-based fresh-chat detection, option plumbing, and newly-created load hint to restore the previous `createNewGroupChat(groupId)` path. |
| Last reviewed | 2026-06-23 group chat greeting initialization fix. |
| Owner | Bugfix integrator. |

### `public/scripts/sillybunny-tabs.js` - shell chat controls (fork seam reference)
| Field | Value |
| --- | --- |
| Area | Mobile shell, top-bar layout, chat navigation, and preset/API sync. |
| Divergence reason | SillyBunny shell owns top/bottom navigation, chat controls, drawers, mobile actions, search shortcut focus, viewport-reset dispatches, and mirrored connection-profile controls that interact with chat and API state. Its top bar keeps every control and the title clear of each other at any width: as the window narrows, the title shortens, the labels drop, the title hides, and Quick Access buttons that still do not fit move into a Quick Access menu. The per-device icons-only setting drops the labels on desktop, and at most one destination is active, the view on screen. |
| Target seam | `public/scripts/chat-render-lifecycle/` for chat scroll requests; `public/scripts/mobile-shell-lifecycle/` for drawer/nav/viewport behavior; `public/scripts/preset-api-sync-lifecycle/` for active API and connection-profile mirror decisions. |
| Adapter shape | Shell code keeps DOM wiring and requests lifecycle decisions for drawer bounds, viewport sync order, drawer-bound scheduling, overlay exclusivity, inline drawer auto-close and persistence keys, modal inert policy, search shortcut pre-focus, viewport reset timing, active API connect-button lookup, connection-profile source binding, connection-profile source mutation rebind decisions, connection-profile mirror state, connection-profile mirror updates, connection-profile status text, and connection-strip open state. Keep the top-bar fit (labels, title, Quick Access overflow) in `resolveTopbarFit()`, `fitTopbar()` and `observeTopbarFit()`, the one child order in `SB_TOPBAR_GROUP_ORDER`, the desktop Icons only switch in `createNavigationSettingsGroup()`, the active destination in `syncSettingsPageActiveButton()` and `syncHomeButtonState()`, and the narrow integration points in `buildTopBar()`, `stopProxyPointerPropagation()`, `syncCharacterShellTabs()`, `syncCharacterDrawerStateFromDom()`, `setActiveTab()`, `updateTopBarBrand()`, `updateShortcutButton()`, and `initAll()`. `initRetiredKeys(...)` is called from `initAll()`; the Interface drawer holds Splash Character, Background Visibility and Bottom Bar Size, and the Frontend Icon row is gone. |
| Protecting tests | `tests/mobile-shell-lifecycle.test.js`, `tests/mobile-shell-lifecycle-drawer-bounds.test.js`, `tests/mobile-shell-lifecycle-viewport-sync.test.js`, `tests/mobile-shell-lifecycle-overlay-exclusion.test.js`, `tests/mobile-shell-lifecycle-inline-drawers.test.js`, `tests/mobile-shell-lifecycle-wiring.test.js`, `tests/mobile-shell-smoke.e2e.js`, `tests/topbar-label-tap-cycle.test.js`, `tests/topbar-layout.e2e.js`, `tests/preset-api-sync-lifecycle.test.js`, `tests/preset-api-sync-lifecycle-wiring.test.js`, future shell smoke checks for drawer/tab/preset/chat-scroll behavior. |
| Validation | `node --check public/scripts/sillybunny-tabs.js`, `npm run lint`, `npm run test:unit --prefix tests -- topbar-label-tap-cycle.test.js mobile-shell-lifecycle-wiring.test.js`, `npm run check:frontend-budgets`, `topbar-layout.e2e.js` width sweeps, `topbar-upgrade.e2e.js`, `topbar-extension-adoption.e2e.js`, desktop/mobile icons-only browser smoke, plus the existing shell lifecycle unit and e2e packs. |
| Rollback path | Keep shell calls narrow so a bad adapter route can be reverted without removing shell UI. |
| Last reviewed | 2026-11-14 top-bar fit and single active destination (first written for PR #685 icons-only top bar). |
| Owner | Refactor integrator and mobile shell owner. |

### `public/scripts/browser-fixes.js` - mobile viewport reset guard
| Field | Value |
| --- | --- |
| Area | Mobile shell. |
| Divergence reason | SillyBunny must restore scroll and avoid re-pinning the root while mobile keyboard close/reset events are still settling. |
| Target seam | `public/scripts/mobile-shell-lifecycle/index.js` (`createMobileDocumentPanTouchStart`, `shouldBlockMobileDocumentPan`). |
| Adapter shape | Keep reset scheduling, transient fixed-position cleanup, scroll restoration, and reapply suppression in the mobile browser fix helper. The multi-touch zoom block (`blockMultiTouchZoom`) and the pan guard (`blockDocumentPanFromShellGaps`) stay as `{ passive: false }` listeners on `document` for every mobile browser, and the listeners that never cancel stay passive. The pan guard reads the scroll ancestry of its target once on `touchstart` (`createMobileDocumentPanTouchStart`), so a `touchmove` calls no `getComputedStyle`. `orientationchange` pins the root with `position: fixed` on every platform, also while a field has the focus. |
| Protecting tests | `tests/mobile-shell-lifecycle-wiring.test.js`; `tests/unit/browser-fixes-touch-guards.test.js`; `tests/unit/browser-fixes-ios-position-fix.test.js`; `tests/unit/perf-compositor-scroll-and-preload.test.js`. |
| Validation | `npm run lint`, `npm run lint --prefix tests`, `npm run test:unit --prefix tests -- mobile-shell-lifecycle-wiring.test.js unit/browser-fixes-touch-guards.test.js unit/browser-fixes-ios-position-fix.test.js unit/perf-compositor-scroll-and-preload.test.js`. Real touch events in Chromium with Pixel 7 emulation: a one-finger pull and a two-finger pinch on `#chat`, a Customize shell and a dialog are cancelled as often as without the PR. |
| Rollback path | Restore the prior reset timeout and remove scroll restoration/reapply suppression if mobile viewport behavior regresses. |
| Last reviewed | 2026-11-27, PR #1033 (touch guards kept on `document`; the cheaper `touchstart` precomputation of the pan guard stays). |
| Owner | Refactor integrator and mobile shell owner. |

### `public/index.html` and `public/script.js` - message actions
| Field | Value |
| --- | --- |
| Area | Chat message actions. |
| Divergence reason | DESIGN.md "Chat Transcript": a labelled message menu replaces upstream's inline `.extraMesButtons` expansion, and deleting a message always confirms with Cancel focused. |
| Target seam | `public/scripts/sillybunny-message-actions.js`, `public/scripts/sillybunny-action-menu.js`, `public/scripts/sillybunny-delete-confirm.js`. |
| Adapter shape | `#message_template`: `.extraMesButtons` reordered into menu sections with Checkpoint and Delete + Add Swipe moved in; Delete, Copy, Edit, and `.extraMesButtonsHint` (`fa-ellipsis-vertical`) follow in the row; edit row starts Cancel, Confirm. `script.js`: `deleteMessage()` calls `confirmMessageDeletion()`; `.mes_edit_delete` confirms unless `fromSlashCommand`. Upstream's `.extraMesButtonsHint` click handler is left in place and pre-empted in the capture phase. |
| Protecting tests | `tests/foundation/message-actions.e2e.js`. |
| Validation | `npm run lint`, `npm run build:frontend`, `npm run check:frontend-budgets`, foundation Playwright (chromium, all sizes). |
| Rollback path | Restore the upstream template block and `deleteMessage()` popup call; the SillyBunny modules then only add the menu on top. |
| Last reviewed | 2026-10-02, PR #870. |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js` and `public/index.html` - tool recursion limit setting
| Field | Value |
| --- | --- |
| Area | Settings and tool calling. |
| Divergence reason | SillyBunny exposes a tool-call recursion limit control that must persist and drive the actual runtime cap instead of showing the browser range midpoint. |
| Target seam | `public/scripts/tool-call-recurse-limit.js`. |
| Adapter shape | Keep `openai.js` limited to settings map/default wiring, load/change synchronization, and assigning `ToolManager.RECURSE_LIMIT`; keep `index.html` default values aligned with the runtime default. |
| Protecting tests | `tests/tool-call-recurse-limit.test.js`, `tests/tool-call-recurse-limit-wiring.test.js`. |
| Validation | `npm run test:unit --prefix tests -- tool-call-recurse-limit.test.js tool-call-recurse-limit-wiring.test.js`, `node --check public/scripts/openai.js`, `node --check public/scripts/tool-call-recurse-limit.js`, `npm run lint`, `npm run check:frontend-budgets`. |
| Rollback path | Remove the setting map/default and input handler, leaving `ToolManager.RECURSE_LIMIT` at its static default. |
| Last reviewed | 2026-06-06 tool recursion limit fix. |
| Owner | Bugfix integrator. |

### `public/scripts/mobile-streaming.js` - platform streaming policy (fork seam reference)
| Field | Value |
| --- | --- |
| Area | Mobile streaming. |
| Divergence reason | SillyBunny needs iOS WebKit conservative streaming and optional smooth-streaming bypass behavior. |
| Target seam | Keep this as platform policy consumed by `chat-render-lifecycle`; do not let it own DOM orchestration. |
| Adapter shape | Export pure policy helpers for effective smooth streaming, reduced DOM work, and update intervals. |
| Protecting tests | `tests/mobile-streaming.test.js`, future lifecycle streaming tests. |
| Validation | Existing unit tests plus future lifecycle checks. |
| Rollback path | Disable conservative policy flags while preserving base streaming path. |
| Last reviewed | 2026-05-26 refactor plan. |
| Owner | Refactor integrator. |

### `public/scripts/extensions.js` - extension boot lifecycle
| Field | Value |
| --- | --- |
| Area | Extension boot. |
| Divergence reason | SillyBunny extension boot needs duplicate manifest protection, deterministic activation ordering, dependency/module gating, disabled dependency handling, and client-version checks while preserving the existing extension runtime loading hooks. |
| Target seam | `public/scripts/extension-boot-lifecycle/`. |
| Adapter shape | Extension runtime keeps fetch/script/style/hook behavior and delegates manifest registration, dedupe keys, activation ordering, and activation eligibility decisions to the lifecycle module. |
| Protecting tests | `tests/extension-boot-lifecycle.test.js`, `tests/extension-boot-lifecycle-wiring.test.js`, `tests/extensions-disable.test.js`. |
| Validation | `npm run test:unit --prefix tests -- extension-boot-lifecycle.test.js extension-boot-lifecycle-wiring.test.js extensions-disable.test.js`, `npm run lint --prefix tests -- extension-boot-lifecycle.test.js extension-boot-lifecycle-wiring.test.js`, `npm run lint`, `npm run check:frontend-budgets`. |
| Rollback path | Revert helper calls in `extensions.js` while leaving extension settings and runtime load paths unchanged. |
| Last reviewed | 2026-05-28 extension boot lifecycle wiring. |
| Owner | Refactor integrator and extension runtime owner. |

### `public/scripts/extensions.js` - extension module URLs
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js`. |
| Area | Extension boot, cache and module identity. |
| Divergence reason | TODO(copy) |
| Target seam | `buildExtensionModuleUrl()` and `buildExtensionAssetUrl()` in `public/scripts/extension-boot-lifecycle/index.js`. |
| Adapter shape | `addExtensionScript()` and `callExtensionHook()` load the extension's JavaScript entry module through `buildExtensionModuleUrl()`, which gives a URL with no query. `getExtensionAssetUrl()` calls `buildExtensionAssetUrl()` and keeps the `?v=` client version for templates, stylesheets, manifests and locale files. `prefetchExtensionAsset()` hints a script by its module URL, so the hint matches the URL that the loader uses. Upstream loads the entry module by the same bare path. |
| Protecting tests | `tests/extension-boot-lifecycle.test.js` (URL choice), `tests/extension-boot-lifecycle-wiring.test.js` (loader call sites), `tests/extension-module-identity.e2e.js` (a TTS provider setting is saved and `tts/index.js` loads once; no bundled extension module loads under two URLs). |
| Validation | `npm run test:unit --prefix tests -- extension-boot-lifecycle.test.js extension-boot-lifecycle-wiring.test.js extensions-disable.test.js`, `e2e tests/extension-module-identity.e2e.js` (Bun) and the same spec against `npm run start:node`, `npm run lint`, `npm run lint --prefix tests`, `npm run check:frontend-budgets`. |
| Rollback path | TODO(copy) |
| Last reviewed | 2026-11-13 F-291, TTS provider settings lost to a second `tts/index.js` instance. |
| Owner | TODO(copy) |

### `public/scripts/extensions/quick-reply/` - active set canonicalization
| Field | Value |
| --- | --- |
| Area | Extension quick replies, settings, and automation. |
| Divergence reason | SillyBunny needs duplicate Quick Reply set names from saved/imported data to resolve to one canonical active set so buttons, auto-execute, API lookup, settings selectors, and persisted chat/character links do not duplicate or disappear. |
| Target seam | `public/scripts/extensions/quick-reply/src/quick-reply-set-list.js`. |
| Adapter shape | Keep call sites using normalized set/link helpers for load, render, API, auto-execute, and settings traversal. |
| Protecting tests | `tests/quick-reply-set-list.test.js`, `tests/quick-reply-config.test.js`, `tests/quick-reply-button-ui.test.js`, `tests/quick-reply-auto-execute.test.js`, `tests/quick-reply-api.test.js`. |
| Validation | `npm run test:unit --prefix tests -- quick-reply-set-list.test.js quick-reply-config.test.js quick-reply-button-ui.test.js quick-reply-auto-execute.test.js quick-reply-api.test.js`, `npm run lint`, `npm run check:frontend-budgets`. |
| Rollback path | Remove helper calls and revert to exact-name set/link traversal if canonicalization regresses saved Quick Reply data. |
| Last reviewed | 2026-06-02 Quick Replies duplicate fix. |
| Owner | Refactor integrator and extension runtime owner. |

### `public/scripts/ooc-blocks.js` - prompt context retention (fork seam reference)
| Field | Value |
| --- | --- |
| Area | Prompt context and settings. |
| Divergence reason | SillyBunny exposes OOC and raw HTML retention depth where `0` must keep the active turn while stripping older context messages. |
| Target seam | `public/scripts/ooc-blocks.js`. |
| Adapter shape | Keep retention-depth normalization and message-depth checks in this module; keep settings copy in `public/index.html` aligned with behavior. |
| Protecting tests | `tests/ooc-blocks.test.js`. |
| Validation | `npm run test:unit --prefix tests -- ooc-blocks.test.js`, `npm run lint`, `npm run check:frontend-budgets`. |
| Rollback path | Revert the comparison and settings copy to previous strip-at-zero behavior. |
| Last reviewed | 2026-06-02 active-turn retention fix. |
| Owner | Refactor integrator. |

### `public/scripts/samplerSelect.js` - selected sampler storage
| Field | Value |
| --- | --- |
| Area | Preset/API sync and sampler settings. |
| Divergence reason | SillyBunny persists text-generation sampler visibility and manual priority while guarding startup from slow IndexedDB reads that could otherwise overwrite saved selections with fallback state. |
| Target seam | `public/scripts/sampler-storage.js`. |
| Adapter shape | Keep `samplerSelect.js` as the DOM/settings adapter and delegate timeout-backed storage loading to `sampler-storage.js`. |
| Protecting tests | `tests/sampler-storage.test.js`. |
| Validation | `npm run test:unit --prefix tests -- sampler-storage.test.js`, `npm run lint`, `npm run check:frontend-budgets`. |
| Rollback path | Revert the storage helper import and save guard, returning to direct `localforage.getItem('selectedSamplers')` loading. |
| Last reviewed | 2026-06-02 sampler storage timeout guard. |
| Owner | Refactor integrator and preset/API sync owner. |

### `public/script.js`, `public/scripts/power-user.js`, `public/index.html`, `public/lib.js`, and `package.json` - markdown-it as the default Markdown engine
| Field | Value |
| --- | --- |
| File | `public/script.js`, `public/scripts/power-user.js`, `public/index.html`, `public/lib.js`, `package.json` (with `package-lock.json` and `bun.lock`). |
| Area | Chat message rendering and settings. |
| Divergence reason | SillyBunny renders chat Markdown with markdown-it by default and keeps Showdown as a user choice, because Showdown 2.1.0 has had no release since April 2022 and renders nested emphasis, `#hashtag`, escaped underscores and unclosed code fences wrongly (issue `#955`). Upstream has only Showdown. |
| Target seam | `public/scripts/markdown-engine.js` (the converter) and `public/scripts/sillybunny-markdown-engine-row.js` (the Customize row). |
| Adapter shape | `reloadMarkdownProcessor()` starts with one block: when `normalizeMarkdownEngine(power_user.markdown_engine)` is `markdown-it`, which it is for every value except the exact `showdown` id, missing and unknown values included, it sets `converter` to `createMarkdownItConverter({ markdownit, markdownItEmoji, markdownItCjkFriendly }, { getNonMarkdownStrings })` and returns it; `showdown` runs the unchanged Showdown block. Startup calls `reloadMarkdownProcessor()` before the settings load, so the converter is markdown-it until `loadPowerUserSettings()` calls it again. `getNonMarkdownStrings` returns `substituteParams(power_user.markdown_escape_strings)`, or an empty string when that setting is empty. `power-user.js` adds the `markdown_engine` default (`MARKDOWN_ENGINES.MARKDOWN_IT`), loads `#markdown_engine` with the normalized value without writing it back and then dispatches a native `input` event on the select, and on `change` stores the normalized value, calls `saveSettingsDebounced()`, calls `reloadMarkdownProcessor()` and awaits `reloadCurrentChat()`. `index.html` adds the labelled `#markdown_engine` select after Auto-fix Markdown, with markdown-it as the first option and a subtitle placeholder (`TODO(copy)`, marked `data-sb-copy-placeholder`). Before the shell splits the settings, `sillybunny-tabs.js` calls `presentMarkdownEngineRow()`, which replaces that label and select with a toggle row (`createToggleRow()`) of the two options. The select stays in the document, hidden, inside the row, as the stored value, and the row follows its `input` and `change` events. `sillybunny-settings-content.js` lists `#markdown_engine` in the `message-display` rows after `#auto_fix_generated_markdown`. `lib.js` imports `markdown-it`, the `full` plugin of `markdown-it-emoji` and `markdown-it-cjk-friendly`, and adds them to its default and named exports. `package.json` lists the three packages. `script.js` gains no exports, and its `converter` binding and type are unchanged. While markdown-it is the engine, the object in that binding has `makeHtml` and the Showdown methods `addExtension`, `removeExtension`, `useExtension`, `setOption`, `getOption`, `getOptions`, `setFlavor`, `getFlavor`, `listen` and `makeMarkdown`. Each of them does nothing, returns the type that Showdown returns (`getOptions()` a new empty object, `getOption()` `undefined`, `getFlavor()` `vanilla`, `listen()` the converter, `makeMarkdown()` its input string), and logs one console warning for each method name for the whole page. While Showdown is the engine, the object is the Showdown converter. |
| Protecting tests | `tests/markdown-engine.test.js`, `tests/markdown-engine-parity.test.js` (element structure against Showdown with `tests/util/sillybunny-showdown.js`, and each intended difference), `tests/markdown-engine-wiring.test.js` (the adapter, the Showdown options that the parity test mirrors, the `lib.js` exports, the setting, the select, and the order of the save and the chat reload), `tests/markdown-engine-converter-api.test.js` (the Showdown methods on both converters, their return types and their warnings), `tests/unit/sillybunny-markdown-engine-row.test.js` (the toggle row, its place in Message Display and its settings search text), `tests/script-export-surface.test.js`, `tests/markdown-engine.e2e.js` (Customize > Messages at 1440x900 and 390x844: each choice re-renders the open chat, is saved and survives a reload; a saved Showdown choice, a missing choice and an unknown choice load; Auto-fix Markdown on; the arrow keys; the Showdown methods on the markdown-it converter). |
| Validation | `npm run test:unit --prefix tests -- markdown-engine.test.js markdown-engine-parity.test.js markdown-engine-wiring.test.js markdown-engine-converter-api.test.js sillybunny-markdown-engine-row.test.js sillybunny-settings-content.test.js script-export-surface.test.js`; `npm run test:e2e -- markdown-engine.e2e.js` from `tests/`; the suites that read the changed files as text: `android-streaming-settings-ui.test.js core-message-transparency.test.js message-model-icon-label.test.js openai-model-capabilities.test.js sillybunny-accent-profiles.test.js theme-custom-css-import.test.js chat-render-lifecycle-script-wiring.test.js script-module-identity.test.js sillybunny-settings-tabs.test.js locale-validators.test.js startup-module-graph.test.js mobile-css-budgets.test.js frontend-asset-middleware.test.js persona-management-ui.test.js`; `npm run lint`, `npm run lint --prefix tests`, `npm run check:frontend-budgets`. `public/lib.js` built through `webpack.config.js` with `outputPath` under Node.js 24.22.1 and Bun 1.4.4, and a bundle of its three new imports, built the same way, rendered Markdown through `createMarkdownItConverter()` on both runtimes. Frozen `bun install` on Bun 1.4.4 and 1.3.14 left `bun.lock` byte-identical. |
| Rollback path | To make Showdown the default again: let `normalizeMarkdownEngine()` return markdown-it only for the exact `markdown-it` id, set the `markdown_engine` default back to `MARKDOWN_ENGINES.SHOWDOWN` and list Showdown first in the select, which the toggle row follows. Settings saves write the in-memory default, so a profile that saved its settings while markdown-it was the default keeps `markdown-it` until the user picks Showdown. To remove markdown-it: remove the markdown-it block from `reloadMarkdownProcessor()`, the `markdown_engine` default, load line and `change` handler from `power-user.js`, the label and select from `index.html`, the `presentMarkdownEngineRow()` call and import from `sillybunny-tabs.js`, the `#markdown_engine` row from `sillybunny-settings-content.js`, the file `sillybunny-markdown-engine-row.js`, and the three imports and export entries from `lib.js`; then remove the three packages from `package.json` and regenerate both lockfiles. Showdown then renders every chat again, whatever a profile saved. A saved `markdown_engine` value stays in the settings and nothing reads it; no chat, character or preset data changes. |
| Last reviewed | 2026-11-21 pull request `#991`: the engine choice is a toggle row, the choice is saved before the chat reloads, and the markdown-it converter has the Showdown methods. Earlier: 2026-11-12 issue `#955`: markdown-it becomes the default Markdown engine. |
| Owner | Feature maintainer. |

### `public/index.html` - boot assets and settings copy
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Settings and frontend boot. |
| Divergence reason | SillyBunny keeps `script.js` loaded through its canonical URL, keeps OOC/HTML retention settings copy synchronized with active-turn depth behavior, and exposes core background transparency sliders without requiring Moonlit Echoes. `script.js` must NEVER carry a `?v=` query: every module imports `../script.js` bare, and a versioned tag URL splits ES-module identity so `script.js` evaluates twice and registers every delegated handler twice (all inline-drawer toggles break). Stale-cache protection comes from `src/middleware/frontend-assets.js` serving JS with `Cache-Control: no-cache`, not from URL versioning. |
| Target seam | `public/scripts/ooc-blocks.js` for retention behavior; `public/css/sillybunny-chat-styles.css` and `public/scripts/power-user.js` for core transparency behavior. |
| Adapter shape | Keep HTML changes limited to static boot references and settings labels/tooltips. v1.9.0 swaps the Figtree preload/stylesheet links for Adwaita Sans/Mono, drops the Figtree Google Font preset (saved `Figtree` values still load as a custom Google Font), bumps fork stylesheet cache versions, and points the theme reset tooltip at `Libadwaita Dark`. Keep each changed cache key aligned with its fork stylesheet and deferred runtime loader; `css/sillybunny-theme.css?v=` changes with that sheet (the art panels added the `--sb-dialog-aside` width to the Dialog and Window tiers). A favicon block under `<!-- SillyBunny: favicons … -->` has four `rel="icon"` links to `img/sillybunny/logo-{16,32,48,64}.png`; the apple-touch links keep `img/apple-icon-*`. The logo wiring moves `style.css` to `?v=20261105d` at both call sites and `css/sillybunny-tabs.css` and `css/sillybunny-mobile-shell.css` to `?v=20261104h`, and `login.html` loads `css/login.css?v=20261104h`; every stylesheet has one key at every product call site (`login.html` loads `style.css` with no key). |
| Protecting tests | `tests/script-module-identity.test.js`, `tests/frontend-assets.test.js`, `tests/ooc-blocks.test.js`, `tests/core-message-transparency.test.js`, `tests/mobile-css-budgets.test.js`, `tests/header-icon-button-parity.e2e.js`, `tests/in-chat-agents-list.e2e.js`, `tests/mobile-character-toggle-and-panels.e2e.js`. `tests/sillybunny-conversation-favicon-badge.test.js` (the unread badge starts from the 32 px link), `tests/frontend-contract-audit.test.js`, `tests/frontend-asset-middleware.test.js`. |
| Validation | Unit tests for script identity and frontend assets, the focused status-page and mobile Characters E2E cases, `npm run check:frontend-budgets`, and browser smoke at desktop and mobile widths. |
| Rollback path | Restore versioned `script.js` references, previous settings copy, and remove core transparency slider markup if cache behavior or settings semantics regress. Chat transparency CSS loading rolls back through `public/scripts/power-user.js`. |
| Last reviewed | 2026-12-02 (bumped the `sillybunny-paper-theme.css` cache key to `20261202a` after excluding Conversation textareas from its mobile radius override; earlier 2026-11-05, PR #870). |
| Owner | Refactor integrator. |

### `public/index.html` - Characters/Groups deferred stylesheet cache key
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Characters and Groups list stylesheet boot. |
| Divergence reason | SillyBunny loads the Characters and Groups list stylesheet after startup, which upstream's static links do not do. The placeholder and both loader URLs must carry the same cache key, or the browser keeps a stale stylesheet. |
| Target seam | `public/scripts/dynamic-styles.js`, `public/scripts/sillybunny-character-list.js`, and `public/scripts/sillybunny-tabs.js`. |
| Adapter shape | Keep the `<link data-sb-deferred-style data-sb-panel-style data-sb-href="...">` placeholder and both deferred loader URLs on the same cache version so `loadStylesheetAsync` adopts the placeholder in place before `css/user.css`. |
| Protecting tests | `tests/character-list.e2e.js` (`Groups filter toolbar avoids extra vertical padding` at desktop and mobile widths); `tests/unit/perf-compositor-scroll-and-preload.test.js`; `tests/unit/stylesheet-cache-keys.test.js`. |
| Validation | Focused unit tests, `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, and `tests/unit/stylesheet-cache-keys.test.js`. |
| Rollback path | Remove the deferred `<link>` for `sillybunny-character-list.css` and its `SillyBunny:` comments from `public/index.html`. The stylesheet then loads only through the loader entries in `sillybunny-character-list.js` and `sillybunny-tabs.js`. Keep those two keys equal when you bump them. |
| Last reviewed | 2026-11-26, PR #1033 (replaced `rel="preload" as="style"` with `data-sb-panel-style data-sb-href` in-place adoption). |
| Owner | UI overhaul integrator. |

### `public/index.html` - mobile stylesheet media gates
| Field | Value |
| --- | --- |
| Area | Mobile shell and frontend boot. |
| Divergence reason | SillyBunny keeps upstream `mobile-styles.css` and the fork mobile shell stylesheet gated to `max-width: 768px` so compact desktop widths use desktop chrome while still receiving upstream 1000px layout rules. |
| Target seam | None; this is static boot markup. |
| Adapter shape | Keep the `css/mobile-styles.css` and `css/sillybunny-mobile-shell.css` stylesheet links on `media="(max-width: 768px)"`, loaded after upstream `style.css` and before `css/user.css`. |
| Protecting tests | `tests/mobile-css-budgets.test.js` (`mobile sheets keep their (max-width: 768px) media gates`, `fork sheets load after upstream styles and before user.css`) and the 820x1180 compact desktop smoke checkpoint in `tests/mobile-shell-smoke.e2e.js`. |
| Validation | `npm run test:unit --prefix tests -- mobile-css-budgets.test.js`, mobile smoke pack before CSS consolidation PRs. |
| Rollback path | Restore prior stylesheet link gates and load order if compact desktop or mobile shell boot behavior regresses. |
| Last reviewed | 2026-06-11 PR 2.1 mobile breakpoint ledger. |
| Owner | Refactor integrator and mobile shell owner. |

### `public/index.html` - Data & Security Usage Stats row
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Settings. |
| Divergence reason | Upstream puts the Usage Stats button in the Persona Management header, which SillyBunny's persona editor hides, so the stats would be reachable only from the persona list menu. SillyBunny shows Usage Stats as a row in Data & Security, after Account. |
| Target seam | `public/scripts/sillybunny-settings-content.js` (`SB_DATA_SECURITY_SECTIONS` and the Data & Security `general` category). |
| Adapter shape | Keep one static `#user_stats_controls` row after `#account_controls`. Its button keeps the upstream `user_stats_button` class and `Usage Stats` i18n key, so the upstream binding in `public/script.js` opens `userStatsHandler()`. The row's subtitle is written and carries a `data-i18n` key of its own. |
| Protecting tests | `tests/unit/sillybunny-settings-content.test.js`, `tests/startup-on-demand.e2e.js` (`Data & Security opens Usage Stats`). |
| Validation | `npm run test:unit --prefix tests -- unit/sillybunny-settings-content.test.js`, `npm run test:e2e --prefix tests -- startup-on-demand.e2e.js -g "Data & Security"`, `npm run lint`, `npm run check:frontend-budgets`, browser check at 1440px and 390px. |
| Rollback path | Remove the `#user_stats_controls` row and its marker comment from `public/index.html`, and remove `#user_stats_controls` from `SB_DATA_SECURITY_SECTIONS`, `SB_DATA_SECURITY_REQUIRED_SECTIONS` and the `general` category rows in `public/scripts/sillybunny-settings-content.js`. Usage Stats then stays reachable from the persona list menu only. No saved data changes. |
| Last reviewed | 2026-11-04, PR #870 (Usage Stats subtitle written). |
| Owner | UI overhaul integrator. |

### `public/index.html`, `public/scripts/user.js`, and `public/scripts/templates/userProfile.html` - Data & Security Export category
| Field | Value |
| --- | --- |
| File | `public/index.html`, `public/scripts/user.js`, `public/scripts/templates/userProfile.html` |
| Area | Settings and accounts. |
| Divergence reason | Upstream reaches Download Backup and Settings Snapshots only from the Account popup. SillyBunny shows both as rows in a Data & Security Export category after Import & Restore and drops them from the popup. |
| Target seam | `public/scripts/sillybunny-settings-content.js` (`SB_DATA_SECURITY_SECTIONS` and the Data & Security `export` category). |
| Adapter shape | Keep two static rows, `#user_backup_controls` and `#settings_snapshots_controls`, after `#user_stats_controls`; the section order moves them into the `export` category after Import & Restore. Their buttons reuse the upstream `Download Backup` and `Settings Snapshots` i18n keys. The `user.js` ready block binds `#user_backup_button` to `backupUserData()` and `#settings_snapshots_button` to `viewSettingsSnapshots()`, and `openUserProfile()` binds neither popup button. `userProfile.html` drops both popup buttons and puts `data-require-accounts` on Account Actions, so the section hides with Change Password when accounts are off. |
| Protecting tests | `tests/unit/sillybunny-settings-content.test.js`, `tests/startup-on-demand.e2e.js` (`Data & Security downloads a backup from Export`, `Download Backup is enabled again after a failed backup`, `Data & Security opens Settings Snapshots from Export`, `Account popup opens without Settings Snapshots and Download Backup`). |
| Validation | `npm run test:unit --prefix tests -- unit/sillybunny-settings-content.test.js`, `npm run test:e2e --prefix tests -- startup-on-demand.e2e.js -g "Data & Security\|Download Backup\|Account popup"`, `npm run lint`, `npm run check:frontend-budgets`, browser check at 1440px and 390px. |
| Rollback path | Remove the `#user_backup_controls` and `#settings_snapshots_controls` rows from `public/index.html`, their entries in `SB_DATA_SECURITY_SECTIONS`, `SB_DATA_SECURITY_REQUIRED_SECTIONS` and the `export` category in `public/scripts/sillybunny-settings-content.js`, and the `#user_backup_button` and `#settings_snapshots_button` handlers in `public/scripts/user.js`. In `openUserProfile()`, bind the popup's `.userBackupButton` and `.userSettingsSnapshotsButton` again, and in `userProfile.html` restore those two buttons and remove `data-require-accounts` from Account Actions. No saved data changes. |
| Last reviewed | 2026-10-23 PR `#870` Data & Security Export category. |
| Owner | UI overhaul integrator. |

### `public/css/backgrounds.css` - background image transparency
| Field | Value |
| --- | --- |
| Area | Settings and frontend boot. |
| Divergence reason | SillyBunny background-image opacity and blur must work without the Moonlit Echoes extension enabled. |
| Target seam | `public/scripts/power-user.js` owns the persisted theme effect values; CSS remains declarative. |
| Adapter shape | Consume `--customCSS-bg-opacity` and `--customCSS-bg-blur` on the background image elements. |
| Protecting tests | `tests/core-message-transparency.test.js`. |
| Validation | `npm run test:unit --prefix tests -- core-message-transparency.test.js`, `node --check public/scripts/power-user.js`, `npm run check:frontend-budgets`. |
| Rollback path | Remove the two CSS variable consumers and leave existing background image selection untouched. |
| Last reviewed | 2026-06-06 Bug 1 transparency migration. |
| Owner | Refactor integrator. |

### `public/css/backgrounds.css` - Backgrounds settings rows
| Field | Value |
| --- | --- |
| File | `public/css/backgrounds.css` |
| Area | The Backgrounds settings page header rows (Background Fitting). |
| Divergence reason | `TODO(copy)` |
| Target seam | The shared `.ds-row` rules in `public/css/sillybunny-tabs.css`, where a row's control moves under its title only when both do not fit (`--sb-row-title-min`). |
| Adapter shape | The `@media screen and (max-width: 620px)` block no longer stacks `.bg-header-row-1.ds-row` or widens `#background_fitting`; a `SillyBunny:` comment marks the place. The rest of the block is upstream's. |
| Protecting tests | `tests/sillybunny-settings-consistency.e2e.js`, `tests/sillybunny-backend-settings.e2e.js`. |
| Validation | 2026-11-13: root and tests lint, the full unit run, the e2e specs that name the changed classes. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-13, UI polish sweep (task 2.9). |
| Owner | `TODO(copy)` |

### `public/scripts/sillybunny-tabs.js` - menu layout and character drawer (fork seam reference)
| Field | Value |
| --- | --- |
| Area | Mobile shell and character menu. |
| Divergence reason | SillyBunny routes Character Menu controls through the canonical drawer when duplicate runtime nodes exist. The top bar's Characters anchor opens the base Characters page in both top bar modes and is active only while that page is on screen. The retired shell-tab rail layouts left storage keys that SillyBunny keeps untouched for older builds and extensions. |
| Target seam | `public/scripts/mobile-shell-lifecycle/` for drawer/nav state; no separate seam yet for Character Menu tab copy and canonical DOM targeting. |
| Adapter shape | Keep shell state updates and DOM routing in `sillybunny-tabs.js`; delegate only viewport/nav open-state decisions to lifecycle helpers where they already exist. The Characters anchor opens the Characters settings page in every top-bar mode and reads its active state from `syncSettingsPageActiveButton()`, with the narrow hooks in `buildTopBar()`, `syncCharacterShellTabs()`, `syncCharacterDrawerStateFromDom()`, and `setActiveTab()`. `initRetiredKeys(...)` is called from `initAll()`; the Interface drawer holds Splash Character, Background Visibility and Bottom Bar Size, and the Frontend Icon row is gone. |
| Protecting tests | `tests/mobile-shell-lifecycle.test.js`, `tests/mobile-shell-lifecycle-wiring.test.js`, `tests/topbar-label-tap-cycle.test.js`, `tests/topbar-layout.e2e.js`, focused browser smoke for horizontal labels, vertical rail separation, the Characters anchor in both top-bar modes, and Character Menu drawer tabs. |
| Validation | `node --check public/scripts/sillybunny-tabs.js`, `git diff --check`, `npm run test:unit --prefix tests -- topbar-label-tap-cycle.test.js mobile-shell-lifecycle-wiring.test.js`, `topbar-layout.e2e.js`, and mobile/desktop browser smoke on both icons-only and labeled Character Menu behavior. |
| Rollback path | Revert the nav default/rail action filtering and Character panel helper calls independently from the shell lifecycle helpers. |
| Last reviewed | 2026-11-14 top-bar fit and single active destination (first written for PR #685 icons-only top bar). |
| Owner | Refactor integrator and mobile shell owner. |

### `public/scripts/textgen-models.js` - TabbyAPI model downloader fields
| Field | Value |
| --- | --- |
| File | `public/scripts/textgen-models.js` (`downloadTabbyModel()` spreads `tabbyDownloaderOptions()` into its `callGenericPopup()` options, marked). |
| Area | The TabbyAPI model downloader dialog. |
| Divergence reason | `TODO(copy)` |
| Target seam | `tabbyDownloaderOptions()` in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`, which moves the template's text inputs into entry rows. |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 9.5a): one import and one spread. The template, the input names and ids, and the reads after the popup closes are unchanged. |
| Protecting tests | `tests/unit/utility-dialogs.test.js`; `tests/utility-dialogs.e2e.js` (the Tabby downloader fills its fields and checks the POST body). |
| Validation | 2026-11-17: root and tests lint, the full unit run, `tests/utility-dialogs.e2e.js`, the dialog and status family audits, and the merge's related run (`e2e-related --since d60399170`). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-17, UI polish sweep (task 9.5a). |
| Owner | `TODO(copy)` |

### `public/scripts/openai.js` and `public/scripts/textgen-models.js` - mobile OpenRouter selects
| Field | Value |
| --- | --- |
| Area | Settings and mobile shell. |
| Divergence reason | SillyBunny must avoid Select2 keyboard-only behavior on touch/mobile OpenRouter/API model and provider selects while preserving the underlying native select values and existing change handlers. |
| Target seam | No separate seam yet; future API settings UI helpers can own reusable inline select rendering. |
| Adapter shape | Keep the inline picker as a thin DOM adapter around existing `<select>` elements; dispatch native `change`/`input` events so current settings logic remains authoritative. |
| Protecting tests | Existing OpenAI/textgen settings unit coverage where applicable, plus focused browser smoke for OpenRouter model, provider, and quantization menus on mobile and desktop Select2 parity. |
| Validation | `node --check public/scripts/openai.js`, `node --check public/scripts/textgen-models.js`, `git diff --check`, mobile browser smoke opening OpenRouter model/provider/quantization menus and selecting through native-backed lists. |
| Rollback path | Remove the inline picker binding and restore Select2/native select initialization to the previous mobile branch if dropdown behavior regresses. |
| Last reviewed | 2026-06-02 PR #315 mobile dropdown fix. |
| Owner | Refactor integrator and settings owner. |

### `public/scripts/openai.js`, `public/scripts/textgen-models.js`, and `public/scripts/horde.js` - model details for the Connections select rows
| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js`, `public/scripts/textgen-models.js`, `public/scripts/horde.js`. |
| Area | Connections: the details line of a model row in the shared picker (context size, price, capabilities, subscription, the Horde model page link). |
| Divergence reason | The select rows that replace select2 on Connections must show the model details that the select2 templates showed, without parsing catalogue fields as HTML. |
| Target seam | `public/scripts/sillybunny-editor/option-details.js` (`registerOptionDetails`), with the describers in `public/scripts/sillybunny-model-details.js`. |
| Adapter shape | Per file, one import pair and one `registerOptionDetails({...})` call that maps a select id to a lookup in the module's own model list plus a text-only describer. `openai.js` also passes the output of `getNanoGptModelTemplate`, which builds text nodes, through the allow-list of `option-details.js`. The select2 templates and their call sites are unchanged. |
| Protecting tests | `tests/unit/sillybunny-option-details.test.js`, `tests/unit/sillybunny-model-details.test.js`, `tests/unit/sillybunny-select-row.test.js`, `tests/unit/sillybunny-picker.test.js`, `tests/nanogpt-controls.e2e.js`, `tests/horde-model-links.e2e.js`. |
| Validation | `npm run lint` in the root and in `tests/`, `npm run test:unit` in `tests/`, `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, and `nanogpt-controls.e2e.js`, `horde-model-links.e2e.js`, `sillybunny-connections-layout.e2e.js` and `frontend-performance.e2e.js` in Chromium against Bun servers that the config started. |
| Rollback path | Remove the import pair and the `registerOptionDetails` block from each file; model rows then show the name only. |
| Last reviewed | 2026-11-11 UI polish sweep (PR #870). |
| Owner | UI overhaul integrator. |

### `public/scripts/openai.js`, `public/scripts/textgen-models.js`, and `public/scripts/horde.js` - escaped fields in the select2 model templates
| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js`, `public/scripts/textgen-models.js`, `public/scripts/horde.js`. |
| Area | Settings: the select2 model templates (`templateResult`) of the model drop-downs, which build a string that jQuery parses from model catalogue fields. |
| Divergence reason | `TODO(copy)` |
| Target seam | `escapeHtml()` in `public/scripts/utils.js` and `plainText()` in `public/scripts/sillybunny-model-details.js`; no SillyBunny module owns the templates. |
| Adapter shape | Under a `// SillyBunny:` marker in each template, every interpolated catalogue field (names, ids, descriptions, prices, context sizes, worker figures, and the `title` and `href` attributes) goes through `escapeHtml()` in place of `DOMPurify.sanitize()` or no escaping. `openai.js`: `getOpenRouterModelTemplate`, `getElectronHubModelTemplate`, `getChutesModelTemplate`, `getAimlapiModelTemplate`. `textgen-models.js`: `getMancerModelTemplate`, `getTogetherModelTemplate`, `getInfermaticAIModelTemplate`, `getDreamGenModelTemplate`, `getOpenRouterModelTemplate`, `getVllmModelTemplate`, `getAphroditeModelTemplate` (its `DOMPurify` import is gone). `horde.js`: `getHordeModelTemplate` reduces each field with `plainText()` instead of the `strip()` that set `innerHTML` on a detached element, escapes it where it is interpolated, and makes a link only for an `http(s)` address. Markup for a normal model is unchanged; a missing numeric field shows as empty where it showed the word `undefined`. `getNanoGptModelTemplate` already builds text nodes and is unchanged. |
| Protecting tests | `tests/unit/select2-model-templates.test.js` (the markup for a normal model before and after, hostile names, descriptions, numbers and addresses, for every template); `tests/sillybunny-request-error-sites.test.js` (loads `horde.js`); `tests/nanogpt-controls.e2e.js`, `tests/horde-model-links.e2e.js`, `tests/openrouter-providers.e2e.js`. |
| Validation | 2026-11-14: `npm run lint` in the root and in `tests/` (0 errors), `npm run test:unit` in `tests/` (641 suites, 12584 passed, 2 skipped), `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, and 16 e2e specs that open the model pickers or load the three files (484 passed). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-14 UI polish sweep (task 4.16). |
| Owner | `TODO(copy)` |

### `public/scripts/openai.js` - impersonate first-person defaults
| Field | Value |
| --- | --- |
| Area | Generation lifecycle and settings. |
| Divergence reason | SillyBunny impersonate generations on chat-completion backends need a first-person user-voice control prompt even when the editable impersonation fields are empty. Guided Generations must also let custom impersonation prompts control first-, second-, or third-person perspective without a conflicting first-person-only frame, Claude user-speaker prefill, or text-completion name prompt. |
| Target seam | Core chat-completion prompt preparation in `public/scripts/openai.js`, shared impersonation mode helpers in `public/scripts/impersonation-mode.js`, text prompt assembly in `public/script.js`, and Guided Generations' fork-side system frame. |
| Adapter shape | Keep fallback selection in tiny helpers, use the default impersonation prompt for empty system directives, use a default Claude user-speaker prefill for plain impersonate, and respect prompt-manager disabling when adding the impersonate control prompt. Keep Guided Generations' impersonate frame person-neutral and route it through neutral impersonation mode so the user-configured guide is authoritative for perspective and narration style. |
| Protecting tests | `tests/openai-impersonate-defaults.test.js`, `tests/guided-generations-steering.test.js`, `tests/impersonation-mode.test.js`. |
| Validation | `npm run test:unit --prefix tests -- openai-impersonate-defaults.test.js guided-generations-steering.test.js impersonation-mode.test.js`, `node --check public/scripts/openai.js`, `node --check public/script.js`, live chat-completion impersonate smoke when API access is available. |
| Rollback path | Restore empty-string behavior for impersonation prompt/prefill and remove the prompt-manager guard if provider behavior regresses. |
| Last reviewed | 2026-06-13 Guided Impersonate neutral core mode. |
| Owner | Refactor integrator and settings owner. |

### `public/css/sillybunny-tabs.css`, `public/css/sillybunny-mobile-shell.css`, `public/css/select2-overrides.css`, `public/css/welcome.css`, `public/style.css`, `public/script.js`, `public/sw.js`, and `public/index.html` - menu polish assets
| Field | Value |
| --- | --- |
| Area | Mobile shell, settings, cache, and frontend boot. |
| Divergence reason | SillyBunny UI polish needs responsive Character Menu rail sizing, mobile inline picker styling, Select2 z-layer fixes, welcome card text wrapping, and cache-busted asset references for the updated shell files. The icons-only top bar adds grouped page rails, mode-scoped shell-anchor hiding, mobile horizontal overflow handling, and guards that prevent mobile rules from restoring hidden Workspace controls. |
| Target seam | CSS remains declarative; frontend asset/cache references stay in the existing boot files. |
| Adapter shape | Keep CSS changes scoped to SillyBunny shell/select/menu classes and mode attributes; update only the affected stylesheet cache version strings in `public/index.html`. |
| Protecting tests | `tests/frontend-assets.test.js`, `tests/topbar-label-tap-cycle.test.js`, `tests/mobile-shell-lifecycle-wiring.test.js`, frontend asset budget check, focused browser smoke for mobile/desktop menu layout and dropdown layering. |
| Validation | `git diff --check`, `npm run test:unit --prefix tests -- topbar-label-tap-cycle.test.js mobile-shell-lifecycle-wiring.test.js`, `npm run check:frontend-budgets`, frontend asset check in CI, and browser smoke for wide, cramped, and mobile icons-only layouts. |
| Rollback path | Revert the cache-bust strings and scoped CSS blocks together if stale assets, menu layout, or dropdown layering regress. |
| Last reviewed | 2026-07-25 PR #685 icons-only top bar. |
| Owner | Refactor integrator and mobile shell owner. |

### `public/scripts/PromptManager.js` - prompt manager lifecycle
| Field | Value |
| --- | --- |
| Area | Prompt manager lifecycle. |
| Divergence reason | SillyBunny Prompt Manager needs explicit render gating, generation-active waiting, dry-run/live render selection, and scroll restoration while keeping prompt assembly, token counting, and DOM rendering in the existing class. |
| Target seam | `public/scripts/prompt-manager-lifecycle/`. |
| Adapter shape | PromptManager keeps prompt/render implementation and delegates render gating, render mode, and scroll-restore decisions to the lifecycle module. |
| Protecting tests | `tests/prompt-manager-lifecycle.test.js`, `tests/prompt-manager-lifecycle-wiring.test.js`. |
| Validation | `npm run test:unit --prefix tests -- prompt-manager-lifecycle.test.js prompt-manager-lifecycle-wiring.test.js`, `npm run lint --prefix tests -- prompt-manager-lifecycle.test.js prompt-manager-lifecycle-wiring.test.js`, `npm run lint`, `npm run check:frontend-budgets`. |
| Rollback path | Revert lifecycle calls in `PromptManager.js` while leaving prompt data and service settings untouched. |
| Last reviewed | 2026-05-28 prompt manager lifecycle wiring. |
| Owner | Refactor integrator and prompt manager owner. |

### `public/script.js`, `public/scripts/openai.js`, and `public/scripts/group-chats.js` - Companion retained prompt context
| Field | Value |
| --- | --- |
| Area | Generation lifecycle, prompt context, and In-Chat Agents. |
| Divergence reason | Opted-in Companion results must remain prompt-only assistant history across text and chat-completion providers without changing stored chat text. Rewritten targets, hidden hosts, groups, tool recursion, prompt transforms, and token limits must use the same selected retained context. |
| Target seam | `public/scripts/extensions/in-chat-agents/companion/companion-shared.js` owns selection and consolidation; `public/scripts/in-chat-agent-inspection.js` owns contribution trimming; `public/scripts/generation-hidden-messages.js` owns the `GENERATION_HIDE_MESSAGES` request that lets an extension keep a speaker's hidden lines out of the merge. Core projection orchestration has no narrower seam yet. |
| Adapter shape | `Generate()` awaits the hide request right after the swipe pop (skipped on dry runs), selects retained contributions from the visible lines and carries ephemeral provenance; provider assembly transports that provenance and trims oldest retained contributions first; group generation only resets the explicit rewrite target for automatic continuation. |
| Protecting tests | `tests/in-chat-agents-runner.test.js`, `tests/in-chat-agents-store.test.js`, `tests/in-chat-agents-generation-ui-wiring.test.js`, `tests/guided-generations-correction-wiring.test.js`, `tests/generation-hidden-messages.test.js`, the `Generate()` harnesses in `tests/pathfinder-generation-wiring.test.js` and `tests/story-mode-request-controls.test.js` (they stub the hide request), and retained-contribution cases in `tests/in-chat-agent-inspection.test.js`. |
| Validation | `npm run test:unit --prefix tests -- in-chat-agents-runner.test.js in-chat-agents-generation-ui-wiring.test.js in-chat-agent-inspection.test.js generation-hidden-messages.test.js pathfinder-generation-wiring.test.js story-mode-request-controls.test.js`, `npm run lint`, `npm run check:frontend-budgets`, and `git diff --check`. |
| Rollback path | Remove retained-context projection, provenance transport, trim loops, rewrite-target plumbing, and the hide request (`companionCandidateMessages` goes back to filtering `coreChat`). Stored Companion settings and results remain compatible and can be ignored without migration. |
| Last reviewed | 2026-10-10 PR #900 hide request for extension-hidden lines. |
| Owner | In-Chat Agents maintainer and generation/provider owner. |

### `public/scripts/group-chats.js`, `public/script.js`, `public/scripts/st-context.js`, and `public/scripts/events.js` - group speaker control and extension turn routing
| Field | Value |
| --- | --- |
| Area | Group chat lifecycle, generation lifecycle, and extension APIs. |
| Divergence reason | Extensions such as Group Chat Overhaul must read and set the speaker bar pick, plan who answers ordinary group messages, and keep per-chat data in step when a member is renamed. Upstream has none of these hooks; the pick is also kept through quiet generations, swipes, Continue and Impersonate, and swipes and Continue stay with the last message's author. |
| Target seam | `public/scripts/group-turn-routing.js` owns the routing lease, the turn lifecycle, plan validation, the save/load/tool-calling checks before replies, and reply status. Speaker pick and rename hooks have no narrower seam yet. |
| Adapter shape | `generateGroupWrapper()` starts a routed turn for eligible sends, computes native activation, shows and saves the user message, then calls `turn.prepare()` and replaces the native speakers with the plan; each reply calls `startReply`/`finishReply` and runs with `suppressAutoContinue` and `suppressAutoSwipe`. `Generate()` and `StreamingProcessor` only honour `suppressAutoSwipe` at the three auto-swipe checks. `renameGroupMember()` emits `CHARACTER_RENAMED_IN_PAST_CHAT` for every group chat and saves it when the host or a listener (`rename.markChanged()`) changed it. `getContext()` exposes `getSelectedGroupSpeakerAvatar`, `setSelectedGroupSpeakerAvatar`, and `groupTurnRouting`. |
| Protecting tests | `tests/group-turn-routing.test.js`, `tests/group-speaker-selection-api.test.js`, `tests/group-member-rename.test.js` (all on `tests/util/group-chats-sandbox.js`), and the `suppressAutoSwipe` cases in `tests/story-mode-request-controls.test.js`. |
| Validation | `npm run test:unit --prefix tests -- group-turn-routing.test.js group-speaker-selection-api.test.js group-member-rename.test.js story-mode-request-controls.test.js`, `node --check public/scripts/group-chats.js`, `npm run lint`, `npm run check:frontend-budgets`, and `git diff --check`. |
| Rollback path | Drop the routing branch and `prepare()` call from `generateGroupWrapper()`, the `suppressAutoSwipe` checks, the rename broadcast (emit only when the host rewrote a message), and the three `getContext()` members. The speaker pick returns to being cleared by every generation. No stored data changes. |
| Last reviewed | 2026-10-10 PR #900. |
| Owner | Group chat maintainer and generation lifecycle owner. |

### `public/script.js`, `public/scripts/openai.js`, `public/scripts/PromptManager.js`, and `public/css/promptmanager.css` - runtime In-Chat Agent prompt inspection
| Field | Value |
| --- | --- |
| Area | Prompt Manager and generation inspection. |
| Divergence reason | Upstream Prompt Manager cannot identify exact post-macro In-Chat Agent prompts and retained notes after they merge into runtime messages. SillyBunny needs an inspection-only Agents row with roles and token counts that never enters presets or outbound API payloads. |
| Target seam | `public/scripts/in-chat-agent-inspection.js`; Prompt Manager remains the DOM adapter and `ChatCompletion` remains the detached token-counting adapter. |
| Adapter shape | Instrument In-Chat Agent extension prompts through an optional callback, attach ephemeral contribution metadata during provider assembly, publish a detached collection only after complete token counting, and render one non-editable, non-draggable inspection row. |
| Protecting tests | `tests/in-chat-agent-inspection.test.js`, `tests/prompt-display-names.test.js`, and `tests/prompt-manager-lifecycle-wiring.test.js`. |
| Validation | `npm run test:unit --prefix tests -- in-chat-agent-inspection.test.js prompt-display-names.test.js prompt-manager-lifecycle-wiring.test.js`, `npm run lint`, `npm run check:frontend-budgets`, and `git diff --check`. |
| Rollback path | Remove callback instrumentation, ephemeral annotations, detached collection, synthetic row, and scoped row styling. Normal prompt assembly and outbound serialization remain unchanged; no persisted data cleanup is required. |
| Last reviewed | 2026-07-25 PR #681. |
| Owner | In-Chat Agents maintainer and prompt manager owner. |

### `src/endpoints/backends/chat-completions.js`, `public/scripts/openai.js`, and `public/index.html` - claude-fable-5 request compatibility
| Field | Value |
| --- | --- |
| Area | Generation lifecycle and settings (Claude chat-completion request builders). |
| Divergence reason | `claude-fable-5` rejects `temperature`/`top_p`/`top_k`, explicit `thinking:{type:'disabled'}`, and assistant prefill with HTTP 400, and upstream's Claude model gating, dropdown, 1M-context regex, and vision list do not know the model. SillyBunny gates fable into the existing per-model flags, strips the removed samplers on both the native and OpenAI-compatible paths, and forwards real upstream error bodies on non-streaming failures instead of a generic 500. |
| Target seam | `public/scripts/openai-model-capabilities.js` for the client sampler constraints. The server flags have no seam yet; they follow upstream's per-model regex pattern, so a future upstream sync can drop them. |
| Adapter shape | `isFableModel` flag OR'd into the existing gating regexes and `noSamplingModel` in `sendClaudeRequest`, next to upstream's `useNativeJsonOutput` flag for `claude-fable-5-1` and `claude-opus-5-5`; one `applyClaudeModelParameterConstraints` call in `createGenerationParameters`; dropdown options for `claude-fable-5` and `claude-fable-5-1`, one regex alternation, one vision-list entry; error passthrough kept as a separate commit. |
| Protecting tests | `tests/claude-sonnet5.test.js`, `tests/openai-static-models.test.js`, `tests/server-parity.test.js`. The PR #403 relay isolation record (minimal 200, +samplers 400, adaptive+effort 200, thinking-disabled 400, system-message 400 on non-converting relay) remains the live-request evidence. |
| Validation | `npm run lint` in the root and in `tests/`, focused Jest for the protecting test files, full `npm run test:unit`, and `node --check` on the changed JavaScript files. Earlier live evidence: direct relay curls against `https://api.linkapi.ai/v1/messages` and `/chat/completions` (2026-06-10), and a regression check that opus-4-6/sonnet-4-6/sonnet-4-5 payloads are unchanged. |
| Rollback path | Revert the fable regex alternations and remove the `applyClaudeModelParameterConstraints` call to restore stock behavior (fable then 400s again on samplers); the error passthrough commit can be reverted independently. |
| Last reviewed | 2026-11-04 SillyTavern staging sync (`ad29cbda6`). |
| Owner | Bugfix integrator. |

### `public/index.html`, `public/scripts/extensions/caption/settings.html`, `public/scripts/openai.js`, `src/endpoints/backends/chat-completions.js`, and `src/prompt-converters.js` - Google model catalog
| Field | Value |
| --- | --- |
| File | `public/index.html`, `public/scripts/extensions/caption/settings.html`, `public/scripts/openai.js`, `src/endpoints/backends/chat-completions.js`, `src/prompt-converters.js`. |
| Area | Settings and generation lifecycle (Google AI Studio and Vertex AI model pickers and Gemini request builders). |
| Divergence reason | SillyBunny must offer the newest Google models in the AI Studio, Vertex AI and caption pickers with the request parameters they accept, ahead of upstream's catalog. Models with an announced retirement date are labelled deprecated, and saved AI Studio selections of IDs that AI Studio now routes elsewhere move to the model that answers. |
| Target seam | None yet; the changes follow upstream's per-model option lists and regex patterns, so a future upstream sync can drop them once upstream covers these models. |
| Adapter shape | Static `<option>` entries and `(deprecated)` labels in both pickers and the caption list; two AI Studio entries in `migrateChatCompletionSettings`; context, vision, video and audio list entries in `openai.js`; regex alternations and list entries in `getGeminiBody`, `convertGooglePrompt` and `calculateGoogleBudgetTokens`. |
| Protecting tests | `tests/openai-static-models.test.js`, `tests/google-model-request.test.js`, `tests/prompt-converters.test.js`, `tests/story-mode-request-controls.test.js`. |
| Validation | `npm run lint` in the root and in `tests/`, focused Jest for the four protecting test files, full `npm run test:unit`, `npm run check:frontend-budgets`, and `node --check` on the changed JavaScript files. |
| Rollback path | Revert the option entries, the two AI Studio migration entries and the regex alternations. No data cleanup is needed, because a saved `gemini-3.8-flash` or `gemini-3.6-flash` selection stays valid on AI Studio. |
| Last reviewed | 2026-11-04 SillyTavern staging sync (`ad29cbda6`). |
| Owner | Bugfix integrator. |

### `public/scripts/tool-calling.js` and `public/scripts/openai.js` - GPT-6 Sol and Luna reasoning off
| Field | Value |
| --- | --- |
| File | `public/scripts/tool-calling.js`, `public/scripts/openai.js`. |
| Area | Generation lifecycle (OpenAI tool gate and reasoning effort). |
| Divergence reason | SillyBunny must open the Chat Completions tool gate for GPT-6 Sol and Luna when Reasoning Effort is None, and send `none` to them when the user picks None. Upstream's gate checks for Min, but SillyBunny sends Min as `minimal` and turns reasoning off with None, so the upstream gate would allow tools on a request that still reasons and block them on one that does not. |
| Target seam | None yet; both changes are single conditions inside upstream functions, so there is no module to move them to. |
| Adapter shape | `isToolCallingSupported` compares `settings.reasoning_effort` with `'none'` where upstream compares it with `'min'`, marked with `// SillyBunny:`. The None case of `getReasoningEffort` adds `gpt-6-(?:sol\|luna)` to its GPT-5.1 regex. |
| Protecting tests | `tests/reasoning-effort-none.test.js`, `tests/upstream-provider-parity.test.js`. |
| Validation | `npm run lint` in the root and in `tests/`, focused Jest for the protecting test files, full `npm run test:unit`, `npm run check:frontend-budgets`, and `node --check` on the changed JavaScript files. |
| Rollback path | Restore `'min'` in the tool gate and remove the Sol and Luna alternation. Min then opens Chat Completions tools while SillyBunny sends it as `'minimal'`, and None stays unsent on both models. No data cleanup is needed. |
| Last reviewed | 2026-11-04 SillyTavern staging sync (`ad29cbda6`). |
| Owner | Bugfix integrator. |

### `public/index.html` - in-chat agent message action buttons
| Field | Value |
| --- | --- |
| Area | Extension boot and chat message UI. |
| Divergence reason | SillyBunny ships in-chat-agent actions on every chat message (`mes_view_agent_changes`, `mes_fix_trackers`, and PR #446's `mes_run_companions`) in the static message template so the buttons exist before the extension boots. |
| Target seam | `public/scripts/extensions/in-chat-agents/`; visibility and behavior are owned by the extension (`companion/companion-ui.js` `updateCompanionButtonVisibility()` and `index.js` button wiring). |
| Adapter shape | Hidden static `div.mes_button` rows only (`style="display: none"`); all logic, visibility toggling, and handlers stay in the extension modules. |
| Protecting tests | `tests/in-chat-agents-runner.test.js`, `tests/in-chat-agents-companion.test.js`, `tests/in-chat-agents-generation-ui-wiring.test.js`. |
| Validation | `npm run test:unit --prefix tests -- in-chat-agents`, manual smoke: buttons hidden with the extension disabled, companion button visible on assistant messages once a companion agent is enabled. |
| Rollback path | Delete the static divs; the extension degrades gracefully because `$('.mes_run_companions')` and friends simply match nothing. |
| Last reviewed | 2026-06-12 PR #446 companion agents. |
| Owner | Extension maintainer. |

### `src/server-main.js` - route errors and crash exit
| Field | Value |
| --- | --- |
| File | `src/server-main.js`. |
| Area | Server lifecycle and request error handling. |
| Divergence reason | SillyBunny must answer a rejected async route with a 500, relaunch the server after a crash, and send the CSRF refusal with its message. Express 4 ignores a rejected promise, so the request gets no answer; the crash handlers exit with code 0, which the supervisor treats as a stop; and a bare `Forbidden` keeps the client from refreshing its CSRF token. |
| Target seam | `src/route-errors.js` for route errors; `src/server-supervisor.js` owns `SERVER_CRASH_EXIT_CODE` and the crash relaunch. |
| Adapter shape | `forwardAsyncRouteErrors()` runs once before `express()`. The startup chain registers `handleRouteError` with `app.use()` right after `apply404Middleware`, before the server listens. The CSRF block passes `csrfSyncProtection.invalidCsrfTokenError` to `answerWithErrorMessage()` after it sets that error's message, so the refusal answers 403 with the message as plain text. The `uncaughtException` and `unhandledRejection` handlers call `exitAfterCrash()`, which starts a `SUPERVISOR_FORCE_KILL_TIMEOUT_MS` timer that exits with `SERVER_CRASH_EXIT_CODE` and runs `exitProcess(SERVER_CRASH_EXIT_CODE)`. |
| Protecting tests | `tests/route-errors.test.js`, `tests/server-supervisor-crash-restart.test.js`, `tests/csrf-refusal-retry.test.js`. `tests/shutdown.test.js` and `tests/server-restart-monitor.test.js` read `src/server-main.js` and pass unchanged. |
| Validation | `npm run test:unit --prefix tests -- route-errors.test.js server-supervisor-crash-restart.test.js csrf-refusal-retry.test.js`, `node --check src/server-main.js`, `npm run lint`, and scratch servers under Bun 1.4.4 and Node.js 24.22.1 in production mode: a rejected async route answers 500 while the server keeps answering, an uncaught exception relaunches the server, the sixth crash within 10 minutes ends the supervisor with exit code 1, and with `FORCE_COLOR=1` a request with a stale CSRF token gets 403 `text/plain` with `Invalid CSRF token. Please refresh the page and try again.` and no escape characters, after which the Chat Backups list in headless Chromium refreshes the token once and loads. |
| Rollback path | Remove the `forwardAsyncRouteErrors()` call, the `handleRouteError` registration, the `answerWithErrorMessage()` call, `exitAfterCrash()` (the handlers call `exitProcess()` again) and the `src/route-errors.js` import, then delete `src/route-errors.js`, `tests/route-errors.test.js` and `tests/csrf-refusal-retry.test.js`. No stored data or settings change. After the rollback a rejected async route leaves its request unanswered and ends the server with exit code 0, which the supervisor does not relaunch, and the CSRF refusal says only `Forbidden` in production, so the client does not refresh its token. To drop only the CSRF answer, remove the `answerWithErrorMessage()` call. |
| Last reviewed | 2026-11-05 async route errors answered, crashes relaunched, and the CSRF refusal answered with its text. |
| Owner | Server runtime integrator. |

### `src/server-startup.js` - listen retry and port-conflict diagnostics
| Field | Value |
| --- | --- |
| File | `src/server-startup.js`. |
| Area | Server lifecycle. |
| Divergence reason | SillyBunny must wait for a busy listen port instead of exiting on the first `EADDRINUSE`, because a relaunch can start before the previous process has released its socket. If the port stays busy, it must print which application holds it and how to fix that. |
| Target seam | `src/server-listen.js`. |
| Adapter shape | `#startHTTPorHTTPS()` runs the IPv6 and IPv4 binds at the same time through `retryOnAddressInUse()` and calls `reportPortHolders()` on the first retry. Both create functions close a server that failed to bind and call `trackListeningServer()` once it listens. `#handleServerListenFail()` calls `reportPortHolders()` again and prints the `diagnosePortConflict()` result through `formatPortConflictBanner()` before it exits. `#getAddressInUseMessage()` uses `APP_NAME` and adds the Bun socket-inheritance hint only when `hasBunSocketInheritBug()` is true. |
| Protecting tests | `tests/server-listen.test.js`. |
| Validation | `npm run test:unit --prefix tests -- server-listen.test.js`, `node --check src/server-startup.js`, `npm run lint`. |
| Rollback path | In `src/server-startup.js`, bind once again: remove `retryOnAddressInUse()` and the `reportPortHolders()` calls from `#startHTTPorHTTPS()`, the close of a server that failed to bind and the `trackListeningServer()` calls in both create functions, and the `diagnosePortConflict()` banner and the Bun socket-inheritance hint from the failure messages. Remove the `closeListeningServers()` call in `src/server-main.js` before deleting `src/server-listen.js` and `tests/server-listen.test.js`. A relaunch that races the old process then dies on the first `EADDRINUSE`. No saved data changes. |
| Last reviewed | 2026-10-23 Bun socket-inheritance hint limited to Bun before 1.4.0. |
| Owner | Server runtime integrator. |

### `src/express-common.js`, `src/middleware/whitelist.js`, `src/middleware/basicAuth.js` and `src/middleware/hostWhitelist.js` - client addresses and configured credentials
| Field | Value |
| --- | --- |
| File | `src/express-common.js`, `src/middleware/whitelist.js`, `src/middleware/basicAuth.js`, `src/middleware/hostWhitelist.js`, and the comments for `rateLimiting.preferRealIpHeader`, `forwardedHeaders` and `forwardedHeaders.xForwardedFor` in `default/config.yaml`. |
| Area | Access control: IP whitelist, rate-limit keys, basic auth and host whitelist. |
| Divergence reason | SillyBunny must trust a forwarded client address only when a listed proxy set it, because a reverse proxy adds the address it saw at the right end of `X-Forwarded-For` and can pass other forwarded headers through from the client unchanged, so the whitelist and rate limits could otherwise decide on a spoofed value. Basic auth must also refuse an empty or non-string configured username or password. |
| Target seam | none yet. |
| Adapter shape | `express-common.js`: `getForwardedIps(req, trustedProxies)` replaces `getRealOrForwardedIp()`. It returns the address in each enabled forwarded header and reads `X-Forwarded-For` from the right past trusted hops. `isIpInPatterns()` matches through a strict parser (`normalizeIpAddress()`), so a value that is not an IP address matches nothing and an IPv4-mapped value matches its IPv4 entry. `getTrustedProxies()` returns the valid `whitelist` entries. `getIpAddress()` adds a forwarded address only when the socket address is a trusted hop and every enabled header names the same valid address. `whitelist.js`: blocks unless every address from `getForwardedIps()` is listed, names the first unlisted one, and matches through `isIpInPatterns()`. `basicAuth.js`: `matchesConfiguredUser()` refuses an empty or non-string configured username or password and compares with `crypto.timingSafeEqual()` over SHA-256 digests. `hostWhitelist.js`: reads `hostWhitelist.enabled` with the `'boolean'` converter. |
| Protecting tests | `tests/forwarded-client-address.test.js`, `tests/basic-auth-configured-credentials.test.js`, `tests/host-whitelist-enabled-switch.test.js`. `tests/require-https-client-address.test.js` covers `src/middleware/requireHttps.js`, a SillyBunny file that uses `getTrustedProxies()` and `isIpInPatterns()`. |
| Validation | `npm run test:unit -- tests/forwarded-client-address.test.js tests/require-https-client-address.test.js tests/basic-auth-configured-credentials.test.js tests/host-whitelist-enabled-switch.test.js` (35 of the 41 tests fail with the base commit's sources), the same files on Linux, `npm run lint` in the root and in `tests/`, and a boot with `bun server.js` and `node server.js`. |
| Rollback path | Revert the five commits that the `LESSONS.md` section "Client addresses behind proxies" lists, or the hunks of each file. `src/middleware/requireHttps.js` imports `getTrustedProxies()` and `isIpInPatterns()`, so its commit reverts with the others. Restore those three `default/config.yaml` comments to the upstream text. No stored data, settings or config keys change. |
| Last reviewed | 2026-11-05 forwarded client addresses, configured basic auth credentials and the forwarded header comments. |
| Owner | Server runtime integrator. |

### `src/transformers.js` - caption image decoding
| Field | Value |
| --- | --- |
| File | `src/transformers.js`. |
| Area | Image captioning (`POST /api/extra/caption`). |
| Divergence reason | SillyBunny must decode caption images itself and reject bytes that do not start with an image signature. `RawImage.fromBlob()` finds the format with file-type 16, which loops forever on a crafted ASF header and stops the whole server (GHSA-5v7r-6r5c-r473), and under Bun it needs a canvas that Bun does not have, so every image fails. |
| Target seam | `src/transformers-image.js`. |
| Adapter shape | `getRawImage()` decodes the base64 string into a `Buffer` and returns `decodeRawImage(buffer)`, or `null` when that throws. `decodeRawImage()` throws for bytes that do not start with a PNG, JPEG, GIF, BMP, TIFF, WebP or AVIF signature, so jimp's file-type check never sees them. It decodes the rest with the server's jimp (`src/jimp.js`) instead of calling `RawImage.fromBlob()`, and returns an RGBA `JimpRawImage`, a `RawImage` subclass whose `resize()` also uses jimp instead of `OffscreenCanvas`. `crop()` and `center_crop()` stay upstream; the default captioning model does not call them. |
| Protecting tests | `tests/transformers-image.test.js`. The test defines `self` before sillytavern-transformers loads, so the library takes the code path that it takes under Bun. |
| Validation | `npm run test:unit --prefix tests -- transformers-image.test.js` (on the base commit, the ASF test fails when its child process reaches the 30 s deadline, the PNG test gets `null`, and the preprocessing test fails with `OffscreenCanvas not supported by this browser.`), `npm run lint`. |
| Rollback path | Restore the upstream `getRawImage()` body (`RawImage.fromBlob()` on a `Blob` of the decoded bytes) and the `RawImage` import, then delete `src/transformers-image.js` and `tests/transformers-image.test.js`. No stored data or settings change. The rollback brings back the server hang on a malformed ASF header and the 400 for every image under Bun. |
| Last reviewed | 2026-11-02 caption image signature check (GHSA-5v7r-6r5c-r473). |
| Owner | Server runtime integrator. |

### `src/endpoints/characters.js` - character file names
| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js`. |
| Area | Character import, create and rename file names. |
| Divergence reason | SillyBunny must sanitise character file names on every platform and write a card only as a PNG directly inside the characters folder. A name from an import, create or rename that sanitises to nothing or loses its extension to the 255-byte cut would otherwise decide where the card is written. |
| Target seam | none yet. |
| Adapter shape | `getPngName()` sanitises the name on every platform with `sanitizeSafeCharacterReplacements` (an empty result becomes `character`), then drops a trailing `.png` in any case, because `getPngFileName()` keeps that extension; the name it returns always maps to `<name>.png`. `writeCharacterData()` fails when `resolveCharacterAvatarPath()` rejects the target name. The V2/V3 JSON branch of `importFromJson()` sanitises `data.name` and `name` before `readFromV2()`, as SillyTavern's does since `1bb2a5ea1`. `getPreservedName()` keeps `sanitiseFilenameForWindows()`. `POST /create` answers 400 when `sanitize()` turns a given `file_name` into an empty string, because the same name also names the card's chats folder. |
| Protecting tests | `tests/character-card-metadata-preservation.test.js`, `tests/entity-date-added-endpoints.test.js` and `tests/entity-last-chat-endpoints.test.js` create, edit and rename cards through `getPngName()` and `writeCharacterData()`. `tests/character-route-names.test.js` sends create requests whose `file_name` sanitizes to nothing. |
| Validation | `npm run test:unit --prefix tests -- character-route-names.test.js entity-date-added-endpoints.test.js entity-last-chat-endpoints.test.js` (on the base commit the four create rows answer 200), `npm run lint`. |
| Rollback path | Revert the `getPngName()`, `writeCharacterData()` and `importFromJson()` hunks, and the `file_name` check in `POST /create`. No stored data or settings change. |
| Last reviewed | 2026-11-05 create file names that sanitize to nothing. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/characters.js` - archive card assets and import formats
| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js`. |
| Area | CHARX and BYAF asset storage, and the format lookup of `POST /import`. |
| Divergence reason | SillyBunny must not let a CHARX or BYAF archive choose where its assets are stored or which file types are kept. Asset folders must be folders of their own inside the characters and images folders, stored images must pass a signature check, and `POST /import` must run only import functions that exist for the format. |
| Target seam | `src/image-file-type.js` for the image check; none yet for the asset folders and the format lookup. |
| Adapter shape | `getCardAssetFolder()` returns the sanitized card name, else the card's file name, or `null` when that name is not a folder directly inside the characters and user images folders. `importFromCharX()` passes it to `persistCharXAssets()` and skips the assets for `null`; `importFromByaf()` uses it for the alternate icon folder. `isArchiveImage()` passes a file to `isImageFile()` from `src/image-file-type.js`, which accepts it only when its extension is png, apng, jpg, jpeg, jfif, gif, webp, avif or bmp and its leading bytes match that type, and logs the files that fail. `importFromCharX()` filters the parser's auxiliary assets with it; `importFromByaf()` filters the chat backgrounds before it writes them and the chats, and filters the alternate icons. The stored bytes stay as they are. `POST /import` takes the import function only when `Object.hasOwn(formatImportFunctions, format)`. `src/charx.js` and `src/byaf.js` stay as in SillyTavern. |
| Protecting tests | `tests/character-archive-assets.test.js`, `tests/character-route-names.test.js`. |
| Validation | `npm run test:unit --prefix tests -- character-archive-assets.test.js character-route-names.test.js` (all 13 pass after the image check moved to `src/image-file-type.js`; when that check accepts every file, the 3 image tests fail), `npm run lint`. |
| Rollback path | Revert the `getCardAssetFolder()` and `isArchiveImage()` additions, the `isImageFile()` import, their uses in `importFromCharX()` and `importFromByaf()`, and the `Object.hasOwn()` lookup in `POST /import`. `src/image-file-type.js` stays while `src/endpoints/sprites.js` uses it. No stored data or settings change. |
| Last reviewed | 2026-11-05 image check moved to `src/image-file-type.js`. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/characters.js` - route input types and errors
| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js`. |
| Area | Request checks and error handling of `POST /rename`, `POST /edit`, `POST /delete` and `POST /import`. |
| Divergence reason | SillyBunny must answer a character route request that has a wrong-typed field, or a file the route cannot recover or remove, with its own 400 or 500 instead of letting the error escape the route. `sanitize()`, `path.parse()` and `path.join()` throw on a value that is not a string, so the request otherwise gets no answer or a generic 500. |
| Target seam | none yet. |
| Adapter shape | `POST /rename` answers 400 when `avatar_url` or `new_name` is not a string, before `sanitize()` and `path.parse()`. `POST /edit` answers 400 when `avatar_url` is not a non-empty string, before `path.join()`, and runs `charaFormatData()`, the `chat` and `create_date` assignments and `JSON.stringify()` inside a `try` block that answers 400. `POST /delete` answers 400 when `delete_chats` is an object, before `delete_chats == true`, and calls `invalidateThumbnail()` inside a `try` block that logs the error. `POST /import` calls `recoverFileWriteSync()` for `preserved_name` inside a `try` block that answers 500. `charaFormatData()` stays as in SillyTavern. |
| Protecting tests | `tests/character-route-inputs.test.js`. |
| Validation | `npm run test:unit --prefix tests -- character-route-inputs.test.js` (with the base commit's `characters.js`, all 19 tests fail: each request gets no answer, and its error reaches Jest as an unhandled rejection), `npm run lint`. |
| Rollback path | Revert the type checks in `POST /rename`, `POST /edit` and `POST /delete`, and the `try` blocks around the formatting in `POST /edit`, `invalidateThumbnail()` in `POST /delete` and `recoverFileWriteSync()` in `POST /import`. No stored data or settings change. |
| Last reviewed | 2026-11-05 route input types and errors. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/characters.js`, `src/endpoints/worldinfo.js`, `public/script.js`, `public/scripts/world-info.js`, `public/scripts/power-user.js`, `public/index.html`, and `default/config.yaml` - external media download on import
| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js`, `src/endpoints/worldinfo.js`, `public/script.js`, `public/scripts/world-info.js`, `public/scripts/power-user.js`, `public/index.html`, `default/config.yaml`. |
| Area | Character card and World Info / lorebook import (`POST /api/characters/import`, `POST /api/worldinfo/import`), their export (`POST /api/characters/export`, `POST /api/worldinfo/export` and the lorebook export button), the server config key `allowExternalMediaImport` and Character Handling settings. |
| Divergence reason | SillyBunny lets a user save the external images that an imported card or lorebook links to the `user/images/<folder>/` folder of that user, so the images stay when the host removes them. SillyTavern leaves every URL as it is. The original URL of each stored file goes into a manifest in the same folder, so an exported card or lorebook carries the URLs of its author and not paths that exist on one install only. |
| Target seam | `src/external-media-import.js` for the download and `src/external-media-manifest.js` for the manifest, the export and Data Maid; `public/scripts/sillybunny-world-info-export.js` for the lorebook export request. |
| Adapter shape | `importFromYaml()`, `importFromCharX()`, `importFromByaf()`, `importFromJson()` and `importFromPng()` in `src/endpoints/characters.js` call `localizeCharacterExternalMedia()` before persisting the card (and before writing BYAF scenario chats). `POST /import` in `src/endpoints/worldinfo.js` is `async`, calls `localizeWorldInfoExternalMedia()`, writes the updated JSON when external URLs were replaced, and returns `{ name, data }` so `importWorldInfo()` in `public/scripts/world-info.js` caches the rewritten payload. `POST /export` in `src/endpoints/characters.js` calls `restoreExternalMediaUrls()` on the parsed card of the `png` and `json` formats, so only the exported copy changes. `POST /export` in `src/endpoints/worldinfo.js` takes `{ data }` and answers the same data with the original URLs restored. The `#world_popup_export` handler in `public/scripts/world-info.js` is `async` and gets its export text from `getWorldInfoExportText()`. `public/index.html` and `public/scripts/power-user.js` bind `power_user.import_external_media` (default `false`), and `importCharacter()` in `public/script.js` and `importWorldInfo()` in `public/scripts/world-info.js` pass `import_external_media` (`'true'` or `'false'`) on the import form. That field is the only way to turn the download on for an import. `default/config.yaml` has the key `allowExternalMediaImport` (default `true`), and `false` forbids the download for every user. `addMissingConfigValues()` adds the key to an existing `config.yaml`. |
| Protecting tests | `tests/external-media-import.test.js`, `tests/world-info-save.test.js`, `tests/world-info-export-media.test.js`. |
| Validation | `npm run test:unit --prefix tests -- external-media-import.test.js world-info-save.test.js world-info-export-media.test.js world-info-endpoint-utils.test.js character-archive-assets.test.js`, `npm run lint` in the root and in `tests/`, `npm run check:frontend-budgets`, `npm run check:frontend-contracts`. |
| Rollback path | Remove the `localizeCharacterExternalMedia()` calls in the five import functions, the `localizeWorldInfoExternalMedia()` call in `POST /import` of `src/endpoints/worldinfo.js`, the `restoreExternalMediaUrls()` calls and imports in the two `POST /export` routes, the `getWorldInfoExportText()` import and call in `public/scripts/world-info.js`, the `import_external_media` form fields, the settings binding, and the `allowExternalMediaImport` key in `default/config.yaml`. Then remove `src/external-media-import.js`, `src/external-media-manifest.js` and `public/scripts/sillybunny-world-info-export.js` when no other entry names them. Files that imports already stored stay in `user/images/<folder>/` together with their `.external-media.json`, and the cards and lorebooks that were imported keep their local paths. |
| Last reviewed | 2026-11-21 PR `#1002` review fixes (issue `#952` external media import). |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/data-maid.js` - external media that an import stored
| Field | Value |
| --- | --- |
| File | `src/endpoints/data-maid.js`. |
| Area | The loose image list of the Data Maid report (`#collectImages()`). |
| Divergence reason | Data Maid treats a file under `user/images/` as known only when a chat message names it. A file that an external media import stored is named by the text of a character card or a lorebook, so SillyTavern's check would offer it for deletion while the card still points to it. |
| Target seam | `src/external-media-manifest.js`. |
| Adapter shape | `#collectImages()` calls `getKeptExternalMediaPaths()` once and skips each file of a subfolder that the result holds. The result holds each `.external-media.json` and each file that the manifest of its folder lists while a card in the characters folder or a lorebook in the worlds folder names its local URL. When a card or a lorebook cannot be read, it holds every listed file. A user without a manifest costs one folder listing and no card is read. |
| Protecting tests | `tests/data-maid-external-media.test.js`, `tests/data-maid-fonts.test.js`. |
| Validation | `npm run test:unit --prefix tests -- data-maid-external-media.test.js data-maid-fonts.test.js`, `npm run lint`. |
| Rollback path | Remove the import, the `getKeptExternalMediaPaths()` call and its condition in `#collectImages()`. No stored data or settings change; Data Maid then lists the stored files as loose again. |
| Last reviewed | 2026-11-21 PR `#1002` review fixes. |
| Owner | Server and data compatibility integrator. |

### `src/users.js` - headers of the stored images route
| Field | Value |
| --- | --- |
| File | `src/users.js`. |
| Area | The route `/user/images/*` that serves the files of a user's image folder. |
| Divergence reason | The file server that Express uses has no content type for `.avif` and `.jfif`, so it answers `application/octet-stream`, and the `X-Content-Type-Options` header comes only from the global middleware. Files that an import stores come from outside, so the route sets both itself. |
| Target seam | `src/stored-media-headers.js`. |
| Adapter shape | `router.use('/user/images/*', ...)` runs `setStoredMediaHeaders()` before `createRouteHandler()`. It sets `X-Content-Type-Options: nosniff` and, for `.avif` and `.jfif`, the types `image/avif` and `image/jpeg`. Every other extension keeps the type that the file server gives it. The route sets no `Content-Security-Policy`, because Chromium does not load audio or video that is opened directly or in a frame when that header has `sandbox`. |
| Protecting tests | `tests/user-images-route.test.js`. |
| Validation | `npm run test:unit --prefix tests -- user-images-route.test.js`, `npm run lint`. |
| Rollback path | Remove the import of `setStoredMediaHeaders()` and the middleware argument of the `/user/images/*` route. `.avif` and `.jfif` files are then served as `application/octet-stream` again. No stored data or settings change. |
| Last reviewed | 2026-11-21 PR `#1002` review fixes. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/sprites.js` - sprite file types
| Field | Value |
| --- | --- |
| File | `src/endpoints/sprites.js`. |
| Area | Sprite uploads (`POST /api/sprites/upload` and `POST /api/sprites/upload-zip`). |
| Divergence reason | SillyBunny must store a sprite only when its bytes are an image of the type its extension names, because the upload and zip routes otherwise keep whatever extension the file carries. A failed upload answers 400 before it creates the sprite folder or replaces an existing sprite. |
| Target seam | `src/image-file-type.js`. |
| Adapter shape | `/upload-zip` keeps an entry of `getImageBuffers()` only when `isImageFile(path.extname(sanitize(filename)), buffer)` passes. `/upload` reads the leading bytes of the upload with `readImageSignature()`, keeps the uploaded extension when `isImageFile()` passes, else takes `getImageExtension()`, and sanitizes the name. When the sanitized name fails `isImageFile()`, the route deletes the upload and answers 400 before it creates the sprite folder or deletes an existing sprite. The stored bytes stay as they are. |
| Protecting tests | `tests/sprite-upload-images.test.js`. |
| Validation | `npm run test:unit --prefix tests -- sprite-upload-images.test.js` (with the base commit's `sprites.js`, all 8 tests fail), `npm run lint`. |
| Rollback path | Revert the `/upload-zip` filter, the `/upload` check and the import in `src/endpoints/sprites.js`. Keep `src/image-file-type.js`, which the character imports use. No stored data or settings change. |
| Last reviewed | 2026-11-05 sprite upload file types. |
| Owner | Server and data compatibility integrator. |

### `src/character-card-parser.js` - PNG chunk bounds
| Field | Value |
| --- | --- |
| File | `src/character-card-parser.js`. |
| Area | Character card PNG parsing (`read()`, `write()` and `parse()`). |
| Divergence reason | SillyBunny must reject a character card PNG whose chunk declares more data than the file holds before `png-chunks-extract` reads it. That library allocates, copies and checksums the declared length first, so a small crafted file can make the parser spend memory and time on it. |
| Target seam | `src/png/extract.js`. |
| Adapter shape | The module imports `extract` from `./png/extract.js` instead of `png-chunks-extract`. That `extract()` walks the chunk headers up to IEND and throws `PNG chunk at byte <n> runs past the end of the file` when a chunk header or the data length it declares does not fit in the file, then returns the result of `png-chunks-extract`. Data without the PNG signature goes to `png-chunks-extract` unchecked. |
| Protecting tests | `tests/png-chunk-bounds.test.js`. |
| Validation | `npm run test:unit --prefix tests -- png-chunk-bounds.test.js` (on the base commit 8 of its 12 tests fail; the other 4 pin what the check leaves unchanged), `npm run lint`. |
| Rollback path | Import `extract` from `png-chunks-extract` again, then delete `src/png/extract.js` and `tests/png-chunk-bounds.test.js`. No stored data or settings change. |
| Last reviewed | 2026-11-05 PNG chunk bounds. |
| Owner | Server runtime integrator. |

### `src/server-main.js` - session auth routes
| Field | Value |
| --- | --- |
| File | `src/server-main.js`. |
| Area | Session auth login and logout routes. |
| Divergence reason | SillyBunny must put session login and logout behind the IP whitelist and the host whitelist, with their own login rate limit. Inline routes in `src/server-main.js` answer before those checks, so a client the whitelist blocks could still try passwords without a limit. |
| Target seam | `src/middleware/sessionAuth.js`. |
| Adapter shape | When `isSessionAuthEnabled()` is true, the block above basic auth calls `registerSessionAuthRoutes(app, { whitelistMode: cliArgs.whitelistMode })`. That function registers `POST /api/auth/login` and `POST /api/auth/logout` behind the IP whitelist middleware (when `whitelistMode` is on, from its own `getWhitelistMiddleware()` call) and `hostWhitelistMiddleware`, and gives login its own rate limit. The file imports only `isSessionAuthEnabled` and `registerSessionAuthRoutes` from `./middleware/sessionAuth.js`. |
| Protecting tests | `tests/session-auth-routes.test.js`. |
| Validation | `npm run test:unit --prefix tests -- session-auth-routes.test.js` (on the `upstream/staging` sources, its route tests fail because `registerSessionAuthRoutes()` does not exist, and its `validateCredentials()` tests fail by assertion), `npm run lint`, and scratch servers with session auth, accounts and `perUserBasicAuth` on under Bun 1.4.4 and Node 24.22.1: a client that the whitelist blocks gets 403, the login after five failures gets 429, and an object password gets 400 while the server keeps running. With `perUserBasicAuth` off and an empty `basicAuthUser`, startup logs one warning. |
| Rollback path | Put the inline login and logout routes back in the block, import `createSession`, `destroySession` and `validateCredentials` again, and delete `registerSessionAuthRoutes()`, `handleLogin()`, `handleLogout()` and the login limiter from `src/middleware/sessionAuth.js`. No stored data or settings change. Session login then runs before the whitelist checks again and has no rate limit. |
| Last reviewed | 2026-11-05 session auth route guards. |
| Owner | Server runtime integrator. |

### `src/users.js`, `src/endpoints/users-public.js`, `src/endpoints/users-private.js`, and `src/endpoints/users-admin.js` - account route guards
| Field | Value |
| --- | --- |
| File | `src/users.js`, `src/endpoints/users-public.js`, `src/endpoints/users-private.js`, `src/endpoints/users-admin.js`. |
| Area | Account routes: request fields, password attempts, user folders and the user lookup for a session. |
| Divergence reason | SillyBunny must check the request fields, handles and user folders that each account route uses before it acts on them, and limit password attempts per account. `toKey()` reads an array as the handle in it and `getUserDirectories()` joins a handle into a path as it is, so a crafted request could break a route or reach a folder outside the data root. |
| Target seam | none yet. |
| Adapter shape | Each route that reads a handle checks that it is a non-empty string before `toKey()` or `getUserDirectories()`, and password, new password and avatar fields are checked for strings before `getPasswordHash()` or the data URL check; `/login` hashes a missing password as an empty one. `users-private.js` adds `passwordLimiter` (`rateLimiting.accountsLoginMaxAttempts`, 60 s, keyed by handle) and `checkAccountPassword()`, which `/change-password`, `/reset-settings` and `/reset-step2` call; their `catch` blocks answer 429 with Retry-After for a `RateLimiterRes`, and `/reset-step2` checks the reset limiter before the password. `users.js` adds `isUserRootInsideDataRoot()`, which `/delete` with `purge` and `/backup` call after a storage lookup that answers 404 for an unknown handle. `setUserDataMiddleware()` wraps its `storage.getItem()` in a `try` that answers 500. Each changed route carries a `SillyBunny:` marker. |
| Protecting tests | `tests/users-request-fields.test.js`, `tests/users-password-attempts.test.js`, `tests/users-folder-guards.test.js`, `tests/users-session-read-failure.test.js`. |
| Validation | `npm run test:unit --prefix tests -- users-request-fields.test.js users-password-attempts.test.js users-folder-guards.test.js users-session-read-failure.test.js` (every test fails on the `upstream/staging` sources), `npm run lint`, and the Bun and Node scratch servers above: an array handle gets 400, `/change-password` after five wrong passwords gets 429, a purge of a handle that is not an account gets 404 and removes nothing, and a corrupt user record gets 500 while the server keeps running. |
| Rollback path | Revert the hunks marked `SillyBunny:` in these four files, which removes `passwordLimiter`, `checkAccountPassword()` and `isUserRootInsideDataRoot()` with their calls. No stored data or settings change. |
| Last reviewed | 2026-11-05 account route guards. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/characters.js` and `src/server-main.js` - character card index
| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js`, `src/server-main.js`. |
| Area | Character card cache. |
| Divergence reason | SillyBunny must keep parsed character cards in a SQLite index in place of upstream's node-persist disk cache. An entry counts only while its card file keeps the stored size and modification time, so card files stay the source of truth and the index can be deleted at any time. |
| Target seam | `src/character-index.js`, which keeps the table, statements and staleness rule; the SQLite driver switch, opening, rebuild, warnings and close are in `src/sqlite-cache.js`, shared with other indexes. |
| Adapter shape | `characters.js` exports `characterIndex` in place of upstream's `DiskCache` class and `diskCache` export. `readCharacterData()` reads the card's stat once, checks the memory cache and then `characterIndex.get()`, and stores a parsed card with `characterIndex.set()`. `writeCharacterData()` calls `characterIndex.delete()` for the output card where upstream queued a disk cache sync. `importFromPng()` calls `characterIndex.delete()` for the uploaded file right after it reads it, because the import deletes that file. `POST /all` calls `characterIndex.pruneDirectory()` with its directory listing. `server-main.js` calls `characterIndex.prune()` in the deferred startup tasks and `characterIndex.close()` on exit, where upstream calls `diskCache.verify()` and `diskCache.dispose()`. |
| Protecting tests | `tests/character-index.test.js` and `tests/sqlite-cache.test.js`, which also run under `bun test`. `tests/pr-checks-workflow.test.js` checks that the Bun job in `.github/workflows/pr-checks.yml` runs both. |
| Validation | `npm run test:unit --prefix tests -- character-index.test.js sqlite-cache.test.js pr-checks-workflow.test.js`, `bun test ./tests/character-index.test.js ./tests/sqlite-cache.test.js`, `npm run lint`, boot with `bun run start` and `npm run start:node`. |
| Rollback path | Set `performance.useDiskCache: false` to turn the index off, so cards are parsed from their files after each restart. For a full rollback, restore the node-persist `DiskCache` with the stale-entry cleanup from PR #937, its calls in both files, and `tests/character-disk-cache.test.js`. The index never writes card files, so no data migration is needed: `_cache/characters.sqlite` and its `-wal` and `-shm` files can be deleted, and the restored cache fills `_cache/characters` again as it reads cards. After a full rollback, the Node.js minimum can go back to 20, because only `node:sqlite` needs 22.13. |
| Last reviewed | 2026-11-24 the SQLite plumbing moved into `src/sqlite-cache.js` (conversation mode rework); 2026-11-11 PR #938 SQLite character index replaces the node-persist disk cache. |
| Owner | Server and data compatibility integrator. |

### `public/index.html`, `public/script.js`, `public/scripts/textgen-models.js`, `public/scripts/textgen-settings.js`, and `src/endpoints/backends/text-completions.js` - KoboldCpp model switcher
| Field | Value |
| --- | --- |
| File | `public/index.html`, `public/script.js`, `public/scripts/textgen-models.js`, `public/scripts/textgen-settings.js`, `src/endpoints/backends/text-completions.js` |
| Area | API connection settings, the connection status loading state, and Text Completion backend routing. |
| Divergence reason | SillyBunny must let users switch the loaded KoboldCpp model from the connection settings and with `/kcpp-model`. The switcher lists what KoboldCpp offers in admin mode, reloads it with the chosen entry, waits for the restarted worker and reconnects. |
| Target seam | `public/scripts/sillybunny-koboldcpp-models.js` for the dropdown, switching, the restart wait and `/kcpp-model`; `src/endpoints/backends/koboldcpp-admin.js` for requests to KoboldCpp's admin API. |
| Adapter shape | `public/index.html` adds one block to the KoboldCpp connection form: the `#koboldcpp_model_heading` heading, the `#koboldcpp_model` select with a placeholder option, which takes its accessible name from the heading and its description from the hint, and the hidden `#koboldcpp_model_hint` row. `initTextGenModels()` calls `initKoboldCppModels()` and gives `#koboldcpp_model` the same Select2 setup as the other model selects, and the shared select row of the Connections page presents the select at every width. `getStatusTextgen()` calls `refreshKoboldCppModels()` each time KoboldCpp answers a status check. `startStatusLoading()` in `public/script.js` calls `countStatusLoadingStart()`, so that a switch ends the loading state only when no status check started during its wait. `text-completions.js` imports `koboldCppAdminRouter` and mounts it at `/koboldcpp`, which serves `/models`, `/load` and `/uptime` under `/api/backends/text-completions/koboldcpp`. |
| Protecting tests | `tests/koboldcpp-admin.test.js` covers entry filtering, loaded-file matching, the three routes and their timeouts. `tests/sillybunny-koboldcpp-models.test.js` covers the switcher module, including the report and the `/kcpp-model` result after a restart for each entry type, the hints and the picker's accessible roles, the `getStatusTextgen()` hook, the loading state when a status check starts during a switch, and the list after a status check that KoboldCpp answered during a switch. `tests/openai-status-reconnect.test.js` checks that `startStatusLoading()` calls `countStatusLoadingStart()`. `tests/koboldcpp-model-switcher.e2e.js` runs the `public/index.html` block and the `initTextGenModels()` hooks in a browser, covers the Connect and Cancel buttons when the connection changes, an API key is deleted, the script that runs `/kcpp-model` stops, or a status check starts during a switch, checks the list after Connect right after Cancel, and checks the accessible names of the select and the picker on a narrow screen, where the shared select row presents the select, as it does at every width. |
| Validation | `npm run lint`, `npm run test:unit --prefix tests -- koboldcpp-admin.test.js sillybunny-koboldcpp-models.test.js openai-status-reconnect.test.js`, `npm run test:e2e --prefix tests -- koboldcpp-model-switcher.e2e.js` against a test server, `npm run check:frontend-budgets`, `bun run start` and `npm run start:node` boots that call `/status` and the three routes against a mock of KoboldCpp's admin API, and desktop and mobile browser smoke of listing, switching, a failed load, unloading and `/kcpp-model` against the same mock. |
| Rollback path | Remove the `public/index.html` block and each `SillyBunny:`-marked hook with its import in the other four files, then delete the two modules, `tests/koboldcpp-admin.test.js`, `tests/sillybunny-koboldcpp-models.test.js` and `tests/koboldcpp-model-switcher.e2e.js`, and remove the `startStatusLoading()` hook case from `tests/openai-status-reconnect.test.js`. The switcher stores no settings or user data, so nothing needs migrating and the KoboldCpp Text Completion connection keeps working; scripts that call `/kcpp-model` then stop at an unknown-command error. |
| Last reviewed | 2026-11-11 PR #941 KoboldCpp model switcher review fixes, including the restart reports, the hint, the accessible names, and status checks during a switch. |
| Owner | Feature maintainer. |

### `public/index.html`, `public/scripts/openai.js`, `public/scripts/custom-request.js`, `public/scripts/extensions/shared.js`, `public/scripts/reasoning.js`, `public/scripts/RossAscends-mods.js`, `public/scripts/secrets.js`, `public/scripts/server-history.js`, `public/scripts/slash-commands.js`, `public/scripts/tokenizers.js`, `public/scripts/tool-calling.js`, `src/constants.js`, and `src/endpoints/backends/chat-completions.js` - KoboldCpp Chat Completion source
| Field | Value |
| --- | --- |
| File | `public/index.html`, `public/scripts/openai.js`, `public/scripts/custom-request.js`, `public/scripts/extensions/shared.js`, `public/scripts/reasoning.js`, `public/scripts/RossAscends-mods.js`, `public/scripts/secrets.js`, `public/scripts/server-history.js`, `public/scripts/slash-commands.js`, `public/scripts/tokenizers.js`, `public/scripts/tool-calling.js`, `src/constants.js`, `src/endpoints/backends/chat-completions.js` |
| Area | Chat Completion source registration, API connection settings, connection profiles, token counting, and Chat Completion backend routing. |
| Divergence reason | SillyBunny must offer KoboldCpp as a Chat Completion source that shares the Text Completion connection's API key and URL history and shows the controls KoboldCpp supports: samplers, Additional Parameters, Reasoning Effort, function calling, and image and audio input when the loaded model supports them. The context slider is capped at the context KoboldCpp loaded, because KoboldCpp drops the start of a longer prompt. Token counts come from KoboldCpp's own tokenizer, so they are cached per loaded model and kept apart from counts that the server tokenizer makes. |
| Target seam | `src/endpoints/backends/koboldcpp-chat.js` for the KoboldCpp URL, headers, request body, abort by generation key, and final body; `public/scripts/sillybunny-koboldcpp-models.js` for the loaded model, its context size and media support, the model switcher, and token counts from KoboldCpp that count text and leave out media parts. |
| Adapter shape | `src/constants.js` adds the `koboldcpp` source. `chat-completions.js` takes the URL, headers and body for `/status` and generation from `koboldcpp-chat.js`, lets KoboldCpp skip the missing-key check as Custom does, passes KoboldCpp's abort to `abortOnRequestClose()` and the streaming disconnect, turns off the fetch idle timeout on its generation request, and runs `finalizeKoboldCppChatBody()` on the final body. `openai.js` registers the source as each other source is registered: the enum entry, default settings and `settingsToUpdate` entries for `koboldcpp_url` and the three `koboldcpp_*` Additional Parameters fields, the loaded model as the model name, the KoboldCpp fields in `createGenerationParameters()`, its own exclude list for the sampler policy, response limits sent as `request_controls` for the server to apply as it does for Custom, the reasoning effort, seed and streamed `reasoning_content` lists, the URL check and the switcher refresh with the context cap in `getStatusOpen()`, which is exported so the switcher reconnects after KoboldCpp loads a model, the context cap in `applyConfigurableContextLimit()`, the connect key config, image and audio support from the loaded model, the Additional Parameters popup bound to the KoboldCpp fields, `/custom-include-*` commands that follow the selected source, the temperature and penalty slider limits that `toggleChatCompletionForms()` resets because KoboldCpp has no model setting to do it, and Select2 on `#koboldcpp_chat_model`. `public/index.html` adds the source option, the `#koboldcpp_form` block, the KoboldCpp effort hint, the `api_key_koboldcpp` class on the Text Completion key input, `data-server-connect="koboldcpp"` on `#api_button_openai`, and `koboldcpp` in the `data-source` lists of temperature and top P, presence penalty, top K, repetition penalty, min P, top A, seed, function calling, inline media, the audio support icon, Request model reasoning, Reasoning Effort and Additional Parameters; the `data-source` additions carry no inline markers. `secrets.js` shows the KoboldCpp key in both forms through that class. `server-history.js` matches URL inputs and connect buttons within their own API panel, because both KoboldCpp forms use the `koboldcpp` history label, and exports `onServerConnectClick()`, which `sillybunny-koboldcpp-models.js` calls from its own click handler on `#api_button_openai` because that button's Connect handler stops the click. `RossAscends-mods.js` auto-connects when the KoboldCpp URL is valid. `reasoning.js` reads `reasoning_content` for KoboldCpp, and `tool-calling.js` lists it as a tool-calling source. `slash-commands.js` adds the `koboldcpp-chat` and `kcpp-chat` API names, the `/api-url` enum value, and `/api-url` handling for the KoboldCpp Chat Completion URL. `extensions/shared.js` sends `koboldcpp_url` from the profile URL on direct profile requests and picks profile icons by the API that an alias names. `custom-request.js` maps the KoboldCpp URL field and, for KoboldCpp, moves the profile's Custom Additional Parameters to the KoboldCpp fields. `tokenizers.js` keys token counts by the loaded model, counts with KoboldCpp, skips the batch count for KoboldCpp, estimates a synchronous count for KoboldCpp without caching it, and keeps a count out of the cache while KoboldCpp has not reported a loaded model. |
| Protecting tests | `tests/koboldcpp-chat.test.js` covers the status check, request shaping, effort mapping, Additional Parameters, response limits, audio parts, keyless use, URL checks, the abort by key and the fetch idle timeout. `tests/upstream-provider-parity.test.js` covers the request body, streamed and stored reasoning, the model and tokenizer names, and profile routing. `tests/koboldcpp-chat-token-count.test.js` covers the text that a KoboldCpp token count sends, which leaves out media parts. `tests/tokenizer-cache-priming.test.js` and `tests/tokenizers-openai-count-fallback.test.js` cover KoboldCpp token counts and their cache, including the synchronous estimate and the key without a loaded model. `tests/connection-profile-request-fields.test.js` covers the profile URL and alias icons, and `tests/koboldcpp-chat-api-names.test.js` covers the API names. `tests/koboldcpp-admin.test.js` covers the switcher routes the source reuses. `tests/sillybunny-koboldcpp-models.test.js` covers a model switch in Chat Completion mode, which reconnects with `getStatusOpen()`, reports a config or launch model restart as in Text Completion mode and ends its restart wait on the Cancel button, a source change, a typed URL, a status check for a new URL or a stopped script, the hint under `#koboldcpp_chat_model`, and the loaded model, context size and media support that the switcher reports only for the URL that gave them. `tests/koboldcpp-chat-controls.e2e.js` covers the penalty slider limits after a switch from Cohere, and `tests/koboldcpp-model-switcher.e2e.js` covers a URL typed during a Chat Completion switch and the accessible name and description of `#koboldcpp_chat_model` on a narrow screen. Apart from the URL field and the switcher in that spec, no automated test covers the form, the URL history panels or the context cap; the browser smoke in Validation protects them. |
| Validation | `npm run lint`, `npm run test:unit --prefix tests -- koboldcpp upstream-provider-parity tokenizer-cache-priming tokenizers-openai-count-fallback connection-profile-request-fields openai-proxy-preset-wiring`, `npm run check:frontend-budgets`, `bun run start` and `npm run start:node` boots that call `/status` and a generation against KoboldCpp 1.123.1, the `koboldcpp-chat-controls`, `koboldcpp-model-switcher`, `nanogpt-controls`, `server-generation-commit`, `startup-on-demand` and `mobile-shell-smoke` e2e specs, and desktop and mobile browser checks against KoboldCpp 1.123.1 with Qwen3 0.6B and SmolVLM 256M and against a mock of its API. The browser checks cover the form and its key, the URL history in both panels, auto-connect, `/api-url`, the switcher and the context cap in both modes, streamed reasoning, Reasoning Effort, image input, tool calls, a JSON schema, token counts, Additional Parameters, a password-protected server, and Stop with the abort by key. |
| Rollback path | Remove the `public/index.html` additions, including `koboldcpp` in the `data-source` lists, and each `SillyBunny:`-marked hook with its import in the other twelve files, then delete `src/endpoints/backends/koboldcpp-chat.js`, `tests/koboldcpp-chat.test.js`, `tests/koboldcpp-chat-api-names.test.js`, `tests/koboldcpp-chat-token-count.test.js`, `tests/koboldcpp-chat-controls.e2e.js`, the KoboldCpp cases in the four shared test files, and the Chat Completion cases in `tests/sillybunny-koboldcpp-models.test.js` and `tests/koboldcpp-model-switcher.e2e.js`. Saved `koboldcpp_*` settings stay in place and are ignored, nothing needs migrating, and the KoboldCpp Text Completion connection and `/kcpp-model` keep working. A user whose saved source is `koboldcpp` must pick another source, and connection profiles saved with `koboldcpp-chat` stop at an unknown-API error until they are saved again. |
| Last reviewed | 2026-11-11 PR #943 KoboldCpp Chat Completion source (issue #940), merged with the PR #941 review fixes. |
| Owner | Feature maintainer. |

### `src/endpoints/speech.js`, `public/scripts/extensions/tts/index.js`, and `public/scripts/extensions/tts/pollinations.js` - Conversation TTS bridge and Pollinations audio path
| Field | Value |
| --- | --- |
| Area | Speech, extension runtime, and TTS provider integration. |
| Divergence reason | SillyBunny Conversation Mode can narrate DM messages through the existing TTS extension, and Pollinations speech must use the provider's literal audio endpoint instead of the chat-completions wrapper so generated speech matches the requested text. |
| Target seam | `public/scripts/sillybunny-conversation/tts.js` for Conversation integration; existing TTS provider modules for backend specifics. |
| Adapter shape | Keep `narrateTtsMessage()` and provider-load helpers in the extension module, keep Pollinations request-shape changes minimal, and keep `src/endpoints/speech.js` as a thin relay to the provider audio endpoint. |
| Protecting tests | `tests/conversation-mode-scoped-profile.test.js`, `tests/sillybunny-conversation-notification-routing.test.js` when Conversation narration paths evolve. |
| Validation | `npm run test:unit --prefix tests -- conversation-mode-scoped-profile.test.js`, `node --check public/scripts/extensions/tts/index.js`, `node --check public/scripts/extensions/tts/pollinations.js`, `node --check src/endpoints/speech.js`, manual Pollinations TTS smoke. |
| Rollback path | Revert the Conversation TTS bridge export and Pollinations endpoint changes independently if narration or provider compatibility regresses. |
| Last reviewed | 2026-07-26 PR #638 review follow-up. |
| Owner | Extension maintainer. |

### `public/scripts/extensions/quick-image-gen/` - Conversation selfie readiness guard (fork seam reference), unconfirmed sync id claim, and NovelAI Precise Reference
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/quick-image-gen/index.js`; for Precise Reference also `style.css`, `lib/client-orchestration.js`, `lib/generation-semantics.js` and `lib/settings-transfer.js` in that folder. |
| Area | Extension boot, image-generation integration, and the settings sync cache id; NovelAI Precise Reference in Quick Image Gen settings, character overrides, configurations, regeneration and exports. |
| Divergence reason | SillyBunny Conversation selfie actions can fire before Quick Image Gen finishes booting, so the fork needs a small readiness gate rather than duplicating QIG init state in Conversation modules. It also keeps an unconfirmed claim on a new sync id for the server user who wrote it, so that its own browser caches do not look like legacy data, and ask to be imported, on every boot while the host skips settings saves, for example until the user answers the Welcome prompt. Quick Image Gen also offers NovelAI Precise Reference with the shared-row editor, user-file storage and request checks that Image Generation uses, keeps the references in character overrides and configurations, and keeps them out of portable exports. |
| Target seam | `public/scripts/sillybunny-conversation/media.js` for the readiness guard; none yet for the unconfirmed sync id claim. For Precise Reference, `public/scripts/novelai-precise-reference.js` (request checks, user-file resolution and the `director_reference_*` fields) and `public/scripts/novelai-precise-reference-ui.js` (shared-row editor, image preparation and user-file upload/delete), which Image Generation also uses. |
| Adapter shape | Keep the readiness change limited to exporting `ensureQuickImageGenReady()`; keep Conversation modules responsible for when to await it. The unconfirmed sync id claim and deferred first-run sync stay inside QIG: `UNCONFIRMED_SYNC_CACHE_ID_KEY` (`qig_sync_cache_id_unconfirmed` in `localStorage`) holds `{ id, user }`, `initializeQuickImageGen()` imports `getCurrentUserHandle()` from `public/scripts/user.js` before `loadSettings()`, `loadSettings()` reuses the claimed id as `_syncCacheId` only when the server has no `_syncCacheId`, `qig_sync_cache_id` is empty and the claim's user is the current user (otherwise removes it), writes the claim before cache writes unless legacy import was declined or local cache writes are blocked, skips the immediate `flushSettingsBackup()` when `hostScriptModule?.settingsReady === false` and calls `scheduleDeferredInitialSync()` to run the flush, clear pending markers, claim `syncCacheIdClaimed`, refresh `accountStorageScope` and initialize the gallery on `SETTINGS_LOADED` (disposed by `disposeDeferredInitialSyncListener()` in `teardownQuickImageGen()` and `deactivate()`), and `removeUnconfirmedClaimWhenSaved()` removes the claim after a host `SETTINGS_UPDATED` event once `confirmSyncCacheIdSaved()` confirms the server stored the id. `initializeGalleryRepository()` returns quietly when `accountStorageScope` is null and logs storage failures during boot without firing the per-image persistence toast when no image exists. Precise Reference keeps one `naiPreciseReference` state (`{ enabled, references }`, where each reference carries `{ path, bytes, type, strength, fidelity }` with legacy inline `image` fallback) in `defaultSettings`, in `PROVIDER_KEYS.novelai` and in every character-scoped reference helper (`getCurrentRefImages()`, `cloneCharScopedState()`, `applyCharScopedStateToGenerationSettings()`, `clearCharacterReferenceSettings()`, `getScopedCharacterGenerationSettings()`, `applyCharScopedState()`, `performLoadCharSettings()`), and copies it with `cloneNovelAIPreciseReferenceState()` at each hand-off. `getGlobalConfigurationSettings()` takes it from the in-memory global base during a character override, else from the live settings. `genNovelAI()` refuses OpenAI-compatible proxies before any file fetch or request, resolves and validates references with `resolveNovelAIPreciseReferences()`, then adds the provider fields to `parameters`. `regenerateImage()` sends only the references kept from the original run. `refreshNaiPreciseReferenceEditor()` mounts the shared editor on `#qig-nai-precise-reference` with switch id `#qig-nai-precise-reference-enabled`, passes `isNaiPreciseReferencePathInUse()` via `onRemoveFile` so a user file shared with configurations, base state, character overrides or `RegenerationReferenceStore` is not deleted prematurely, keeps the editor on that element as `preciseReferenceEditor`, and refreshes it after character, provider, settings and model changes; its `onChange` ignores changes while a settings import runs. In `style.css`: QIG's blanket `#qig-settings` label/small/input/button rules exclude `.nai-precise-reference *` so the shared `.ds-*` rows keep their shell styling and 44 px coarse touch targets. In `lib/`: character records keep the state even when it is off (`client-orchestration.js`), regeneration keeps the references only when they were on, tracks path usage via `hasPreciseReferencePath()` and counts images/paths toward the retention limit (`generation-semantics.js`), and `PRIVATE_FIELD` keeps `naiPreciseReference` out of portable exports (`settings-transfer.js`). Each changed function or block carries a `SillyBunny divergence:` marker, except the container `div` in the `createUI()` template, which holds no comments. |
| Protecting tests | `tests/conversation-mode-scoped-profile.test.js` (readiness guard), `tests/quick-image-gen-legacy-import.test.js` (unconfirmed sync id claim, deferred initial sync while `settingsReady` is false, and boot gallery warning guard), `tests/quick-image-gen-first-run.e2e.js` (no setup wizard or warning toasts while Welcome is open), `tests/welcome-startup.e2e.js` (no startup or persona-change toasts across mobile first-run Welcome). For Precise Reference, `tests/quick-image-gen-precise-reference.test.js` (regeneration retention, path tracking, character records, export privacy), `tests/sillybunny-extension-media-integration.test.js` (configurations saved and loaded during a character override, `genNovelAI()` user-file resolution and refusals, and `isNaiPreciseReferencePathInUse()`), `tests/novelai-precise-reference-editor.test.js` (shared rows, focus preservation, `change`-only slider commits, user-file upload/cleanup and dropped-image alert), and `tests/novelai-precise-reference-editor.e2e.js` (both Image Generation and Quick Image Gen at 1440×900 and 390×844 coarse pointer). |
| Validation | `npm run test:unit --prefix tests -- quick-image-gen-legacy-import.test.js conversation-mode-scoped-profile.test.js`, `node --check public/scripts/extensions/quick-image-gen/index.js`, `SILLYBUNNY_TEST_SERVERS=1 npx playwright test quick-image-gen-first-run.e2e.js welcome-startup.e2e.js` in `tests/` (readiness guard, unconfirmed sync id claim, and deferred first-run sync). For Precise Reference, `npm run test:unit -- quick-image-gen-precise-reference.test.js sillybunny-extension-media-integration.test.js quick-image-gen-artifact-persistence.test.js novelai-precise-reference-editor.test.js data-maid-precise-reference.test.js` in `tests/` and `node --check` on the four JS files. `SILLYBUNNY_TEST_SERVERS=1 npx playwright test novelai-precise-reference-editor.e2e.js` in `tests/` (both surfaces at 1440×900 and 390×844 in Chromium). |
| Rollback path | Readiness guard: remove the readiness helper export and revert Conversation callers to direct QIG access if boot timing changes upstream. Unconfirmed sync id claim: revert the hunks that use `getCurrentUserHandle`, `UNCONFIRMED_SYNC_CACHE_ID_KEY`, `unconfirmedCacheId` or `removeUnconfirmedClaimWhenSaved()`; boots then ask the legacy-import question again while the host skips settings saves. Nothing reads a `qig_sync_cache_id_unconfirmed` key left in `localStorage`, and no server data changes. Precise Reference: revert the `SillyBunny divergence:` hunks that name it in the five files, and the `#qig-nai-precise-reference` container in `createUI()`. QIG then sends NovelAI requests without references. Saved `naiPreciseReference` values stay unused in the QIG settings, configurations and character records until they are deleted. Image Generation imports both seam modules, so keep them. |
| Last reviewed | 2026-11-30 PR #918 Android APK (deferred initial sync and boot gallery warning guard); 2026-11-22 PR #872 NovelAI Precise Reference rebuild; 2026-11-11 PR #918 Android APK (unconfirmed sync id claim). |
| Owner | Extension maintainer. |

### `public/scripts/extensions/stable-diffusion/index.js`, `public/scripts/extensions/stable-diffusion/settings.html`, `src/endpoints/novelai.js`, and `src/endpoints/data-maid.js` - NovelAI Precise Reference
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/stable-diffusion/index.js`, `public/scripts/extensions/stable-diffusion/settings.html`, `src/endpoints/novelai.js`, `src/endpoints/data-maid.js`. |
| Area | Image Generation with the NovelAI source, the NovelAI image route (`POST /api/novelai/generate-image`), and Data Maid's loose user-file scan. |
| Divergence reason | Image Generation and the NovelAI image route offer NovelAI Precise Reference with the same shared-row editor, user-file storage and request checks as Quick Image Gen, so both surfaces send the same reference fields, keep `settings.json` small, and refuse invalid or paid-guarded input before contacting NovelAI. Data Maid must keep user files named in saved Precise Reference settings while still flagging unreferenced orphans. |
| Target seam | `public/scripts/novelai-precise-reference.js` (request checks, path validation/resolution and the `director_reference_*` fields, also used by the server, Data Maid and Quick Image Gen) and `public/scripts/novelai-precise-reference-ui.js` (shared-row editor, image preparation and user-file upload/delete, also used by Quick Image Gen). |
| Adapter shape | In `index.js`: the imports from `novelai-precise-reference.js` and `novelai-precise-reference-ui.js`, `novel_precise_reference: { enabled: false, references: [] }` in `defaultSettings`, and `let novelPreciseReferenceEditor`. `loadSettings()` mounts the editor once on `#sd_novel_precise_reference` with switch id `#sd_novel_precise_reference_enabled`, `getRequestHeaders`, `onRemoveFile` deleting unreferenced user files, `getState`/`onChange` on `extension_settings.sd.novel_precise_reference` and `getModel` on `extension_settings.sd.model`, then refreshes it; `switchModelSpecificControls()` also refreshes it. `generateNovelImage()` takes the references only when the state has `enabled === true` and a `references` array, resolves and validates them with `resolveNovelAIPreciseReferences()` (refusing unsupported models or Anlas guard before fetching user files), and sends the resolved base64 list as `precise_reference`. In `settings.html`: the empty `#sd_novel_precise_reference` container in the NovelAI source block. In `src/endpoints/novelai.js`: `/generate-image` calls `buildNovelAIPreciseReferenceParameters(request.body.model, request.body.precise_reference ?? [], { anlasGuard })` after the V5 guard and before it reads the API key, answers 400 `{ error }` when that throws, spreads the result into `parameters` after `reference_strength_multiple`, and logs `precise_reference_count` in place of the images. In `src/endpoints/data-maid.js`: `#collectFiles()` calls `collectPreciseReferenceFiles(settings, knownFiles)` to register validated `sb-nai-ref-*.png` paths referenced in Image Generation or Quick Image Gen settings. |
| Protecting tests | `tests/novelai-image-generation.test.js` (route encoding and 400 refusals), `tests/sillybunny-extension-media-integration.test.js` (Image Generation missing/malformed state and user-file resolution before request), `tests/data-maid-precise-reference.test.js` (Data Maid retains active `sb-nai-ref-*.png` files and flags orphans), `tests/novelai-precise-reference-editor.test.js` (shared rows, focus survival, `change`-only saves, user-file upload/cleanup and dropped-image alert), `tests/novelai-precise-reference-editor.e2e.js` (real Image Generation and Quick Image Gen pages at 1440×900 and 390×844 coarse pointer), and `tests/audit/settings-inventory.e2e.js` (`#sd_novel_precise_reference_enabled` in `extension:sd_container`). |
| Validation | `npm run test:unit -- novelai-image-generation.test.js sillybunny-extension-media-integration.test.js novelai-precise-reference-editor.test.js data-maid-precise-reference.test.js design-rule-ratchet.test.js unit/sillybunny-label-capitalisation.test.js unit/stylesheet-cache-keys.test.js unit/settings-inventory.test.js unit/sillybunny-lexicon-coverage.test.js unit/sillybunny-shipped-managed-content.test.js world-info-scan-target.test.js` in `tests/`. `npx eslint public/scripts/extensions/stable-diffusion/index.js src/endpoints/novelai.js src/endpoints/data-maid.js public/scripts/novelai-precise-reference.js public/scripts/novelai-precise-reference-ui.js`. `SILLYBUNNY_TEST_SERVERS=1 npx playwright test novelai-precise-reference-editor.e2e.js` and `SILLYBUNNY_TEST_SERVERS=1 SURFACE_ID=settings.customize.extensions npx playwright test --config playwright.audit.config.js audit/settings-inventory.e2e.js` in `tests/`. |
| Rollback path | Revert the `SillyBunny:` hunks in the four files together. Image Generation then sends NovelAI requests without references, as upstream does. A server without its hunks ignores a `precise_reference` field and generates without the references, so do not revert the server alone. Saved `novel_precise_reference` values stay unused in settings.json until deleted, and Data Maid reports orphaned `sb-nai-ref-*.png` files as loose. Quick Image Gen imports both seam modules, so keep them. |
| Last reviewed | 2026-11-22 PR #872 NovelAI Precise Reference rebuild. |
| Owner | Extension maintainer. |

### `public/scripts/extensions/in-chat-agents/companion/companion-panel.js` and `public/scripts/welcome-screen.js` - Conversation UI coexistence guards
| Field | Value |
| --- | --- |
| Area | Mobile shell, welcome flow, and extension UI coexistence. |
| Divergence reason | SillyBunny Conversation Mode uses a different workspace surface than roleplay chat, so companion handles and welcome-screen recent-chat transitions must stay hidden or visually suppressed while Conversation Mode takes over the shell. |
| Target seam | `public/scripts/sillybunny-conversation/` owns the Conversation workspace state; upstream-origin files stay as DOM adapters. |
| Adapter shape | Keep the companion panel file limited to `data-sb-conversation-mode` visibility guards and a mutation observer; keep the welcome screen file limited to temporary visibility suppression around `openConversationWorkspaceForAvatar()`, plus the two calls of the rename and delete handlers of a recent Conversation chat, `renameConversationChat()` and `deleteConversationWelcomeChat()`, which carry the Conversation module's own export names. |
| Protecting tests | `tests/in-chat-agents-companion-panel.test.js`, `tests/conversation-mode-scoped-profile.test.js`, `tests/sillybunny-conversation-core-data-regressions.test.js` (the exports that the two handlers call). |
| Validation | `npm run test:unit --prefix tests -- in-chat-agents-companion-panel.test.js conversation-mode-scoped-profile.test.js`, `node --check public/scripts/extensions/in-chat-agents/companion/companion-panel.js`, `node --check public/scripts/welcome-screen.js`, mobile/desktop browser smoke opening recent Conversation chats. |
| Rollback path | Revert the DOM visibility guards and restore prior companion/welcome behavior if shell transitions regress, without touching Conversation store data. |
| Last reviewed | 2026-11-24 rename of the Conversation internals (the two handler calls renamed with the module's exports); 2026-07-26 PR #638 review follow-up. |
| Owner | UI maintainer. |

### `src/endpoints/users-private.js` - account export and import compatibility
| Field | Value |
| --- | --- |
| Area | Account data and backup compatibility. |
| Divergence reason | SillyBunny preserves fork-owned account metadata, user directories, and import markers while maintaining upstream archive safety. |
| Target seam | `src/users.js`, `src/entity-date-added.js`, and the private-user endpoint helpers. |
| Adapter shape | Keep archive validation, route contracts, and account-directory resolution in this upstream-origin adapter; keep fork-specific metadata helpers isolated. `/import-sillytavern/folder` and `/import-sillytavern/extensions` run behind `requireAdminMiddleware`, so only an admin imports from a server folder; the read check behind it (`getImportReadCheck()` and `resolveReadableImportRoot()`, also passed to `copyDirectoryTree()`) passes every path for an admin. `syncThirdPartyExtension()` keeps the existing extension at `<temp folder>-previous` until the synced copy is in place. `detectZipImportBase()` refuses a backup ZIP before anything is written when `hasPortableNames()` rejects the name of an entry that would be imported. `importZipContents()` catches a throw from `createWriteStream()`, and when an entry fails it closes the archive and removes the file that the entry opened. The ZIP route answers 500 for an error with a syscall and 400 for other errors. |
| Protecting tests | `tests/backups-hardening.test.js`, `tests/users-import-guards.test.js`, `tests/users-import-accounts-off.test.js`, `tests/users-backup-zip-failures.test.js`, `tests/users-extension-sync-swap.test.js`, plus manual export/import smoke with a fork account archive. |
| Validation | `node --check src/endpoints/users-private.js`, `npm run lint`, archive traversal regression smoke; `npm run test:unit --prefix tests -- users-import-guards.test.js users-import-accounts-off.test.js users-backup-zip-failures.test.js users-extension-sync-swap.test.js` (the tests for members fail on the sources before `8cd9ab2be`, and each backup ZIP failure test fails on the sources before its commit, `4109a0812` to `2d093e8af`). |
| Rollback path | Revert the fork metadata branches while retaining upstream archive validation. To let other users import server folders again, remove `requireAdminMiddleware` from the two folder routes, and remove `updateFolderImportVisibility()` with its call and its `SETTINGS_LOADED` listener from `public/scripts/sillybunny-tabs.js`. To undo the backup ZIP failure handling, remove `hasPortableNames()` and its check in `detectZipImportBase()`, the `try` around `createWriteStream()`, the `zipfile.close()` and the partial file removal in `importZipContents()`, and the syscall branch of the ZIP route. To undo the import read check, remove `getImportReadCheck()` and `resolveReadableImportRoot()` and their calls; to undo the extension swap, restore the `rm()` before the `rename()` in `syncThirdPartyExtension()`. No stored data or settings change. |
| Last reviewed | 2026-11-05 admin-only server folder import and backup ZIP failure handling. |
| Owner | Account and release integrator. |

### `src/electron/` - Electron launcher removal
| Field | Value |
| --- | --- |
| File | `src/electron/Start.bat`, `src/electron/package.json` and `src/electron/package-lock.json`, removed. SillyTavern also ships `src/electron/index.js` and `src/electron/start.sh`, which SillyBunny never adopted. |
| Area | Packaging and launchers. |
| Divergence reason | SillyBunny must not ship an Electron launcher package that cannot start: `package.json` names an `index.js` that SillyBunny never adopted, and `Start.bat` installs with `--ignore-scripts`, which skips the Electron binary download. The package's lockfile also carries npm audit advisories that no script, test or workflow covers. |
| Target seam | None. The root launchers start `server.js`, and SillyBunny ships no Electron entry point. |
| Adapter shape | None. A SillyTavern sync that changes `src/electron/**` leaves those changes out. |
| Protecting tests | None. |
| Validation | `git grep -n -i "src/electron"` finds no code, test or workflow reference. `.github/pr-auto-labels-by-files.yml` parses as YAML. |
| Rollback path | Revert the commit that removed the package (`git log --diff-filter=D -- src/electron/package.json`), which restores the three files at electron 41.1.1. The launcher still does not start until `src/electron/index.js` comes from SillyTavern, because `package.json` names it as `main`, and until the Electron binary is installed, because `Start.bat` installs with `--ignore-scripts` and the electron package downloads its binary only in its `postinstall` script. |
| Last reviewed | 2026-11-02, package removal. |
| Owner | Release integrator. |

### World Info files - shell integration and safe persistence
| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js`, `public/css/world-info.css`, `src/endpoints/worldinfo.js`. |
| Area | World Info, lorebooks, and settings UI. |
| Divergence reason | SillyBunny integrates World Info with the fork shell and auxiliary lorebook sources and bounds UTF-8 filenames before atomic writes. |
| Target seam | `public/scripts/world-info-scan-core.js`, `public/scripts/world-info-batch-helpers.js`, and the World Info endpoint filename helpers. |
| Adapter shape | Keep upstream scan and persistence entry points stable; route fork shell layout, source discovery, canonical naming, and atomic-write details through narrow helpers. |
| Protecting tests | `tests/world-info-scan-core.test.js`, `tests/world-info-scan-chat.test.js`, `tests/world-info-endpoint-utils.test.js`, `tests/world-info-character-book.test.js`, `tests/world-info-batch-helpers.test.js`. |
| Validation | `node --check public/scripts/world-info.js`, `node --check src/endpoints/worldinfo.js`, focused World Info unit tests, `npm run check:frontend-budgets`. |
| Rollback path | Revert shell/source integration and filename normalization independently; retain the upstream World Info data format. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | World Info and shell integrator. |

### `public/scripts/world-info.js` - scan target for Conversation lorebooks
| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js` |
| Area | World Info scanning and Conversation mode. |
| Divergence reason | SillyBunny must scan the lorebooks of a Conversation character that is not the open chat, with that thread's lorebook override and persona. Upstream scans only the active chat, so the same scan would read and change its extension prompts, forced activations, sticky and cooldown state and Author's Note, and emit scan events. |
| Target seam | `public/scripts/sillybunny-conversation/world-info.js`. |
| Adapter shape | `checkWorldInfo()` and `getSortedEntries()` take an optional `scanTarget` (`WIScanTarget`), and `WorldInfoBuffer` takes the substitution function for keys. With a target, the scan reads the target character's linked books and the global books, reads `chatWorld` and `personaWorld` in place of the chat and persona lorebooks, and applies character filters, `{{char}}`, `{{user}}` and the regex `{{char}}` to the target. It skips the active chat's extension prompts, forced activations, sticky and cooldown writes, Author's Note write, `WORLDINFO_ENTRIES_LOADED` and `WORLDINFO_SCAN_DONE`. Without a target the scan does not change. |
| Protecting tests | `tests/world-info-scan-target.test.js` (characterization of the active-chat scan, plus target scans), `tests/frontend/ConversationLorebooks.e2e.js`. |
| Validation | `npm run test:unit -- world-info-scan-target.test.js` in `tests/`, `npx eslint public/scripts/world-info.js`, `npm run test:e2e -- frontend/ConversationLorebooks.e2e.js` against a running server in Chromium and WebKit. |
| Rollback path | Remove the optional `scanTarget` parameter and its branches from `getCharacterLore()`, `getChatLore()`, `getPersonaLore()`, `getSortedEntries()` and `checkWorldInfo()`, and the key substitution argument of `WorldInfoBuffer`, in `public/scripts/world-info.js`. The Conversation scan in `public/scripts/sillybunny-conversation/world-info.js` would then read the active chat's lorebooks instead of the thread character's, so revert `getConversationWorldInfo()` as well. No saved data changes, because a target scan writes no sticky, cooldown or Author's Note state. |
| Last reviewed | 2026-10-23 Conversation lorebooks. |
| Owner | World Info and shell integrator. |

### `public/scripts/macros/engine/MacroEngine.js`, `public/scripts/macros/engine/MacroCstWalker.js`, `public/scripts/macros/engine/MacroRegistry.js`, and `public/scripts/macros/definitions/core-macros.js` - macro whitespace markers
| Field | Value |
| --- | --- |
| File | `public/scripts/macros/engine/MacroEngine.js`, `public/scripts/macros/engine/MacroCstWalker.js`, `public/scripts/macros/engine/MacroRegistry.js`, `public/scripts/macros/definitions/core-macros.js` |
| Area | Macros 2.0 whitespace trimming. |
| Divergence reason | SillyBunny must keep the whitespace that `{{newline}}`, `{{space}}` and `{{noop}}` produce when the engine trims. The engine trims text after it resolves macros, so `{{if}}` branches, scoped content and variable shorthand values lose that whitespace, and `{{noop}}` no longer stops the legacy `{{trim}}`. |
| Target seam | `public/scripts/macros/sillybunny-whitespace-markers.js`. |
| Adapter shape | `MacroCstWalker` marks `{{newline}}`, `{{space}}` and `{{noop}}` output, and removes the markers from arguments, from scoped content after its trim, and from variable shorthand values after their trim. `MacroEngine.evaluate()` gives marked text to the `core:` post-processors that run before all others, runs the legacy `{{trim}}` through `applyLegacyTrim()`, and gives the other post-processors text without markers. `resolve()` passes `keepWhitespaceMarkers` to `MacroEngine.evaluate()`. Only the `{{if}}` handler sets it, for its branch, so that its trim keeps the marked output. |
| Protecting tests | `tests/sillybunny-macro-whitespace.test.js`, `tests/frontend/sillybunny-macro-whitespace.e2e.js`, `tests/frontend/MacroEngine.e2e.js`. |
| Validation | `npm run lint` in the root and in `tests/`, `npm run test:unit -- sillybunny-macro-whitespace.test.js` and the full `npm run test:unit` in `tests/`, `npm run check:frontend-budgets`, and `npm run test:e2e -- frontend/sillybunny-macro-whitespace.e2e.js frontend/MacroEngine.e2e.js` against a running server in Chromium. |
| Rollback path | Remove the `SillyBunny:` lines in the four files and delete the marker module; the engine then trims as upstream does, and the specs that test the markers fail until they are removed. If upstream merges its own fix for SillyTavern/SillyTavern#5673 and SillyTavern/SillyTavern#5674 (open as SillyTavern/SillyTavern#6040), take the upstream code in the sync, drop this adapter, and keep the whitespace cases in `tests/frontend/sillybunny-macro-whitespace.e2e.js` that still apply. |
| Last reviewed | 2026-11-02 macro whitespace markers. |
| Owner | Browser runtime integrator. |

### `public/scripts/slash-commands/SlashCommandParser.js` and `public/scripts/slash-commands/SlashCommandParserError.js` - STscript parser fixes
| Field | Value |
| --- | --- |
| File | `public/scripts/slash-commands/SlashCommandParser.js`, `public/scripts/slash-commands/SlashCommandParserError.js`. |
| Area | STscript parsing, parser errors and autocomplete positions. |
| Divergence reason | SillyBunny must parse STscript as written and report malformed input as a parser error at the right position. Upstream's parser skips a character after a nested block comment closes, mis-reads quoted values, escaped characters and closures in split-count commands, and throws a TypeError for an empty `/parser-flag` or `/let key=`. |
| Target seam | none yet: each change is inside a parser method, and the methods share one index through the text. |
| Adapter shape | `parseBlockComment()` takes a character only when no nested comment starts at it. `parseParserFlag()` throws `Unexpected end of unnamed argument`, with the text and the index, when no flag name follows. `parseCommand()` reports an unknown command at `start`, the first character of its name, and lists the name from a `/let` `key=` only when that argument has a value. `parseUnnamedArgument()` leaves an escaped first character to the split branches when it splits, tests for the end of the argument again after the quoted rest of a split-count command, adds a quote flag for each closure, gives its `Unexpected end of unnamed argument` error the text and the index, and joins a closure in the rest as its source text. `parseQuotedValue()` counts macro positions back from the closing quote and discards the closing character only when it is a quote. `SlashCommandParserError.hint` slices the source up to the newline that ends the error line. |
| Protecting tests | `tests/frontend/StscriptParserFixes.e2e.js` (one test or more for each change, through `tests/frontend/stscript-parser-harness.js`; every test fails on the upstream parser), `tests/frontend/MacroSlashCommands.e2e.js`. |
| Validation | `npm run lint` in the root and in `tests/`, `npm run check:frontend-budgets`, `npm run test:unit -- input-history-account-storage.test.js openrouter-oauth-return.test.js pathfinder-search.test.js quick-reply-config.test.js quick-reply-settings-ui.test.js webkit-prefix-companions.test.js` in `tests/`, and `npm run test:e2e -- frontend/StscriptParserFixes.e2e.js frontend/MacroSlashCommands.e2e.js frontend/ReasoningHiddenBlocks.e2e.js frontend/AddSwipeNoReload.e2e.js frontend/DeleteToolCalls.e2e.js card-script-sandbox.e2e.js` against a Bun 1.4.4 server in Chromium. |
| Rollback path | Revert the `SillyBunny:` hunks in the two files. The hunks are independent, except that a closure in a joined rest reads the quote flag that each closure adds. No stored data, settings or saved scripts change. Scripts then parse as they do upstream, and `tests/frontend/StscriptParserFixes.e2e.js` fails until it is removed. |
| Last reviewed | 2026-11-05 STscript parser fixes. |
| Owner | Browser runtime integrator. |

### `tests/playwright.config.js` - test servers, worker isolation, retries, traces and coverage
| Field | Value |
| --- | --- |
| File | `tests/playwright.config.js`. |
| Area | Test infrastructure: Playwright worker count, default isolated managed test servers with per-worker user accounts, port-4444 protection, CI retries, failure traces and video retention, opt-in Chromium V8 client coverage, the `Accept-Encoding` request header, and the spec folders left to the foundation and audit configs. |
| Divergence reason | Upstream's `workers: '50%'` overwhelms one server on a large machine, the fork's previous default `http://127.0.0.1:4444` base URL risks mutating a developer's live runtime and causes cross-worker settings races when workers share one account, upstream's `video: 'only-on-failure'` string is invalid for Playwright video mode, and nightly runs need opt-in Chromium V8 client coverage plus failure traces. |
| Target seam | `tests/e2e-servers.js` (`getServerCount()`, `getServerConfig()`), `tests/e2e-servers-launch.js` (starts managed servers), `tests/e2e-servers-prime.js` (browser-aware first-run priming, `AlertWI_*` seeding, and per-worker account creation), `tests/e2e-servers-teardown.js` (`globalTeardown` storage cleanup), and `tests/e2e-client-coverage.js` (`installE2eClientCoverage()`, opt-in Chromium V8 coverage hooks). |
| Adapter shape | Calls `installE2eClientCoverage()` at load time (active in worker processes only when `SILLYBUNNY_E2E_COVERAGE_DIR` is set), refuses implicit `http://127.0.0.1:4444` fallback outside CI unless `SILLYBUNNY_ALLOW_MAINTAINER_SERVER=1`, sets `retries: process.env.CI ? 1 : 0`, sets `trace` and `video` to `'on-first-retry'` on CI and `'retain-on-failure'` elsewhere (replacing upstream's invalid `'only-on-failure'`), and spreads one `await getServerConfig()` call (`use` last into `use`, `workers` replacing `'50%'`, and `config` with `webServer`, `globalSetup`, `globalTeardown`, and `projects` last into the config). Without an explicit base URL variable or `SILLYBUNNY_TEST_SERVERS=0`, `getServerCount()` defaults to 1 managed server on a free ephemeral port (never 4444) with a throwaway data root, `hostWhitelist.enabled: true`, per-worker admin accounts (`SILLYBUNNY_TEST_ISOLATE_ACCOUNTS=1`, default on, `0` opts out, writing per-worker `storageState` cookies), and `Accept-Encoding: identity` (`SILLYBUNNY_TEST_COMPRESSION=1` or `0` overrides for any run). `testIgnore` lists `**/foundation/**` and `**/audit/**`. |
| Protecting tests | `tests/e2e-servers.test.js` (server count, port-4444 guard, worker count, account isolation, storageState, headers, launcher teardown, retries and the CI and local trace and video modes), `tests/e2e-servers.e2e.js` (live multi-worker isolation on managed servers), `tests/e2e-client-coverage-report.test.js` (opt-in coverage hooks and byte aggregation), `tests/e2e-smoke-config.test.js` (subset configs inherit isolation without leaking non-subset projects), and `tests/unit/surface-registry.test.js`. |
| Validation | `npm run lint` and `npm run test:unit` in `tests/`, `tests/e2e-servers.test.js` (including with `SILLYBUNNY_TEST_BASE_URL` set), guarded live Playwright runs on `tests/e2e-servers.e2e.js`, `tests/playwright.smoke.config.js` (`SMOKE_SPECS` and `@smoke`-tagged specs), `tests/golden-prompts.e2e.js`, and live `SILLYBUNNY_E2E_COVERAGE_DIR` + `scripts/report-e2e-client-coverage.js --require-data` checks. Chromium, Playwright 1.64.1. |
| Rollback path | Revert the `SillyBunny:` hunks in `tests/playwright.config.js`, and delete `tests/e2e-servers.js`, `tests/e2e-servers-launch.js`, `tests/e2e-servers-prime.js`, `tests/e2e-servers-teardown.js`, `tests/e2e-servers.e2e.js`, `tests/e2e-servers.test.js`, and `tests/e2e-client-coverage.js`. Runs then use `'50%'` workers against one external server on port 4444 without failure traces or V8 client coverage, as upstream does. No app code, stored data, or settings change. |
| Last reviewed | 2026-11-29 (PR #1067: default isolated managed servers, per-worker accounts, port-4444 guard, CI retries, trace/video retention, and opt-in V8 E2E coverage). |
| Owner | Test and release integrator. |

### `tests/frontend/MacroEngine.e2e.js`, `MacroLexer.e2e.js`, `MacroParser.e2e.js`, `MacroRegistry.e2e.js`, `MacroSlashCommands.e2e.js` and `MacroStoryString.e2e.js` - one booted page per worker
| Field | Value |
| --- | --- |
| File | `tests/frontend/MacroEngine.e2e.js`, `tests/frontend/MacroLexer.e2e.js`, `tests/frontend/MacroParser.e2e.js`, `tests/frontend/MacroRegistry.e2e.js`, `tests/frontend/MacroSlashCommands.e2e.js`, `tests/frontend/MacroStoryString.e2e.js`. |
| Area | Test infrastructure: app boots in the macro and STscript browser tests. |
| Divergence reason | These tests run the macro engine, its parser and registry, and slash commands inside the page, and need the booted app only as the place to run. Upstream boots the whole app for each test, so the boot was most of their run time. |
| Target seam | `tests/frontend/shared-page.js`. Its `test` gives a `page` that boots once per worker, restores the chat metadata (which holds the local variables) and the global variables of the boot before each test, fails a test when the page has navigated since its boot, and answers `/api/settings/save` itself after the boot. Its `testSetup.awaitST` and `testSetup.goST` do nothing, because the page has booted. |
| Adapter shape | In each file, the `@playwright/test` and `./frontent-test-utils.js` imports become one import of `test`, `expect` and `testSetup` from `./shared-page.js`, under a `SillyBunny:` comment. The test bodies and their `beforeEach(testSetup.awaitST)` or `beforeEach(testSetup.goST)` lines are unchanged. `tests/frontend/sillybunny-macro-whitespace.e2e.js` is a SillyBunny file and uses the same import. A file may join only when it leaves no other state behind; MessageFormatter, MacroEnvBuilder and StscriptParserFixes leave state that breaks other files, and the remaining files write chats, lorebooks or settings. |
| Protecting tests | The six files and `tests/frontend/sillybunny-macro-whitespace.e2e.js` themselves. Among them, at least 14 MacroEngine tests expect empty variables (for example the scoped `getvar::x` test and the `.myvar ??` tests), so a missing restore fails them. |
| Validation | `npm run lint` in `tests/`. The seven files with one worker (520 tests, one boot, 507 passed and 13 skipped), with the `e2e` runner's 8 servers × 8 workers and `--repeat-each=3` (1,521 passed, 39 skipped), and `tests/frontend/` with one worker (582 passed, 13 skipped; 252 s, against 1,501 s before). A failed test on the shared page still attaches its screenshot and error context; it has no video. Chromium, Playwright 1.64.1. |
| Rollback path | Restore the two upstream import lines in each file, and delete `tests/frontend/shared-page.js` when no file imports it. The tests then boot the app for each test, as upstream does. No app code, stored data or settings change. |
| Last reviewed | 2026-11-10 `perf/e2e-throughput`. |
| Owner | Test and release integrator. |

### `src/endpoints/settings.js` and `public/script.js` - settings saves without a change
| Field | Value |
| --- | --- |
| File | `src/endpoints/settings.js`, `public/script.js`. |
| Area | Settings: the version check that keeps a stale tab or device from overwriting newer settings. |
| Divergence reason | SillyBunny refuses a settings save from a page that loaded before another page saved, so that a stale tab or device cannot overwrite newer settings. Upstream has no such check, and every boot saves the settings without a change, so the check refused saves and showed the conflict prompt without a real conflict. |
| Target seam | `isUnchangedSettingsSave()` in `src/settings-version.js` (server) and `createSettingsSync()` in `public/scripts/sillybunny-settings-sync.js` (page). |
| Adapter shape | `POST /api/settings/save` answers a save whose content equals the stored settings, apart from `_version`, with `{ result: 'ok', version: <stored>, unchanged: true }` before the version check: no write, no autosave backup, no new version. `saveSettingsInner()` accepts such an answer when its version is not lower than the one it sent; every other answer still needs a higher version. `prepareSettingsSave()` is unchanged. `public/script.js` also remembers the key-sorted settings text that `getSettings()` loaded and that each confirmed save sent, without `_version`, and `saveSettingsInner()` sends no request when the payload equals it; it still sets `settings` and emits `SETTINGS_UPDATED`. Adapter lines: the import, `const settingsSync = createSettingsSync()`, one `remember()` after the load, the check before the request, and one `remember()` after a confirmed save. |
| Protecting tests | `tests/settings-version-guard.test.js` (equal and changed content), `tests/settings-save-unchanged.test.js` (route: no write and the same version, a stale page with the stored settings, a stale page with a change still refused), `tests/openai-custom-endpoint-credentials.test.js` (client: same version, newer version, older version refused; no request when nothing changed; a request after each change; nothing remembered from a failed or refused save), `tests/sillybunny-settings-sync.test.js` (key order, nested values, array order, one state per page). |
| Validation | `npm run lint` in the root and in `tests/`, the protecting tests and `tests/chat-integrity-rotation.test.js`. In Chromium against a Bun server: a second and third boot posted exactly the stored settings (0 differing paths); 8 pages booting at once got 8 `unchanged` answers and no prompt with the server change alone, and sent no save at all with the page change (`staging`: 7 of 8 got 409 and the prompt); a real change in one tab still gave an older tab 409 and the prompt; a page that booted just before another tab saved a real change sent no save and got no prompt. `npm run check:frontend-budgets`; boots with `bun server.js` and `node server.js`. |
| Rollback path | Revert the `SillyBunny:` hunks in `src/endpoints/settings.js` and `public/script.js`, and delete `public/scripts/sillybunny-settings-sync.js` and `isUnchangedSettingsSave()`. Every boot then saves and raises the settings version again, and other open tabs and devices show the conflict prompt at their next save. No stored data or settings format changes. |
| Last reviewed | 2026-11-10 `perf/e2e-throughput`. |
| Owner | Server and data compatibility integrator. |

### `public/scripts/power-user.js` - Markdown auto-fix
| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js`. |
| Area | Message formatting: Auto-fix Markdown on displayed and stored messages. |
| Divergence reason | SillyBunny pairs whole `*` and `_` runs line by line and skips code in Auto-fix Markdown, because the upstream regex removes the spaces around nested emphasis, joins a `*` list marker to the bold label after it, and changes thematic breaks and code, in displayed and stored messages (issue `#955`). |
| Target seam | `public/scripts/auto-fix-markdown.js`. |
| Adapter shape | `fixMarkdown()` keeps its export, signature and upstream doc comment. Its body is a `SillyBunny:` comment and `return autoFixMarkdown(text, forDisplay);`. The file imports `autoFixMarkdown` from `./auto-fix-markdown.js`, and its `./utils.js` import no longer names `countOccurrences` and `isOdd`, which only the upstream body used. `messageFormatting()` (display, `forDisplay` true) and `cleanUpMessage()` (stored text, `forDisplay` false) in `public/script.js` call `fixMarkdown()` without change. |
| Protecting tests | `tests/auto-fix-markdown.test.js` (the issue #955 cases, a comparison with the upstream function on ordinary text, a check that stored text only loses horizontal whitespace, and a time budget for long lines), `tests/auto-fix-markdown-wiring.test.js` (the import, the marker, and `fixMarkdown()` run from the source of `power-user.js` against the module). |
| Validation | `npm run test:unit -- auto-fix-markdown.test.js auto-fix-markdown-wiring.test.js` in `tests/`, the 19 other unit suites that name `power-user.js`, `script-module-identity.test.js` and `webkit-prefix-companions.test.js`, `npm run lint` in the root and in `tests/`, `npm run check:frontend-budgets`. |
| Rollback path | Put the upstream body back in `fixMarkdown()`, put `countOccurrences` and `isOdd` back in its `./utils.js` import, remove the `autoFixMarkdown` import, and delete `public/scripts/auto-fix-markdown.js`, `tests/auto-fix-markdown.test.js` and `tests/auto-fix-markdown-wiring.test.js`. Messages saved in the meantime keep their text, and no settings or stored formats change. |
| Last reviewed | 2026-11-12 `fix/auto-fix-markdown-nested-emphasis` (issue #955). |
| Owner | Bugfix integrator. |

### In-Chat Agents expressions and connection profiles
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/expressions/index.js`, `public/scripts/extensions/connection-manager/index.js`, `public/scripts/extensions/connection-manager/{settings,view,profile,edit}.html`, `public/scripts/extensions/connection-manager/style.css`, `public/scripts/extensions/shared.js`, `public/scripts/custom-request.js`. |
| Area | Extension runtime, expressions, and connection-profile secrets. |
| Divergence reason | Fork-owned agent classification, generated sprites, profile-scoped requests, and secret-aware connection state extend upstream extension surfaces. |
| Target seam | `public/scripts/extensions/in-chat-agents/`, `public/scripts/extensions/expressions/`, `public/scripts/extensions/connection-manager/`, `public/scripts/extensions/connection-manager/profile-change-model.js`, and `public/scripts/extensions/connection-manager/profile-change-notice.js`. |
| Adapter shape | Keep extension boot and provider calls in upstream modules; delegate fork agent/profile decisions through existing narrow exports. |
| Protecting tests | `tests/expressions-agent.test.js`, `tests/connection-profile-request-fields.test.js`, `tests/connection-manager-profile-save.test.js`, `tests/in-chat-agents-runner.test.js`, `tests/unit/connection-profile-change-notice.test.js`, `tests/unit/connection-profile-change-notice-wiring.test.js`, `tests/connection-profile-change-notice.e2e.js`. |
| Validation | Focused unit tests, `npm run lint`, `npm run check:frontend-budgets`. |
| Rollback path | Disable fork classifier/profile hooks while retaining upstream expression and connection behavior. |
| Last reviewed | 2026-10-14 profile change notice. |
| Owner | In-Chat Agents maintainer. |

### Settings, personas, presets, and prompt context
| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js`, `public/scripts/personas.js`, `public/scripts/preset-manager.js`, `public/scripts/authors-note.js`. |
| Area | Settings, persona state, presets, and prompt context. |
| Divergence reason | SillyBunny adds shell settings, scoped persona behavior, preset synchronization, and character/group Author's Notes while preserving upstream persisted formats. |
| Target seam | `public/scripts/sillybunny-tabs.js`, `public/scripts/sillybunny-conversation/`, `public/scripts/preset-api-sync-lifecycle/`, and `public/scripts/authors-note.js`. |
| Adapter shape | Keep upstream settings/preset/persona APIs authoritative; isolate fork state transitions in the named seams and preserve legacy keys. `fuzzySearchPersonas()` in `power-user.js` also searches `persona_descriptions[x].title` (weight 10), under a `SillyBunny:` marker. |
| Protecting tests | `tests/persona-avatar-source-sync.test.js`, `tests/sillybunny-conversation-persona-runtime.test.js`, `tests/preset-api-sync-lifecycle.test.js`, `tests/preset-save-deleted-default.test.js`, `tests/openai-preset-utils.test.js`, `tests/sillybunny-settings-search.e2e.js` (persona title). |
| Validation | Focused unit tests, `node --check` on each file, `npm run lint`. |
| Rollback path | Revert fork settings and scoped-state adapters without changing upstream preset, persona, or character data schemas. |
| Last reviewed | 2026-11-14, UI polish sweep (task 4.14: the persona title in persona search). |
| Owner | Settings and conversation integrator. |

### Content/default management and server initialization
| Field | Value |
| --- | --- |
| File | `server.js`, `src/endpoints/content-manager.js`, `src/server-init.js`, `src/server-main.js`, `src/util.js`, `src/plugin-loader.js`. |
| Area | Install, defaults, server lifecycle, runtime utilities, and Android app runtime. |
| Divergence reason | SillyBunny synchronizes ignored default files, manages fork-owned bundled content, and adds runtime/server safeguards while preserving upstream startup contracts. When the Android app starts the server with `SILLYBUNNY_LAUNCH_TOKEN`, the server must refuse requests that do not carry that token, so other apps on the device cannot use it; in Android app mode it also exposes a launch-token-gated `/__sillybunny/trim` memory-pressure hook that flushes the Node compile cache and clears in-memory static caches. |
| Target seam | `src/server-init.js`, `src/server-directory.js`, `src/runtime.js`, `src/node-compile-cache.js`, the bundled-content helpers in `content-manager.js` (including `MANAGED_BUNDLED_THEMES`, `CONTRAST_REVISED_THEME_HASHES`, `RETIRED_BUNDLED_THEMES` and `reconcileManagedBundledThemes()`), and `src/middleware/launchToken.js` for launch authentication, health probes, and browser handoff. |
| Adapter shape | Keep startup order and upstream routes stable; isolate default synchronization and fork content reconciliation behind small helpers. Each bundled theme revision lists the SHA-256 of the previous bundled file, so reconciliation replaces only an unmodified copy; edited copies stay, and deleted ones are not recreated. Seeding is unchanged. `seedContentForUser()` passes the managed-content reconcile a hook that calls `invalidateThumbnail(directories, 'avatar', file)` from `thumbnails.js`, so a card that managed content replaces loses its cached thumbnails, and so does a card whose cached thumbnails are older than its file; the thumbnail route never re-checks a cached file against its original. Since 2026-11-18 (UI polish sweep, task 7.15): a `CONTRAST_REVISED_THEME_HASHES` value is one SHA-256, or an array when pre-release builds shipped earlier revisions of the file (the first entry is the last release's file), so an unedited pre-release copy is replaced too. The bundled theme `Libadwaita` is now `Libadwaita Dark`: `RETIRED_BUNDLED_THEMES` lists the SHA-256 of every shipped `Libadwaita.json`, and `reconcileManagedBundledThemes()` deletes a user's `Libadwaita.json` only when its hash is listed, so an edited copy stays; seeding adds `Libadwaita Dark.json` because the content log has no entry for it. Node compile-cache setup in `server.js` is tracked under the PR #1031 entry below. In `src/server-main.js`, mount `createLaunchTokenMiddleware()` immediately after helmet, mount `POST /__sillybunny/trim` (rejecting browser `Origin` headers, emitting `memory_trim` to trim the log buffer, clear static compression and frontend manifest caches, and flush the compile cache) only while the launch token gate is enabled, flush the compile cache before exit, and exempt `LAUNCH_COOKIE_NAME` from `/api/cookies/clear` only while enabled. Launch-token hooks are inert unless `SILLYBUNNY_LAUNCH_TOKEN` is non-empty. |
| Protecting tests | CI `bun src/server-init.js` smoke, `tests/default-preset-deletions.test.js`, `tests/sillybunny-launcher-smol.test.js`, `tests/launch-token.test.js`, `tests/launch-token-server-wiring.test.js`, `tests/bundled-theme-reconcile.test.js` (pre-release and edited copies, and the retired `Libadwaita.json`), `tests/managed-content-seeding.test.js` (the hook reaches the thumbnail module for a replaced card and for a stale one), `tests/managed-content-app-roundtrip.test.js` (the thumbnail route serves the new picture after Update, after the start and after the self-heal), and root lint. |
| Validation | Android hooks: `node --check server.js src/server-main.js`, `npm run test:unit --prefix tests -- launch-token.test.js launch-token-server-wiring.test.js`. 2026-11-11 (cached thumbnails of a replaced card): Bun and Node boots on data roots holding the earlier Reisen, Tewi and Lexicon replaced all three, logged one `updated to version 1` line each, and served new mobile thumbnails for both cards; a browser reload then showed the new Reisen framing on Home, and Home's Update showed it with no reload; a current card with an older cached thumbnail lost it at the next start. `npm run init`, `node --check src/server-init.js`, `node --check src/server-main.js`, `npm run lint`. 2026-10-31 (theme text contrast): boots under `bun server.js` and `node server.js` on data roots seeded from the previous theme files replaced the 51 unmodified copies, kept an edited copy, did not recreate a deleted one, and left the unrevised themes byte-identical. |
| Rollback path | Revert default/content reconciliation while retaining upstream config initialization and server startup. For the Android hooks, remove the `createLaunchTokenMiddleware()` mount, `/__sillybunny/trim` route and `memory_trim` cache listener, exit `flushNodeCompileCache()`, and `LAUNCH_COOKIE_NAME` exemption in `src/server-main.js`, then delete `src/middleware/launchToken.js` and its tests. The server then accepts requests without a launch token and stops serving `/__sillybunny/health`, `/__sillybunny/handoff`, and `/__sillybunny/trim`. The Android hooks write no saved data. |
| Last reviewed | 2026-11-29, PR SillyBunnyTeam/SillyBunny#918 (Android launch token and `/__sillybunny/trim` cache-clear hook). |
| Owner | Runtime and release integrator. |

### Chat backups, characters, and thumbnails
| Field | Value |
| --- | --- |
| File | `public/scripts/chat-backups.js`, `public/css/chat-backups.css`, `src/endpoints/characters.js`, `src/endpoints/thumbnails.js`, `src/endpoints/image-metadata.js`. |
| Area | Chat recovery, character assets, thumbnails, and media metadata. |
| Divergence reason | SillyBunny adds backup recovery presentation and mobile-aware character/media handling without changing upstream chat or image formats. |
| Target seam | `public/scripts/sillybunny-tabs.js` and the thumbnail/image-metadata helpers. |
| Adapter shape | Keep upstream archive and image routes stable; limit fork behavior to recovery UI, mobile presets, and metadata helpers. Treat disconnected backup controls as stale so the browser can recreate them after Chat History restores its legacy tree. Since 2026-11-18 (UI polish sweep, task 14.7a): the cleanup row's age, keep and unit fields take `--sb-control-min-height`, and its buttons keep the shared `.menu_button` floor instead of a fixed `34px`. |
| Protecting tests | `tests/backups-hardening.test.js`, `tests/character-save-guard.test.js`, `tests/thumbnails-endpoint.test.js`, `tests/mobile-thumbnail-preset.test.js`, `tests/chat-avatar-thumbnail-urls.test.js`, `tests/sillybunny-overlays.e2e.js` (since 2026-11-18 also "Backups cleanup controls reach the target floor of the pointer"). |
| Validation | Focused unit tests, Chat History overlay E2E, `node --check` on endpoint/client files, `npm run lint`. |
| Rollback path | Revert backup UI and mobile/media adapters without deleting user chat or character data. |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.7a). |
| Owner | Chat and media integrator. |

### `start.sh` - Android app runtime
| Field | Value |
| --- | --- |
| File | `start.sh` |
| Area | Android app runtime. |
| Divergence reason | The Android app always bundles Node.js, git, and npm, and optionally bundles an experimental Android Bun runtime (`APK-10b`). SillyBunny must make `start.sh` skip Termux detection and the prerequisite installer, default to Node.js, support dedicated Pure Bun mode when `SILLYBUNNY_USE_BUN=1` (`bun install --frozen-lockfile --ignore-scripts --minimum-release-age=604800 --backend=copyfile --production`, clean runtime-switch `node_modules` reset, and `bun --smol server.js`), clear leftover npm/Bun download caches after Android installs, prune dead non-runtime package files via `scripts/prune-android-node-modules.js`, handle the in-process supervisor exit-77 reload code in APK mode, and include the APK `versionCode` in the shared warm boot stamp when `SILLYBUNNY_ANDROID_APP=1`, because the app ships its own tools, runs on limited mobile storage, and pays high fork cost on Android. |
| Target seam | `scripts/install-prerequisites.sh`, `scripts/self-update.sh`, `scripts/dependency-state.js`, and `scripts/prune-android-node-modules.js` own setup, updates, dependency state, and Android `node_modules` pruning. |
| Adapter shape | Keep `is_android_app()` guards around Termux detection, runtime fallback, Android Pure Bun install flags (`--ignore-scripts --minimum-release-age=604800 --backend=copyfile`), `prepare_android_runtime_switch()`, prerequisite skip, Android APK `versionCode` in the shared warm boot stamp (`node_modules/.cache/.sillybunny-boot-stamp`), `prune_android_node_modules()` (thin delegation to `scripts/prune-android-node-modules.js`), post-install npm/Bun cache cleanup, and exit-77 supervisor reload handling; use `uname -s` fallback for `HOST_OS` where `OSTYPE` is unset under toybox/Android shells. APK branches are inert unless `SILLYBUNNY_ANDROID_APP=1`. |
| Protecting tests | `tests/android-app-mode-scripts.test.js`, `tests/sillybunny-launcher-smol.test.js`. |
| Validation | `bash -n start.sh`, `npm run test:unit --prefix tests -- android-app-mode-scripts.test.js sillybunny-launcher-smol.test.js` (shell cases verified on WSL Linux POSIX host). |
| Rollback path | Remove `is_android_app()` and its guards in `start.sh`: the early return in `is_termux()`, the Node.js default in `prefer_node_runtime()`, `prepare_android_runtime_switch()`, the Android Pure Bun install flags, the skip of `scripts/install-prerequisites.sh`, the warm boot stamp Android `versionCode` field, `prune_android_node_modules()`, post-install package cache cleanup, and exit-77 reload handling. The Android app then runs the full desktop startup path. No saved data changes. |
| Last reviewed | 2026-12-01, PR SillyBunnyTeam/SillyBunny#918 (`APK-10b` dedicated Pure Bun + Pure Node coexistence, Android cold-start, shared pruner delegation, and APK-gated reload). |
| Owner | Runtime and release integrator. |

### Repository policy, launchers, packaging, and build infrastructure
| Field | Value |
| --- | --- |
| File | Root upstream-origin files, `.github/workflows/{pr-checks,nightly,release-e2e,docker-smoke,docker-publish,bootstrap-smoke}.yml`, `.gitignore`, `docker/**`, `package.json`, `tsconfig.server.json`, lockfiles, launcher scripts, `webpack.config.js`, `tests/package.json`, `tests/jest.config.json`, `tests/.eslintrc.cjs`, `tests/sample.e2e.js`, and repository policy/setup documents not named by a narrower active entry. |
| Area | Release policy, packaging, launch, CI, typecheck and coverage ratchets, container smoke testing, test runner configuration, and project identity. |
| Divergence reason | SillyBunny carries fork branch policy, branding, Bun-first and Node-compatible launch paths, constrained installs, release automation, and container defaults. Its shipped pixel art and icons are derived from masters by `scripts/art`, so `pr-checks.yml` has a job (`run-art-tests`) that derives them again and compares them byte for byte. Fork CI and test tooling also add a server `checkJs` typecheck ratchet, a per-folder Jest V8 unit-coverage ratchet with incremental V8 coverage compaction, opt-in nightly E2E client coverage reporting, curated PR E2E smoke and nightly browser/foundation legs pinned to `ubuntu-24.04`, Windows unit tests, Docker image smoke checks, launcher path legs, a lint ban on `async` predicates inside `waitForFunction()`, and zero-error boot assertions in `tests/sample.e2e.js`. |
| Target seam | `.github/workflows/`, launcher scripts, `scripts/dependency-state.js`, `scripts/check-server-typecheck.js`, `scripts/check-unit-coverage.js`, `scripts/report-e2e-client-coverage.js`, `scripts/docker-smoke.js`, `tsconfig.server.json`, `tests/util/v8-coverage-compact-test-runner.js`, `tests/util/v8-coverage-compact-reporter.js`, `src/runtime.js`, and Docker entrypoints. |
| Adapter shape | Keep upstream-compatible commands and package contracts; isolate fork runtime selection, metadata, branding, CI ratchets (`check:server-types`, `check:unit-coverage`, `report:e2e-coverage`), PR/nightly E2E smoke and browser matrix jobs (pinned to `ubuntu-24.04` in `pr-checks.yml`, `nightly.yml`, and `release-e2e.yml`), Windows PR unit tests, live Bun/Node runtime parity (`tests/runtime-parity.js`), bootstrap and launcher spaced/parenthesized path legs (`bootstrap-smoke.yml`), Docker image smoke (`docker-smoke.yml` and `docker-publish.yml`), and release gates in the named infrastructure files. `.gitignore` ignores `/coverage/`. `tests/package.json` adds `@bcoe/v8-coverage` and `jest-circus` to `devDependencies` plus `test:unit:coverage`, `test:parity`, and `test:e2e:smoke` scripts. `tests/jest.config.json` sets `workerIdleMemoryLimit: "512MB"`, V8 `collectCoverageFrom`, `testRunner` (`tests/util/v8-coverage-compact-test-runner.js` for worker-side V8 coverage compaction before JSON IPC), and registers `tests/util/v8-coverage-compact-reporter.js`. `tests/.eslintrc.cjs` bans `async` predicates in `waitForFunction()` via `no-restricted-syntax`. `tests/sample.e2e.js` asserts zero console errors and zero `pageerror` events on boot. |
| Protecting tests | `tests/sillybunny-launcher-smol.test.js`, `tests/perf-cross-platform-launchers.test.js`, `tests/launcher-path-legs.test.js`, `tests/start-node-bat-syntax.test.js`, `tests/bootstrap-installer.test.js`, `tests/dependency-state.test.js`, `tests/server-supervisor.test.js`, `tests/frontend-assets.test.js`, `tests/pr-checks-workflow.test.js`, `tests/nightly-workflow.test.js`, `tests/release-workflows.test.js`, `tests/e2e-smoke-config.test.js`, `tests/docker-smoke.test.js`, `tests/runtime-parity.test.js`, `tests/server-typecheck-ratchet.test.js`, `tests/unit-coverage-ratchet.test.js`, `tests/e2e-client-coverage-report.test.js`, `tests/unit/v8-coverage-compact-reporter.test.js`, `tests/sample.e2e.js`, root and `tests/` lint, frontend build, README mirror check, and `actionlint` workflow validation. |
| Validation | `npm ci --dry-run`, launcher unit tests, shell/JSON/YAML syntax checks, `npm run lint`, `npm run build:frontend`, and release workflow smoke. 2026-11-14 (art derive job): `pr-checks.yml` parses as YAML, and the job's two commands, `npm ci --ignore-scripts --prefix scripts/art` and `npm test --prefix scripts/art`, pass on linux-x64 (WSL, Node 24.22.0, npm 11.19.1; 74 tests, byte proof included). 2026-11-14 (card tests): the job runs `npm ci --ignore-scripts` at the root first, because the card tests load the app's card parser, whose packages come from the root `node_modules`; the three commands pass on linux-x64 (WSL, Node 24.22.0; 88 tests, none skipped), and without the root packages the six parser tests fail with `card-parser-missing`. 2026-11-26 (PR #1041): `npm run lint`, `npx eslint scripts/self-update.js`, `npm run lint --prefix tests`, `bash -n start.sh scripts/self-update.sh`, strict CRLF/LF and `100755` mode checks, and `tests/perf-cross-platform-launchers.test.js`, `tests/dependency-state.test.js`, and `tests/sillybunny-launcher-smol.test.js` under Node 24.22.1 and Bun 1.4.4. 2026-11-29 (PR #1067): root and `tests/` ESLint, `actionlint` across all workflows, `npm run check:server-types`, live Bun and Node runtime parity (8/8 checks each), workflow/ratchet/docker-smoke/compact-reporter Jest suites, and guarded Chromium E2E smoke + foundation runs. |
| Rollback path | Revert each launcher, workflow, ratchet script, test runner config (`.gitignore`, `tsconfig.server.json`, `tests/package.json`, `tests/jest.config.json`, `tests/.eslintrc.cjs`, `tests/sample.e2e.js`), or packaging adapter independently while retaining user data and upstream application formats. |
| Last reviewed | 2026-11-29, PR #1067 (CI workflows, `.gitignore`, `tsconfig.server.json`, server typecheck and coverage ratchets, Docker smoke, runtime parity, `package.json` / `tests/package.json` scripts, `tests/jest.config.json`, `tests/.eslintrc.cjs`, and `tests/sample.e2e.js`). |
| Owner | Release integrator. |

### Bundled defaults and install-time content
| Field | Value |
| --- | --- |
| File | `default/config.yaml`, `default/content/index.json`, `default/content/settings.json`, and `default/content/themes/*.json`. |
| Area | Install defaults and bundled content. |
| Divergence reason | SillyBunny ships fork defaults, agents, presets, and settings while preserving install-time migration and reset behavior. v1.9.0 registers the `Libadwaita Dark` and `Libadwaita Light` themes in `index.json`, makes `Libadwaita Dark` the default theme with matching colors in `settings.json`, and defaults `reduced_motion` to `false`. |
| Target seam | `src/server-init.js`, `src/endpoints/content-manager.js`, the managed-content reconcile (`src/sillybunny-managed-content.js`) with its manifest `default/content/sillybunny-managed.json`, bundled-template update helpers, and `public/scripts/sillybunny-theme-revisions.js` for applied theme colours. |
| Adapter shape | Preserve upstream IDs and metadata keys; change default values and bundled indexes only through existing synchronization paths. Bundled theme text colours are revised in place (`main_text_color`, `italics_text_color`, `underline_text_color`, `quote_text_color`, and the text rules in `custom_css` through `--customThemeColor-text` and `--customThemeColor-hover-text`); `settings.json` carries the default theme's revised palette and `sb_theme_text_revision`. `index.json` lists `SillyBunny Lexicon.json` as a `world` after `Eldoria.json`; the managed manifest fingerprints it, so an edited copy is never overwritten and shows as modified. `index.json` lists `default_AssistantReisen.png` and `default_AssistantTewi.png` as `character` entries before `default_Seraphina.png`, and the managed manifest fingerprints both cards, so an edited or deleted copy is never overwritten or re-seeded. `index.json` no longer lists `default_SillyBunnyGuide.png` or the two Pura presets (`Pura's Director Preset (SillyBunny).json`, `Pura's Director Preset 15.1 (SillyBunny).json`). A copy that a user already has is never deleted: no entry of `OBSOLETE_CONTENT_ITEMS` names them. `index.json` lists `Assistant Reisen` and `Assistant Tewi` as `sprites` after `Seraphina`; the managed manifest lists each pack at version 1 with the fingerprints of its 28 files, so a deleted folder is not re-seeded, a deleted file is re-added on start, and an edited file is kept as modified. |
| Protecting tests | `tests/default-preset-deletions.test.js`, bundled-template and agent-version tests, `tests/bundled-theme-text-contrast.test.js` (every bundled theme's text roles reach 4.5:1), `tests/libadwaita-theme-migration.test.js` (`settings.json` matches the bundled Libadwaita Dark theme), plus Bun initialization smoke.; `tests/unit/sillybunny-lexicon-coverage.test.js`, `tests/unit/sillybunny-shipped-managed-content.test.js` (the manifest matches what the build script writes, and every item is indexed), `tests/world-info-scan-target.test.js` (the lexicon reaches the scan through a character that links it), `tests/managed-content-fixtures.test.js`.; `tests/bundled-assistant-cards.e2e.js` (the seeded cards on Home at desktop and phone widths, the pointer migration, Getting Started not counting them, the lexicon link with no embedded book). `tests/unit/sillybunny-getting-started.test.js` (a kept Guide card is still a bundled card).; `tests/expression-packs.e2e.js` (both packs seeded with the 28 labels of the Expressions extension, each served as WebP; a chat with either assistant shows her sprite in the chat and in Visual Novel mode at 1440×900 and 390×844) |
| Validation | 2026-11-05 (stand-in expression packs): a fresh Bun data root seeded `Assistant Reisen/` and `Assistant Tewi/` with 28 files each; `expression-packs` 7 passed; managed-content unit tests 178 passed; full unit 551 suites, 9,429 tests passed. 2026-11-02 (Assistant Reisen and Assistant Tewi): Node and Bun seeded both cards on a fresh data root, on a copy of an existing one and on a root made by `f6c1b217b`; an edited Reisen stayed byte-identical with status modified; a deleted Reisen was not re-seeded, and Restore returned it to current; the pointer migrated to Reisen with no dialog or lorebook import prompt; unit 8,712 tests (one environment-only failure), `bundled-assistant-cards` 7, `getting-started` 57, `bundled-assistants` 19, `managed-updates` 82, `home-assistants` 130. 2026-11-02 (SillyBunny Lexicon): Bun and Node seeded it on a fresh data root and on a copy of an existing one, left an edited copy untouched with status modified, did not re-seed a deleted copy, and Restore returned it to current with a backup; `sb_topic` survived a save in the World Info editor; unit 8,708 tests (one environment-only failure), `bundled-assistants` 19, `world-info-cross-links` 8, `preset-lorebook-dialogs` 28, `managed-updates` 82. `npm run init`, full unit suite, and fresh-data-directory smoke. 2026-10-31: a browser measurement of every text role on five surfaces in all 56 themes (3,304 rows) leaves only Libadwaita Light's quote and links on the bare page tone at 4.41:1 (libadwaita's standalone blue `#0461be`, kept by choice); fresh-data boot seeded all 56 themes and the revised palette. 2026-11-05 (legacy removal): Node and Bun fresh boots seed Reisen, Tewi and Seraphina and both worlds, with no Guide and no Pura preset and 0 error lines; upgrade boots as in the `welcome-screen.js` row. |
| Rollback path | Restore individual defaults through the bundled update flow without deleting existing-user settings. Existing users keep their saved theme and motion setting. |
| Last reviewed | 2026-11-05, PR #870 (stand-in expression packs). |
| Owner | Defaults and release integrator. |

### `public/style.css`, `public/css/toggle-dependent.css` and `public/scripts/popup.js` - rules of removed markup, and a popup without an exit animation
| Field | Value |
| --- | --- |
| File | `public/style.css` (rules removed for markup SillyBunny deleted or the editor rebuild replaced: `#avatar_controls` and the `.char-button-*` family with its phone `@media` block, `.sb-character-editor-side-actions`, `.greetings-editor-shell`, `.character-greeting-label-row`, `.nanogpt-credits-popup`, `.editable-slider-notification`, `.swipe_picker_header`, `.select_chat_actions`); `public/css/toggle-dependent.css` (the `.toggleOn` and `.toggleOff` sibling rules of the two bind-preset check boxes, whose icons no markup has); `public/scripts/popup.js` (`#hide()`: a popup with `popup--animation-none` is removed at once instead of waiting for an exit animation). |
| Area | Blocking stylesheet size; Popup close. |
| Divergence reason | `TODO(copy)` |
| Target seam | None for the stylesheets: each removal site carries a marker. `Popup.#hide()` for the popup. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 10.4c): a rule is removed only with proof that nothing in markup or scripts creates what it names. The theme gives every closing popup a 200ms exit; a popup opened with `animation: 'none'` skips it, because WebKit does not report the end of that popup's 0ms backdrop animation and the dialog otherwise stays in the document for the 200ms. |
| Protecting tests | `tests/mobile-character-editor-css.test.js` (the removed rules stay absent); `tests/popup-animation-none.e2e.js` (Chromium, Firefox and WebKit). |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the popup spec in Chromium and WebKit, the character editor, dialog and backend settings specs, the audit of a sample of surfaces from every family. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 10.4c). |
| Owner | `TODO(copy)` |

### `public/scripts/popup.js` - a Popup waits for a closing Popup that holds its ids

| Field | Value |
| --- | --- |
| File | `public/scripts/popup.js` (`POPUP_CLOSING_TWIN_WAIT_MS`, the wait at the start of `Popup#show()`, and `#closingPopupsSharingIds()`). |
| Area | Popup open and close. |
| Divergence reason | `TODO(copy)` |
| Target seam | `Popup#show()`, before the dialog is appended; `Popup.util.popups` and each popup's `#promise`. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.7a): a closing popup stays in the document for its exit animation, so `show()` first collects the closing popups whose content holds one of its ids and waits for their promises, for at most 1000ms, so that an `onClose` handler that awaits the new popup cannot hold it for ever. A popup whose ids no closing popup holds opens at once. |
| Protecting tests | `tests/popup-closing-ids.e2e.js` (the overlap, the bounded wait, a popup with other ids, and a closing dialog that stays modal). |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the related e2e specs including the 17 that use `popup.js`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.7a). |
| Owner | `TODO(copy)` |

### `public/scripts/logprobs.js`, `public/scripts/secrets.js`, `public/css/secrets.css` and `public/scripts/backgrounds.js` - empty views as shared status pages

| Field | Value |
| --- | --- |
| File | `public/scripts/logprobs.js` (the empty branch of `renderAlternativeTokensView()`); `public/scripts/secrets.js` (the empty key list); `public/css/secrets.css` (the empty line's opacity, weight and size removed); `public/scripts/backgrounds.js` (`observeChatBackgroundsHint()` and its call). |
| Area | Token Probabilities, the secrets key manager, and the chat backgrounds hint. |
| Divergence reason | `TODO(copy)` |
| Target seam | `createStatusPage()` from `public/scripts/sillybunny-editor/status-page.js`, called where upstream wrote a line of text. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.6e): each empty view is a compact shared status page. Token Probabilities has one state per reason (not enabled, not available with smooth streaming, generating, none for the message) and keeps upstream's sentences as the descriptions; the empty key list shows "No Secrets Saved"; the chat backgrounds hint keeps upstream's sentence with its translation attributes as the description of "No Chat Backgrounds", and is built when it first scrolls into view, so the status page stylesheet does not load at startup. |
| Protecting tests | The surface audit of `status.logprobs.empty`, `status.secrets.no-keys` and `status.backgrounds.chat-empty` (smoke, parity, axe, copy); `tests/frontend-performance.e2e.js` (the startup resource limit). |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the audit of 19 surfaces, the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6e). |
| Owner | `TODO(copy)` |

### `public/scripts/openai.js` and `public/index.html` - Logit Bias rows, model defaults and the inline model picker

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` (`normalizeLogitBiasPresets()` and its call in `normalizeLogitBiasState()`; `bindInlineSelectPickerSelect()`; the `moonshot_model` default); `public/index.html` (the two Logit Bias row templates; one option of `#model_pollinations_select`). |
| Area | Sampling (Logit Bias), Connections (Moonshot, Pollinations, the model picker). |
| Divergence reason | `TODO(copy)` |
| Target seam | `normalizeLogitBiasPresets()`; the Logit Bias row templates; `bindInlineSelectPickerSelect()`; `oai_settings.moonshot_model`; `#model_moonshot_select` and `#model_pollinations_select`. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.6c): a `keepEntries` mode normalises the live Logit Bias arrays and entries in place, because copying them on every call (the Add button runs it) cut the rows already drawn off from the saved state; the row templates carry `ds-entity-row` and `ds-entity-row__button`; an `opensInline()` guard keeps the inline model list from opening over a select that a select row adopted; the Moonshot default is `kimi-k3`, a model the select lists (the retired `kimi-latest` left the row blank); the Pollinations select lists its default `openai` until the catalogue loads. |
| Protecting tests | `tests/sillybunny-backend-settings.e2e.js` ("Adding a Logit Bias entry keeps the rows…"); `tests/openrouter-picker-touch.e2e.js` ("the hidden select of a row opens no second list…"); `tests/unit/sillybunny-connection-defaults.test.js`; `tests/sillybunny-connections-layout.e2e.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the audit of nine Sampling and Connections surfaces, the settings inventory, the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6c). |
| Owner | `TODO(copy)` |

### `public/index.html` and `public/scripts/openai.js` - the preset linking rows' descriptions

| Field | Value |
| --- | --- |
| File | `public/index.html` (`#bind_preset_to_connection_copy` and `#bind_preset_to_sampling_copy`); `public/scripts/openai.js` (`updateBindPresetToConnectionHelp()`, `updateBindPresetToSamplingHelp()`). |
| Area | Backend ▸ Presets, Preset API/Sampler Linking. |
| Divergence reason | `TODO(copy)` |
| Target seam | The two description elements after each linking switch's label, which the settings presentation pass makes the row's subtitle. |
| Adapter shape | The description of the current mode is written when the switch changes. Since 2026-11-18 (UI polish sweep, F-127, the user's choice "Keep the description"): one subtitle per row; the recommendation line after it (`#bind_preset_to_connection_tip`, `#bind_preset_to_sampling_tip`) is removed, and the one-sentence descriptions end without a period. |
| Protecting tests | `tests/sillybunny-backend-settings.e2e.js` ("Preset API/Sampler Linking is a Chat Completions group of its own after Presets"); the surface audit of `settings.backend.presets`. |
| Validation | 2026-11-18: root lint, the full unit run, contracts, the related e2e specs, the audit of `settings.backend.presets`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (F-127). |
| Owner | `TODO(copy)` |

### `public/scripts/openai.js` and `public/scripts/group-chats.js` - capability icon names and the member lists' no-result guidance

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` (the capability icons of the Electron Hub, Chutes and NanoGPT model templates); `public/scripts/group-chats.js` (`syncGroupListEmptyPage()`). |
| Area | Connections model pickers; the group editor's member and candidate lists. |
| Divergence reason | `TODO(copy)` |
| Target seam | The select2 result templates' icon markup; the values passed to the member lists' shared status page. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.6h; the user's choices on F-101 and F-138): each capability icon is `role="img"` with an `aria-label` equal to its tooltip, because a `title` is not an accessible name; a member list search without a match shows "Try a different search" as the page's description. |
| Protecting tests | `tests/unit/select2-model-templates.test.js`; the surface audit of the `status` family. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the audit of the `status` family and the changed surfaces, the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6h). |
| Owner | `TODO(copy)` |

### Spinners in upstream-origin files, and two unused keyframes

| Field | Value |
| --- | --- |
| File | `public/scripts/extensions.js` (the Extensions manager's loading row and its update, sync and move icons); `public/scripts/extensions/assets/index.js` (the download buttons); `public/scripts/macros/engine/MacroBrowser.js`; `public/scripts/power-user.js` (the Custom CSS wand); `public/scripts/templates/dataMaidDialog.html` (the glyph removed; SillyBunny's `data-maid-dialog.js` draws the spinner); `public/scripts/extensions/connection-manager/index.js` and `settings.html` (`#connection_profile_spinner`, same id); `public/css/animations.css` (`@keyframes pulse` and `@keyframes sb-list-item-in` removed). |
| Area | Busy states; animations. |
| Divergence reason | `TODO(copy)` |
| Target seam | The spinner helpers of `public/scripts/sillybunny-editor/status-page.js` (`spinnerMarkup()`, `createSpinner()`, `setIconBusy()`, `ensureSpinnerStyles()`). |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.6g, F-254): a spinning `fa-spin` glyph is replaced by the shared spinner; the spinner's stylesheet loads on first use, not at startup; a spinner under `.hidden` stops animating. The two keyframes had no user in markup, scripts, extensions, `default/` or tests; custom CSS that named `pulse` loses it. |
| Protecting tests | `tests/unit/sillybunny-status-page.test.js`; `tests/unit/upstream-template-compatibility.test.js`; `tests/header-icon-button-parity.e2e.js`; the surface audit of Connections, Data Maid and the Extensions manager. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the audit of eight surfaces, the settings inventory of three pages, the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6g). |
| Owner | `TODO(copy)` |

### `public/style.css` - the disabled strength

| Field | Value |
| --- | --- |
| File | `public/style.css` (`input[type="checkbox"]:disabled` takes `--sb-disabled-opacity`). `public/index.html` carries cache keys only. |
| Area | Disabled controls. |
| Divergence reason | `TODO(copy)` |
| Target seam | `--sb-disabled-opacity` in `public/css/sillybunny-theme.css` (50%, 40% under `prefers-contrast: more`). |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.6f, F-262): one declaration, under a `SillyBunny:` marker. The padding rule of the Chat Completion configuration card left with the card in PR `#1030`. |
| Protecting tests | `tests/libadwaita-states-css.test.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the audit of the header, list, editor, settings, menu, dialog, status and panel families, the settings inventory, the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6f). |
| Owner | `TODO(copy)` |

### Surfaces moved onto shared patterns in upstream-origin files (task 14.6j)

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` and `public/index.html` (the MovingUI off-screen warning as a shared banner with Reset Panels, which keeps `#movingUIOffscreenReset`; the never-shown `#advanced-formatting-cc-notice` removed); `public/scripts/world-info.js` (the clamp warning as a banner); `public/scripts/slash-commands.js` (`/help hotkeys` and `/help 3` open the Keyboard Shortcuts window); `public/scripts/extensions/regex/debugger.html` and `debugger.css` (`role="listitem"` on the rule template; boxed list and rows); `public/style.css` and `public/css/file-form.css` (image, video and swipe bars on the OSD fill and ink); `public/css/toggle-dependent.css` (rules of the removed notice). |
| Area | Banners, overlaid controls, the regex debugger, shortcut help. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-editor/banner.js`; `openShortcutsWindow()` in `public/scripts/sillybunny-shortcuts.js`; `--sb-osd-bg` and `--sb-osd-ink`; `UPSTREAM_SORTABLES` in `public/scripts/sillybunny-editor/reorder-menu.js`. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.6j; F-321 to F-330): each surface keeps its ids, toggles and handlers and takes the shared pattern; the MovingUI title loses its final period under a new i18n key; `hotkeys.html` and `system_message_types.HOTKEYS` stayed for a time with no code path that shows them, and the last pass (task 14.6l) removed them. |
| Protecting tests | `tests/window-dialogs.e2e.js`; `tests/toast-queue.e2e.js`; `tests/sillybunny-toast-motion.test.js`; the surface audit of `dialog.window.regex-debugger`, `editor.prompt`, `editor.quick-reply` and `panel.companion.panel`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the audit of the changed surfaces, the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6j). |
| Owner | `TODO(copy)` |

### Final periods and off-scale paddings in upstream-origin files (task 14.6k)

| Field | Value |
| --- | --- |
| File | `public/index.html` (one-sentence captions and tooltips written by SillyBunny, each line with a `SillyBunny: no final period` marker, and their `data-i18n` keys); `public/scripts/extensions/connection-manager/index.js` (the same rule for a SillyBunny string); `public/style.css` (`.menu_button` horizontal padding `16px` to `18px`; the `@import` keys); `public/css/promptmanager.css` (`.completion_prompt_manager_tab_button` `8px 16px` to `6px 18px`); `public/scripts/swipe-picker.js` (the entity list sheet's cache key). |
| Area | Copy (the period rule); spacing. |
| Divergence reason | `TODO(copy)` |
| Target seam | The marked lines; the spacing scale of `DESIGN.md` (`3, 6, 9, 12, 18, 24, 36px`). |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.6k; the user's period rule and spacing-scale decision of 2026-11-18): SillyBunny-written one-sentence captions and tooltips end without a period, and upstream wording keeps its own; the two paddings move to the scale value nearest them that keeps each control's height. |
| Protecting tests | The surface audit's `copy` check (it judges the period of SillyBunny-written strings); `tests/unit/copy-judge.test.js`; `tests/shell-panel-button-sizes.e2e.js`; the surface audit's parity check. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the `copy` check over every family (346 of 346), the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6k). |
| Owner | `TODO(copy)` |

### The old shortcut message removed from upstream-origin files (task 14.6l)

| Field | Value |
| --- | --- |
| File | `public/scripts/system-messages.js` (`system_message_types.HOTKEYS` and the `hotkeys` system message, with a `SillyBunny:` marker where the type was); `public/scripts/templates/hotkeys.html` (deleted); `tests/fixtures/upstream-origin-public-files.json` (its entry removed). |
| Area | Shortcut help. |
| Divergence reason | `TODO(copy)` |
| Target seam | `openShortcutsWindow()` in `public/scripts/sillybunny-shortcuts.js`, which `/help hotkeys` and `/help 3` open. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 14.6l; F-347): no code path showed the old chat message after `/help hotkeys` opened the Keyboard Shortcuts window, so the type, the message and the template are gone. The `help_hotkeys_*` keys stay in the upstream locale files. An upstream sync that brings the template back leaves it unused. |
| Protecting tests | `tests/unit/sillybunny-shortcuts.test.js` (the registry's chat and Markdown lists are spelled in the test); `tests/unit/upstream-template-compatibility.test.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, a search of `public/`, `default/`, `tests/` and the bundled extensions for `hotkeys` and `HOTKEYS`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6l). |
| Owner | `TODO(copy)` |

### `public/scripts/welcome-screen.js` - arrow keys in the recent-chat filters

| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js` (one `bindRovingFocus(...)` call for `.welcomeRecentTabs` per mounted panel). |
| Area | Home, the recent-chat filters. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-editor/list-focus.js` (`bindRovingFocus`). |
| Adapter shape | Since 2026-11-19 (UI polish sweep, task 14.6n, F-356): the filter buttons are one Tab stop; Left, Right, Home and End move between them and select, as the filters are a cheap exclusive choice. The markup stays `role="group"` with `aria-pressed`. Since 2026-11-19 (task 14.6t, F-375): the helper lives in `sillybunny-editor/list-focus.js`, imported from `./sillybunny-editor/list-focus.js`, so the start loads one focus module. |
| Protecting tests | `tests/keyboard-shell.e2e.js`; `tests/unit/sillybunny-roving-focus.test.js`. |
| Validation | 2026-11-19: root and tests lint, the full unit run, contracts and design rules, the related e2e specs. 14.6t: the same, and `tests/frontend-performance.e2e.js` alone (861 start resources). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-19, UI polish sweep (tasks 14.6n and 14.6t). |
| Owner | `TODO(copy)` |

### Drawer headers, the composer's text size and the accent presets' state (task 14.6o)

| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` and `public/scripts/a11y.js` (a chevron inside its drawer header leaves `interactableSelectors` and `buttonSelectors`, and `.inline-drawer-toggle:not(.ds-row, [aria-expanded])` takes the Tab stop and the button role, except the hidden legacy Prompt Manager drawer `#sb-openai-prompt-manager .inline-drawer-toggle` that the prompt editor replaces (task 14.6q)); `public/css/mobile-styles.css` (`#send_textarea` font size `max(16px, var(--mainFontSize))`); `public/scripts/power-user.js` (`ACCENT_PRESET_COLORS`, `syncAccentPresetState()` and its call in `applyThemeColor`). Since task 14.8c: `public/scripts/templates/dataMaidCategory.html` (the category header carries `sb-drawer-child-toggle`). |
| Area | Keyboard access to drawers; the composer on phones; Appearance accent presets. |
| Divergence reason | `TODO(copy)` |
| Target seam | The selector lists of `keyboard.js` and `a11y.js`; `applyThemeColor()`. |
| Adapter shape | Since 2026-11-19 (UI polish sweep, task 14.6o; F-358, F-363, F-357): a drawer is one Tab stop, its header, and a header that names itself with `aria-expanded` or is a row that binds Enter itself is left out so Enter does not click twice; the composer follows the text size and never goes under 16px, below which iOS zooms into a focused field; the preset that matches the accent carries `aria-pressed="true"` and a ring. Since 2026-11-19 (task 14.8c): a header marked `sb-drawer-child-toggle` holds its own toggle button beside another button, so `.inline-drawer-toggle:not(.ds-row, [aria-expanded], .sb-drawer-child-toggle)` gives it no role and no Tab stop (the Data Maid category header, which holds the chevron and Delete All; axe `nested-interactive`); display-only entity tag chips in `a11y.js` take no role, where they took `generic` (axe `aria-roles`). |
| Protecting tests | `tests/focus-rings-dialog-order.e2e.js`; `tests/dialogs-accessibility.e2e.js`. `tests/unit/sillybunny-entity-tag-accessibility.test.js`; the `dialog.window.data-maid`, `editor.group` and list surfaces of `tests/audit/surface-audit.e2e.js`. |
| Validation | 2026-11-19: root and tests lint, the full unit run, contracts and design rules, the dialog and accessibility specs, the related e2e specs. 14.8c: root lint, the full unit run, budgets, contracts and design rules, the surface audit of the seven surfaces whose axe records changed, the related specs and eight keyboard and dialog specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-19, UI polish sweep (tasks 14.6o, 14.6q and 14.8c). |
| Owner | `TODO(copy)` |

### Capitalisation of SillyBunny-written labels in upstream-origin files
| Field | Value |
| --- | --- |
| File | Batch A: `public/scripts/extensions/connection-manager/index.js`. Batch B: `public/script.js`, `public/scripts/chat-backups.js`, `extensions.js`, `group-chats.js`, `kai-settings.js`, `nai-settings.js`, `openai.js`, `power-user.js`, `preset-manager.js`, `textgen-settings.js`, and the templates `promptManagerHeader.html` and `wandMenu.html`; `public/index.html` (two accessible names). Batch D: `public/scripts/BulkEditOverlay.js`, `public/scripts/PromptManager.js`, `public/scripts/extensions/connection-manager/settings.html`. Batch C: `public/index.html`, `public/scripts/extensions/quick-reply/index.js`. The gap pass (task 12.4): `public/index.html` (14 switch-row titles), `public/scripts/extensions/connection-manager/index.js`, `public/scripts/preset-manager.js`, `public/scripts/templates/wandMenu.html`. The last pass (task 12.4b): `public/index.html` (row subtitles without a trailing period, and capitalisation), `public/scripts/extensions/regex/editor.html`, `regex/index.js`, `tags.js`, `quick-reply/html/qrEditor.html` (the Icon field's label carried the key "Label"; it now carries "Icon"), `connection-manager/index.js` (`getCommandCheckLabel`: the Edit dialog shows command names as check labels in sentence capitalisation, while `FANCY_NAMES` stays in header capitalisation for row titles), `power-user.js`, `group-chats.js`, `tts/index.js`, `bookmarks.js`, `chats.js`, `openai.js`, `secrets.js`, `welcome-screen.js`, `public/script.js`. Toast titles and periods (task 12.4c): `public/script.js`, `backgrounds.js`, `chat-backups.js`, `extensions.js`, `group-chats.js`, `openai.js`, `personas.js`, `power-user.js`, `preset-manager.js`, `welcome-screen.js`, `world-info.js`, `extensions/connection-manager/index.js`, `extensions/expressions/index.js`, `extensions/quick-reply/index.js`, `extensions/quick-reply/src/ui/SettingsUi.js`, `extensions/tts/index.js`. |
| Area | Labels, headings, tooltips, accessible names and toast titles that SillyBunny wrote on lines it had already changed in upstream-origin files. |
| Divergence reason | `TODO(copy)` |
| Target seam | None: the strings are edited in place. The list of strings and the form each takes is the copy register of the UI polish sweep, built by a script from the rule in `DESIGN.md` (Capitalisation Rule). |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 12.3): header capitalisation for headings, button labels, menu items, tooltips, field labels and row titles, sentence capitalisation for the other roles, and `…` for a three-dot ellipsis. Only strings that are not verbatim upstream text change; a key that a locale file translates keeps its key. Each changed line carries `SillyBunny: capitalisation by DESIGN.md` where no marker was in reach. Toast titles take sentence capitalisation (the HIG's informal heading style), and a one-sentence toast message or dialog body has no final period; a changed line carries `SillyBunny: no trailing period, by DESIGN.md` where it lost one. |
| Protecting tests | `tests/unit/sillybunny-label-capitalisation.test.js` (reads role-tagged labels from source and the settings inventory's switch names; upstream-verbatim lines and keys that a locale translates are skipped by rule; exemptions in `tests/fixtures/label-capitalisation-allowlist.json`, each with a reason); `tests/unit/sillybunny-capitalisation-rule.test.js`; the tests that assert each label; `tests/unit/upstream-template-compatibility.test.js`. |
| Validation | 2026-11-18, per batch: root and tests lint, the full unit run, budgets, contracts and design rules, the related e2e specs, the settings inventory of the pages changed. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 12.3, batches A to D; tasks 12.4, 12.4b, 12.4c); 2026-11-20, PR #870 audit (`promptManagerFooter.html` is back at its `staging` content). |
| Owner | `TODO(copy)` |

### `public/scripts/extensions/expressions/` - Character Expressions settings and sprite list
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/expressions/index.js` (the import and the call of `adoptExpressionsSettings()` at the end of `addSettings()`; the keydown handlers of the controls that became native buttons are removed; the add dialog's response is "Add"); `settings.html` and `list-item.html` (controls that were `<i>` or `<div>` buttons or an `input type=submit` are native buttons with a name and a tooltip; row titles, headings and button labels in header capitalisation with every `data-i18n` key kept; the sprite tile is a list item whose picture is a button); `style.css` (theme tokens in place of literal colours, a grid for the sprite list, the overlaid tile actions). |
| Area | Customize, Extensions, Character Expressions: the settings rows, the sprite actions, the custom expressions row, the sprite list and its tiles. |
| Divergence reason | `TODO(copy)` |
| Target seam | `adoptExpressionsSettings()` in `public/scripts/sillybunny-editor/adapters/utility-dialogs.js`, called after the controls hold their saved values. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 10.5): the adapter builds the rows from the extension's own controls (the seven sprite actions as button rows in one group, the two prompt-strategy radios as a toggle row over the same radios, the folder override as an entry row, the agent title and status as one row); ids, handlers, stored settings and slash commands are unchanged. Markup changes only where a control had to become a native button or carry a name. Since 2026-11-19 (task 14.7b, the user's choices): `index.js` flags the placeholder image (`isPlaceholder`), gives each image of an expression with more than one sprite `showFileName` in `getListItem()`, and adds `is-destructive` to the upload naming dialog's Replace Existing response; `list-item.html` puts the picture button before the action buttons, draws a symbolic icon for a tile with no sprite (the button keeps the upstream title "No Image" as its name), and shows the file name as a caption; `style.css` dims the placeholder icon, cuts the caption with an ellipsis, and lets the label bar grow past a fifth of the tile. |
| Protecting tests | `tests/unit/expressions-settings-adapter.test.js`; `tests/unit/sillybunny-button-forms.test.js`; `tests/expressions-settings.e2e.js`; `tests/expression-packs.e2e.js`; `tests/extension-settings-rows.e2e.js`; the settings inventory of Extensions; since 14.7b, the empty tile's icon and name, the file-name captions, a tile's Tab order and the destructive Replace Existing in `tests/expressions-settings.e2e.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the Expressions specs at 1440x900 and 390x844, the audits of the Extensions page and the expression holder, the settings inventory of Extensions. Chromium only; hover, focus and forced-colours states not captured. 2026-11-19 (14.7b): root and tests lint, the full unit run, contracts and design rules, the Expressions, pack, side-panel, extension-row and native-dialog specs at both widths, the Extensions surface audit; Chromium only. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-19, UI polish sweep (tasks 10.5 and 14.7b). |
| Owner | `TODO(copy)` |

### `public/scripts/backgrounds.js`, `public/index.html`, the `/bg` command files and two stylesheets - Backgrounds gallery with folder sections
| Field | Value |
| --- | --- |
| File | `public/scripts/backgrounds.js` (the folder tiles, the drill-in and breadcrumb, the old selection mode, the assign and unassign popups and the cover button are removed with their handlers; `folderIndex` stays for the automatic `thumbnailFile`; `attachBackgroundGallery()` hands the Global tab to the gallery; select, rename, lock and delete are callable by file name; `getBackgroundTargets()`; `delBackground()` returns whether the server accepted); `public/index.html` (the folder tile and new-folder templates, New Folder, the bulk and breadcrumb controls and the per-thumbnail folder and cover buttons removed; `#bg_menu_content`, `#bg-filter`, `#bg-sort`, `#auto_background`, `#add_background_button_top` and the zoom buttons keep their ids); `public/scripts/slash-commands.js` and `public/scripts/slash-commands/SlashCommandCommonEnumsProvider.js` (`/bg` and its enum read `getBackgroundTargets()`); `public/css/backgrounds.css` and `public/css/mobile-styles.css` (the rules of the folder tiles, breadcrumb, cover buttons and old selection mode removed); `public/style.css` (the cache key of the `backgrounds.css` import). |
| Area | Customize, Appearance, Backgrounds: the gallery's folders, search, per-background actions and selection. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-background-gallery.js` with `public/scripts/sillybunny-background-sections.js` and `public/css/sillybunny-background-gallery.css`, loaded with the Appearance page; the `backgrounds` scope in `public/scripts/sillybunny-folders.js` and `public/scripts/sillybunny-folder-manager.js`. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 13.7b): folder names, memberships and `thumbnailFile` stay in upstream's image-metadata index and go only through upstream's routes (`/api/backgrounds/folders`, `/api/image-metadata/folders/*`); no field is added to upstream's records. A folder's order, colour and expanded state are in `power_user.sb_folders.backgrounds`, keyed by upstream's folder id. The interface files a background in one folder; a background that the index holds in several shows in each until it is moved. A closed folder builds no thumbnails, so commands read the cached server list. The Chat tab is unchanged. |
| Protecting tests | `tests/background-folders.e2e.js`; `tests/backgrounds-tabs-query.e2e.js`; `tests/unit/sillybunny-background-sections.test.js`; `tests/unit/sillybunny-folders.test.js`; `tests/unit/sillybunny-folder-manager.test.js`; `tests/sillybunny-settings-consistency.e2e.js`; the settings inventory of Appearance; `tests/frontend/MacroSlashCommands.e2e.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, `background-folders.e2e.js` in Chromium, WebKit and Firefox, the audits of `list.backgrounds`, the Appearance page, the Folder Manager and the Characters, Groups and persona lists, the settings inventory of Appearance, a gallery of 303 backgrounds with a folder of 100. No real video background and no iOS device. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 13.7b). |
| Owner | `TODO(copy)` |

### `public/index.html`, `public/style.css`, `public/css/mobile-styles.css` and six scripts and templates - a button shows an icon or a label
| Field | Value |
| --- | --- |
| File | `public/index.html` (the Browser Cache and MovingUI Reset buttons, the group speaker bar's three buttons and the Chat History cancel, preview and clean buttons lose their icons; the character editor's two Add buttons lose their labels and keep them as tooltip and accessible name); `public/scripts/BulkEditOverlay.js` (All and Mutual); `public/scripts/chat-backups.js` (Preview and Clean); `public/scripts/openai.js` (the server config's three actions); `public/scripts/templates/dataMaidDialog.html` (Scan); `public/scripts/extensions/expressions/settings.html` (five actions); `public/scripts/extensions/regex/editor.html` and `public/scripts/extensions/regex/style.css` (Test Mode as a label-only toggle with a pressed fill); `public/style.css` (the speaker bar's container rule that made it icon-only is removed; a short view keeps it to one row); `public/css/mobile-styles.css` (the speaker bar's phone grid). |
| Area | Buttons that showed an icon and a label together, outside the top bar. |
| Divergence reason | `TODO(copy)` |
| Target seam | `BUTTON_FORMS` in `tests/helpers/button-forms.js` (the list of buttons and the form each has); the selection action bar in `public/scripts/sillybunny-editor/selection-mode.js` (label-only, an icon only where a consumer opts in to icon-only under the overlay breakpoint); `public/css/sillybunny-character-editor.css` (the square icon-only size). |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 12.2b): each button keeps its id, classes, handler, `data-i18n` key and accessible name; only the icon element or the visible label is removed, under a marker. Buttons that are hidden transports or unrendered templates are left as upstream has them. |
| Protecting tests | `tests/unit/sillybunny-button-forms.test.js`; `tests/unit/upstream-template-compatibility.test.js` (the icons removed on purpose); `tests/unit/sillybunny-selection-mode.test.js`; `tests/group-chat-greetings-qol.test.js`; `tests/composer-bar-controls.e2e.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the coder's related runs (36 specs) with each failure rerun alone, the audit of 54 surfaces, the settings inventory of six pages, and the merge's specs. Chromium only. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 12.2b). |
| Owner | `TODO(copy)` |

### `public/scripts/power-user.js`, `public/index.html` and `src/endpoints/data-maid.js` - Font Settings with imported fonts
| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` (the `sb_fonts` default; `loadFontsModule()` and `normalizeFontSettings()`, called from `loadPowerUserSettings`; `applyGoogleFont` hands a saved or imported font to the fonts module and keeps a no-module path for default settings; the `#google_font_custom` and `#apply_google_font` handlers and `buildGoogleFontHref` are removed); `public/index.html` (the Custom row and its apply button removed from the Font group, the Preset subtitle, the `Presets` optgroup, the hidden `#sb_font_import_input`); `src/endpoints/data-maid.js` (file names starting `sb-font-` are skipped in the loose-file scan, beside the Chat Archive exclusion). |
| Area | Customize, Appearance, Font Settings: bundled presets, imported font files, and a Google Fonts name saved by an earlier version. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-fonts.js`, loaded on demand (the table reader, validation, import and removal through `/api/files/upload` and `/api/files/delete`, the `sb_fonts` normaliser, the `@font-face` injection, the naming dialog); the profile select row in `public/scripts/sillybunny-appearance.js`; the preset files under `public/webfonts/`. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 13.8b): `power_user.google_font` stays the choice and holds a family name; `power_user.sb_fonts` lists imported files as `{ id, family, file, weight, style, format }`. A choice resolves to an imported family, else a bundled preset (a name that differs from a preset only by case or spaces is rewritten at load), else the earlier Google stylesheet, which stays only for a name saved before the Custom row was removed. Default settings load neither the module nor any font file. |
| Protecting tests | `tests/unit/sillybunny-fonts.test.js`; `tests/unit/sillybunny-fonts-page.test.js`; `tests/font-routes.test.js` (Node.js and Bun); `tests/data-maid-fonts.test.js`; `tests/font-import.e2e.js`; `tests/dialog-header-metrics.e2e.js`; the settings inventory of Appearance; `tests/frontend-performance.e2e.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, the route tests on Node.js and Bun, boots under `bun server.js` and `node server.js` on throwaway data roots, `font-import.e2e.js` at 1440x900 and 390x844, the settings inventory, the audit of the naming dialog and the Appearance page, budgets, contracts and design rules. Chromium only. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 13.8b). |
| Owner | `TODO(copy)` |

### `public/scripts/power-user.js` - Reset Theme to Default Libadwaita Dark

| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js` (the `.sb-theme-preset-reset` handler, `resetThemeToDefault()`, the `THEME_RESET_DEFAULTS` import). |
| Area | Customize, Appearance: the UI Theme group's reset row. |
| Divergence reason | `TODO(copy)` |
| Target seam | `THEME_RESET_DEFAULTS` in `public/scripts/sillybunny-theme-css.js`; the row in `presentTheme()` of `public/scripts/sillybunny-appearance.js`. |
| Adapter shape | Since 2026-11-19 (UI polish sweep, task 14.10c, the user's choices): the delegated click handler opens the shared alert ("Reset Theme?", Cancel, a destructive Reset), then `resetThemeToDefault()` writes the frozen table into `power_user` (the shipped Libadwaita Dark theme's colours and effects, Custom CSS cleared, the selected theme, Blur Strength, Shadow Width and the font choice) and calls the existing `applyThemeColors`, `applyThemeEffects`, `applyBlurStrength`, `applyShadowWidth`, `applyCustomCSS` and `applyGoogleFont`. It no longer applies the user's saved copy of the Libadwaita Dark theme. No new stored key. |
| Protecting tests | `tests/custom-css-window.e2e.js`; `tests/unit/sillybunny-theme-reset-defaults.test.js`; `tests/theme-custom-css-import.test.js`. |
| Validation | 2026-11-19: root and tests lint, the full unit run, budgets, contracts and design rules, `frontend-performance.e2e.js`, the related and named e2e specs (1,315 passed); the new spec failed 14 of 14 at `98fe8c9e8` without the change. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-19, UI polish sweep (task 14.10c). |
| Owner | `TODO(copy)` |

### `public/scripts/power-user.js` - bundled theme text repair
| Field | Value |
| --- | --- |
| File | `public/scripts/power-user.js`; `public/scripts/sillybunny-theme-revisions.js`. |
| Area | Startup migration of saved theme text colours after the bundled themes' text colours were revised. |
| Divergence reason | SillyBunny must update the saved text colours of a bundled theme that a user applied before those colours were raised to the contrast floor, because the saved copy keeps the old low-contrast colours. A user's colours change only when the saved theme name and all ten saved colour keys match a previous bundled version exactly. |
| Target seam | `planThemeTextRepair()` and the per-theme revision data in `public/scripts/sillybunny-theme-revisions.js`. |
| Adapter shape | Under `// SillyBunny:` markers: the `SB_THEME_TEXT_REVISION` constant; one block in `loadPowerUserSettings()` after the Libadwaita palette repair that, while `power_user.sb_theme_text_revision` is below it, imports the revisions module dynamically, applies the planned text colours (and the CSS only when it is the previous bundled CSS and the loaded theme carries the revised CSS), records the marker and saves; a failed import leaves the marker unset so the next start retries; the Dark V 1.0 migration writes the current Libadwaita Dark quote colour; the default `settings.json` seeds `sb_theme_text_revision`, so fresh installs never load the module. A user's state changes only when the saved theme name and all ten saved colour keys equal a previous bundled version. Since 2026-11-18 (UI polish sweep, task 7.15): the repair data also carries the chat tint and both message tints, so a saved palette equal to the old bundled one takes the revised tints with the text colours. Since 2026-11-20 (PR #870 audit): one marked call after `themes = data.themes` selects `Libadwaita Dark` for a saved selection of `Libadwaita` when no loaded theme has that name (`getRenamedBundledThemeName()` in `public/scripts/sillybunny-theme-css.js`), before the palette and text repairs, which find the theme by name; the revision table key is `Libadwaita Dark`. |
| Protecting tests | `tests/sillybunny-theme-revisions.test.js`, `tests/unit/sillybunny-renamed-bundled-theme.test.js`, `tests/sillybunny-theme-text-repair.e2e.js`, `tests/libadwaita-theme-migration.test.js`.; `tests/bundled-theme-message-contrast.test.js` |
| Validation | 2026-10-31: root and tests lint; full unit suite; `npm run check:frontend-budgets` (startup scripts 25 of 26; the revisions module is a dynamic import, requested only while the marker is unset); repair e2e; a 4460 boot under Bun and Node with a seeded `settings.json` holding the previous Everforest Dark palette and CSS applied the revised colours and CSS, saved the marker, and switched themes without the CSS prompt. |
| Rollback path | Remove the `SB_THEME_TEXT_REVISION` constant and the repair block in `loadPowerUserSettings()` in `public/scripts/power-user.js`, restore the earlier quote colour in the Dark V 1.0 migration, and remove the `sb_theme_text_revision` seed from `default/content/settings.json`, then delete `public/scripts/sillybunny-theme-revisions.js` and its tests. Colours that the repair already wrote stay as saved, and a saved `sb_theme_text_revision` key stays in `settings.json`. |
| Last reviewed | 2026-11-18, UI polish sweep (task 7.15). |
| Owner | Settings and conversation integrator. |

### `public/style.css`, `public/css/mobile-styles.css`, `public/css/toggle-dependent.css` and `public/index.html` - right-nav block transports and the Import tab loading text
| Field | Value |
| --- | --- |
| File | `public/style.css`, `public/css/mobile-styles.css`, `public/css/toggle-dependent.css`, `public/index.html` |
| Area | The legacy right-nav block (`#rm_PinAndTabs`, `#CharListButtonAndHotSwaps`, the Characters button and the token readout) and the static loading line of the Characters Import tab (`#sb_character_import_loading`). |
| Divergence reason | `TODO(copy)` |
| Target seam | One unconditional rule in `public/css/sillybunny-tabs.css` keeps the right-nav pin and hot swaps hidden as transports; the Characters shell's loading page (`createStatusPage` in `public/scripts/sillybunny-tabs.js`) covers the Import tab until it is ready. |
| Adapter shape | The per-type, shrink and mobile-grid rules of the block are deleted from the three sheets, with a `SillyBunny:` comment where they stood; the static loading line is deleted from `index.html` and `import.js` stops writing it. Ids, handlers and stored keys are unchanged. |
| Protecting tests | `tests/mobile-character-toggle-and-panels.e2e.js`; `tests/character-import.e2e.js`; `tests/character-shell-performance.e2e.js`; `tests/unit/character-import-panel.test.js`; `tests/characters-menu-contrast-css.test.js`. |
| Validation | 2026-11-15: root and tests lint, the full unit run, budgets, contracts, design rules, the related e2e specs, parity, axe and registry smoke of the settings family, the Characters panel and the Import tab. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-15, UI polish sweep (tasks 5.1 and 5.4). |
| Owner | `TODO(copy)` |

### `public/style.css` - libadwaita shell foundation
| Field | Value |
| --- | --- |
| Area | Shell typography, status colors, controls, and chat disclosures. |
| Divergence reason | The v1.9.0 libadwaita shell needs root-level defaults that load before fork sheets: Adwaita Sans/Mono font stacks, libadwaita dark status colors, the 1.81 display step, libadwaita check buttons, and short reasoning/OOC disclosure reveals. |
| Target seam | `public/css/sillybunny-theme.css` owns layer, radius, motion, and light-tone tokens; `style.css` keeps only root defaults and base control styling. |
| Adapter shape | Variable value swaps in `:root`, the checkbox rule block, and one `sb-chat-disclosure-in` keyframe with its two selectors. The status-colour and checkbox blocks carry `SillyBunny` inline comments. |
| Protecting tests | `tests/ui-motion-css-compliance.test.js`, `tests/mobile-css-budgets.test.js`, `tests/frontend-assets.test.js`. |
| Validation | `npm run lint`, `npm run check:frontend-contracts`, `npm run build:frontend`, `npm run check:frontend-budgets`, full unit suite, desktop/mobile screenshots in both tones. |
| Rollback path | Revert the variable values, checkbox block, and disclosure keyframe; persisted themes and user CSS are unaffected. |
| Last reviewed | 2026-10-01 PR #870 libadwaita shell. |
| Owner | UI and shell integrator. |

### `public/style.css` - hover gating of the drawer header
| Field | Value |
| --- | --- |
| File | `public/style.css`; `public/css/sillybunny-theme.css`. |
| Area | Settings drawers. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/css/sillybunny-theme.css`, the `.inline-drawer-header:hover` block, which already carries the SillyBunny fill. |
| Adapter shape | The upstream `.inline-drawer-header:hover` rule is wrapped in `@media (hover: hover)` under a `/* SillyBunny: */` marker. Selectors, declarations and position are unchanged, so a hover fill no longer sticks after a tap on touch. |
| Protecting tests | `tests/design-rule-ratchet.test.js` and `tests/audit-design-rules.test.js` for the count; `tests/sillybunny-settings-consistency.e2e.js` and `tests/sillybunny-backend-settings.e2e.js` for the drawer headers. |
| Validation | 2026-11-12: `check:design-rules` matches the baseline; `check:frontend-budgets` and `check:frontend-contracts` pass; the full unit run; the e2e specs that name the changed classes. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-12, UI polish sweep. |
| Owner | `TODO(copy)` |

### `public/style.css` - drop target
| Field | Value |
| --- | --- |
| File | `public/style.css`; `public/css/sillybunny-theme.css`. |
| Area | Drag-and-drop highlight. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/css/sillybunny-theme.css` and `--sb-accent`. |
| Adapter shape | Under a `/* SillyBunny: */` marker, `.dragover` draws a 2px inset outline at 40% accent and a 10% accent inset-shadow fill, in place of the dashed outline, the brightness filter and the pulse; the class contract is unchanged. |
| Protecting tests | `tests/libadwaita-states-css.test.js`, `tests/window-dialogs.e2e.js` (class contract). |
| Validation | 2026-11-12: computed-style check at 1440x900; the full unit run. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-12, UI polish sweep. |
| Owner | `TODO(copy)` |

### `public/css/extensions-panel.css` - Extensions page action rows
| Field | Value |
| --- | --- |
| File | `public/css/extensions-panel.css` |
| Area | Customize ▸ Extensions: the Manage extensions and Install extension buttons and the update notice switch at the top of the page. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-settings-subpage.js` builds the Extensions group and adopts the upstream buttons (`#extensions_details`, `#third_party_extension_button`) as button rows and `#extensions_notify_updates` as a switch row; ids and handlers are unchanged. |
| Adapter shape | Two rules under one `SillyBunny:` marker keep the `.disabled` and `.warning` states that upstream sets on the two buttons once they are button rows. The SillyBunny rules that laid out the old header row and the notify label are removed. |
| Protecting tests | `tests/unit/sillybunny-settings-subpage.test.js`; `tests/sillybunny-backend-settings.e2e.js`; the settings inventory, parity and axe of `settings.customize.extensions`. |
| Validation | 2026-11-15: root and tests lint, the full unit run, the page specs, the inventory, parity, axe and registry smoke specs of the page and the list family. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-15, UI polish sweep (task 4.10). |
| Owner | `TODO(copy)` |

### `public/css/extensions-panel.css` - built-in extension settings rows
| Field | Value |
| --- | --- |
| File | `public/css/extensions-panel.css` |
| Area | The settings pages of built-in extensions, after the shared rows adopt their controls. |
| Divergence reason | `TODO(copy)` |
| Target seam | `normalizeExtensionSettings` and `watchExtensionSettings` in `public/scripts/sillybunny-settings-presentation.js`, reached only for containers that `isBuiltInExtensionContainer` (`sillybunny-settings-subpage-descriptors.js`) allows. |
| Adapter shape | Three rules, each marked `SillyBunny:`: adopted rows that upstream lays out side by side wrap; a button moved into a row's suffix does not wrap; the empty TTS status line takes no space. Third-party extension settings are never adopted. |
| Protecting tests | `tests/unit/sillybunny-extension-settings.test.js`; `tests/extension-settings-rows.e2e.js`. |
| Validation | 2026-11-14: root and tests lint, the full unit run, the e2e specs that name the changed classes. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-14, UI polish sweep (task 2.10). |
| Owner | `TODO(copy)` |

### `public/css/extensions-panel.css` - extension toggle column
| Field | Value |
| --- | --- |
| File | `public/css/extensions-panel.css` |
| Area | Extension toggle column width. |
| Divergence reason | `TODO(copy)` |
| Target seam | `--sb-switch-width` in `public/css/sillybunny-theme.css`. |
| Adapter shape | Under a `/* SillyBunny: */` marker, `flex-basis` and `width` of `.extensions_info .extension_toggle` read the shared switch width instead of 42px, so the switch is not clipped. |
| Protecting tests | `tests/sillybunny-backend-settings.e2e.js`, `tests/extensions-row-actions.e2e.js`, `tests/libadwaita-states-css.test.js`. |
| Validation | 2026-11-12: the same specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-12, UI polish sweep. |
| Owner | `TODO(copy)` |

### `public/css/mobile-styles.css` - mobile chat bar guardrails
| Field | Value |
| --- | --- |
| File | `public/css/mobile-styles.css` |
| Area | The phone chat bar: composer block, action and input sizes in both densities. |
| Divergence reason | `TODO(copy)` |
| Target seam | The density tokens in `public/css/sillybunny-theme.css` (`--sb-density-floor`, `--sb-density-t`). |
| Adapter shape | The `@media screen and (max-width: 768px)` block marked `SillyBunny:` near the end of the sheet sets `--bottomFormBlockSize`, `--sb-composer-action-size` and `--sb-mobile-composer-input-height` no lower than `--sb-density-floor`, in normal and compact density; its compact rules no longer shrink the input, the left send form or the icons. |
| Protecting tests | `tests/density-tokens-css.test.js`, `tests/mobile-composer-spacing.e2e.js`, `tests/mobile-ios26-keyboard-layout.e2e.js`. |
| Validation | 2026-11-12: the full unit run; the e2e specs that name the changed classes; captures of the chat at 390x844 in both densities. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-16, UI polish sweep (task 7.3: at 450px and below the text area takes the composer's first row and both action rails share the row under it, through `--sb-composer-columns`, `--sb-composer-rows`, `--sb-composer-areas` and `--sb-composer-row-gap`, F-090). |
| Owner | `TODO(copy)` |

### `public/scripts/RossAscends-mods.js` - the Characters pin only on desktop
| Field | Value |
| --- | --- |
| File | `public/scripts/RossAscends-mods.js` |
| Area | `OpenNavPanels()`: the right panel opening on load when `NavLockOn` and `NavOpened` are `'true'`. |
| Divergence reason | `TODO(copy)` |
| Target seam | `LAYOUT_MOBILE_QUERY` in `public/scripts/sillybunny-editor/breakpoints.js`; the pin switch `createCharactersPinRow()` in `public/scripts/sillybunny-tabs.js`. |
| Adapter shape | One import and one extra condition, `!window.matchMedia(LAYOUT_MOBILE_QUERY).matches`, under a `SillyBunny:` marker. Upstream's pin handler, `NavLockOn` and `#rm_button_panel_pin` are unchanged; the switch on Customize ▸ Interface ▸ Desktop proxies the hidden pin button. |
| Protecting tests | `tests/unit/sillybunny-character-list.test.js`; `tests/sillybunny-settings-consistency.e2e.js`; `tests/character-list.e2e.js`. |
| Validation | 2026-11-14: root and tests lint, the full unit run, the related e2e specs, the settings inventory of Customize ▸ Interface. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-14, UI polish sweep (tasks 4.4 and 4.12). |
| Owner | `TODO(copy)` |

### `public/index.html` - Interface page groups
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Customize ▸ Interface: the `#DesktopSection` and `#MobileSection` drawers and the "Parser Flags" label. |
| Divergence reason | `TODO(copy)` |
| Target seam | `injectThemePicker()` in `public/scripts/sillybunny-tabs.js` and the Interface entry of `SB_SETTINGS_SECTION_ORDER` in `public/scripts/sillybunny-settings-content.js`. |
| Adapter shape | The two drawers and the label are removed, each under a `<!-- SillyBunny: … -->` marker; the page builds the Interface, Desktop, Mobile and Paper Texture groups itself (the Mobile Quick Actions group was removed on 2026-11-16, UI polish sweep task 7.6), and the two parser flag switches are rows of STscript Settings. The setting ids and stored keys are unchanged. |
| Protecting tests | `tests/sillybunny-settings-consistency.e2e.js`; `tests/unit/sillybunny-interface-rows.test.js`; the settings inventory (`tests/audit/settings-inventory.e2e.js`). |
| Validation | 2026-11-14: root and tests lint, the full unit run, the related e2e specs, the settings inventory, parity and axe of the page. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-14, UI polish sweep (task 4.4). |
| Owner | `TODO(copy)` |

### `public/index.html` - editor chrome stylesheet loads on demand
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Head stylesheets: `css/sillybunny-character-editor.css`, the editor chrome sheet. |
| Divergence reason | `TODO(copy)` |
| Target seam | `loadListEditorStyles()`, `loadEditorChromeStyles()` and `holdEditorsUntilStyled()` in `public/scripts/sillybunny-editor/list-shell.js`; `loadStylesheetAsync()` in `public/scripts/dynamic-styles.js` adopts the `data-sb-deferred-style data-sb-panel-style data-sb-href` placeholder in place, so the sheet keeps its place in the cascade before `css/user.css`. |
| Adapter shape | The blocking `<link rel="stylesheet">` is a `<link data-sb-deferred-style data-sb-panel-style data-sb-href="..." data-sb-media="all">` placeholder at the same place, marked `SillyBunny:`; its key matches `EDITOR_CHROME_STYLESHEET` and the loader lists. Every editor and window that uses the sheet waits for it before it shows; the static character and group editors are held invisible until it applies. |
| Protecting tests | `tests/editor-styles-first-frame.e2e.js`; `tests/unit/sillybunny-editor-styles-gate.test.js`; `tests/unit/perf-compositor-scroll-and-preload.test.js`; `tests/frontend-performance.e2e.js`; `npm run check:frontend-budgets`; `npm run check:frontend-contracts`. |
| Validation | 2026-11-26: root and tests lint, focused unit suites, `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-26, PR #1033 (replaced `rel="preload" as="style"` with `data-sb-panel-style data-sb-href` in-place adoption). |
| Owner | `TODO(copy)` |

### `public/scripts/chats.js` - Data Bank Add menu as a sheet
| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` |
| Area | The Data Bank Add menu (`.actionButtonsModal`) in `openAttachmentManager`. |
| Divergence reason | `TODO(copy)` |
| Target seam | `presentMenuAsSheet()` in `public/scripts/sillybunny-editor/sheet-gestures.js`. |
| Adapter shape | One `presentMenuAsSheet()` call on the upstream node in `renderButtons()`, with `getTrigger` returning the Add button pressed last, `close: () => modal.hide()`, and `dispose()` in the existing cleanup; the import and the block carry `SillyBunny:` markers. No handler, markup or Popper line changes. |
| Protecting tests | `tests/unit/sillybunny-menu-sheet.test.js`; `tests/window-dialogs.e2e.js`. |
| Validation | 2026-11-14: root and tests lint, the full unit run, `composer-menu-sheets.e2e.js`, `window-dialogs.e2e.js`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-14, UI polish sweep (task 2.8). |
| Owner | `TODO(copy)` |

### `public/scripts/group-chats.js` - group member rows and empty state
| Field | Value |
| --- | --- |
| File | `public/scripts/group-chats.js` |
| Area | The member and candidate rows of the group editor and their empty and no-results state. |
| Divergence reason | `TODO(copy)` |
| Target seam | The shared entity row (`activation`) and the shared status page (`createStatusPage` in `public/scripts/sillybunny-editor/status-page.js`). |
| Adapter shape | Member rows use `activation: 'activate'` with no chevron, so a row keeps grip, switch and menu; a press and a new "View character card" menu item open the character through `openGroupMemberEditor`. `syncGroupListEmptyPage` puts the compact status page beside an empty list; the rows keep `:empty` and `data-empty-text`, which extensions read. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/unit/sillybunny-group-list-adapters.test.js`; `tests/group-editor-member-lists.e2e.js`. |
| Validation | 2026-11-15: lint, the full unit run, the related e2e specs, parity, axe and registry smoke of `list.group-members`, `list.group-candidates` and `status.group.members-empty`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-15, UI polish sweep (task 5.3). |
| Owner | `TODO(copy)` |

### `public/scripts/group-chats.js` - group member move items
| Field | Value |
| --- | --- |
| File | `public/scripts/group-chats.js` |
| Area | Group member row menu. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-editor/reorder-menu.js`. |
| Adapter shape | `onGroupMemberMenuClick` passes the member's position in the draft order, the member filter state and the existing `runGroupMemberAction('up'/'down')` to `reorderMenuItems`, and puts the items it returns in their own menu section; the import and the menu block carry `SillyBunny:` markers. |
| Protecting tests | `tests/unit/sillybunny-group-list-adapters.test.js`, `tests/group-editor-member-lists.e2e.js`. |
| Validation | 2026-11-13: root and tests lint, the full unit run, `group-editor-member-lists.e2e.js`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-13, UI polish sweep (task 2.6). |
| Owner | `TODO(copy)` |

### `public/index.html` - settings sidebar search row
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Settings sidebar search row. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-editor/search-entry.js`, which wraps the bare input at startup. |
| Adapter shape | Inside the `SillyBunny:`-marked settings page block, the input `#sb-settings-search-input` keeps its id and listeners; its label wrapper and icon are removed, because the search entry component builds them. |
| Protecting tests | `tests/sillybunny-backend-settings.e2e.js`, `tests/foundation/shared-ui.e2e.js`, `tests/unit/sillybunny-search-entry.test.js`. |
| Validation | 2026-11-13: root and tests lint, the full unit run, the foundation config, the e2e specs that name the changed classes. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-13, UI polish sweep (task 2.2). |
| Owner | `TODO(copy)` |

### `public/index.html` - settings sidebar Close
| Field | Value |
| --- | --- |
| File | `public/index.html` |
| Area | Settings sidebar header: a second Close button, shown only in the phone layout. |
| Divergence reason | `TODO(copy)` |
| Target seam | `initSettingsPageClose()` in `public/scripts/sillybunny-tabs.js`, which binds it to the same `closeSettingsPage()` as `#sb-settings-close`. |
| Adapter shape | One marked `<button id="sb-settings-sidebar-close">` after the search toggle in `#sb-settings-sidebar-header`; `#sb-settings-close` stays in the content header, and the new button is `display: none` above the phone width. |
| Protecting tests | `tests/sillybunny-overlays.e2e.js` ("Settings Close"). |
| Validation | 2026-11-18: the "Settings Close" test at 1440x900 and 390x844 in Chromium and WebKit. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 14.6m). |
| Owner | `TODO(copy)` |

### Frontend identity, localization, and static boot assets
| Field | Value |
| --- | --- |
| File | `public/locales/*.json`, `public/img/**`, `public/*.ico`, `public/login.html`, `public/manifest.json`, `public/global.d.ts`, `public/lib/polyfill.js`, and `public/webfonts/**`. |
| Area | Branding, localization, login, PWA metadata, compatibility, and static assets. Favicon, app icons and PWA icons. |
| Divergence reason | SillyBunny replaces product identity and translated copy, adds fork provider assets, and keeps browser/PWA boot metadata aligned with the fork. v1.9.0 replaces bundled Figtree with Adwaita Sans and adds Adwaita Mono (both OFL, licenses shipped alongside). |
| Target seam | Static assets and locale catalogs; no runtime seam. The favicon, app and PWA icons come from `assets-src/branding/scripts/icons.mjs` (`--write`), which draws them from `assets-src/branding/approved/logo-*.svg` and the pixel-fix files `assets-src/branding/fixes/logo-16.json` and `logo-32.json`. Each shipped icon picture is also a master in `assets-src/art/master/logo/` (`logo-<size>.png`, `platform-<size>.png`, `logo.svg`), listed in `assets-src/art/art-manifest.json` with every file it ships as; `node scripts/art/cli.js derive --write` makes the icon files and the three ICO files from those masters, and `prove` checks them byte for byte. |
| Adapter shape | Preserve upstream locale keys, manifest structure, icon dimensions, and browser compatibility contracts. Keep font preload/rewrite paths in `public/index.html` and `src/frontend-assets.js` in sync with `public/webfonts/`. The Adwaita Mono files are real WOFF2 subsets of GNOME `adwaita-fonts-50.0` (`https://download.gnome.org/sources/adwaita-fonts/50/adwaita-fonts-50.0.tar.xz`, SHA-256 `4c927fbfeec1c503801ba510c2c94e0054c82c522cf7ba0d3be5d4d41fcf5c86`, `mono/AdwaitaMono-{Regular,Bold,Italic,BoldItalic}.ttf`), made with fontTools 4.67.0 `pyftsubset --unicodes=<the face's unicode-range in stylesheet.css> --layout-features='*' --name-IDs='*' --name-languages='*' --notdef-outline --flavor=woff2`. When font bytes change, change the `?v=` key on every URL in that family's `stylesheet.css` and at its `public/index.html` and `public/login.html` links together. The favicon links of `index.html` and `login.html` are `img/sillybunny/logo-{16,32,48,64}.png` (no SVG link, because the 16 and 32 px files are drawn by hand); the login logo is `img/sillybunny/logo.svg`. `favicon.ico`, `st.ico` and `st-launcher.ico` (same bytes; PNG entries at 16, 24, 32, 48, 64, 128 and 256), `img/logo.png`, `img/icon-*` and `img/apple-icon-*` keep their names and sizes. `manifest.json` gains one `maskable` 512 entry, `img/sillybunny/maskable-512.png`. Never write these files by hand: change an approved SVG or a fix file and run the tool. Eight unused images are removed (the four bunny frames, `sillybunny-bunny.gif`, `sillybunny-guide-bunny.png`, `sillybunny-guide-assistant-portrait.png` and `sillybunny-badge.svg`); `img/sillybunny-pixel-logo.png`, `-og.png` and `img/sillybunny-badge.png` stay, because saved chats store them as `force_avatar` (see the `public/script.js` system avatar row). Since 2026-11-18 (UI polish sweep, task 13.8b): the preset fonts Inter, JetBrains Mono, Roboto, Public Sans and Source Serif 4 (all SIL OFL 1.1, each upstream licence file beside its fonts; Source Serif 4 carries the Reserved Font Name "Source") are unmodified upstream files, never subset, converted or re-saved: Inter v4.1 `web/InterVariable{,-Italic}.woff2`, JetBrains Mono v2.304 `fonts/variable/JetBrainsMono{,-Italic}[wght].ttf`, Roboto v3.016 `web/split/Roboto{,-Italic}[wdth,wght].ttf`, Public Sans v2.001 `fonts/variable/PublicSans{,-Italic}[wght].ttf`, Source Serif 4 4.005R `WOFF2/VAR/SourceSerif4Variable-{Roman,Italic}.ttf.woff2`. Only brackets and commas are removed from file names. Each `stylesheet.css` declares the exact family name, the weight range read from the font's `fvar` table, and a `?v=` key on every URL; change the key when a file changes. `index.html` does not link them: a preset's sheet loads only when that preset is chosen. Since 2026-11-18 (UI polish sweep, task 12.4b): where SillyBunny code shows a string whose upstream key is in sentence case and the capitalisation rule asks for header case, a header-case key with the same translated value is added beside the upstream key in each locale that has it; no upstream key is renamed or removed. |
| Protecting tests | `tests/frontend-assets.test.js`, `tests/unit/webfonts-format.test.js` (every `.woff2` is WOFF2, every stylesheet URL resolves, Adwaita URLs carry a key), `tests/webfonts-load.e2e.js` (every Adwaita face loads through `FontFace` with no OTS or decode error), manifest/browser smoke, README mirror validation, and full build. `assets-src/branding/test/icons.test.mjs` (set, sizes, ICO, maskable safe zone, stale pixel-fix refused, `--help`), `assets-src/branding/test/ico.test.mjs`, `assets-src/branding/test/icon-render.test.mjs`; `tests/frontend-asset-middleware.test.js`; `tests/frontend-contract-audit.test.js` (every file the pages name exists). `tests/unit/sillybunny-saved-chat-images.test.js` (the three kept files exist, unchanged, and are on no removal list).; `tests/unit/webfonts-format.test.js` (the `.ttf` signature, a licence file per preset, the exact family name with an upright and an italic face, the format against the extension, the `?v=` key) and `tests/webfonts-load.e2e.js` (each preset's faces load in the browser with no font error). `scripts/art/test/` (`npm test --prefix scripts/art`: the icon files and the ICO files derived again from their masters byte for byte); `tests/unit/sillybunny-art-manifest.test.js` (every icon has the size of its grid). |
| Validation | 2026-11-14 (art manifest): the 16 icon masters are byte copies of the shipped icons; `node scripts/art/cli.js derive` changes none of the 26 icon, ICO and logo files, `prove` passes, and a re-encode of the shipped icon PNGs gives their bytes on Windows x64 and on linux-x64 in WSL with sharp 0.35.5. `npm run build:frontend`, `npm run check:frontend-budgets`, JSON parsing, and desktop/mobile login smoke. 2026-10-30 (Adwaita Mono rebuild): cmap, outlines, advances, hinting, metrics and names compared old against new with fontTools, default shaping compared with `hb-shape`; Chromium loads all faces through the e2e above; the coder also loaded them in Firefox 157 and WebKit 27.2 in the Playwright container. 2026-11-05 (logo icons): the preview and the write give the same 26 files (the preview's sha256 list); the 34 icon tool tests pass on Node and Bun; `npm run check:frontend-budgets` passes; fresh Node and Bun boots serve all 18 icon URLs with the written bytes. |
| Rollback path | Restore individual assets or translations without changing persisted data. |
| Last reviewed | 2026-11-18, UI polish sweep (task 13.8b): the files' SHA-256 checked against their releases, the `name`, `fvar` and `OS/2` tables read for all ten files. 2026-11-14, art derive module (icon masters). |
| Owner | UI and localization integrator. |

### `public/script.js` - system avatar
| Field | Value |
| --- | --- |
| File | `public/script.js` |
| Area | Frontend identity and chat message avatars. |
| Divergence reason | SillyBunny must show its own logo as the avatar of `/sys`, tool-call and system messages, where upstream uses `img/five.png`. |
| Target seam | None yet: one constant, and the logo files come from `assets-src/branding/scripts/icons.mjs`. |
| Adapter shape | `export const system_avatar = 'img/sillybunny/logo-64.png';` under one `// SillyBunny:` marker, as a `const`. The Frontend Icon choice is gone: `getSillyBunnyFrontendIconSrc`, `window.SillyBunnyFrontendIcon` and `data-sb-frontend-icon`. No script sets the favicon: the links are static in `index.html` and `login.html`. `system_avatar` is saved as the `force_avatar` of `/sys`, tool-call and system messages, so `img/sillybunny-pixel-logo.png`, `img/sillybunny-pixel-logo-og.png` and `img/sillybunny-badge.png` stay in `public/img/`. `public/scripts/sillybunny-retired-keys.js` removes the retired `sb-frontend-icon` key from browsers. |
| Protecting tests | `tests/__snapshots__/script-export-surface.test.js.snap` (export names). `tests/unit/sillybunny-saved-chat-images.test.js`; `tests/unit/sillybunny-retired-keys.test.js`. |
| Validation | 2026-11-05: root and tests lint, the full unit suite and `npm run check:frontend-budgets` pass. History (`git log -S`): `system_avatar` held `img/five.png`, `img/sillybunny-pixel-logo.png` (v1.0.0 to v1.5.2), then `-og.png` or `img/sillybunny-badge.png` (v1.5.3 on); `img/sillybunny-badge.svg` only between `1179a9f37` and `a3493ff0e`, in no release tag. |
| Rollback path | Set `system_avatar` in `public/script.js` back to upstream's `img/five.png`. `system_avatar` is saved as the `force_avatar` of `/sys`, tool-call and system messages, so messages already saved keep their logo path: keep `img/sillybunny/logo-64.png` and the older `img/sillybunny-pixel-logo.png`, `img/sillybunny-pixel-logo-og.png` and `img/sillybunny-badge.png` in `public/img/`. |
| Last reviewed | 2026-11-05, PR #870. |
| Owner | UI and localization integrator. |

### `public/login.html`, `public/css/login.css`, `public/scripts/login.js` and `public/scripts/a11y.js` - login page
| Field | Value |
| --- | --- |
| File | `public/css/login.css` (self-contained tokens under `body.login` copied from the Libadwaita and Libadwaita Light themes, `prefers-color-scheme` picks the tone; the Alert-tier dialog, the illustration slot, the user grid, fields, buttons, hover, coarse-pointer, reduced-motion and forced-colours rules); `public/login.html` (the `#loginArt` slot, a decorative placeholder registered as `login-both` and hidden from assistive technology; Login and Send as `menu_button_primary`; `#errorMessage` with `role="alert"`, present and empty before the first message; the `login.css` key); `public/scripts/login.js` (each `.userSelect` card is `role="button"`, `tabindex="0"`, with Enter and Space running its click handler, named by its visible text; avatars `alt=""`); `public/scripts/a11y.js` (no list roles on `#userList` and its cards, which overwrote the button role). |
| Area | The login page. |
| Divergence reason | `TODO(copy)` |
| Target seam | `login.css`'s own tokens (the page loads `style.css`, not `sillybunny-theme.css`); the art slot's name follows `createArtPlaceholder()` in `public/scripts/sillybunny-home/art.js`. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 11.2): marked hunks in the four files; every upstream id, field and handler kept. |
| Protecting tests | `tests/login-keyboard.e2e.js`; `tests/unit/login-page.test.js`; `tests/density-tokens-css.test.js`; the `home.login` surface of `tests/audit/surface-audit.e2e.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, `frontend-performance.e2e.js`, `login-keyboard.e2e.js`, the `home.login` audit (5 of 5), and captures at 360x640, 390x844, 844x390 and 1440x900 in both tones and forced colours with no overflow. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 11.2). |
| Owner | `TODO(copy)` |

### `public/style.css`, `public/css/login.css` and `public/login.html` - logo rendering
| Field | Value |
| --- | --- |
| File | `public/style.css` (the `img[src*="img/sillybunny/logo-"]` rule); `public/css/login.css` (the `.logo` rule); `public/login.html` (the favicon block, the `login.css` key and the logo path). |
| Area | Frontend identity and login. |
| Divergence reason | SillyBunny must draw its new logo files without distortion in system-message avatars and on the login page: they need `object-fit: contain` like the old pixel logo, and the vector login logo must not use `image-rendering: pixelated`. The login page also links the new files as favicons. |
| Target seam | None yet: static markup and one CSS rule. |
| Adapter shape | `style.css` gives the new logo files `object-fit: contain` and keeps the old `img[src*="sillybunny-pixel-logo"]` selector in the same rule, so saved narrator avatars look as before. `login.css` no longer sets `image-rendering: pixelated` on `.logo`, because the login logo is a vector. `login.html` carries the favicon block, the `login.css` key (the service worker answers `/css/` stale-while-revalidate; `20261118m` since the 2026-11-18 restyle below) and the logo path, each under a `<!-- SillyBunny: -->` marker. |
| Protecting tests | None dedicated: no test reads the `style.css` selector or the `login.css` rule; `tests/frontend-contract-audit.test.js` only checks that the files the pages name exist. |
| Validation | 2026-11-05: Node and Bun boots serve every icon and logo URL that `index.html`, `login.html` and the manifest name, with the written bytes; the rules and the login page were not looked at in a browser. |
| Rollback path | Remove the logo-file selector from the `object-fit` rule in `public/style.css`, which keeps the old `sillybunny-pixel-logo` selector. Put `image-rendering: pixelated` back on `body.login .logo` in `public/css/login.css`. In `public/login.html`, restore the earlier favicon block and the pixel logo path, and change the `login.css?v=` key so the service worker serves the new rule. No saved data changes, and the older logo files stay in `public/img/` for saved chats. |
| Last reviewed | 2026-11-05, PR #870. |
| Owner | UI and localization integrator. |

### Upstream CSS surfaces and compatibility styling
| Field | Value |
| --- | --- |
| File | Modified upstream-origin files under `public/css/` not named by a narrower active entry. |
| Area | Shell integration, dialogs, tags, extensions, streaming, accessibility, and responsive styling. |
| Divergence reason | SillyBunny adapts upstream surfaces to the fork shell, theme tokens, mobile viewport, and WebKit/accessibility requirements. |
| Target seam | Fork stylesheets and scoped `sb-*`/feature selectors; upstream sheets retain only necessary compatibility overrides. |
| Adapter shape | Keep overrides selector-scoped, token-aware, prefixed for supported WebKit properties, and covered by motion/budget ratchets. |
| Protecting tests | `tests/mobile-css-budgets.test.js`, `tests/ui-motion-css-compliance.test.js`, frontend budgets, and desktop/mobile smoke. |
| Validation | `npm run check:frontend-budgets`, `npm run build:frontend`, focused CSS tests, and WebKit prefix scan. |
| Rollback path | Remove scoped fork overrides per surface while retaining upstream base styles and user CSS. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | UI and mobile shell integrator. |

### Core browser runtime, settings, and templates
| Field | Value |
| --- | --- |
| File | Modified upstream-origin files directly under `public/scripts/`, `public/scripts/templates/`, `public/scripts/macros/`, `public/scripts/slash-commands/`, and `public/scripts/autocomplete/` not named by a narrower active entry. |
| Area | Browser runtime, settings, prompt assembly, macros, commands, chat UI, storage, and templates. |
| Divergence reason | SillyBunny integrates fork shell, Conversation Mode, provider compatibility, accessibility, persistence safeguards, and prompt behavior through existing upstream browser APIs. |
| Target seam | Fork lifecycle modules, `public/scripts/sillybunny-conversation/`, storage utilities, and feature-specific helpers. |
| Adapter shape | Preserve upstream exports and persisted schemas; keep fork behavior behind imports, narrow hooks, templates, or compatibility helpers. |
| Protecting tests | Full browser unit suite, macro E2E suite, Conversation tests, settings/preset tests, and frontend budgets. |
| Validation | `npm run lint`, full unit suite, `npm run build:frontend`, and Chromium E2E validation. |
| Rollback path | Remove feature adapters independently while preserving upstream settings, character, chat, preset, and macro formats. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Browser runtime integrator. |

### Built-in extension adapters
| Field | Value |
| --- | --- |
| File | Modified upstream-origin files under `public/scripts/extensions/` not named by a narrower active entry, including caption, connection manager, expressions, memory, Stable Diffusion, translation, TTS, and vectors. |
| Area | Extension boot, provider integration, settings UI, media, memory, speech, and vector storage. |
| Divergence reason | SillyBunny connects built-in extensions to fork agents, profiles, shell behavior, providers, and Conversation Mode without changing extension manifests or persisted settings incompatibly. |
| Target seam | Feature-local extension helpers and fork-owned integration modules. |
| Adapter shape | Preserve extension IDs, settings keys, provider request contracts, and upstream activation behavior; keep fork hooks narrow. |
| Protecting tests | Extension boot, ICA, connection-profile, TTS, vectors, translation, memory, and image-generation unit coverage plus browser smoke. |
| Validation | Full unit suite, root lint, frontend build/budgets, and release E2E. |
| Rollback path | Disable or remove each integration hook independently while retaining extension settings and manifests. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Extension integrator. |

### Server endpoints and persisted-data adapters
| Field | Value |
| --- | --- |
| File | Modified upstream-origin files under `src/endpoints/` not named by a narrower active entry. |
| Area | Accounts, settings, secrets, chats, groups, characters, media, providers, extensions, presets, tokenizers, and maintenance routes. |
| Divergence reason | SillyBunny adds fork providers, shell/Conversation integrations, hardening, and compatibility behavior while retaining upstream route and storage contracts. |
| Target seam | Endpoint-local helpers, `src/endpoints/conversation-*`, request filters, and provider adapters. |
| Adapter shape | Preserve request/response shapes and upstream on-disk schemas; validate at route boundaries and delegate fork logic to side-effect-free helpers. |
| Protecting tests | Full endpoint/unit suite, request-filter and backup hardening tests, character/settings/provider tests, plus Node/Bun startup smoke. |
| Validation | Full unit suite, root lint, Node syntax checks, Node/Bun server smoke, and release E2E. |
| Rollback path | Revert endpoint adapters by area without rewriting user data or removing migration paths. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Server and data compatibility integrator. |

### Server core, middleware, parsers, and vector backends
| Field | Value |
| --- | --- |
| File | Modified upstream-origin files directly under `src/`, plus `src/middleware/**`, `src/git/**`, `src/png/**`, `src/validator/**`, and `src/vectors/**`, not named by a narrower active entry. |
| Area | Server lifecycle, configuration, auth, plugins, parsing, archives, Git, images, prompt conversion, and vector providers. |
| Divergence reason | SillyBunny adds runtime parity, fork configuration, security checks, card compatibility, plugin behavior, and provider support around upstream server contracts. |
| Target seam | `src/runtime.js`, server lifecycle helpers, path containment, middleware helpers, and provider-specific modules. |
| Adapter shape | Keep startup ordering and public APIs stable; use guarded runtime detection and shared validation/security helpers. |
| Protecting tests | Server supervisor/runtime, path containment, card/parser, prompt converter, request filter, plugin, image, and vector tests. |
| Validation | Full unit suite, root lint, Node syntax checks, Node/Bun initialization and startup smoke. |
| Rollback path | Revert helpers per subsystem while preserving configuration, plugin, character-card, and vector data compatibility. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Server runtime integrator. |

### simple-git named imports
| Field | Value |
| --- | --- |
| File | `plugins.js`, `src/plugin-loader.js`, `src/endpoints/extensions.js`, `src/git/client.js`. |
| Area | Git integration for server plugins, extensions and the git backend client. |
| Divergence reason | SillyBunny must import simple-git by its named `simpleGit` export, because simple-git 4 removes the default export. The named export exists since 3.10, so the change also works on 3.x. |
| Target seam | None; the import statement is the whole divergence. |
| Adapter shape | Each file imports the named `simpleGit` export instead of the default export and keeps its local name: `git` in `plugins.js` and `src/plugin-loader.js`, `simpleGit` in the others. `src/util.js` dropped its `simple-git` import in PR #1031 in favor of direct `execFile('git', ...)` calls. |
| Protecting tests | `tests/plugin-loader.test.js` mocks the named export. `tests/extensions-discover.test.js` loads `src/endpoints/extensions.js` and `src/git/client.js` without mocks. No test loads `plugins.js`. |
| Validation | `npm run lint`, `npm run test:unit --prefix tests -- plugin-loader.test.js connection-state-checker.test.js`, the full `npm run test:unit`. Manual checks on Windows with Bun and Node: extension install with and without a branch, per user and global, then version, branches, switch, update and delete; `plugins.js install` and `update`; server plugin auto-update at startup; server update, auto-stash update and branch switch in a disposable checkout; version info with `GIT_DIR` set in the server environment; an extension install with the `builtin` backend. |
| Rollback path | Restore the default import in each file: `import { default as git, CheckRepoActions } from 'simple-git'` in `plugins.js` and `src/plugin-loader.js`, `import { CheckRepoActions, default as simpleGit } from 'simple-git'` in `src/endpoints/extensions.js`, and `import simpleGit from 'simple-git'` in `src/git/client.js`. simple-git 4 removes the default export, so do this only on simple-git 3. No saved data changes. |
| Last reviewed | 2026-11-26 PR #1031 (`src/util.js` removed from this entry). |
| Owner | Server runtime integrator. |

### Startup build cache, memoized version info, and Node V8 compile cache
| Field | Value |
| --- | --- |
| File | `server.js`, `src/server-main.js`, `src/util.js`, `webpack.config.js`, `src/middleware/webpack-serve.js`, `start.sh`, `Start.bat`, `Start-Node.bat`. |
| Area | Backend startup latency, lazy webpack bundle build, git version lookup, in-memory LRU caching, HTTP keep-alive timeouts, and Node V8 compile cache. |
| Divergence reason | Upstream eagerly imports webpack and spawns up to six sequential `simple-git`/`command-exists` processes on every cold boot and `getVersion()` call, and leaves Node V8 bytecode caching disabled. SillyBunny defers webpack to cache misses, memoizes git metadata with stat fingerprinting, upgrades `MemoryLimitedMap` to O(1) LRU, and enables Node V8 compile caching across launchers. |
| Target seam | `src/node-compile-cache.js` for Node V8 compile cache enable/flush; `webpack.config.js` and `src/middleware/webpack-serve.js` for lazy webpack loading and the Android in-process minimizer; `src/util.js` for memoized `getVersion()` and `MemoryLimitedMap` O(1) LRU. |
| Adapter shape | `server.js` invokes `enableNodeCompileCache()` before dynamic-importing `src/server-supervisor.js`. `src/server-main.js` calls `flushNodeCompileCache()` after listen, applies `headersTimeout = 66_000` / `keepAliveTimeout = 65_000`, caches `sessionTimeout` inside the Bun middleware setup, and caches `shouldServeFrontendAssets()`. `src/middleware/webpack-serve.js` fast-paths `req.path !== '/lib.js'` and dynamic-imports `webpack` only on bundle cache misses. `webpack.config.js` reads package versions from JSON, memoizes cache metadata per process, sets `cache: false`, runs the minimizer in-process (`parallel: false`) on Android APK and Termux and keeps the plugin default elsewhere, for both `minimizer-webpack-plugin` and `terser-webpack-plugin`. `src/util.js` memoizes `getVersion()` with `.git/HEAD`/worktree/reftable stat fingerprinting, <=2 parallel `git` calls (`--no-show-signature`) that run without `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and `GIT_COMMON_DIR` from the environment, 30s TTL, and generation-guarded `invalidateVersionCache()`, upgrades `MemoryLimitedMap` to O(1) `Map`-ordered LRU, and re-exports the compile-cache helpers. `start.sh`, `Start.bat`, and `Start-Node.bat` export default `NODE_COMPILE_CACHE`. On POSIX, `start.sh` and `enableNodeCompileCache()` use a `NODE_COMPILE_CACHE` from the environment only when the current user owns the directory and group and others cannot write to it; otherwise they use the default directory, which they create with mode `0700`. Windows skips this check. |
| Protecting tests | `tests/perf-startup-webpack-version.test.js`, `tests/prompt-caching.test.js`, `tests/util-pure.test.js`, `tests/util.test.js`, `tests/frontend-assets.test.js`, `tests/sillybunny-launcher-smol.test.js`, `tests/thumbnails-endpoint.test.js`. |
| Validation | 2026-11-26 (PR #1031): `npm run lint`, `npm run lint --prefix tests`, Jest unit suites (`perf-startup-webpack-version.test.js`, `prompt-caching.test.js`, `util-pure.test.js`, `util.test.js`, `util-fs.test.js`, `frontend-assets.test.js`, `sillybunny-launcher-smol.test.js`, `thumbnails-endpoint.test.js`, `check-copy-placeholders.test.js`), CRLF/LF audit, and Bun 1.4.4 / Node 24.22.1 smoke checks. |
| Rollback path | Revert the marked hunks in `server.js`, `src/server-main.js`, `src/util.js`, `webpack.config.js`, `src/middleware/webpack-serve.js`, `start.sh`, `Start.bat`, and `Start-Node.bat`, delete `src/node-compile-cache.js` and `tests/perf-startup-webpack-version.test.js`, and restore eager `webpack` / `simple-git` calls. No user data changes; the `node_modules/.cache/sillybunny-v8` compile cache is regenerable and safe to delete. |
| Last reviewed | 2026-11-26 PR #1031. |
| Owner | Server runtime integrator. |

### simple-git environment in the Android app
| Field | Value |
| --- | --- |
| File | `plugins.js`, `src/plugin-loader.js`, `src/endpoints/extensions.js`, `src/git/client.js`. |
| Area | Git integration for server plugin updates, extensions and the git backend client in the Android app. |
| Divergence reason | The Android app gives git its paths, CA bundle and identity only through `GIT_*` environment variables, and simple-git 4 removes every inherited `GIT_*` variable that `allowEnvironment` does not name. Without them, git in the app cannot find its helpers or verify https, and commits and stashes have no identity, so Server Tools, extension and server plugin updates fail. |
| Target seam | `getAndroidAppGitOptions()` in `src/android-app-gate.js`. |
| Adapter shape | Each file imports `getAndroidAppGitOptions()` and passes its result to simple-git: spread into `OPTIONS` in `src/endpoints/extensions.js`, as the second argument of `git()` in `updatePlugins()` in `src/plugin-loader.js` and `plugins.js`, and as the argument of `simpleGit()` in the `SimpleGitClient` constructor in `src/git/client.js`. Outside the Android app it returns an empty object, so these calls keep simple-git's environment guard as upstream does. |
| Protecting tests | `tests/android-app-git-environment.test.js` checks the `allowEnvironment` option at each simple-git call site in `src/endpoints/extensions.js`, `src/plugin-loader.js`, `src/git/client.js`, and `src/endpoints/server-admin.js`, in and outside app mode. `tests/android-app-gate.test.js` checks with the real simple-git and git that the inherited git variables reach git only in app mode. |
| Validation | `npm run test:unit --prefix tests -- android-app-gate.test.js android-app-git-environment.test.js plugin-loader.test.js extensions-discover.test.js extensions-bundled-third-party.test.js server-admin-android-gate.test.js`, `node --check plugins.js`, `npx eslint` on the changed files. Not run in the Android app. |
| Rollback path | Remove the `getAndroidAppGitOptions` import and its use in each file: `git(pluginPath)` in `plugins.js` and `src/plugin-loader.js`, `Object.freeze({ timeout: { block: 5 * 60 * 1000 } })` in `src/endpoints/extensions.js` and `simpleGit()` in `src/git/client.js`. In the Android app, git then loses its exec path, CA bundle and identity again, so its fetches, clones and pulls over https fail there. No saved data changes. |
| Last reviewed | 2026-11-29 PR #918 Android APK (`plugins.js` added; `src/util.js` removed after `getVersion()` switched to `execFile` in PR #1031). |
| Owner | Runtime and release integrator. |

### Upstream test harness and dependency metadata
| Field | Value |
| --- | --- |
| File | Modified upstream-origin files under `tests/`, including frontend macro E2E fixtures, Jest/Playwright configuration, package metadata, request-filter utilities, and inherited smoke tests. |
| Area | Test infrastructure and release validation. |
| Divergence reason | SillyBunny extends inherited coverage for fork routes, direct-app/account-login startup, Node/Bun parity, frontend behavior, and release browser validation. |
| Target seam | `tests/` helpers and configuration only. |
| Adapter shape | Preserve upstream test semantics where applicable; parameterize base URLs and startup modes rather than hardcoding local state. |
| Protecting tests | The full Jest and Playwright suites themselves. |
| Validation | `npm run test:unit`, focused changed-test lint, and serial Chromium E2E. |
| Rollback path | Revert fork fixtures/config independently from production code, retaining tests that protect shipped compatibility. |
| Last reviewed | 2026-07-28 pre-release audit. |
| Owner | Test and release integrator. |

### Data Bank Window redesign
| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js`; `public/scripts/extensions/attachments/manager.html`; `public/scripts/extensions/attachments/style.css`. |
| Area | Data Bank attachment manager presentation and row actions. |
| Divergence reason | Upstream shows the Data Bank as a popup with its own toolbar and fixed layout. SillyBunny frames the same manager as a Window with shared search, sort and row menus, while the original controls, IDs and drop target stay in place. |
| Target seam | `public/scripts/sillybunny-editor/adapters/data-bank-dialog.js`. |
| Adapter shape | Keep source inputs, attachment IDs, scopes, render functions, existing action nodes and callbacks; frame the manager as a Window, forward shared menu actions to the original controls, and retain the `.popup` drop target. `chats.js` calls `frameDataBankManager()` in `onOpening`, and starts `loadDataBankStyles()` (the entity list sheet, which styles the rows) when `openAttachmentManager()` begins and awaits it before `callGenericPopup()`, because the rows are built before the Window exists; a failed load still opens the manager. Since 2026-11-16 (UI polish sweep, task 6.5b) rows take the shared entity-row classes on the upstream nodes and Bulk Edit is the shared selection mode, whose actions click the hidden `.bulkAction*` buttons; `attachments/style.css` adds a scoped `.sb-data-bank-window [hidden]` rule, because the Data Bank is a popup outside the dialog host's `[hidden]` rule. |
| Protecting tests | `tests/window-dialogs.e2e.js` covers search, sort, coarse-pointer Close, keyboard/bulk behavior, `.popup` drop, and every row overflow action; `tests/dialog-opening-layout.e2e.js` covers the opening size; `tests/unit/data-bank-dialog-adapter.test.js` covers source validation, sort forwarding, action forwarding, keyboard activation and the sheet loader; regression suites: `tests/tag-manager.e2e.js`, `tests/character-folders.e2e.js`, `tests/sillybunny-overlays.e2e.js`, `tests/sillybunny-dialog-frame.e2e.js`, `tests/sillybunny-dialog-tiers.e2e.js`, `tests/popup-scroll.e2e.js`; `tests/utility-dialog-first-paint.e2e.js`. `tests/unit/data-bank-dialog-adapter.test.js` (Bulk Edit through the selection mode). |
| Validation | 2026-10-25: Chromium verification on port 4460 passed the requested 180-test E2E matrix twice, 442 unit suites (6682 passed, 2 skipped), root/tests lint with no errors, `git diff --check`, and the frontend budget at 1017.7 KiB blocking CSS. Final screenshots inspected for Data Bank main/bulk at 1440×900 and 390×844 plus Tag Manager search-open at both sizes. Attachment stylesheet reduced from 418 to 255 lines. 2026-11-04: `tests/window-dialogs.e2e.js` and the Data Bank check in `tests/dialog-opening-layout.e2e.js` pass in Chromium at 1440×900 and 390×844. 2026-11-16: lint, the full unit run, the related e2e specs, parity, axe and registry smoke of `list.databank`. |
| Rollback path | In `public/scripts/chats.js`, remove the `frameDataBankManager()`, `decorateDataBankRow()` and `loadDataBankStyles()` calls and their import. Revert the marked hunks in `public/scripts/extensions/attachments/manager.html` and `style.css`. Then drop `tests/unit/data-bank-dialog-adapter.test.js` and the Data Bank cases in `tests/window-dialogs.e2e.js`. |
| Last reviewed | 2026-11-28, PR #1033 (the Window waits for the entity list sheet). |
| Owner | UI overhaul integrator. |

### `public/scripts/keyboard.js` - Enter on native controls

| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` |
| Area | Keyboard activation of `.interactable` controls. |
| Divergence reason | Upstream turns Enter on any `.interactable` into a synthetic `click()`. Upstream's `.menu_button` controls are `<div>` elements, so that is their only activation. SillyBunny renders many of them as real `<button>` elements, which already click on Enter, so one press ran the handler twice and the second click landed on whatever took focus after the first. |
| Target seam | `handleGlobalKeyDown()` in `public/scripts/keyboard.js`. |
| Adapter shape | One early return, under one `// SillyBunny:` marker, skips the synthetic click when the focused element is a native `button`, `summary`, `a[href]`, or a button, submit, reset or image `input`. Every other `.interactable` element, including checkboxes and radios, keeps the upstream synthetic click. |
| Protecting tests | `tests/unit/sillybunny-keyboard-enter.test.js`; `tests/dialogs-accessibility.e2e.js` (Enter on a real button activates once, Change Password opens one popup, the Clear cookies alert stays open, and `#options_button` still activates once); `tests/native-dialog-replacements.e2e.js`. |
| Validation | 2026-10-28: full Jest suite 454 suites, 6,902 tests passed, 2 skipped; `dialogs-accessibility` 112/112 on Chromium; root and tests lint pass. |
| Rollback path | Delete the marked early return in `handleGlobalKeyDown()`. Then a native button that also carries `.interactable` activates twice on Enter again, so first remove `.interactable` from the SillyBunny `<button>` controls that have it, or keep the return. Drop `tests/unit/sillybunny-keyboard-enter.test.js` and the Enter tests in `tests/dialogs-accessibility.e2e.js`. |
| Last reviewed | 2026-10-28, PR #870 (marker and unit tests checked). |
| Owner | UI overhaul integrator. |

### `public/style.css` - Home stylesheet import
| Field | Value |
| --- | --- |
| File | `public/style.css` |
| Area | Home state, Home layout and shell width. |
| Divergence reason | SillyBunny must load all Home styles from `sillybunny-home.css` in place of upstream's `welcome.css`, because its Home screen has its own state, shell width, art panels and Recent Chats layout. The `welcome.css` file stays on disk, unreferenced. |
| Target seam | `public/css/sillybunny-home.css` (all Home rules: the Home state, the Home shell width (`min(max(1120px, var(--sheldWidth)), 100dvw - 32px)`; the top bar keeps its chat width while Home is shown, so its controls do not move between Home and a chat), the bottom gap matching the Roleplay composer, the one-column layout, Recent Chats, two rules carried from `welcome.css`: `#chat .mes[type="assistant_message"] .mes_button` and `.welcomeForkNotice*`, the art panels: `.sbArtPanel` with its `--sb-art-backdrop` lavender, the banner fade and `[data-sb-art-fit='smooth']`, and the hero, `.sbHomeHeroArt`, an `.sbArtPanel` around the picture that its script sizes to the band less the panel's padding at a whole step and draws smooth only when shrunk; the panel keeps the normal container padding at every width); `public/scripts/sillybunny-home-state.js` (`#sheld[data-sb-home='on']`, derived from a `.welcomePanel` in `#chat` while Conversation mode is off). |
| Adapter shape | The `welcome.css` import is replaced by one `@import url(css/sillybunny-home.css?v=…)` line under one `/* SillyBunny: */` marker; `public/css/welcome.css` stays on disk, unreferenced. A change to `style.css` needs a new `style.css?v=` key at both `public/index.html` call sites (the preload and the stylesheet link), as the `index.html` boot-assets entry describes. |
| Protecting tests | `tests/unit/sillybunny-home-state.test.js`; `tests/home-state.e2e.js` (composer hidden and `#chat` filling the shell on Home at 1440×900 and 390×844, composer back in a chat, Conversation over Home, Ctrl+O, mobile chat bar and side-panel sheet on Home); `tests/home-state.e2e.js` (every top-bar control has the same box on Home and in a chat at 1440×900, 1744×1000 and 390×844, also on every frame of the transition back); `tests/home-layout.e2e.js` (Home shell width with Page Width and the panel fill, one column at every width, header alignment, tile row, assistant card footers, display modes, bottom gap); `tests/unit/sillybunny-home-stylesheet-guard.test.js`; `tests/unit/side-panel.test.js`; `tests/side-panel-engine.e2e.js`; `tests/art-panels.e2e.js`, `tests/art-pixel-evenness.e2e.js`, `tests/unit/sillybunny-home-art-layout.test.js`, `tests/unit/sillybunny-home-pixel-art.test.js` (the art panels); `tests/home-hero-art.e2e.js` (the hero's step at each band width and screen scale, day and night, a resize and a Compact round trip); `tests/home-layout.e2e.js` (tile lines shown in full, one tile height); `tests/unit/sillybunny-home-hero-band.test.js` (the 414px limit against the art width); `tests/art-panels.e2e.js` (the hero's backdrop and forced colours). |
| Validation | 2026-11-11 (finished Getting Started): `sillybunny-home.css?v=20261110b` in `public/style.css` and `style.css?v=20261110c` at both `index.html` call sites, because the finished tile's check colour is a new Home rule; `getting-started` (the "once every step is resolved" group), `home-layout`, `home-windows` and `welcome-startup` pass at the full matrix (1,055 tests, 2 servers). 2026-11-05 (hero and Welcome motion frames listed): the day hero is 384 art px wide, so phones draw it at a smaller whole step (256 CSS px at 3x, 192 at 2x) and 1x screens below a 466 px container draw it smooth; the narrow-phone padding rules are removed (Q257); `style.css?v=20261106d` at both `index.html` call sites and `sillybunny-home.css?v=20261106d`; lint, unit and budgets pass; `home-hero-art`, `art-motion`, `art-motion-frames`, `art-panels`, layered `art-pixel-evenness` and `home-layout` (quick matrix) pass in Chromium, and the layered cases and the motion specs in the WebKit container. 2026-11-05 (logo): the Home header shows the logo (`.sbHomeLogo`, in the 32px box of the stand-in it replaces); `style.css?v=20261106c` at both `index.html` call sites and `sillybunny-home.css?v=20261106c`; lint, unit and budgets pass; `home-layout` passes at the quick matrix and its header geometry tests at the full matrix in Chromium. 2026-11-05 (hero panel): reviews `ses_e5a2400ecffeKGWLNkLTFigm0L` and `ses_e59a09e16ffeFoVHJm9hifB3LH`; `style.css?v=20261105b` at both `index.html` call sites and `sillybunny-home.css?v=20261105b`; lint, unit and budgets pass; `home-hero-art`, `art-panels`, `art-pixel-evenness` and `home-layout` pass at the full matrix in Chromium. 2026-11-04 (written copy): `style.css?v=20261104h` at both `index.html` call sites and `sillybunny-home.css?v=20261104h`; the Home tile line clamp and the dead `[data-sb-copy-placeholder]` rule removed; unit, lint and budgets pass; e2e `home-layout`, `getting-started`, `bundled-extras`, `welcome-startup`, `help-shortcuts`, `home-assistants` 862 passed. 2026-11-04 (pixel-art hero): `style.css?v=20261104g` at both `index.html` call sites and `sillybunny-home.css?v=20261104g`; `home-hero-art`, `art-pixel-evenness` and `home-layout` pass in the sharded e2e run with the checks below. 2026-11-04 (art panels): reviews `ses_e5d4d2648ffexdnEL68oSOIfWb` and `ses_e5b75f68bffeKDcn6rw22524wF`; `style.css?v=20261104e` at both `index.html` call sites and `sillybunny-home.css?v=20261104e`; root and tests lint pass; unit 9,033 passed (one failure that needs a checkout inside the server directory); `npm run check:frontend-budgets` passes; sharded e2e of `art-panels`, `art-pixel-evenness`, `welcome-transitions`, `welcome-slide-restyles`, `home-windows`, `home-layout`, `dialogs-accessibility` and `home-assistants`, 1,565 passed; of the 3 failures, two were the Update Available alert surface still expecting `TODO(copy)` after its wording landed (its expectation is fixed in the next commit), and one, `home-assistants` "a second New Chat is a second fresh branch", passed 6 of 6 on fresh data roots with and without these changes. 2026-11-01 (top bar keeps its chat width): `home-state` 23, `topbar-upgrade` 6, `side-panel-adapters` 23, `home-layout` Home shell width group 32; `style.css?v=` moved to `20261101a` at both `index.html` call sites, which the two commits before it had missed. 2026-10-29: root and tests lint pass; unit 462 suites, 7,041 passed, 2 skipped; Chromium e2e of the Home, side-panel, splash and utility-dialog specs (248 passed; the one failure was a test race, fixed and then 30 of 30 under load); foundation Chromium 71 passed, 33 skipped; `npm run check:frontend-budgets` passes (blocking stylesheets 1,048,492 of 1,048,576 bytes). |
| Rollback path | Put the upstream `welcome.css` import back in `public/style.css` in place of the `sillybunny-home.css` import, and change the `style.css?v=` key at both `public/index.html` call sites. `public/css/welcome.css` is still on disk. Revert it together with the Home skeleton adapter, because only `sillybunny-home.css` styles the Home markup. No saved data changes. |
| Last reviewed | 2026-11-11, Home finished Getting Started tile; 2026-11-05, PR #870 (hero motion; padding rules removed). |
| Owner | UI overhaul integrator. |

### `public/scripts/welcome-screen.js` - Home recent chats that failed to load
| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js` (`getRecentChats()` takes an `onRequestFailed` callback; `openWelcomeScreen()` and `sendWelcomePanel()` pass `failed` to the template and `retryRecentChats` to `mountHome()`; the `sillybunnyHome.html` key). |
| Area | Home's Recent Chats: a failed request is told from an empty list. |
| Divergence reason | `TODO(copy)` |
| Target seam | `mountHome()` in `public/scripts/sillybunny-home/mount.js`, which shows the error status page (`status.home.recent-failed`) with Try Again; `public/scripts/templates/sillybunnyHome.html`. |
| Adapter shape | Since 2026-11-18 (UI polish sweep, task 11.1a, F-075): marked hunks; upstream's request and its empty result are unchanged, and `failed` is set only when the request failed and no chat is listed. |
| Protecting tests | `tests/home-layout.e2e.js` (the failed state); `tests/home-windows.e2e.js`; the `status.home.recent-failed` surface of `tests/audit/surface-audit.e2e.js`. |
| Validation | 2026-11-18: root and tests lint, the full unit run, budgets, contracts and design rules, the coder's related run (1,799 tests, `frontend-performance` included), the home family audit (16 of 16), and the merge's related run (`e2e-related --since fa089f1fb`). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 11.1a). |
| Owner | `TODO(copy)` |

### `public/scripts/welcome-screen.js` - Home skeleton adapter and mode switcher resume
| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js` |
| Area | Home (template, Recent Chats, display modes) and the top-bar mode switcher. |
| Divergence reason | SillyBunny must render its own Home screen from a fork template and the `sillybunny-home/` modules, with a hero, Full, Compact and List Only display modes, assistant cards and Recent Chats as a boxed list, while `welcome-screen.js` only mounts it and keeps upstream's Recent Chats behaviour. The top-bar mode switcher must also resume the newest Roleplay chat from Home, ignoring pins. |
| Target seam | `public/scripts/sillybunny-home/` (`mount.js` mounts the header row, the art-led band, the tile row (`tiles-view.js`), the assistant cards (`assistants-view.js`, with `footer-fit.js` deciding whether the footer labels fit), the header row (`header-fit.js` moves the version below the centred title when it would touch the main menu button), the main menu and the Recent Chats status pages; `menu.js` builds the main, Recent Chats row and Assistant menus; `modes.js` decides the regions per display mode; `focus.js` restores focus after a re-render; `recent-chat.js` resolves a row's chat identity; `windows.js` opens the Help, About, Shortcuts, Welcome, Getting Started (`getting-started-window.js`) and Bundled Extras (`bundled-extras-window.js`) windows on first use; `step-rows.js` builds the Getting Started step rows shared with the welcome dialog; `getting-started-boot.js` registers the Getting Started listeners once per app session, `getting-started-signals.js` decides when a step is done, `getting-started-storage.js` reads and writes the accountStorage key `WelcomePage_GettingStarted`, `getting-started-toast.js` shows the completion toast and `bundled-cards.js` lists the cards that ship with SillyBunny; `assistant-registry.js` lists the bundled assistants, their account keys and how each one is brought in, `assistant-pointer-migration.js` moves the Welcome Page Assistant pointer to Reisen once her card exists; `assistant-cards.js` decides which assistant cards Home shows and in which state, `assistant-actions.js` which chat a card control opens, and `assistant-chat.js` opens it through the app; `assistant-picker.js` opens the Choose Assistant window for the third card, listing the library's characters other than Reisen and Tewi and building its rows in growing chunks; `managed-content.js` reads the managed-content status and lists the Restore and Update offers (`describeOffers`), `managed-status.js` keeps the last status and drops answers older than the newest request, `assistant-managed-actions.js` and `assistant-managed-app.js` run Restore, Update and Keep Mine through the managed-content routes, `assistants-refresh.js` re-mounts the cards when the offers change and no menu or dialog is open, and `managed-update-alert.js` asks Update or Keep Mine); the fork-owned template `public/scripts/templates/sillybunnyHome.html`; `public/scripts/sillybunny-chat-mode-memory.js` and the switcher in `public/scripts/sillybunny-tabs.js` for the resume. |
| Adapter shape | Under `// SillyBunny:` markers: the import of `sillybunny-home/`; the template path and its `?v=` key; `getWelcomePanelMode()` / `setWelcomePanelMode()` and the slimmed `buildWelcomeTemplateData()`; one `mountHome()` call after the template renders (it stops the panel's observers and subscriptions through `sillybunny-home/panel-lifetime.js`); a re-check after the template `await` that no chat opened meanwhile; in-place re-render (`openWelcomeScreen({ force: true })` removes only non-panel children); the row's pin plus a Chat Menu (Rename, Delete) through `resolveRecentChatTarget()`; focus capture and restore around `refreshWelcomeScreen()`; and `resumeLatestRoleplayChat({ canOpen })` for the switcher. The SillyBunny tour, handbook, Launchpad deck, starter pack, hero action grid and Temporary Chat button were removed, which shrank the file from about 2,700 to about 1,700 lines. Upstream Recent Chats behaviour stays. The bundled-assistant plumbing stays, with its per-assistant configuration read from the registry: `getBundledAssistantConfig()` and `getDefaultAssistantConfig()` resolve through it (an unknown id means the default assistant, which is Reisen with or without her card); `findBundledAssistantCharacter()` only looks a card up and `isBundledAssistantCharacter()` matches it by avatar, because the server seeds Reisen and Tewi and the browser never creates a card, and no startup check or listener reads or writes the account keys of an assistant that is not in the registry, so a Nahida card and keys from an earlier version stay as they were; after the startup checks, `migrateAssistantPointer()` runs; Home's assistant cards: `getAssistantLibrary()` answers the cards model from the loaded characters and the account's deletion marks, and lists the library's characters (`listCharacters`); the assistant cards and the picker take their thumbnails from `getMobileThumbnailUrl()` at every viewport, because a card shows them in a 128px box and the desktop preset's full-size PNGs are about 45 times larger (the added import name, marked, and the `getThumbnailUrl` line inside the marked assistants block of the `mountHome()` call); `refreshCharacterAvatarCache()` also refreshes the cached file of that preset and gives a picture that has it a new source on the same preset, so an Update or a Restore does not put the full-size file back on a card (four marked places: the `mobileThumbnailUrl` constant, the `fetch` of it with `cache: 'reload'`, the `cacheBustedMobileThumbnailUrl` constant, and the `img.src` line that picks between the two busted URLs; the desktop refresh around them is unchanged); a Recent Chats row takes `char_thumbnail` from `getMobileThumbnailUrl()` at every viewport, because a row shows it in a 44px box (one marked line in `getRecentChats()`; the `system_avatar` fallback is unchanged, and the collage of a group row stays on the shared `getGroupAvatar()` in `group-chats.js`, which is not changed here); one `createAppAssistantActions()` set is shared by every render, so a double click is dropped across a re-render; `sendWelcomePanel()` reads the managed-content status in parallel with the template, waits for a first answer only for a short cap and otherwise reuses the last status, passes `assistants: { getCards, getPickerEntries, setPointer, actions, getThumbnailUrl }` with the Restore and Update offers and actions to `mountHome()`, and keeps the cards current through the `{ remountAssistants }` handle that `mountHome()` returns (`keepCardsCurrent`); `showManagedChange()` clears a card's deleted mark after a Restore and renders Home again; `managedAssistants` holds the status client; the exported `setAssistantPointer()` writes or clears the Welcome Page Assistant pointer, refusing an avatar that is not in the library, and renders Home again; `chooseHomeAssistant()` calls it for the third card, the picker and the character list's Set as assistant (`assignCharacterAsAssistant()`), and reports a failure with the written toast (`reportAssistantFailure()` from `sillybunny-home/assistant-chat.js`) instead of leaving it unhandled; `openRecentConversationChat()` takes `{ enable }` so a card can open a fresh Conversation for a character without Conversation Mode. A Bunny Guide card that a user still has is an ordinary character; `bundled-cards.js` keeps its file name as a literal so Getting Started does not count it as the user's own. One-line `// SillyBunny:` markers sit at `getPermanentAssistantAvatar`, `openPermanentAssistantChat` and `assignCharacterAsAssistant`. |
| Protecting tests | `tests/unit/sillybunny-home-modes.test.js`; `tests/unit/sillybunny-home-menu.test.js`; `tests/unit/sillybunny-home-focus.test.js`; `tests/unit/sillybunny-home-recent-chat.test.js`; `tests/unit/sillybunny-home-tiles.test.js`; `tests/unit/sillybunny-home-footer-fit.test.js`; `tests/unit/sillybunny-home-header-fit.test.js`; `tests/unit/sillybunny-home-panel-lifetime.test.js`; `tests/unit/sillybunny-home-mount-lifetime.test.js`; `tests/home-observers.e2e.js` (the observers of a Home panel stop when a chat opens, are kept while Conversation covers it, and follow a resize after Conversation closes); `tests/unit/sillybunny-home-stylesheet-guard.test.js` (nothing loads `welcome.css`); `tests/unit/sillybunny-home-step-rows.test.js`; `tests/unit/sillybunny-home-windows.test.js`; `tests/home-windows.e2e.js` (Getting Started and Bundled Extras windows, focus return after a re-render); `tests/unit/sillybunny-home-getting-started.test.js`; `tests/unit/sillybunny-getting-started.test.js` (storage, signals, hidden rules, toast plan); `tests/getting-started.e2e.js` (signals from real events, persistence across a reload, fresh install and existing account, toast and Show Me); `tests/unit/sillybunny-home-shell-targets.test.js`; `tests/unit/sillybunny-assistant-registry.test.js`; `tests/unit/sillybunny-assistant-pointer-migration.test.js`; `tests/bundled-assistants.e2e.js` (registry resolution, startup without Reisen, pointer migration and invalidation; a fresh install without Nahida, and an earlier Nahida card and its three keys left untouched by startup, renames and deletions); `tests/unit/sillybunny-assistant-cards.test.js`; `tests/unit/sillybunny-assistant-actions.test.js`; `tests/unit/sillybunny-assistant-chat.test.js`; `tests/unit/sillybunny-assistants-view.test.js`; `tests/unit/sillybunny-assistant-picker.test.js` (entries, sort and tiebreak, first activation wins, chunked rows, late rows filtered); `tests/home-assistants.e2e.js` (card states and art size after a window opens, New Chat, Temporary Chat, New Chat in a mode, Conversation branch, failure toast, double activation, the third card's Choose Assistant, Choose Another Assistant… and Remove Assistant, the character list re-rendered and the failure toast after Set as assistant, equal card heights in full and Compact); `tests/unit/sillybunny-home-managed-content.test.js`; `tests/unit/sillybunny-home-managed-status.test.js`; `tests/unit/sillybunny-assistant-managed-actions.test.js`; `tests/unit/sillybunny-assistants-refresh.test.js`; `tests/unit/sillybunny-managed-update-alert.test.js`; `tests/managed-updates.e2e.js` (Restore button on a deleted or missing card, Update Available and its alert, Keep Mine, the update toast, a slow, hung or failing status, re-mounts held while a menu or dialog is open, focus kept); `tests/dialogs-accessibility.e2e.js` (the update alert surface and the Restore block); `tests/unit/sillybunny-bundled-extras.test.js`; `tests/home-layout.e2e.js`; `tests/unit/sillybunny-chat-mode-memory.test.js`; `tests/home-mode-memory.e2e.js`; `tests/conversation-mode-scoped-profile.test.js` (Conversation suppression strings); `tests/utility-dialogs.e2e.js` (Recent Chats Settings); `tests/unit/character-import-operation.test.js`. `tests/unit/sillybunny-retired-keys.test.js`. |
| Validation | 2026-11-10 (small Recent Chats thumbnails): the picture of each row is the mobile preset at 1440 and 390, and no row is ever given a desktop URL (`home-assistants`, with a bundled assistant and a library character); an Update gives a row picture a new source on the preset (`managed-updates`, and it is red when `refreshCharacterAvatarCache()` rebuilds every match as the full-size file); both tests fail 4 of 4 before the change; real files from a fresh data root: Reisen 1,391,637 B against 30,563 B, Seraphina 2,093,971 B (PNG) against 40,067 B (JPEG). 2026-11-10 (small card thumbnails): the cards and the picker request the mobile preset at 1440 and 390 (`home-assistants`), and an Update refreshes that file and keeps the pictures on it (`managed-updates`, 4 of 4 red with the wiring alone); real files from a fresh data root: Reisen 1,391,637 B (864×1280 PNG) against 30,563 B (320×480 JPEG), Tewi 1,209,554 B against 27,517 B; unit, lint and budgets pass; `home-assistants`, `home-layout` and `home-offline-link` at the full matrix. 2026-11-10 (card thumbnails): the phone asks for the mobile preset and the desktop for the desktop one (`home-assistants`, the thumbnails group, red on the phone before the change); full unit suite, root and tests lint and budgets pass; `home-assistants`, `home-layout` and `home-offline-link` at the full matrix (847 passed). 2026-11-05 (logo): template key `20261106a`; the template's `logo-32` stand-in is an `<img>` of the logo with `srcset` (`logo-32.png` 1x, `logo-64.png` 2x, `logo.svg` 3x); `home-layout` passes at the quick matrix (221) and its header geometry tests at the full matrix (128), including the file chosen at screen scales 1, 2 and 3. 2026-11-05 (legacy removal): a full-matrix e2e of 19 specs on the stack (479 tests, 2 servers) had 48 failures, of which 45 fail the same way on the base (`splash` 10, `getting-started` 6, `sillybunny-settings-consistency` 1, `sheet-swipe` 28) and 3 are timing flakes that fail on both trees; the phone config on 8 specs passed 165 of 168, the 3 failures also failing on the base; Node and Bun upgrade boots leave all 40 files of `characters/`, `OpenAI Settings/` and `worlds/` byte-identical, with the Guide card and both Pura presets still there, and a fresh root seeds Reisen, Tewi and Seraphina and no Guide or Pura preset. 2026-11-05 (written wording from the live review): the template key is `20261105b`; lint, the welcome, help and art-intro unit suites, and the full matrix of `home-layout` (554), `home-windows` and `welcome-startup` (301) pass. 2026-11-02 (Update Available and Restore): reviews `ses_e69c3be20ffeQT0p45RNq9jHnp` (two rounds, mutation checks: unit and e2e mutants killed, the stale-status guard covered after round 1); first paint with a hung status route about 4.4 s against 9.0 s before, steady re-renders never wait; on a scratch checkout, unit 8,685 tests (one environment-only failure), `managed-updates` 82, `home-assistants` 130, `dialogs-accessibility` filtered 68; on the agents' server after the last round, `bundled-assistants`, `home-press` and `managed-updates` 114 passed; root and tests lint pass. 2026-11-02 (Nahida removed): review `ses_e69c3be20ffeQT0p45RNq9jHnp` with mutation checks (registry, Bundled Extras, slot and startup-key mutants killed); on a scratch checkout of HEAD plus the change, `bundled-assistants` 19, `home-assistants` 130, `bundled-extras` 35, `getting-started` 57, `home-windows` 269, `home-layout` 548, `home-press` 13, `home-contrast` 41, `dialogs-accessibility` Bundled Extras and picker 62; unit 813 passed; root and tests lint, `check:frontend-budgets` pass. 2026-11-02 (third assistant card and Choose Assistant): review `ses_e69c3be20ffeQT0p45RNq9jHnp` with mutation checks (unit 10 of 10, e2e 7 of 8 killed; the survivor, the late-rows filter, is killed by the unit test); on a scratch checkout of the commit, `home-assistants` 130, `home-layout` 548, `home-windows` 269 (2 Welcome name failures from an unnamed default persona in the fresh data root), `home-press` 13, `home-contrast` 41, `dialogs-accessibility` picker and menu sheet 44; unit 623 passed; root and tests lint, `check:frontend-budgets` pass. 2026-11-01 (Home assistant cards): review `ses_e6bdd0f01ffeY4maAD47mMHxoC`; on a scratch checkout of the commit, `home-assistants` 52, `bundled-extras` 45, `home-windows` Bundled Extras 38, `home-press` 13, `home-layout` (Compact, Getting Started, Page Width, menu, shell width, assistants) 178, `action-menu-viewport` 17 of 18 (a short-landscape test passed 3 of 3 on rerun); unit 32 suites, 568 passed; lint clean. 2026-11-01 (assistant registry): review `ses_e6bdd0f01ffeY4maAD47mMHxoC` with mutation checks; unit 30 suites, 539 passed; `bundled-assistants` 18; root lint and budgets pass. Earlier (Getting Started signals and persistence; `welcome-screen.js` itself unchanged): root and tests lint pass; unit 486 suites, 7,681 passed, 2 skipped; `npm run check:frontend-budgets` passes; e2e `getting-started` 50, `home-windows` 267, `home-layout --grep "1440\|390x844"` 184, `home-state` 15, `welcome-transitions` 28, `home-contrast` 41, `home-mode-memory` 36, `home-press` 13, `action-menu-viewport` 18. |
| Rollback path | Restore `public/scripts/welcome-screen.js` and its template path from before the Home scaffold, which drops the `sillybunny-home/` import, `mountHome()`, the pin and Chat Menu on Recent Chats rows, the assistant functions and `resumeLatestRoleplayChat()`. Then delete `public/scripts/sillybunny-home/` and `public/scripts/templates/sillybunnyHome.html`, and revert the Home stylesheet import and the mode switcher's call to `resumeLatestRoleplayChat()` in `public/scripts/sillybunny-tabs.js`. The `assistant` account key keeps naming Reisen after the pointer migration, and the other `WelcomePage_*` keys that Home wrote stay stored and unused. |
| Last reviewed | 2026-11-10, Home Recent Chats thumbnails; 2026-11-10, Home card thumbnails; 2026-11-05, PR #870 (logo; template key `20261106a`). |
| Owner | UI overhaul integrator. |

### `public/index.html`, `public/css/loader.css`, `public/style.css` and `public/script.js` - mascot boot splash
| Field | Value |
| --- | --- |
| File | `public/index.html` (`#preloader`, the splash and boot-guard script keys); `public/css/loader.css`; `public/style.css` (the `loader.css` import); `public/script.js` (one boot timing mark in `firstLoadInit()`) |
| Area | Frontend boot and startup splash. |
| Divergence reason | SillyBunny must paint its mascot splash, a pixel-art figure with a flavour line, on the first frame in place of upstream's logo, throbber and message. A classic script chooses the variant and sizes the picture before the module bundle loads, so the first paint already shows the chosen mascot. |
| Target seam | `public/scripts/sillybunny-splash.js` (`window.SillyBunnySplash`: variant from localStorage `sb-splash-character`, one `SPLASH_LINES` pool of four lines for every character with one picked per load, the `ART` table of the three pictures with their sizes in art pixels and `ART_VERSION`, `chooseFit()` sizing all three by the tallest picture at the largest whole step within 42% of the viewport height (step 1 up to 60%, a smooth fraction beyond), a resize and screen-scale watch that stops once the preloader has gone, `.sb-boot-reduced` from localStorage `sb-reduced-motion`, the `sb-boot-inline` mark); `public/scripts/sillybunny-splash-preferences.js` (keeps those two localStorage keys current: the Splash Character choice, mirrored to accountStorage `WelcomePage_SplashCharacter` and copied back after settings load, and the Reduced Motion setting on every settings save); `public/scripts/sillybunny-splash-setting.js` (the Splash Character combo row in Customize → Interface, the first row of the Interface drawer); `public/scripts/sillybunny-boot-marks.js` (the four mark names, `sb-app-ready` at `APP_READY`, `readBootMarks()` for About → Troubleshooting and `scripts/measure-frontend-performance.js`); `sillybunny-boot-guard.js` makes `sb-boot-dismiss` on the first dismissal; the pictures `public/img/sillybunny/splash-{reisen,tewi,both}@native.webp`. `public/scripts/sillybunny-splash-loop.js` plays a variant's idle loop (`<scene>--anim.json`: frames on a timeline, blinks, and drawn call, strike and sigh effects); it is a classic script that `sillybunny-splash.js` injects only for a variant listed in its `LOOP_FILES` table, after the still has loaded, a frame has passed and the browser is idle (`requestIdleCallback`, at most `LOOP_IDLE_LIMIT_MS`), with its own `?v=` from `LOOP_SCRIPT_VERSION`; the manifest and frames take `ART_VERSION` under `/img/`. It follows the Home art player's blink rules, which a test holds equal, and keeps the still under Reduced Motion, a smooth fit, a hidden document or any failure. |
| Adapter shape | `#preloader > .sb-boot-splash` holds `img.sb-boot-mascot[alt=""]` (sized and given its source by the script before the first paint) and a `p.sb-boot-line[role=status]` (a visually hidden "Loading SillyBunny" label, a visually hidden `.sb-boot-line-reader` that holds the whole line, the line typed out in `aria-hidden` per-letter spans inside `.sb-boot-flavour` between four `aria-hidden` pixel sparkles, and `aria-hidden` dots), followed by one classic `<script src="scripts/sillybunny-splash.js?v=…">`, under `<!-- SillyBunny: -->` markers (the splash and boot-guard script keys change with those files); the inline script keeps only the boot-surface pinning. `loader.css` replaces the throbber, logo and message rules with the mascot, line and dots rules under one `/* SillyBunny: */` marker (the mascot is a still drawn `pixelated`, and `.sb-boot-mascot[data-fit='smooth']` draws a fractional fit with `image-rendering: auto`); The finished line is the base style: the letter and sparkle animations only hold them hidden until their turn (a `backwards` fill with `steps(1, end)`), so a rule that removes animations leaves the whole line. `#load-spinner` and the action-loader rules are unchanged. The `loader.css` import carries a `?v=` key (unmarked, like the sibling keyed imports) because the service worker caches `/css/` by URL; `style.css?v=` changes at both `index.html` call sites with it. `loader.css` adds the `.sb-boot-loop` box that the still moves into, the `.sb-boot-loop-layer` frames at the still's art pixels, and the effect SVG, sized to the scene; the star rule is shared with `.sb-boot-effect`. `index.html` gains no script tag. |
| Protecting tests | `tests/unit/sillybunny-splash.test.js` (variant, random reaching all three, the fit: the largest whole step within the share, step 1 up to 60%, the smooth fallback, every variant at the step of the tallest picture; the size and scale watches and their end once the preloader has gone; each picture against the `ART` table; line pool, reduced-motion class, copy attributes, the inline mark); `tests/unit/sillybunny-splash-preferences.test.js`; `tests/unit/sillybunny-splash-setting.test.js`; `tests/unit/sillybunny-boot-marks.test.js`; `tests/unit/sillybunny-about.test.js` (marks in the debug text); `tests/measure-frontend-performance.test.js`; `tests/splash.e2e.js` (boot held open: chosen variant, the picture's size across a table of viewports and screen scales, `pixelated` at a whole step and `auto` when shrunk, animated dots, the loading label, reduced motion without the theme's global rule, boot completes; the reveal hidden before its turn and the whole line and every sparkle after `body.reduced-motion` arrives mid-reveal; one accessible string for the line); `tests/sillybunny-boot-guard.test.js` (recovery panel; `sb-boot-dismiss` once); `tests/topbar-upgrade.e2e.js` (`#preloader` removal); `tests/art-pixel-evenness.e2e.js` (even art pixels on the splash at real screen scales); `tests/splash.e2e.js` also covers the Splash Character row (choice stored, copied back from the account, subtitle marked), the Reduced Motion mirror and the marks in About → Troubleshooting. `tests/unit/sillybunny-splash-loop.test.js` (manifest parsing and plain file names, timelines, the blink rules against `art-motion.js`, idle injection, Reduced Motion, hidden documents, an emptied preloader, cleanup and fail-open); `tests/splash-loop.e2e.js` (whole device pixels, effects inside their box, Reduced Motion, removal).; `tests/splash-loop-frames.e2e.js` (each loop's frame 0 equals its still, decoded and as painted at scales 1, 1.5, 2 and 3; the loop in even blocks at fractional scales; effect boxes inside the picture; Reduced Motion keeps the still and requests no loop; forced colours show one picture) |
| Validation | 2026-11-10 (loop edge): `.sb-boot-loop` clips with `clip-path: inset(-1px)` in place of `overflow: hidden`, so the first loop frame keeps its edge pixels at fractional scales in WebKit; `loader.css?v=20261110a` in `public/style.css` and `style.css?v=20261110b` at both `index.html` call sites; the loop script's comment now says clip, with `LOOP_SCRIPT_VERSION` `20261110a` and `sillybunny-splash.js?v=20261110a` in `index.html`, because the key follows every change of that file; `splash-loop-frames` (first frame at scales 1, 1.1, 1.25, 1.5, 1.75, 2 and 3) and `splash` pass in Chromium and in the WebKit container (except that the phone case of "Splash Character sits in Customize" reads the Interface sheet once while it slides in, and can fail under load). 2026-11-05 (splash loops listed): `LOOP_FILES` lists `splash-reisen--anim.json`, `splash-tewi--anim.json` and `splash-both--anim.json`; the `ART` table is 281×371, 237×317 and 295×362 (the new stills, each its loop's frame 0) under `ART_VERSION` `20261106e`; `sillybunny-splash.js?v=20261106d` in `index.html`; `LOOP_SCRIPT_VERSION` unchanged, because the loop player did not change; lint, unit and budgets pass; `splash` (92), `splash-loop` (37), `splash-loop-frames` (36), `home-hero-art`, `art-motion`, `art-motion-frames`, `art-pixel-evenness`, `home-layout` and `art-panels` pass at the quick matrix in Chromium, and `splash-loop`, `splash-loop-frames`, `art-motion` and `art-motion-frames` in the WebKit container; a cold-load A/B with the real frames (6 pairs per profile, idle injection) put the median change to `sb-app-ready` at +32 ms on desktop, within noise, and +486 ms at 4× CPU throttling, where the main thread does not go idle before the 2 s idle limit, so the loop starts during boot. 2026-11-05 (splash loop player, no loop listed yet): reviews `ses_e58c01b85ffePk13UseF1JdHxo` and its fixes; `sillybunny-splash.js?v=20261105c`, `loader.css?v=20261105c` and `style.css?v=20261105e` at both `index.html` call sites; lint, unit and budgets pass; `splash` and `splash-loop` pass in Chromium and in the WebKit container (except the boot-marks case that fails without this change); a cold-load A/B with fixture loops put eager injection at +139 ms median to `sb-app-ready` on desktop and idle injection within noise. 2026-11-05 (one line pool, typed reveal and sparkles): reviews `ses_e5a2400ecffeKGWLNkLTFigm0L` and `ses_e59a09e16ffeFoVHJm9hifB3LH`; `sillybunny-splash.js?v=20261105b`, `loader.css?v=20261105b` and `style.css?v=20261105c` at both `index.html` call sites; lint, unit and budgets pass; `splash` passes at the full matrix in Chromium, and `splash` and `art-motion` pass in the WebKit container except one boot-marks case that also fails without this change. 2026-11-04 (pixel-art mascot): reviews `ses_e5d4d2648ffexdnEL68oSOIfWb` and `ses_e5b75f68bffeKDcn6rw22524wF`; `sillybunny-splash.js?v=20261104f`, `loader.css?v=20261104f` and `style.css?v=20261104f` at both `index.html` call sites; root and tests lint pass; unit 9,033 passed (one failure that needs a checkout inside the server directory); `npm run check:frontend-budgets` passes; `splash` and `art-pixel-evenness` pass in the sharded e2e run. 2026-11-01 (setting, mirror and marks): root and tests lint pass; 133 unit suites that read these files, 2,396 passed; `splash` 24, `topbar-upgrade` 6, About Troubleshooting 6; budgets unchanged (blocking CSS 1,048,556 B, startup scripts 25 of 26). 2026-10-29: root and tests lint pass; Chromium `splash`, `home-state` and `topbar-upgrade` 35 passed; WebKit `splash.e2e.js` 12 of 12 in the Playwright 1.64.1 container (temporary config, because `playwright.webkit.config.js` covers the dialog specs only); `npm run check:frontend-budgets` passes (blocking stylesheets 1,048,556 of 1,048,576 bytes; 25 of 26 startup scripts). |
| Rollback path | Revert the splash hunks in `public/index.html` (the `#preloader` markup, the `sillybunny-splash.js` tag and the boot-guard key), `public/css/loader.css` and `public/style.css` (the `loader.css` import key), and remove the boot timing mark from `firstLoadInit()` in `public/script.js`. Also remove the Splash Character row (`sillybunny-splash-setting.js`), because it would then change nothing. Saved choices stay stored: `sb-splash-character` and `sb-reduced-motion` in localStorage, and `WelcomePage_SplashCharacter` in account storage. |
| Last reviewed | 2026-11-10, PR #870 (loop edge). |
| Owner | UI overhaul integrator. |

### `public/scripts/backgrounds.js` - Backgrounds tabs with a query string
| Field | Value |
| --- | --- |
| File | `public/scripts/backgrounds.js` |
| Area | Backgrounds panel tabs (Global, Chat) and app boot. |
| Divergence reason | SillyBunny must keep the Backgrounds tabs local when the page URL has a query string. With the `<base>` element set to `/`, the tab links resolve to `/#id`, so jQuery UI treats the tabs as remote and loads a second copy of the app into a tab panel. |
| Target seam | `initBackgrounds()`: the jQuery UI `$('#bg_tabs').tabs()` call. `public/index.html:6` (`<base href="/">`) and the tab markup (`#bg_tabs`, anchors `href="#bg_global_tab"` and `href="#bg_chat_tab"`) stay unchanged. |
| Adapter shape | Three marked lines before and after the upstream `tabs()` call: set each tab `<li>`'s `aria-controls` from its anchor's hash, pass `beforeLoad: event => event.preventDefault()`, and remove the `aria-live` jQuery UI adds to panels it treats as remote. Without them, any query string in the page URL makes jQuery UI fetch `/` into a new tab panel, duplicating the app's DOM. |
| Protecting tests | `tests/backgrounds-tabs-query.e2e.js` (query at init, query lost, query gained after init, no query: one `#sheld` and `#chat`, panels `bg_global_tab` and `bg_chat_tab`, no `aria-live`, no request for `/`). |
| Validation | 2026-10-30: the spec fails on the old code (two `#sheld`), and a reviewer's mutation runs fail it without each of the three changes; `--repeat-each=2` 8 of 8; `sillybunny-settings-consistency` and `home-state` 38 of 38; root and tests lint clean; unit suite green. |
| Rollback path | Remove the three marked lines around the `$('#bg_tabs').tabs()` call in `initBackgrounds()` in `public/scripts/backgrounds.js`: the `aria-controls` assignment, the `beforeLoad` option and the `aria-live` removal. A page URL with a query string then makes jQuery UI load `/` into a new tab panel again and duplicate the app's markup. No saved data changes. |
| Last reviewed | 2026-10-30, PR #870. |
| Owner | Bugfix integrator. |

### `public/script.js`, `public/scripts/stats.js`, `public/scripts/slash-commands.js`, `public/scripts/power-user.js`, `public/scripts/welcome-screen.js`, `public/scripts/bookmarks.js` and `public/scripts/extensions/vectors/index.js` - Temporary Chat write seams
| Field | Value |
| --- | --- |
| File | `public/script.js`; `public/scripts/stats.js`; `public/scripts/slash-commands.js`; `public/scripts/power-user.js`; `public/scripts/welcome-screen.js`; `public/scripts/bookmarks.js`; `public/scripts/extensions/vectors/index.js` |
| Area | Chat lifecycle: a Roleplay chat with a character that is never written to disk (Temporary Chat), and every way out of a chat. |
| Divergence reason | SillyBunny must let a user chat with a character without anything being written to disk: no chat file, stats, last-chat record, server commit or vector index. Each upstream path that saves or records a chat needs a one-line guard, and every way out of the chat, including `/go`, `/char` and `/random`, must ask to save, discard or stay once the user has written. |
| Target seam | `public/scripts/sillybunny-temporary-chat-state.js` (the flag, a random reserved chat name per temporary chat, `isTemporaryChatWith`, `isReservedChatName`, `reassertReservedChatName`, `assertChatFileWritable`; no imports, so any module can ask without an import cycle) and `public/scripts/sillybunny-temporary-chat.js` (`startTemporaryChat`, `saveTemporaryChatAsNew`, `leaveTemporaryChat` with one shared leave alert and a Discard remembered against a snapshot of the messages, the banner, `beforeunload`, and the page mark and injected style that hide actions needing a chat file). The SillyBunny-owned `public/scripts/server-generations.js` (`getOpenChatTarget`) and `public/scripts/sillybunny-conversation/auto-engine.js` (`captureRoleplayAsideRequest`) carry their own guards, and `public/scripts/sillybunny-tabs.js` shows the label "Temporary Chat" in the chat bar. |
| Adapter shape | One-line `// SillyBunny:` markers only. `script.js`: the state imports; `selectCharacterById({ temporary })` starts fresh and calls `getTemporaryChat()` instead of `getChat()` (which calls `showTemporaryChatError()` with no arguments on failure), and reselecting the open card passes `staying: true`; `getOneCharacter()` and `getCharacters()` put the reserved name back; `clearChat()` skips the itemized-prompt save; the save after an aborted generation is skipped; `reloadCurrentChatUnsafe()` redraws from memory for the temporary card, and ends the temporary chat and clears its itemized prompts when another card is selected; `saveChatDebounced()`, `saveChatImmediately()`, `updateRemoteChatName()` and `flushPendingChatSaves()` refuse or report success without writing; `flushPendingChatSavesForNavigation({ staying })` calls `leaveTemporaryChat()`; `renameCharacter()` leaves first; the settings payload sends `active_character: null`; `select_selected_character` writes the real chat name to `#selected_chat_pole`; `doNewChat()` never deletes the real chat after a temporary one. `stats.js`: `statMesProcess()` returns early. `slash-commands.js`: `openChat()` (`/go`, `/char`) passes the navigation seam before `setCharacterId()` and stops when it returns false; for a normal chat this also flushes a pending save first, which before was sent to the new character's file. `power-user.js`: `doRandomChat()` picks the character, then passes the navigation seam, then resets the selected group (with no match it no longer resets the group). `welcome-screen.js`: `openRecentCharacterChat()` asks before it selects, so Cancel shows no failure toast. `bookmarks.js`: `/branch-create` and `/checkpoint-create` call `assertChatFileWritable()`, whose message is plain English with no `<` or `&`, because it reaches a slash-command toast as HTML and `sillybunny-temporary-chat-state.js` has no imports. `vectors/index.js`: a module-local `getCurrentChatId` returns `''` while the chat is temporary, so the chat collection is never listed, filled, queried or purged. |
| Protecting tests | `tests/temporary-chat.e2e.js` (1440×900 and 390×844: no write outside an allowlist of read-only requests across send, swipe, edit and delete; banner and Save as New Chat; every leave path including `/go`, `/random`, group select, Recent Chats and rename; `beforeunload`; reload; vectors; actions needing a chat file hidden; Clear cache); `tests/temporary-chat-seams.test.js`; `tests/temporary-chat-navigation.test.js`; `tests/stats-temporary-chat.test.js`; `tests/unit/sillybunny-temporary-chat.test.js`; `tests/unit/sillybunny-temporary-chat-state.test.js`; `tests/chat-save-queue-runtime.test.js` (the normal save path, characterised first); `tests/server-generations-frontend.test.js`; `tests/script-export-surface.test.js` (snapshot unchanged). |
| Validation | 2026-11-04 (written copy): `tests/unit/sillybunny-temporary-chat*.test.js`, `tests/temporary-chat-seams.test.js` and `temporary-chat` e2e pass. 2026-11-01: root and tests lint pass; unit 486 suites, 7,681 passed, 2 skipped; `npm run check:frontend-budgets` passes; e2e `temporary-chat` 76 (38 at 1440×900 and 38 at 390×844), `server-generation-commit` 3, `home-mode-memory` 36, `conversation-message-actions` 4. Two review rounds ran mutations of the guards: removing `saveChatImmediately`'s, `getOpenChatTarget`'s, the stats guard, the `active_character` null, the re-asserts, the `/go` seam, the vectors wrapper, the rename leave or the Clear cache guard fails `tests/temporary-chat.e2e.js`; the `doNewChat`, `updateRemoteChatName`, `/random` and reload-mismatch guards fail unit tests. |
| Rollback path | Remove each one-line `// SillyBunny:` marker and the state imports in the seven listed files, and the guards in `public/scripts/server-generations.js`, `public/scripts/sillybunny-conversation/auto-engine.js` and `public/scripts/sillybunny-tabs.js`, then delete `public/scripts/sillybunny-temporary-chat.js`, `public/scripts/sillybunny-temporary-chat-state.js` and their tests. The state lives in memory only, so no saved setting or chat depends on it, and a chat saved with Save as New Chat stays an ordinary chat file. `/go`, `/char` and `/random` then send a pending save of the open chat to the new character's file again. |
| Last reviewed | 2026-10-31, PR #870. |
| Owner | Feature maintainer. |

### `public/script.js` - Quick Image Gen first-run seed and Welcome at first run
| Field | Value |
| --- | --- |
| File | `public/script.js` |
| Area | Settings load at boot and the first-run flow. |
| Divergence reason | SillyBunny must open its own Welcome at first run in place of upstream's first-run name popup, so a new account names its persona there. Quick Image Gen must start as if its setup wizard had been seen, because the wizard otherwise opens under the Welcome dialog, where its buttons cannot be pressed. |
| Target seam | `public/scripts/sillybunny-first-run-defaults.js` (`showFirstRunWelcome(avatarId)`: records the boot's Welcome decision as a first run, loads `public/scripts/sillybunny-welcome.js` and runs the first-run Welcome, which resolves once the persona is named with the same writes as `doOnboarding` (`sillybunny-welcome-persona.js`; the name is trimmed); returns false only when the Welcome modules fail to load, so the upstream popup stays as the fallback; `public/scripts/sillybunny-welcome-startup.js` decides the other boots (Show at Startup, an account that never saw Welcome, the import marker `sb-welcome-import-pending`) and `sillybunny-home/welcome-boot.js` opens it at `APP_READY`; `seedQuickImageGenFirstRun()`: an absent, `null` or empty `extension_settings['quick-image-gen']` becomes `{ setupWizardSeen: true, starterPresetsSeeded: false }`; anything else is returned unchanged). The vendored `public/scripts/extensions/quick-image-gen/` files are unchanged, and the wizard still opens from its own button (`.qig-wizard-btn`). |
| Adapter shape | Three marked one-liners: the import of both helpers; `settings.extension_settings = seedQuickImageGenFirstRun(settings.extension_settings);` directly before `loadExtensionSettings(settings, …)` in `getSettings()`; and `if (await showFirstRunWelcome(avatarId)) return;` at the top of `doOnboarding()`, which keeps the upstream popup below it as the fallback. `#onboarding_template` stays in `index.html`. |
| Protecting tests | `tests/unit/sillybunny-first-run-defaults.test.js`; `tests/unit/sillybunny-welcome.test.js` (trigger matrix, persona writes, import marker); `tests/welcome-startup.e2e.js` (first run required persona, boot released once named, reload on pages 2 and 3, Escape per page, Import page, Show at Startup, an account that never saw Welcome, the import marker, the fallback popup when the Welcome module fails to load); `tests/quick-image-gen-first-run.e2e.js` (one dialog at first run: Welcome; no wizard; the three starter presets; the wizard from its button; reset and existing accounts). |
| Validation | 2026-11-01 (Welcome): root and tests lint pass; unit 502 suites, 7,993 passed; e2e `welcome-startup` 25, `quick-image-gen-first-run` 6, `home-layout` 530, `temporary-chat` 76, `home-windows`/`home-contrast`/`home-mode-memory` 342, the 19 migrated specs 237 (failures only the pre-existing ones), foundation chromium 70; a fresh data root on its own port ran 12 specs, 119 passed (the one failure pre-existing); reviewer `ses_e6d7d2e6fffeqhXP8l8ODLDSYD` killed 12 of 12 mutants. 2026-11-01: root and tests lint pass; unit 10 passed; e2e `quick-image-gen-first-run` 5, `sillybunny-preset-autosave` 14, foundation `shared-ui` and `shell-navigation` 6 passed, 4 skipped; with the seam disabled, the no-wizard and reset tests fail. |
| Rollback path | Remove the two helper imports, the `seedQuickImageGenFirstRun()` line before `loadExtensionSettings()` in `getSettings()`, and the `showFirstRunWelcome()` line at the top of `doOnboarding()` in `public/script.js`. The upstream onboarding popup then handles every first run, and Quick Image Gen opens its setup wizard again on a new install, after a settings reset and after an import without settings. Saved settings stay as they are, and a saved `setupWizardSeen: true` keeps the wizard closed. |
| Last reviewed | 2026-11-01, PR #870. |
| Owner | UI overhaul integrator. |

### `src/server-startup.js`, `src/endpoints/themes.js`, `public/scripts/extensions.js` and `public/scripts/power-user.js` - Bundled Extras
| Field | Value |
| --- | --- |
| File | `src/server-startup.js`; `src/endpoints/themes.js`; `public/scripts/extensions.js`; `public/scripts/power-user.js` |
| Area | Bundled Extras window: extension, preset and theme actions; theme creation on the server. |
| Divergence reason | SillyBunny must let the Bundled Extras window install, enable and remove bundled extras through the Extensions panel's own flows, including its delete confirm, and count SillyBunnyTeam repositories as first party so they install without the third-party warning. It must also install pinned third-party CSS themes through a server route that checks each file against its hash before reading it. |
| Target seam | `src/endpoints/sillybunny-bundled-themes.js` (`POST /api/sillybunny/themes/install-bundled` with `{ id }`: allowlist lookup, `node-fetch` with `redirect: 'error'`, a deadline over headers and body that aborts the request, a 512 KiB streaming cap, the sha256 checked before parsing, flat-object theme validation, sanitised name, 409 for an existing theme, 10 installs per 60 s per user); `src/sillybunny-bundled-themes.js` (the pinned allowlist and its start-up check); `src/sillybunny-publish-file.js` (exclusive publish through a hard link, with an exclusive copy where the file system has none); `public/scripts/sillybunny-bundled-extras.js` and `public/scripts/sillybunny-home/bundled-extras-{window,actions,adapters,presets}.js` on the client. |
| Adapter shape | One-line `// SillyBunny:` markers. `server-startup.js`: the router import and one `app.use('/api/sillybunny/themes', …)` beside the other `/api/sillybunny/*` routers. `themes.js`: `/create` (a fork route) publishes through the shared helper. `extensions.js`: `isOfficialExtension` treats `github.com/SillyBunnyTeam/` as first party (anchored regex); `confirmAndDeleteExtension(name)` is the old `onDeleteClick` body, exported, and the panel's handler calls it. `power-user.js`: `switchUiTheme` is exported, and `registerUiTheme(theme)` adds a theme saved by another route to the theme list and select. |
| Protecting tests | `tests/unit/sillybunny-bundled-themes.test.js` (70, including a real local server for redirects, an endless body and stalls); `tests/unit/sillybunny-publish-file.test.js`; `tests/unit/sillybunny-official-extension.test.js` (official check, escaped delete confirm); `tests/unit/sillybunny-bundled-extras*.test.js`; `tests/bundled-extras.e2e.js` (1440×900 and 390×844: row states and actions, the panel's delete confirm with its clean-up option, per-preset Restore without selecting, the theme route on 201 and 409). |
| Validation | 2026-11-01: root and tests lint pass; unit 27 suites, 451 passed; e2e `bundled-extras` 30; `npm run check:frontend-budgets` passes; reviewer mutation runs killed 13 of 14 server mutants (the survivor is an equivalent early exit); Bun 1.3.12 and Node 26.10 both boot and give the same answers for redirects, an endless body, stalls and `/api/themes/create`. |
| Rollback path | Remove the router import and the `app.use()` mount of `/api/sillybunny/themes` from `src/server-startup.js`, put the previous `/create` body (a temp file linked with `fs.linkSync()`) back in `src/endpoints/themes.js`, and revert `isOfficialExtension` and `confirmAndDeleteExtension()` in `public/scripts/extensions.js` and the `switchUiTheme` export and `registerUiTheme()` in `public/scripts/power-user.js`. Then delete the bundled themes route and allowlist, `src/sillybunny-publish-file.js` and the Bundled Extras client modules with their tests. Themes and extensions that the window already installed stay where they are. |
| Last reviewed | 2026-11-01, PR #870. |
| Owner | UI overhaul integrator. |

### `src/endpoints/content-manager.js` and `src/endpoints/presets.js` - Restore default presets
| Field | Value |
| --- | --- |
| File | `src/endpoints/content-manager.js` (`restoreDefaultPresetFiles`); `src/endpoints/presets.js` (`POST /api/presets/restore-defaults`) |
| Area | Bundled default presets: the Presets panel's "Restore default presets" button. |
| Divergence reason | SillyBunny must let the Presets panel bring back bundled presets that a user deleted or never received, and must never overwrite a preset file that is already there, edited or not. The copy is exclusive, so a file that appears while the restore runs is kept too. |
| Target seam | none yet: `restoreDefaultPresetFiles` and the `restore-defaults` route are SillyBunny additions inside upstream-origin files (added in `98affc781`). |
| Adapter shape | The route passes the user's directories and the preset types to `restoreDefaultPresetFiles`, which brings back every bundled preset whose file is missing, deleted or never seeded, with an exclusive copy (`COPYFILE_EXCL`, one-line marker): a file that is there, edited or not, is never written over and is not reported as restored. A written preset gets its permissions set and its deletion record cleared. |
| Protecting tests | `tests/default-preset-deletions.test.js` (an empty folder gets every bundled preset; a deleted preset comes back with its record cleared; an edited bundled preset and a custom preset keep their content; a file that appears during the restore is kept; only written presets are listed). |
| Validation | 2026-11-01: root and tests lint pass; unit `default-preset`, `content-manager` and `preset` 10 suites, 139 passed; mutants with the forced copy (5 fail), a check-then-copy (1 fails) and kept files listed (4 fail); the real route on Bun and Node restored only the deleted preset and kept an edited `Default` and a custom preset. |
| Rollback path | Remove `restoreDefaultPresetFiles()` from `src/endpoints/content-manager.js`, the `POST /restore-defaults` route and its import from `src/endpoints/presets.js`, and the Restore default presets button that calls the route in `public/scripts/preset-manager.js`. Presets already restored stay in the user's folders, and their deletion records stay cleared. |
| Last reviewed | 2026-11-01, PR #870. |
| Owner | Runtime and release integrator. |

### `src/endpoints/content-manager.js` - managed bundled content reconcile
| Field | Value |
| --- | --- |
| File | `src/endpoints/content-manager.js` (`seedContentForUser`) |
| Area | Bundled default content per user at start-up: managed cards, sprite folders and worlds. |
| Divergence reason | SillyBunny must bring unedited bundled cards, sprite folders and worlds up to date at start-up, where upstream copies each item once and never updates it, and must leave anything the user changed alone. |
| Target seam | `src/sillybunny-managed-content.js` (`createManagedContent` → `status`, `reconcile`, `reconcileWithStatus`, `apply`, `restore`, `stateSignature`, `reconcileSignature`; `reconcileManagedContentWithStatus`, `readReconcileMarker`, `writeReconcileMarker` storing `<user>/.sillybunny-reconcile-marker.json` on clean passes; fingerprints of a card's authored fields and image, of each sprite file, and of a world's entries and root `extensions`; classification `current`, `updated`, `modified`, `deleted`; backups in `<user>/backups/managed/`, the newest 5 per item); `scripts/build-managed-manifest.js` writes `default/content/sillybunny-managed.json`. With no manifest, nothing is managed. |
| Adapter shape | Marked edits: imports from `src/sillybunny-managed-content.js`; `seedContentForUser` exported with optional `{ managedDirectory, appVersion }` options so tests point it at fixtures; per-user marker gating around `reconcileManagedBundledQuickReplies`/`reconcileManagedBundledThemes` (clean passes only) and `reconcileManagedContentWithStatus(...)` before seeding, plus post-seed marker refresh for clean passes. |
| Protecting tests | `tests/unit/sillybunny-managed-content.test.js` (fingerprints, pinned literal hashes, classification, merge keeps personal fields, sprites, worlds, backups and retention, path guards); `tests/managed-content-app-roundtrip.test.js` (the real characters router: favourite, tags, editor save with CRLF multipart, world link and unlink, rename); `tests/managed-content-seeding.test.js`; `tests/managed-content-fixtures.test.js` (committed fixtures equal the generator); `tests/managed-manifest-script.test.js`; `tests/unit/sillybunny-managed-content-signature.test.js`; `tests/perf-caching-compression-markers.test.js`. |
| Validation | 2026-11-26 (PR #1037 boot marker + partial-failure retry guard): root/tests lint, `perf-caching-compression-markers.test.js`, `managed-content-seeding.test.js`, `unit/sillybunny-managed-content-signature.test.js`, `unit/sillybunny-managed-content-router.test.js`, and PR #1030 manifest-update simulation with unchanged `appVersion`. Earlier 2026-11-01 (PR #870): managed suites 304 passed, 19 related suites 565 passed, Node and Bun roundtrip parity verified. |
| Rollback path | Remove the marked `reconcileManagedContentWithStatus` / `readReconcileMarker` / `writeReconcileMarker` calls in `src/endpoints/content-manager.js` and delete `src/sillybunny-managed-content.js` if retiring managed content. Any existing `<user>/.sillybunny-reconcile-marker.json` file is regenerable boot-skip metadata and can be ignored or deleted safely; managed backups under `<user>/backups/managed/` stay untouched. |
| Last reviewed | 2026-11-26, PR #1037. |
| Owner | Runtime and release integrator. |

### `src/server-startup.js` - managed content routes
| Field | Value |
| --- | --- |
| File | `src/server-startup.js` |
| Area | Private REST routes: status, update and restore of managed bundled content. |
| Divergence reason | SillyBunny must mount the managed content routes among the private endpoints, after the themes mount, so a signed-in user can list, update and restore bundled content with CSRF protection, login and per-user folders already applied. |
| Target seam | `src/endpoints/sillybunny-managed-content.js` (`createManagedContentRouter({ bundledDirectory, createService, rateLimit })`: `GET /status` memoised per user on `stateSignature()`; `POST /apply` and `POST /restore` take exactly `{ filename }`, looked up by equality in the manifest; 20 changes per 60 s per user; error codes only in responses, logged with a constant format string). |
| Adapter shape | Two marked lines in `setupPrivateEndpoints`: the router import, and `app.use('/api/sillybunny/managed-content', …)` after the themes mount, so CSRF, login and the per-user directories apply. |
| Protecting tests | `tests/unit/sillybunny-managed-content-router.test.js` (bad bodies, unknown and path-like names against a real temp tree, per-user isolation, generic errors, log format, rate limit including unknown names, backup before write); `tests/unit/sillybunny-managed-content-signature.test.js`. |
| Validation | 2026-11-01: root and tests lint pass; router and signature suites 87 passed; reviewer `ses_e6c15c276ffekMopI2GmmU22vg` APPROVE (live on Node v26.10.0 and Bun 1.3.12: 403 without a CSRF token, 404, 400 and 429 with `Retry-After`); the log-format, signature and rate-limit gaps it found are fixed and red-tested. |
| Rollback path | Remove the router import and the `app.use()` mount of `/api/sillybunny/managed-content` from `setupPrivateEndpoints` in `src/server-startup.js`, then delete `src/endpoints/sillybunny-managed-content.js` and its tests. Home cannot read a managed-content status then, so its Restore and Update offers no longer appear. No saved data changes, and backups in `<user>/backups/managed/` stay on disk. |
| Last reviewed | 2026-11-01, PR #870. |
| Owner | Runtime and release integrator. |

### `public/scripts/openai.js` - System Messages group and group search aliases

| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` |
| Area | Presets page, Chat Completions: the group configs of `groupOpenAISettingsIntoDrawers()`. |
| Divergence reason | `TODO(copy)` |
| Target seam | The group configs of `groupOpenAISettingsIntoDrawers()`; `searchAliases` on a config is written as `data-sb-search-aliases` on the group, which `public/scripts/sillybunny-settings-search.js` reads. |
| Adapter shape | Two `SillyBunny:` markers. The `sb-openai-names` config is titled "System Messages" with a new description, and carries its old title, "Character Names & Prompt Formatting", as a search alias; the drawer builder writes a config's aliases to the group. Setting ids, inputs and stored keys are unchanged. |
| Protecting tests | `tests/sillybunny-backend-settings.e2e.js` (the System Messages group and its old title in search); `tests/sillybunny-settings-consistency.e2e.js` (Prompting group titles). |
| Validation | 2026-11-15: root and tests lint, the full unit run, the settings inventory, parity and axe of Backend ▸ Formatting, Presets and Sampling, the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-15, UI polish sweep (Phase 4, wave 3 sheet). |
| Owner | `TODO(copy)` |

### `public/index.html` and `public/scripts/openai.js` - Preset API/Sampler Linking group

| Field | Value |
| --- | --- |
| File | `public/index.html`, `public/scripts/openai.js` |
| Area | Presets page, Chat Completions preset linking settings. |
| Divergence reason | Upstream keeps Preset API/Sampler Linking in a drawer inside the Presets list, and a drawer heading in the middle of a boxed list breaks the group rule in `DESIGN.md`. SillyBunny shows the three linking switches as their own group after Presets, with header-capitalised labels and text-only Save Profile and Clear Profile buttons. |
| Target seam | `mountPresetLinkingGroup()` in `public/scripts/sillybunny-tabs.js` moves the three linking blocks into the `#sb-preset-linking` group, and the `#sb-preset-linking` rules in `public/css/sillybunny-tabs.css` style them. |
| Adapter shape | The drawer markup, IDs and inputs stay where upstream puts them. Only the three switch labels and their `data-i18n` keys change to header capitalisation, and the Save Profile and Clear Profile buttons lose their icons. The toast in `maybeShowPresetConnectionBindingReminder()` quotes the first label, so its text changes with it. A `<!-- SillyBunny: -->` marker sits above the drawer and a `// SillyBunny:` marker above the toast. |
| Protecting tests | `tests/sillybunny-backend-settings.e2e.js` (the Preset API/Sampler Linking group test and the Backend group flow); `tests/sillybunny-settings-consistency.e2e.js` (Prompting group titles); `tests/openai-sampling-profiles-wiring.test.js` (text-only profile buttons). |
| Validation | 2026-11-01: root and tests lint with no errors; `tests/openai-sampling-profiles-wiring.test.js` 6/6; Chromium E2E on port 8231 over `sillybunny-backend-settings`, `sillybunny-preset-autosave`, the Prompting flow test in `sillybunny-settings-consistency` and the `dialogs-accessibility` one-ring test: 47 of 48 passed, and the one failure (the Text Completions template discard prompt) also fails on the base commit; `npm run check:frontend-budgets` at 1013.4 KiB blocking CSS. Screens checked at 1440×900 and 390×844, with per-model profiles off and on. |
| Rollback path | Restore the three labels and keys, the two button icons and the toast text, and delete both markers. In `public/scripts/sillybunny-tabs.js`, remove the `mountPresetLinkingGroup()` call and function and the `sb-preset-linking` hide condition, and anchor Chat Completions on its preset row again in `placeSharedPresetControls()` so that Edit Prompts stays above the drawer. In `public/css/sillybunny-tabs.css`, remove the `#sb-preset-linking` rules and the Autosave border rule, and restore the `.sb-settings-flat-section > .sb-setting-inline-copy-center` rule. In `public/css/sillybunny-theme.css`, restore the `#openai_api-presets` linking rules. The switches then go back to a drawer inside Presets, and no saved data changes. Then drop the group test and the group title from both title lists. |
| Last reviewed | 2026-11-01, PR #870. |
| Owner | UI overhaul integrator. |

### `public/script.js` - API connection state attribute
| Field | Value |
| --- | --- |
| File | `public/script.js` |
| Area | API connection status: telling an offline app from one whose first status check has not ended. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-connection-state.js` (`getConnectionState`, `createConnectionReflection`, `setConnectionStatus`, `setStatusCheckPending`): the rule and the `data-sb-connection` attribute of `<html>` (`connecting`, `offline`, `online`; absent until the first hook runs). `public/css/sillybunny-home.css` shows the Connect a Model button of the assistant cards from it, with CSS only. |
| Adapter shape | One import and five one-line calls, each under a `// SillyBunny:` marker: `setConnectionStatus(online_status)` in `setOnlineStatus` (on every call, not only on a change); `setStatusCheckPending(true)` in `startStatusLoading`; `setStatusCheckPending(false)` in `stopStatusLoading`; `setStatusCheckPending(false)` in `changeMainAPI`, right after `setOnlineStatus('no_connection')`, because a Chat Completion check that a change of `#main_api` supersedes returns without ending its state; and `setStatusCheckPending(true)` before `getStatusHorde()` in `changeMainAPI`, because the Horde check never calls `startStatusLoading` but ends in `resultCheckStatus`. No spinner or other upstream behaviour changes. Known limit: a Text Completion, Kobold or Novel check that a newer check supersedes catches its abort, sets `no_connection` and calls `resultCheckStatus()`, so the state reads `offline` while the newer check is still in flight and the button can appear and vanish. It takes a change of type or URL, or a second Connect, during an open check, and never happens at boot. |
| Protecting tests | `tests/unit/sillybunny-connection-state.test.js`; `tests/openai-status-reconnect.test.js` (pending from Connect until the check ends, and after a manual cancel); `tests/home-offline-link.e2e.js` (a held status request: no frame shows the button while the check is open; the failed, connected and no-key boots; a check superseded by a change of `#main_api`; Horde; Cancel); `tests/unit/sillybunny-assistants-view.test.js`; `tests/unit/sillybunny-home-focus.test.js`. |
| Validation | 2026-11-10: root and tests lint; the focused unit tests and the full unit suite; `npm run check:frontend-budgets`; Chromium e2e: `home-offline-link`, `home-assistants`, `home-layout`, `getting-started`, `home-contrast`, `home-press`, `home-mode-memory`, `home-state`, `managed-updates` and `greeting-art` at the full matrix (1157 passed; the two failures are one timing test of `managed-updates`, which passes alone with `-s 1 -w 1`). 2026-11-10 (review fixes): the superseded-check, 44 px target and focus fallback tests; full unit suite, lint and budgets; `home-offline-link`, `home-assistants`, `home-layout` and `managed-updates` at the full matrix (929 passed; the same `managed-updates` timing test failed under load and passes alone). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-10, Home offline link. |
| Owner | `TODO(copy)` |

### Regex and Quick Reply empty-list text
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/regex/dropdown.html`; `public/scripts/extensions/regex/style.css`; `public/scripts/extensions/quick-reply/html/settings.html`; `public/scripts/extensions/quick-reply/style.css`. |
| Area | The empty Regex script lists (global, preset and scoped) and the empty Quick Reply set list. |
| Divergence reason | `TODO(copy)` |
| Target seam | The three Regex list containers' `data-no-scripts-text` attribute, read by the `::after` rule in `regex/style.css`; `#qr--set-qrList`'s `data-no-qrs-text` attribute, read by a `:has(> .qr--set-qrListContents:empty)::after` rule in `quick-reply/style.css`. |
| Adapter shape | `renderExtensionTemplateAsync` sanitises extension templates with DOMPurify, which drops the non-data `no-scripts-text` attribute, so the Regex lists rendered 0px tall with no text; the attribute is renamed to `data-no-scripts-text` and its `data-i18n` target follows (`[data-no-scripts-text]`, same locale key). The Quick Reply set list gets the same pattern, with the text "No Quick Replies" and a `data-i18n` target for it. `quick-reply/style.less` is not mirrored, because `style.css` is the file the manifest loads. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/extension-settings-rows.e2e.js` (the empty-list text shows; a placeholder carrier whose `::after` is `none` is ignored); the parity and axe audits of the Regex lists. |
| Validation | 2026-11-16 (UI polish sweep, task 6.5a): root and tests lint, the full unit run, `tests/extension-settings-rows.e2e.js` and the Quick Reply specs, the parity, axe and smoke audits of the touched surfaces. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-16, UI polish sweep (task 6.5a). |
| Owner | `TODO(copy)` |

### `public/style.css`, `public/css/mobile-styles.css` and `public/scripts/group-chats.js` - group speaker bar
| Field | Value |
| --- | --- |
| File | `public/style.css` (the `.group_speaker_controls` block); `public/css/mobile-styles.css` (the phone group bar and its typing row); `public/scripts/group-chats.js` (`updateGroupSpeakerControls`, `clearSelectedGroupSpeaker`). |
| Area | The group chat's speaker bar above the composer: speaker chips, the typing line and the bar's buttons. |
| Divergence reason | `TODO(copy)` |
| Target seam | The bar's own rules in `style.css`, which replace upstream's 600px and 420px blocks with two `@container` queries on the bar; the `.is-typing` grid areas in `mobile-styles.css`; the three places in `group-chats.js` that set `.selected` on a chip. |
| Adapter shape | Since 2026-11-16 (UI polish sweep, task 7.3) the chips wrap instead of being clipped in a fixed 328px list (F-087), and the bar is a size container: from 900px down its three buttons show their icons only, and from 520px down a chip shows its avatar only. On a phone the typing line has its own grid row above the chips, and the rule that hid the chips while a member types is gone (F-088). Each chip carries `aria-pressed` beside `.selected`. The dead `#sb-hamburger` rules of `mobile-styles.css` are removed (F-106, in part). Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/composer-bar-controls.e2e.js`; `tests/group-chat-greetings-qol.test.js`; `tests/group-speaker-selection-api.test.js`. |
| Validation | 2026-11-16: root and tests lint, the full unit run, the related e2e specs, the audit of `chat.group.speaker-controls` and `chat.group.transcript`, and the capture comparison against `p6-end`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-16, UI polish sweep (task 7.3). |
| Owner | `TODO(copy)` |

### `public/script.js`, `public/index.html` and `public/css/toggle-dependent.css` - message edit row and delete bar
| Field | Value |
| --- | --- |
| File | `public/script.js` (`updateEditArrowClasses` and the `.mes_edit_up` handler); `public/index.html` (`#dialogue_del_mes`); `public/css/toggle-dependent.css` (the Document style's rule that hid older rows' actions). |
| Area | The message edit row's Move Up and Move Down, the delete-mode bar, and the Document chat style's action rows. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-message-actions.js` (`initializeDeleteCount`) and `public/css/sillybunny-message-actions.css`, `public/css/sillybunny-chat-styles.css`. |
| Adapter shape | Since 2026-11-16 (UI polish sweep, tasks 7.1 and 7.2) Move Up and Move Down are disabled at the ends of the chat (`0` and `chat.length - 1`), not of the rendered messages, and Move Up renders the older page first (`showMoreMessages()`) when the message above is not rendered (F-114). The delete bar reads Cancel, a live count `#dialogue_del_mes_count` (`role="status"`), then Delete, with its IDs unchanged (F-231). The Document style no longer hides older rows' actions in `toggle-dependent.css`; SillyBunny's sheets show them on hover or focus with a fine pointer and in the row with a coarse one (F-225). Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/foundation/message-actions.e2e.js`; `tests/chat-scroll-regressions.e2e.js`; `tests/message-actions-contrast.test.js`. |
| Validation | 2026-11-16: root and tests lint, the full unit run, the foundation message-actions spec (Chromium), the related e2e specs, the audit of the `chat.roleplay.*` surfaces and `menu.message.roleplay`, and the capture comparison against `p6-end`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-16, UI polish sweep (tasks 7.1 and 7.2). |
| Owner | `TODO(copy)` |

### `public/index.html`, `public/style.css`, `public/scripts/a11y.js` and the Stable Diffusion and Token Counter extensions - composer menus
| Field | Value |
| --- | --- |
| File | `public/index.html` (`#option_delete_mes` in the Options menu); `public/style.css` (the composer menu row rules); `public/scripts/a11y.js` (`composerControlSelectors`); `public/scripts/extensions/stable-diffusion/index.js` and `style.css` (`#sd_dropdown`); `public/scripts/extensions/token-counter/index.js` (its wand row icon). |
| Area | The composer's Options (☰) and wand menus, the image-generation drop-down, and the composer's icon controls. |
| Divergence reason | `TODO(copy)` |
| Target seam | The menu row rules in `public/css/sillybunny-theme.css` (one row rule, the danger row, `--sb-menu-row-height`); `presentMenuAsSheet()` in `public/scripts/sillybunny-action-menu.js`. |
| Adapter shape | Since 2026-11-16 (UI polish sweep, task 7.4): Delete messages is the Options menu's last row, after its own separator, in Destructive Red (F-228). The row rule no longer sets `display` with `!important`, which had beaten jQuery's `hide()` and `.displayNone`, so rows the app hides stay hidden (F-228, F-229). `style.css` drops the rows' `opacity: .5` and hover selectors, which the theme now owns. The image-generation drop-down opens beside its menu row (Popper `right-start` with flip and `preventOverflow`) on an opaque popover surface (F-069). The composer's `div.interactable` icon controls get `role="button"` with their `title` as the accessible name (F-290). The Token Counter row's icon is `fa-hashtag`. Item labels and their `data-i18n` keys are unchanged. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/composer-menu-sheets.e2e.js`; `tests/window-dialogs.e2e.js`; `tests/unit/composer-control-roles.test.js`. |
| Validation | 2026-11-16: root and tests lint, the full unit run, the related e2e specs, the audit of `menu.composer.*` and `menu.data-bank.add-dropdown`, and the capture comparison against `p6-end`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-16, UI polish sweep (task 7.4). |
| Owner | `TODO(copy)` |

### `public/scripts/extensions/tts/index.js` - the `tts` body class on load
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/tts/index.js` |
| Area | `loadSettings()`: the `tts` class on `<body>`, which shows the TTS controls (Narrate All Chat in the wand menu, the message narrate buttons). |
| Divergence reason | `TODO(copy)` |
| Target seam | `$('body').toggleClass('tts', Boolean(extension_settings.tts.enabled))`. |
| Adapter shape | Since 2026-11-16 (UI polish sweep, task 7.7) the setting is coerced to a boolean: a setting that was never switched is `undefined`, and `toggleClass(name, undefined)` flips the class instead of removing it, so Narrate All Chat showed with TTS off. Marked `SillyBunny:`. |
| Protecting tests | `tests/tts-body-class.test.js`. |
| Validation | 2026-11-16: root and tests lint, the full unit run, the related e2e specs. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-16, UI polish sweep (task 7.7). |
| Owner | `TODO(copy)` |

### `public/scripts/keyboard.js`, `public/css/extensions-panel.css` and the Quick Reply and Regex extension sheets - target floors
| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js` (the wand menu's focusable selector); `public/css/extensions-panel.css` (the Extensions manager's switches); `public/scripts/extensions/quick-reply/style.css` (the phone layout's actions and the grips); `public/scripts/extensions/regex/style.css` (the editor's checkbox rows, the bulk checkbox and the drag handle). |
| Area | Controls under the target floor (32px on a fine pointer, 44px on a coarse one), and a dead tab stop in the wand menu. |
| Divergence reason | `TODO(copy)` |
| Target seam | `--sb-density-floor` (the pointer's floor) in each rule; `--qr--target` in the Quick Reply sheet; an invisible `::before` hit area on `.extensions_info .extension_toggle input[type="checkbox"]`. |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 7.9): the wand menu's focusable selector skips `.extension_container`, a wrapper with no role that took a tab stop of its own; the Extensions manager's switches keep their drawn size and row height and gain an invisible hit area at the floor, with the upstream tick reset so it does not move; the Quick Reply sheet's 38px sizes at 600px and below become `--qr--target`, `max(38px, var(--sb-density-floor, 38px))`, which the grid columns also use, and its grips and set-settings labels take the floor; the regex editor's checkbox labels, bulk checkbox and drag handle take `min-block-size: var(--sb-density-floor)`. Each change carries a `SillyBunny:` marker. |
| Protecting tests | `tests/touch-target-floors-css.test.js`; `tests/composer-menu-sheets.e2e.js` (no wrapper tab stop in the wand); `tests/quick-reply-bar-layout.e2e.js`; `tests/extensions-row-actions.e2e.js`. |
| Validation | 2026-11-17: root and tests lint, the full unit run, the related e2e specs, the audit of `menu.composer.wand`, `editor.regex`, `dialog.window.regex-editor` and `list.quick-replies` (23 `target-size` records and one `aria-required-children` record removed), and the capture comparison against a baseline at `ae7d9c2bb`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-17, UI polish sweep (task 7.9). |
| Owner | `TODO(copy)` |

### `public/script.js` and the TTS extension - menu focus and menu icons
| Field | Value |
| --- | --- |
| File | `public/script.js` (the delayed chat autofocus in `getChat()` and `getTemporaryChat()` returns early while focus is in a menu surface: `[role="menu"]`, `[role="listbox"]`, `.sb-action-popover`, `.sb-action-sheet` or `#sb-persona-picker`); `public/scripts/extensions/tts/index.js` (`addAudioControl()` gives `#tts_media_control` the `fa-solid fa-circle-play` class from the start, and closes its `div` correctly). `public/index.html` changes cache keys only. |
| Area | Focus after a chat loads while a menu or picker is open; the TTS row of the wand menu. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-action-menu.js` (menu layers, Escape from outside) and the persona picker's Escape handling; the `#tts_media_control` markup. |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 9.4a): one marked guard in each of the two delayed-focus callbacks, and one marked class on the TTS control. Since 2026-11-18 (task 11.1b, F-282), the same guards also return early while focus is inside the greeting picture viewer (`.sbGreetingArt`), so closing it with Escape keeps focus on its opener. |
| Protecting tests | `tests/persona-picker-dismiss.e2e.js`; `tests/unit/sillybunny-action-menu.test.js`; `tests/composer-menu-sheets.e2e.js`; the `menu.composer.wand` surface of `tests/audit/surface-audit.e2e.js`.; `tests/greeting-art.e2e.js` (the delayed autofocus); `tests/dialogs-accessibility.e2e.js` (the greeting picture viewer, Escape). |
| Validation | 2026-11-17: root and tests lint, the full unit run, budgets, contracts and design rules, `frontend-performance.e2e.js`, the coder's related and named-class specs (39 files, failures rerun alone), the merge's related run (`e2e-related --since d5fae16fa`), and the menu family audit (77 of 78, the one failure pre-existing). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-18, UI polish sweep (task 11.1b). |
| Owner | `TODO(copy)` |

### `public/style.css`, `public/css/select2-overrides.css` and the Quick Reply and Regex extensions - type-ahead lists and list overlays
| Field | Value |
| --- | --- |
| File | `public/style.css` (`:not(.ui-autocomplete)` on the three `body .ui-widget-content` rules, so jQuery UI's autocomplete list takes SillyBunny's popover surface); `public/css/select2-overrides.css` (the `!important` border on `.select2-dropdown` removed, because the popover surface draws its edge as a ring); `public/scripts/extensions/quick-reply/style.css` (the set switcher list and rows, the icon reset in its rows, the set row metrics); `public/scripts/extensions/regex/style.css` (the script row metrics and the row-wrapper overrides, loaded after `sillybunny-tabs.css`); `public/scripts/extensions/quick-reply/src/ui/ctx/SubMenu.js` (`place()` opens the submenu under or above its parent item when neither side has room). `public/index.html` changes cache keys only. |
| Area | The select2 drop-downs, the jQuery UI autocomplete lists, the slash-command list, the server URL history, the Quick Reply context menu, submenu and set switcher, and the sortable rows of the regex, Quick Reply, logit bias and sampler lists. |
| Divergence reason | `TODO(copy)` |
| Target seam | The shared popover block and `--sb-typeahead-shadow` in `public/css/sillybunny-theme.css`; the row family of `DESIGN.md` (Boxed Lists and Rows). |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 9.3b): marked declarations and rules in the files above, and one fallback branch in `SubMenu.place()`. |
| Protecting tests | `tests/quick-reply-editor.e2e.js`; `tests/swipe-picker.e2e.js`; `tests/sillybunny-overlays.e2e.js`; `tests/characters-menu-contrast-css.test.js`; the menu and list surfaces of `tests/audit/surface-audit.e2e.js` (`menu.select2.extension-dropdown`, `menu.autocomplete.*`, `menu.quick-reply.context`, `list.quick-replies`, `list.regex-scripts`). |
| Validation | 2026-11-17: root and tests lint, the full unit run, budgets, contracts and design rules, the coder's related run (190) and named-class specs (154), the merge's related run (`e2e-related --since 5e5aad48f`, 13 specs, 196 tests), and the audit of 18 surfaces (smoke, parity, axe). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-17, UI polish sweep (task 9.3b). |
| Owner | `TODO(copy)` |

### `public/script.js`, `public/scripts/secrets.js`, `public/scripts/user.js`, `public/scripts/group-chats.js`, `public/css/secrets.css` and the Summarize, Quick Reply, Regex and TTS extensions - upstream windows and dialogs
| Field | Value |
| --- | --- |
| File | `public/script.js` (`callPopup` leaves the Cancel button's display to CSS instead of setting `inline-block`; the delegated Close keydown also matches `#groupMemberListPopoutClose` and `.qr--close`); `public/scripts/secrets.js` (Add Secret no longer forces `tier: 'alert'`); `public/scripts/user.js` (New User is a confirm page whose `onClosing` veto submits the form; the creation callback closes it through its Back or Cancel button); `public/scripts/group-chats.js` (the member popout's Close carries `role`, `tabindex`, `title` and `aria-label`); `public/css/secrets.css` (the selected secret row uses `--sb-flat-selected-bg`); `public/scripts/extensions/memory/index.js` (the summary popout's Close, with `import { t }`); `public/scripts/extensions/quick-reply/src/ui/ButtonUi.js` and `public/scripts/extensions/quick-reply/style.css` (the popout's Close: role, tab stop, name, and the density-floor height); `public/scripts/extensions/regex/editor.html` and `public/scripts/extensions/regex/style.css` (Test Mode moves into the body so the header is one row; the group labels take the Caption size); `public/scripts/extensions/tts/index.js` and `public/scripts/extensions/tts/style.css` (the voice rows use the `start` option of `createButtonRow`; the row margins). `public/index.html` and `public/style.css` change cache keys only. |
| Area | Upstream dialogs and windows: the legacy `#dialogue_popup`, Add Secret, New User, the Regex editor, the TTS voices, the debug actions, and the Close controls of the summary, group members and Quick Reply popouts. |
| Divergence reason | `TODO(copy)` |
| Target seam | `adoptLegacyPopup()` in `public/scripts/sillybunny-editor/sheet-gestures.js` (the legacy popup as a bottom sheet under the overlay breakpoint); `promoteQuestion()` in `public/scripts/sillybunny-editor/popup-frame.js` (a one-question confirm takes the question as its heading); the `chevron` option of `createRow` and the `start` option of `createButtonRow` in `public/scripts/sillybunny-editor/rows.js`; the Dialog-page rule in `public/css/sillybunny-theme.css` (a Dialog page follows its content's height). |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 9.3c): the marked one-line hunks and attribute changes above; the behaviour lives in the SillyBunny modules named as the target seam. |
| Protecting tests | `tests/window-dialogs.e2e.js`; `tests/utility-dialogs.e2e.js`; `tests/window-content-dialogs.e2e.js`; `tests/window-tools-dialogs.e2e.js`; `tests/native-dialog-replacements.e2e.js`; `tests/misc-form-dialogs.e2e.js`; `tests/mobile-shell-smoke.e2e.js`; `tests/picture-overlays.e2e.js`; `tests/unit/sillybunny-popup-frame.test.js`; `tests/unit/sillybunny-sheet-gestures.test.js`; `tests/unit/window-content-dialogs.test.js`; `tests/unit/window-tools-dialogs.test.js`; `tests/libadwaita-surface-layers-css.test.js`; `tests/quick-reply-button-ui.test.js`; the audit surfaces of these dialogs and popouts (`tests/audit/surface-audit.e2e.js`). |
| Validation | 2026-11-17: root and tests lint, the full unit run, budgets, contracts and design rules, the coder's related e2e run (42 specs) and the merge's (`e2e-related --since d1519c7d4`, 16 specs), and the audit of 20 dialog surfaces (smoke, parity, axe). |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-17, UI polish sweep (task 9.3c). |
| Owner | `TODO(copy)` |

### `public/index.html`, `public/script.js`, `public/style.css`, `public/css/mobile-styles.css`, `public/css/popup.css` and the Gallery, Expressions and Summarize extensions - picture overlays
| Field | Value |
| --- | --- |
| File | `public/index.html` (the two `dragClose` templates); `public/script.js` (the Close keyboard handler); `public/style.css` (the zoomed avatar's cap, the focus reveal of its controls, opaque `.draggable` windows, and six rules removed whose selectors nothing in `public/` uses: `#bgtest`, `#rm_characters_topbar_buttons`, `#GroupFavDelOkBack .menu_button`, `#form_rename_chat`, `.nanogpt_info_btn`, the `.character-greetings-*` and `.character-greeting-label-row` rules); `public/css/mobile-styles.css` (the zoomed avatar and Visual Novel wrapper rules, moved to `sillybunny-theme.css`); `public/css/popup.css` (the crop and enlarged image heights in a sheet); `public/scripts/extensions/gallery/index.js` (the gallery window's inline background); `public/scripts/extensions/expressions/style.css` (the Visual Novel wrapper's box); `public/scripts/extensions/memory/style.css` (the summary popout's restore label). |
| Area | The zoomed avatar, the gallery and the other draggable windows, the crop and image zoom popups, and the Visual Novel sprites. |
| Divergence reason | `TODO(copy)` |
| Target seam | `.zoomed_avatar` and `.draggable` (`dragClose` as a button); `resolveOwnFrameSheetTier()` in `public/scripts/sillybunny-editor/popup-frame.js`, which `popup.js` reaches through `framePopup()`; `body.waifuMode #visual-novel-wrapper`. |
| Adapter shape | Since 2026-11-17 (UI polish sweep, task 9.3a): the zoomed avatar is capped to the window less the top bar and centred under it, so its Close is never under the bar (360x294 and short landscapes); the `dragClose` controls of the avatar and gallery templates are buttons named Close, with Enter and Space handled by one delegated keydown; draggable windows are opaque without blur; under the overlay breakpoint the crop and image zoom popups are Dialog and Window sheets, and above it they keep their own frames; in Visual Novel mode the sprites fill the free area above the chat instead of covering the chat and the composer (`expressions/index.js` keeps its z-index); the summary popout's restore label reaches 4.5:1 once its window is opaque. |
| Protecting tests | `tests/picture-overlays.e2e.js`; `tests/audit/picture-overlay-fixtures.e2e.js`; `tests/unit/sillybunny-popup-frame.test.js`; `tests/side-panel-adapters.e2e.js`; `tests/side-panel-engine.e2e.js`; `tests/popup-scroll.e2e.js`. |
| Validation | 2026-11-17: root and tests lint, the full unit run, budgets, contracts and design rules, `frontend-performance.e2e.js`, the related e2e specs (209 on the branch, 163 on the merge), and the audit of `panel.moving.zoomed-avatar`, `panel.moving.gallery`, `panel.moving.visual-novel`, `dialog.own-frame.crop`, `dialog.own-frame.image-zoom` and the summary, group members and Quick Reply popouts. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-17, UI polish sweep (task 9.3a). |
| Owner | `TODO(copy)` |

### `public/scripts/extensions/expressions/index.js` - sprites in the Echo, Whisper and Ripple picture slot
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/expressions/index.js`. |
| Area | The picture slot of the Echo, Whisper and Ripple chat styles. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/extensions/expressions/chat-style-sprites.js`, which `init()` imports on first use of one of the three styles; `public/css/sillybunny-chat-styles.css` paints the result. |
| Adapter shape | Three marked hunks: a loader in `init()` that imports the module once when the body has `echostyle`, `whisperstyle` or `ripplestyle` and hands it the extension's own functions; a `sb:expression-changed` event in `sendExpressionCall()`; a `sb:expression-sprites-changed` event in `validateImages()`. The module marks message elements with `data-sb-expression` and `--sb-message-expression` and stores nothing. |
| Protecting tests | `tests/unit/chat-style-sprites.test.js`; `tests/chat-style-expressions.e2e.js`; `tests/frontend-performance.e2e.js` (start-up resource count). |
| Validation | 2026-11-20: root and tests lint, the unit suite, budgets, contracts and design rules, the related e2e specs, and the screenshots of the three styles at 1440x900 and 390x844. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | `TODO(copy)` |

### `public/scripts/action-loader.js` - start-up splash fade-out
| Field | Value |
| --- | --- |
| File | `public/scripts/action-loader.js`. |
| Area | Start-up: removal of the initial HTML splash (`#preloader`) after the first loader hide. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/css/loader.css` (the `sb-boot-exit` transition) and `public/scripts/sillybunny-boot-guard.js` (`window.SillyBunnyBootGuard`). |
| Adapter shape | `dismissPreloader()` stands in place of upstream's `yoinkPreloader()`: it reports the finished boot to the boot guard, adds `sb-boot-exit`, and removes the element when the transition ends or after its duration plus 100 ms. Repeated calls share one promise, and a zero duration (Reduced Motion) removes the element at once. |
| Protecting tests | `tests/splash.e2e.js` ("removes the preloader once the app has booted"); `tests/unit/sillybunny-splash.test.js`. |
| Validation | 2026-11-20: root lint, the unit suite, budgets, contracts and design rules; the divergence itself was not changed on this date. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | `TODO(copy)` |

### `public/scripts/i18n.js` - translation writes and the language select
| Field | Value |
| --- | --- |
| File | `public/scripts/i18n.js`. |
| Area | Translation of elements at run time, and the UI language select. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-settings-macros.js` (`formatSettingsMacroExamples`); `public/scripts/sillybunny-tabs.js`, which calls `addLanguagesToDropdown()` again with the Data & Security content that holds the select. |
| Adapter shape | Four marked hunks: `translateElement()` returns when the `data-i18n` attribute is gone before its queued mutation is delivered; an attribute or text is written only when the translation differs from the present value; `formatSettingsMacroExamples(element)` runs after a translation is written; `addLanguagesToDropdown(root)` is exported, takes a root, skips a select it has filled (`data-sb-languages-loaded`) and binds the named change handler per select. |
| Protecting tests | `tests/unit/sillybunny-data-security.test.js`; `tests/unit/settings-inventory.test.js`; `tests/home-windows.e2e.js` (the language select of the Welcome window). |
| Validation | 2026-11-20: root lint, the unit suite, budgets, contracts and design rules; the divergence itself was not changed on this date. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | `TODO(copy)` |

### `public/scripts/bulk-edit.js` and `public/scripts/filters.js` - selection and filter state of the shared character list
| Field | Value |
| --- | --- |
| File | `public/scripts/bulk-edit.js`; `public/scripts/filters.js`. |
| Area | Characters list: bulk selection, and the check for an active filter. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/scripts/sillybunny-character-list.js` and the selection mode of `public/scripts/sillybunny-editor/selection-mode.js`. |
| Adapter shape | `bulk-edit.js`: five marked guards on `characterGroupOverlay.legacyRowSelectionEnabled`, so upstream's row checkboxes and its state changes run only while the shared list does not own selection. `filters.js`: `hasAnyFilter({ ignore })` leaves the named filter types out of the check, under one marker. |
| Protecting tests | `tests/unit/bulk-edit.test.js`; `tests/unit/bulk-edit-overlay.test.js`; `tests/group-chat-bulk-actions.test.js`; `tests/unit/sillybunny-character-list.test.js`; `tests/unit/sillybunny-character-list-state.test.js`; `tests/unit/sillybunny-group-list-adapters.test.js`; `tests/character-list.e2e.js`. |
| Validation | 2026-11-20: root lint, the unit suite, budgets, contracts and design rules; the divergence itself was not changed on this date. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | `TODO(copy)` |

### `public/css/rm-groups.css` and `public/css/st-tailwind.css` - group member lists and settings sizing helpers
| Field | Value |
| --- | --- |
| File | `public/css/rm-groups.css`; `public/css/st-tailwind.css`. |
| Area | Group editor member lists; width helpers of settings rows. |
| Divergence reason | `TODO(copy)` |
| Target seam | `public/css/sillybunny-entity-list.css` and `public/css/sillybunny-character-editor.css` (member lists); `public/scripts/sillybunny-editor/rows.js` and `public/scripts/sillybunny-settings-presentation.js` (the rows that take the helpers). |
| Adapter shape | `rm-groups.css`: the upstream rules of the member lists, their row actions, empty texts, search layout and model override inputs are removed, under three markers that name where each is drawn. `st-tailwind.css`: two added helpers, `.ds-control-flex` and `.ds-label-bounded`, under one marker, and `.textarea_compact` takes its size from the `--sb-type-*` scale. |
| Protecting tests | `tests/unit/sillybunny-group-list-adapters.test.js`; `tests/group-editor-member-lists.e2e.js`; `tests/libadwaita-surface-layers-css.test.js`. |
| Validation | 2026-11-20: root lint, the unit suite, budgets, contracts and design rules; the divergence itself was not changed on this date. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-20, PR #870 audit. |
| Owner | `TODO(copy)` |

### `public/scripts/openai.js`, `public/scripts/extensions/shared.js` and `public/index.html` - Custom endpoint profile Additional Parameters
| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js`, `public/scripts/extensions/shared.js`, `public/index.html` |
| Area | Custom (OpenAI-compatible) endpoint profiles: the Additional Parameters (`custom_include_body`, `custom_exclude_body`, `custom_include_headers`) saved with a profile, applied when it is selected, and sent by requests through a connection profile that names it. |
| Divergence reason | Upstream SillyTavern has no Custom endpoint profiles. Its Additional Parameters are one set in the Chat Completion settings that every Custom URL uses, and a Chat Completion preset saves them only when it is bound to the connection. SillyBunny's endpoint profiles (#551) store the URL, key and model of each endpoint, and they store its Additional Parameters too, so a switch of endpoint does not send the body fields and headers of one endpoint to another. Headers can carry a token. A request through a connection profile sends the same values that applying the profile sets. |
| Target seam | `public/scripts/openai-preset-utils.js`: `CUSTOM_ENDPOINT_PARAMETER_KEYS`, `pickCustomEndpointParameters()`, `fillMissingCustomEndpointParameters()`, `getCustomEndpointProfileRequestOverrides()`, and `normalizeCustomEndpointPreset()`, which keeps the three keys only when the profile holds them and gives None empty values. |
| Adapter shape | `openai.js`: `setCustomEndpointPreset()` takes a `parameters` option, stores the picked values on the profile and writes them to `oai_settings`; the `// SillyBunny:` marker above the function explains the option. `bindCustomEndpointParameterFields()` replaces the three `input` handlers of the Additional Parameters dialog: it fills the fields from `oai_settings` and, through `writeCustomEndpointParameter()`, writes each edit to `oai_settings` and to the selected profile, except None, which stores no edit; when the selection changes while the dialog is open, the next edit shows the live values again and is dropped, so the text of the previous profile never reaches the new one (marker on each function and on the call in `onCustomizeParametersClick()`). The Save handler stores the live values (own marker). The dropdown change, Delete and `/custom-endpoint-profile` pass the selected profile as `parameters`; that code is SillyBunny's endpoint profile feature (#551), which has no upstream counterpart. `loadCustomEndpointPresets()` passes the selected profile to `fillMissingCustomEndpointParameters()`, which gives only that profile the live value of each parameter it lacks, and saves the settings when the profile changed (own marker); no other profile gets a copy, because the live headers can hold the token of another provider. Its load-time apply passes no `parameters`, so the saved settings keep the values in effect, which a connection profile can set after its endpoint profile. `syncCustomEndpointPresetSelectionBySecretId()`, which only the application of a connection profile calls, writes the stored values of a newly selected profile to `oai_settings`, empty ones for None, so the values that the connection profile records itself, which come after the secret, still win (marker above the function). Selecting None clears the three values, as it clears the URL, key and model. A profile that stores none leaves the current values. `shared.js`: `getChatCompletionProfileRequestOverrides()` calls `getCustomEndpointProfileRequestOverrides()` in `openai-preset-utils.js`, which gives a connection profile of the Custom source that records none of the three values the ones its `custom-endpoint-profile` stores, empty for None, as applying the profile does (marker on the imports and on the call). `index.html`: the Endpoint Profiles description, under a `<!-- SillyBunny: -->` marker. |
| Protecting tests | `tests/openai-preset-utils.test.js` (normalising, picking and filling the parameters of one profile; `getCustomEndpointProfileRequestOverrides()`); `tests/openai-custom-endpoint-credentials.test.js` ("Custom endpoint profile Additional Parameters": Save of an existing and a new profile, reload, selection with and without stored parameters and of None, Delete including the fall back to None, `/custom-endpoint-profile`, edits in the dialog including a selection while the dialog is open, a connection profile that selects a profile by its secret, and the load-time fill of the selected profile only); `tests/openai-proxy-preset-wiring.test.js` (the load-time apply passes no parameters, `/custom-endpoint-profile` passes the profile, the description text, the live settings load before the profiles); `tests/connection-manager-profile-save.test.js` (a connection profile applies its own Additional Parameters after its endpoint profile); `tests/connection-profile-request-fields.test.js` ("Additional Parameters from the Custom endpoint profile", including a connection profile of another source). |
| Validation | 2026-11-21: root and tests lint with no errors; the tests for changed behaviour failed before the change; the five test files of the pull request (189 tests); the full unit suite (689 suites, 13,794 passed, 3 skipped); `npm run check:frontend-budgets`, `npm run check:frontend-contracts` and `npm run check:design-rules`; `sillybunny-connections-layout.e2e.js` and `connection-profile-change-notice.e2e.js` (69 passed) and six more related specs (`sillybunny-backend-settings`, `nanogpt-controls`, `openrouter-picker-touch`, `openrouter-providers`, `request-errors`, `sillybunny-preset-autosave`; 92 passed); browser probes against a Bun server: the fill (a profile that is not selected gets no copy, and selecting it leaves the live header), an edit in the Additional Parameters dialog (kept with the profile after selecting another profile and again, and in the saved settings), a connection profile without an endpoint profile name or with a deleted one (takes the stored values of the profile its secret selects), and a selection while the dialog is open. The Node.js boot was not run because no server code changed. |
| Rollback path | In `openai.js`, remove the `parameters` option, `parametersToApply` and its two uses from `setCustomEndpointPreset()`, the `parameters:` argument of the dropdown change, Save, Delete and `/custom-endpoint-profile` calls, the `pickCustomEndpointParameters(oai_settings)` spread in the Save handler, the `fillMissingCustomEndpointParameters()` call in `loadCustomEndpointPresets()`, `selectionChanged` and the two `Object.assign(oai_settings, ...)` calls in `syncCustomEndpointPresetSelectionBySecretId()`, and both imports. Replace `writeCustomEndpointParameter()`, `bindCustomEndpointParameterFields()` and its call with the three upstream `input` handlers, which write `oai_settings` and call `saveSettingsDebounced()`. In `shared.js`, remove the marked import changes and the marked call in `getChatCompletionProfileRequestOverrides()`. In `openai-preset-utils.js`, remove `CUSTOM_ENDPOINT_PARAMETER_KEYS`, `pickCustomEndpointParameters()`, `fillMissingCustomEndpointParameters()`, `getCustomEndpointProfileRequestOverrides()`, its field map and the two parameter spreads in `normalizeCustomEndpointPreset()`. Restore the Endpoint Profiles description in `index.html`. Then drop the new tests named under Protecting tests, and restore the changed expectations: the None profile in `tests/openai-preset-utils.test.js`, and the description and the `/custom-endpoint-profile` call in `tests/openai-proxy-preset-wiring.test.js`. Saved data: `normalizeCustomEndpointPreset()` without the spreads builds each profile from its five fields, so it drops the three keys at load, and the next settings save removes them. The live Additional Parameters stay as they were last applied. A value that only an endpoint profile other than the selected one holds is lost. |
| Last reviewed | 2026-11-21, PR #1006. |
| Owner | Preset/API sync owner. |

### `src/private-request-filter.js` - addresses that reach a private host in another form
| Field | Value |
| --- | --- |
| File | `src/private-request-filter.js` |
| Area | Outbound request filtering (SSRF protection). |
| Divergence reason | Upstream's private ranges hold loopback, the private networks and link-local, and compare the address as written. A connection to an unspecified address (`0.0.0.0`, `::`) reaches a service on the server's own host, and an IPv4-mapped IPv6 address (`::ffff:127.0.0.1`) reaches the IPv4 host that it names, so both passed the filter and the strict agent of untrusted requests. SillyBunny blocks them as it blocks the plain form. |
| Target seam | `src/private-address-forms.js` (`unmapIpv4Address()`). |
| Adapter shape | One import, two added ranges (`0.0.0.0/8`, `::/128`) in `privateIpRanges`, and one `unmapIpv4Address()` call each in `#isPrivateIp()` and `#isAllowedPrivateAddress()`, each under a marker. The socket still connects to the address as resolved. |
| Protecting tests | `tests/private-request-filter.test.js` (`addresses that reach this host or a private host in another form`); `tests/search-visit.test.js`. |
| Validation | 2026-11-21: root and `tests/` lint, the two test files, and a live probe under Node.js 24.22.2 and Bun 1.4.4 (a dual-stack loopback server was reached through `0.0.0.0`, `::` and `::ffff:127.0.0.1` before the change and through none of them after it). |
| Rollback path | Remove the import, the two ranges and the two `unmapIpv4Address()` calls from `src/private-request-filter.js`, then delete `src/private-address-forms.js` and the test block. No setting or stored data changes: `privateAddressWhitelist` keeps its format, and a whitelisted IPv4 host stays allowed in its mapped form. |
| Last reviewed | 2026-11-21, open pull request audit (security audit of #1002). |
| Owner | Server runtime integrator. |

### `public/scripts/chats.js` - message style blocks under @adobe/css-tools 4.5
| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` |
| Area | Message rendering: `decodeStyleTags()`, which turns a message's `<style>` blocks into CSS scoped to the message (`.mes_text `) or to an in-chat agent panel. |
| Divergence reason | Upstream pins @adobe/css-tools at 4.4.4. SillyBunny takes 4.5, which gives `@property`, `@counter-style`, `@scope`, `@view-transition` and other at-rules their own node types and parses nested rules inside declarations. `sanitizeRuleSet()` prefixes only rule selectors, so those nodes applied to the whole page: a message could register a theme variable such as `--SmartThemeBodyColor`, and with external media allowed a nested `:root:has(&) #send_form { display: none }` hid the send form. Version 4.4 parsed the at-rules as rules with an `@` selector that the prefix made invalid, and rejected nested CSS. |
| Target seam | `public/scripts/sillybunny-style-tag-scope.js` (`removeUnscopableCss()`). |
| Adapter shape | One marked import, and one marked `removeUnscopableCss(sheet)` call before `sanitizeRuleSet()`. The helper removes every node type outside the 4.4 set, and throws on a nested rule or at-rule, which `decodeStyleTags()` shows as `CSS ERROR` as before. |
| Protecting tests | `tests/unit/sillybunny-style-tag-scope.test.js`; `tests/message-formatting-inline-style.e2e.js` (`keeps message style blocks inside the message`). |
| Validation | 2026-11-23: root and `tests/` lint, both tests, the e2e test failing without the change; 78 message CSS inputs through staging (css-tools 4.4.4) and this change (4.5.0), with external media allowed and forbidden: 58 outputs identical, and the 20 others only the new at-rules removed and nested CSS rejected with a new error text. |
| Rollback path | Remove the import and the call from `chats.js` and delete `sillybunny-style-tag-scope.js` and its unit test, then pin `@adobe/css-tools` to `~4.4.4` in `package.json` and regenerate both lockfiles. Nothing is stored: chats keep their `<style>` text. |
| Last reviewed | 2026-11-23, #1016 (in-range dependency refresh). |
| Owner | Server and data compatibility integrator. |

### `src/byaf.js` - BYAF character image paths
| Field | Value |
| --- | --- |
| File | `src/byaf.js` |
| Area | BYAF character import: `getCharacterImages()`. |
| Divergence reason | Upstream joins the character file's folder and the image path with url-join 5.0. url-join 5.2 rewrites `&` in a path part to `?`, so `images/Tom & Jerry.png` was looked up as `images/Tom ? Jerry.png`, and the import fell back to the default avatar. ZIP entry names are POSIX paths, so `path.posix.join()` builds them without URL rules. It also resolves `./` and repeated slashes, and gives `images/icon.png` instead of `./images/icon.png` for a character file at the archive root. |
| Target seam | none yet; the change is one line. |
| Adapter shape | One marked `path.posix.join(path.posix.dirname(characterPath), imagePath)` line in place of `urlJoin(path.dirname(characterPath), imagePath)`, and no `url-join` import. |
| Protecting tests | `tests/byaf-import.test.js` (`extracts an image whose file name has URL characters in it`). |
| Validation | 2026-11-23: root and `tests/` lint; the test fails with the upstream line and url-join 5.2.0 and passes with the change. |
| Rollback path | Restore the upstream `urlJoin` line and import, then pin `url-join` to `~5.0.0` in `package.json` and regenerate both lockfiles. Cards that were imported keep their stored avatar. |
| Last reviewed | 2026-11-23, #1016 (in-range dependency refresh). |
| Owner | Server and data compatibility integrator. |

### `src/prompt-converters.js`, `src/endpoints/backends/chat-completions.js`, `public/scripts/openai.js`, `public/style.css` and `public/index.html` - prompt cache markers, routing keys and the server request settings
| Field | Value |
| --- | --- |
| File | `src/prompt-converters.js`, `src/endpoints/backends/chat-completions.js`, `public/scripts/openai.js`, `public/style.css`, `public/index.html`. |
| Area | Chat Completions prompt caching: `cache_control` breakpoints, cache routing keys, the OpenAI Responses input, and the Presets rows for the `config.yaml` keys that the server reads for each request. |
| Divergence reason | Upstream marks the first `system` message it finds for OpenRouter (also a mid-chat one), wraps an empty message into an empty text block or throws on an empty content array, marks a trailing assistant prefill when a Post-History Instructions message follows it, fetches the OpenRouter catalog for each request to a Gemini model that it has not yet found cacheable (also while the setting is off), marks only Claude and Gemini models on OpenRouter, sends no routing key except Fireworks' `x-session-affinity`, lifts every `system` message of a Responses request into `instructions`, and reads the caching settings once at start-up. SillyBunny keeps the placement, the catalog lookup and the routing keys in `src/prompt-caching.js`, and shows the settings in Backend ▸ Presets, where a change applies at once. Upstream's `config.yaml` keys and Chat Completion presets are unchanged. |
| Target seam | `src/prompt-caching.js`, `src/endpoints/server-admin.js`, `public/scripts/local-url-utils.js`, `public/scripts/sillybunny-server-request-settings.js`. |
| Adapter shape | `src/prompt-converters.js`: `cachingAtDepthForClaude()`, `cachingAtDepthForOpenRouterClaude()` and `cachingSystemPromptForOpenRouter()` keep their signatures and call `src/prompt-caching.js`. `src/endpoints/backends/chat-completions.js`: the start-up caching constants and the uncached `isOpenRouterModelCacheable()` are removed; one marked call each to `applyClaudeRequestCaching()`, `applyOpenRouterRequestCaching()`, `applyNanoGptRequestCaching()`, `applyElectronHubRequestCaching()`, `applyOpenAiSessionCacheKey()` (Chat Completions, not legacy text completions, and Responses) and `applySessionRoutingKey()` (Mistral and Azure OpenAI `prompt_cache_key`, xAI `x-grok-conv-id`); `claude.enableAdaptiveThinking` is read per request; `convertMessagesToResponsesFormat()` lifts only the leading `system`/`developer` run into `instructions` and keeps a later one in `input` with its text parts. `public/scripts/openai.js`: one import and one call of `shouldForwardChatId()` in `createGenerationParameters()`, the Request Options description (`Tools, media, and reasoning`), and the Server Config card with its state, defaults and init call removed. `public/style.css`: the `.sb-chat-completion-*` rules of the removed card are gone. `public/index.html`: the cache keys of `style.css`, `css/sillybunny-theme.css` and `css/sillybunny-tabs.css` (`20261125a`). |
| Protecting tests | `tests/prompt-caching.test.js`, `tests/prompt-converters.test.js`, `tests/upstream-provider-parity.test.js`, `tests/story-mode-request-controls.test.js`, `tests/unit/sillybunny-cache-routing.test.js`, `tests/unit/sillybunny-server-request-settings.test.js`, `tests/unit/sillybunny-dependent-sets.test.js`, `tests/unit/stylesheet-cache-keys.test.js`, `tests/prompt-caching-settings.e2e.js`, `tests/sillybunny-backend-settings.e2e.js`, `tests/sillybunny-settings-consistency.e2e.js`, `tests/startup-on-demand.e2e.js`, `tests/audit/settings-inventory.e2e.js`. |
| Validation | 2026-11-25, on the merged branch: root and `tests/` lint, `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules` and `git diff --check` pass; the full unit run passes (728 suites); `e2e-related --run` over the changes since `0ffbc129b` ran 341 tests, of which 329 passed and the 12 that failed under load passed when rerun alone; `tests/frontend-performance.e2e.js` and `tests/prompt-caching-settings.e2e.js` pass (31 tests, Chromium, 1440px and 390px); the settings inventory of `settings.backend.presets` passes; captures of the Presets page in Libadwaita Dark and Light, Catppuccin Mocha and Solarized Light at 1440x900 and 390x844 were reviewed. A live check through a local server on OpenRouter (2026-11-25): Claude Haiku 5.5 with the system and depth 0 markers read 20,079 of 21,363 prompt tokens on the second turn, also as a Conversation mode request; a quiet request read the cache only when it carried the routing key of its chat; Gemini 4 Hydrogen, GPT-5.6 Luna and Muse Ember cached without markers. The Qwen path, the direct xAI, Mistral, Azure OpenAI, NanoGPT and Electron Hub paths and the native Claude path were not called: their rules follow each provider's documentation as read on 2026-11-25. |
| Rollback path | Restore upstream's bodies of the three functions in `src/prompt-converters.js`. In `src/endpoints/backends/chat-completions.js`, restore the start-up caching constants, `isOpenRouterModelCacheable()`, the inline marker code of the Claude, OpenRouter, NanoGPT and Electron Hub paths and upstream's `convertMessagesToResponsesFormat()`, and remove the marked calls. In `public/scripts/openai.js`, restore the Fireworks-only `chat_id` condition and remove the import. Remove the `createServerRequestSettings()` call from `public/scripts/sillybunny-backend-pages.js`, `refreshPresets()` and the `sb-openai-prompt-caching` entry from `public/scripts/sillybunny-tabs.js`, and the `data-sb-sensitivity-owned` check from `public/scripts/sillybunny-settings-presentation.js`. Delete `src/prompt-caching.js`, `public/scripts/sillybunny-server-request-settings.js`, `shouldForwardChatId()` in `public/scripts/local-url-utils.js` and their tests, and revert the Lexicon entry A30 and the settings inventory fixture. `src/endpoints/server-admin.js` may keep its `YAMLMap` read fix. The settings are then editable only in `config.yaml` and apply after a restart. Saved user data is unaffected: `config.yaml` keeps upstream's keys, and no preset holds a caching key. |
| Last reviewed | 2026-11-25, issue `#1009`, PR `#1030`. |
| Owner | Server and API compatibility integrator. |

### `src/endpoints/openai.js`, `public/scripts/extensions/stable-diffusion/index.js` and `settings.html` - retired Sora 2 video generation removal
| Field | Value |
| --- | --- |
| File | `src/endpoints/openai.js`; `public/scripts/extensions/stable-diffusion/index.js`; `public/scripts/extensions/stable-diffusion/settings.html`. |
| Area | Image Generation extension: OpenAI provider settings, generation routing, and backend video endpoint. |
| Divergence reason | OpenAI retired `sora-2`, `sora-2-pro`, and the `/v1/videos` API on 24 September 2026 with no direct replacement, so requests to it always fail. Upstream SillyTavern still retains the `/api/openai/generate-video` route, client routing, and `#sd_openai_duration` control. |
| Target seam | `public/scripts/image-model-catalogs.js` (`getOpenAIImageModels()` filters out `sora-2` and `sora-2-pro`); none for the route and control removal. |
| Adapter shape | Marked removals in `src/endpoints/openai.js` (remove `POST /generate-video` and the unused `abortOnRequestClose` and `delay` imports), `public/scripts/extensions/stable-diffusion/index.js` (remove the `isSora2` `/api/openai/generate-video` branch and `openai_duration` default, load, handler, and listener), and `public/scripts/extensions/stable-diffusion/settings.html` (remove the `data-sd-model="sora-2,sora-2-pro"` `#sd_openai_duration` control). Saved `extension_settings.sd.openai_duration` keys are ignored without migration. |
| Protecting tests | `tests/image-model-catalogs.test.js`; `tests/image-model-discovery.test.js` (`OpenAI video generation route is removed after Sora 2 retirement`); `tests/image-model-selection.test.js` (`OpenAI image generation and settings omit retired Sora 2 video paths`); `tests/unit/settings-inventory.test.js`; `tests/audit/settings-inventory.e2e.js` (`settings.customize.extensions:subpages`). |
| Validation | 2026-11-24 (fresh install boot, settings save): root and `tests/` ESLint (0 errors), focused Jest suites (7 suites, 152 passed), full Jest suite on Windows (710 passed, 1 skipped, 12 failed from unrelated Windows symlink/git-path environment errors), `npm run check:frontend-budgets`, `npm run build:frontend`, `bun src/server-init.js`, `bun test ./tests/character-index.test.js` (13 pass, 1 skip), Bun 1.4.4 and Node.js 24.22.1 live boot smokes (`GET /` 200, `POST /api/openai/generate-video` 404, `POST /api/openai/generate-image` without key 400), and Chromium `tests/audit/settings-inventory.e2e.js` (`settings.customize.extensions:subpages`, 1 passed). |
| Rollback path | Restore `POST /generate-video` and the `abortOnRequestClose` and `delay` imports in `src/endpoints/openai.js`; restore `openai_duration`, `onOpenAiDurationSelect()`, the `isSora2` branch in `generateOpenAiImage()`, and the `#sd_openai_duration` binding in `public/scripts/extensions/stable-diffusion/index.js`; restore the `data-sd-model="sora-2,sora-2-pro"` block in `public/scripts/extensions/stable-diffusion/settings.html`; add `#sd_openai_duration` back to `tests/fixtures/settings-inventory.json`; and remove the two regression tests in `tests/image-model-discovery.test.js` and `tests/image-model-selection.test.js`. No stored user settings are modified or deleted. |
| Last reviewed | 2026-11-24, issue #1025. |
| Owner | Server and image-generation provider integrator. |

### `src/constants.js`, `src/users.js`, `src/endpoints/chats.js`, `src/server-startup.js` and `src/server-main.js` - conversation storage
| Field | Value |
| --- | --- |
| File | `src/constants.js`, `src/users.js`, `src/endpoints/chats.js`, `src/server-startup.js`, `src/server-main.js`. |
| Area | User folders, chat persistence and API routing: where conversation mode stores its conversations on the server. |
| Divergence reason | Upstream has no place for conversations. SillyBunny's conversation mode keeps each conversation in a folder of its own under the user's data, with one chat file per chat in the roleplay chat format, in place of one object in `settings.json`, so that a conversation chat gets the same locking, integrity check, destructive-save guard, backups and recovery states as a roleplay chat, with no cap on its messages. Five upstream-origin files carry the seams: the folder needs a user directory key, a chat of that folder needs the chat save code and its error classes, the routes need a mount, and the list index needs closing at exit. |
| Target seam | `src/conversation-paths.js` (ids, paths and the recovery target of a chat), `src/conversation-store.js` and `src/conversation-schema.js` (the store), `src/endpoints/sillybunny-conversation.js` (the routes), `src/chat-recovery.js` (the `conversation` target type, a fork-owned file). |
| Adapter shape | `src/constants.js`: one `conversations` line in `USER_DIRECTORY_TEMPLATE`, which puts the folder in the startup folder creation, the account backup ZIP, the import whitelist and the account purge. `src/users.js`: its `UserDirectoryList` typedef line. `src/endpoints/chats.js`: `export` on `IntegrityMismatchError`, `InvalidChatDataError` and `DestructiveChatSaveError`; in `updateChatRecords()` one early return for a `conversationChat` target, which hands the location from `resolveConversationChatTarget()` to `updateChatRecordsAt()`, the read, update and save that the function held before; one import. `src/server-startup.js`: one import and one `app.use('/api/sillybunny-conversation', ...)`. `src/server-main.js`: one import and one `conversationIndex.close()` next to `characterIndex.close()` in `exitProcess()`. The routes under that prefix are new; the old ones and the alias `/api/sillybunny/conversation` are gone. |
| Protecting tests | `tests/conversation-user-directory.test.js`, `tests/conversation-update-chat-records.test.js`, `tests/conversation-routes.test.js` (also reads `src/server-startup.js` for the one mount), `tests/conversation-store.test.js`, `tests/conversation-store-chats.test.js`, `tests/conversation-store-index.test.js`, `tests/conversation-index.test.js` (also under `bun test`; `tests/pr-checks-workflow.test.js` checks the Bun job runs it), `tests/conversation-paths.test.js`, and for the unchanged roleplay targets `tests/chat-recovery-endpoints.test.js`, `tests/chat-integrity-rotation.test.js` and `tests/server-generation-commit.test.js`. |
| Validation | 2026-11-24: root and `tests/` lint; `npm run test:unit` in `tests/` (729 suites); boots with `bun server.js` and `node server.js` on a throwaway data root with one request to each route; `e2e-related --run`. |
| Rollback path | Remove the `conversations` line of `USER_DIRECTORY_TEMPLATE` in `src/constants.js` and its line in the `UserDirectoryList` typedef of `src/users.js`; the `export` on `IntegrityMismatchError`, `InvalidChatDataError` and `DestructiveChatSaveError` and the `conversationChat` early return of `updateChatRecords()`, with its import, in `src/endpoints/chats.js` (`updateChatRecordsAt()` folds back into the function); the `sillyBunnyConversationRouter` import and mount in `src/server-startup.js`; and the `conversationIndex` import and its `close()` call in `src/server-main.js`. Then delete the fork-owned modules named under Target seam and `src/conversation-index.js`. The conversations stay on disk under `conversations/`, where the account import and purge no longer know them. An older build keeps its conversations in `settings.json`, so a user who goes back restores the old object by hand from `backups/_conversation_migration/<date>/sillybunny_conversation.json`, which the migration writes before it trims `settings.json`. |
| Last reviewed | 2026-11-24, conversation mode rework, task 1T. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/data-maid.js` - uploads that conversation chats name
| Field | Value |
| --- | --- |
| File | `src/endpoints/data-maid.js`. |
| Area | The images and files that Data Maid takes as in use (`#parseAllChats()`, read by `#collectImages()` and `#collectFiles()`). |
| Divergence reason | Data Maid offers a file of the user's images and files for deletion unless a chat in `chats/` or `group chats/` names it. A chat of a conversation is in `conversations/<conversationId>/chats/`, which upstream does not read, so an upload or a generated picture that only a conversation chat names would be listed as loose while the chat still shows it. |
| Target seam | `src/conversation-media-references.js` (`readConversationChatMessages()`). |
| Adapter shape | One import and one marked line at the end of `#parseAllChats()`, which adds the messages of every `conversations/<conversationId>/chats/<chatId>.jsonl` to the messages that the two roleplay chat folders gave. The reader checks each id with `isConversationId()` and `isChatId()` and each path with `getChatFilePath()`, and returns a generated image (`extra.image_url`) as an `extra.media` entry on its copy. It never throws, because `#parseAllChats()` answers an empty list on any error. The group avatar is `conversations/<conversationId>/avatar.<ext>`, a folder that Data Maid does not list, so it has no entry. `tests/sillybunny-chats-archive.test.js` mocks `src/util.js` by name, so its mock lists the two writers that `src/chat-recovery.js` imports. |
| Protecting tests | `tests/data-maid-conversations.test.js`, `tests/data-maid-external-media.test.js`, `tests/data-maid-fonts.test.js`, `tests/sillybunny-chats-archive.test.js`. |
| Validation | 2026-11-24: root and `tests/` lint; `npm run test:unit` in `tests/`; `e2e-related --run`; `bun server.js` and `node server.js` on throwaway data roots, with a conversation whose chat names an upload, a generated image and a file, and `POST /api/data-maid/report` listing only the two loose files. |
| Rollback path | Remove the import and the marked line at the end of `#parseAllChats()`, then delete `src/conversation-media-references.js`. No stored data changes. Data Maid then lists the files that only a conversation chat names as loose again. |
| Last reviewed | 2026-11-24, conversation mode rework, task 2B. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/settings.js` - conversation migration before a settings read
| Field | Value |
| --- | --- |
| File | `src/endpoints/settings.js`. |
| Area | Settings: `POST /api/settings/get`, which gives the page the stored settings at boot. |
| Divergence reason | SillyBunny moves the conversations out of `settings.json` into the user's `conversations/` folder and takes them out of the settings file in the same step. A page takes its settings version from `POST /api/settings/get`, so the move has to finish before that read: a move that ran after the page had loaded its settings would make the page's next settings save fail on an old version. Upstream's `/get` handler only reads the file. |
| Target seam | `ensureMigrated()` in `src/conversation-migration.js`. |
| Adapter shape | One import and one `try` block at the start of the `/get` handler that calls `ensureMigrated(request.user)` before `settings.json` is read, and logs an error that it throws and goes on. It runs on every read: `ensureMigrated()` costs one `stat` when the file has not changed, and runs the check again when a save, a restore or a reset changed it. |
| Protecting tests | `tests/conversation-settings-read-migration.test.js` (the real `/get` and `/save` routes and the conversation routes: the answer after the migration, the first settings save of the page after a conversation request, an old object that came back, a user with nothing to migrate, a failed migration), `tests/conversation-migration.test.js`, `tests/conversation-migration-routes.test.js`. |
| Validation | 2026-11-24: root and `tests/` lint; `npm run test:unit` in `tests/`; the protecting test fails with the call removed and passes with it. |
| Rollback path | Remove the import and the `try` block at the start of the `/get` handler. Settings are then read as upstream reads them. A user whose conversations have not moved yet has them moved by the first conversation route that needs the new layout, after the page has loaded its settings, so the page's next settings save is refused for an old version until the page reloads. No stored data changes. |
| Last reviewed | 2026-11-24, conversation mode rework, task 2A. |
| Owner | Settings and conversation integrator. |

### `public/scripts/welcome-screen.js` - Home recent chats and pins of conversations
| Field | Value |
| --- | --- |
| File | `public/scripts/welcome-screen.js`, with the fork-owned `public/scripts/templates/sillybunnyHome.html` and `public/scripts/sillybunny-home/recent-chat.js`. |
| Area | Home: the Recent Chats rows of Conversation Mode, their pin key, and how Home opens, renames and deletes them. |
| Divergence reason | Home lists the recent chats of Conversation mode among those of roleplay. A chat of a conversation is no file in `chats/`, so a row names it by the id of the conversation and the id of the chat, in place of a character or group and a branch, and pins it under a key built from them. The list of conversations is read from the server once the page has started, so Home waits for it, for a short time at most. |
| Target seam | `getConversationWelcomeChats()`, `loadConversationWelcomeChats()`, `openConversationWorkspaceForAvatar()`, `renameConversationChat()` and `deleteConversationWelcomeChat()` in `public/scripts/sillybunny-conversation/`, and `readRecentChatIdentity()` in `public/scripts/sillybunny-home/recent-chat.js`. |
| Adapter shape | A recent chat of a conversation carries `conversation_id` and `conversation_chat_id` (the template writes `data-conversation-id` and `data-conversation-chat-id`), and `PinnedChatsManager.getKey()` keys its pin `conversation_<conversationId>_<chatId>`, which is the key that the migration gives old pins. `getRecentChats()` awaits `loadConversationWelcomeChats()`, which waits for the list of conversations for three seconds at most. The open and the delete await the promises that the Conversation functions return. The rename of the parameters from `branchId` to `chatId` in the Home functions that were already adapters follows the stored names. |
| Protecting tests | `tests/unit/sillybunny-home-recent-chat.test.js`, `tests/unit/sillybunny-home-focus.test.js`, `tests/sillybunny-conversation-settings-store.test.js` (the fields of a recent chat), `tests/home-assistants.e2e.js`, `tests/home-layout.e2e.js`, `tests/home-state.e2e.js`. |
| Validation | 2026-11-24: root and `tests/` lint; `npm run test:unit` in `tests/`; `e2e-related --run 0ac0cb9df` (the Home specs among 23 specs). |
| Rollback path | Revert the `SillyBunny:` hunks of the conversation rows in `public/scripts/welcome-screen.js`: the `conversation_id` and `conversation_chat_id` fields, the pin key built from them in `PinnedChatsManager.getKey()`, the awaited `loadConversationWelcomeChats()` call in `getRecentChats()` and the awaited open and delete calls, with the matching attributes of `sillybunnyHome.html` and `readRecentChatIdentity()` in `public/scripts/sillybunny-home/recent-chat.js`. A row would then name a branch, which only the settings-based store had, so this rollback goes together with the conversation storage entry above. Pins that the migration moved to the new key stop matching. No stored data changes. |
| Last reviewed | 2026-11-24, conversation mode rework, task 2A. |
| Owner | UI overhaul integrator. |

### `src/endpoints/characters.js` - conversations of a deleted or renamed card
| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js`. |
| Area | `POST /api/characters/delete` and `POST /api/characters/rename`: what each does to the conversation folders of the user. |
| Divergence reason | A conversation names its characters by their avatar file. Upstream's delete and rename routes change the card, its chats, its backups and its thumbnail, and nothing else, so a conversation would keep a file name that is gone or old. SillyBunny deletes the conversations of a card that is deleted with its chats, and rewrites the avatar file name in every conversation that names a renamed card. |
| Target seam | `deleteConversationsOfCharacter()` and `renameCharacterInConversations()` in `src/conversation-cleanup.js`, built on `src/conversation-store.js`. |
| Adapter shape | One import; in `/rename`, one `await renameCharacterInConversations()` after the card is renamed and before the answer; in `/delete`, one call to `deleteConversationsOfCharacter()` after the card and its metadata are deleted, only when `delete_chats` is true. Each call answers a count and never throws, so a conversation that cannot be changed is logged and cannot fail the route or undo a rename. |
| Protecting tests | `tests/conversation-cleanup-routes.test.js` (the real routes), `tests/conversation-cleanup.test.js`, `tests/character-route-inputs.test.js` (the routes' own guards). |
| Validation | 2026-11-25: root lint and ESLint on the changed test files (`npm run lint` in `tests/` has one error in `conversation-mode-scoped-profile.test.js`, unchanged since the work branch `e58d6e751`); `npm run test:unit` in `tests/` (747 suites); `e2e-related --run e58d6e751` and the specs that call these routes (persona editor, persona folders, temporary chat, conversation start picker, conversation message actions; 124 passed); `bun server.js` and `node server.js` on throwaway data roots with a `curl` to `/rename` and `/delete` that changed and deleted a conversation; each route test fails with its call removed. |
| Rollback path | Remove the import, the `await renameCharacterInConversations()` call in `/rename` and the `deleteConversationsOfCharacter()` call in `/delete` with its `delete_chats` condition. A card that is deleted with its chats then leaves its conversation folders on disk, and a renamed card leaves the old avatar file name in every conversation that names it. No stored data changes. |
| Last reviewed | 2026-11-25, conversation mode rework, task 3A. |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/avatars.js` - conversations of a deleted persona
| Field | Value |
| --- | --- |
| File | `src/endpoints/avatars.js`. |
| Area | `POST /api/avatars/delete`, the one route that deletes a persona (`deletePersona()` in `public/scripts/personas.js` calls it for every way of deleting one): what it does to the conversation folders of the user. |
| Divergence reason | A conversation belongs to one persona. Upstream's delete route removes the persona file and its thumbnail, so the persona's conversations would stay in the user's folder with no persona to show them. SillyBunny deletes them with the persona. |
| Target seam | `deleteConversationsOfPersona()` in `src/conversation-cleanup.js`, built on `src/conversation-store.js`. |
| Adapter shape | One import and one call after the persona file is unlinked and its thumbnail is dropped. The call is synchronous, so the handler stays a plain function, which keeps a throw from a bad body an Express error and not a request that never answers. It answers a count and never throws, so a conversation that cannot be deleted is logged and cannot fail the route. |
| Protecting tests | `tests/conversation-persona-delete-route.test.js` (the real route), `tests/conversation-cleanup.test.js`, `tests/hostile-file-names-media.test.js` (the route's own guards). |
| Validation | 2026-11-25: root lint and ESLint on the changed test files; `npm run test:unit` in `tests/` (747 suites); the persona specs above; `bun server.js` and `node server.js` on throwaway data roots with a `curl` to `/api/avatars/delete` that deleted the persona's conversation; the route test fails with the call removed. |
| Rollback path | Remove the import and the `deleteConversationsOfPersona()` call in `/delete`. A deleted persona then leaves its conversation folders on disk. No stored data changes. |
| Last reviewed | 2026-11-25, conversation mode rework, task 3A. |
| Owner | Server and data compatibility integrator. |

### `public/script.js` - Delete messages takes the selection mode
| Field | Value |
| --- | --- |
| File | `public/script.js` (`openMessageDelete`). |
| Area | Roleplay's "Delete messages": Options > Delete messages and `/del` with no number. |
| Divergence reason | Upstream's Delete messages shows a checkbox on each message, takes one message and everything after it, and confirms with a bar. SillyBunny gives roleplay and conversation mode one selection mode: any messages, Shift ranges, Select All, a count, and Delete behind a confirmation. A user then learns one way to delete several messages, and the entry points, ids and events that other code relies on stay the same. |
| Target seam | `public/scripts/sillybunny-message-selection.js` (`openMessageSelection`), on `public/scripts/sillybunny-editor/message-selection.js`. |
| Adapter shape | `openMessageDelete` keeps its guard (a reply that is generating refuses the mode), tracks a monotonic `messageDeleteRequestId` and `chatRenderVersion` (`isStillWanted`), and calls `openMessageSelection({ deleteToolCalls, isStillWanted, syncWindowControls, onExit })` through a dynamic `import()`, which sets and clears `is_delete_mode`; `clearChat()` resets `is_delete_mode = false` even if selection mode has not mounted its cancel button yet, and `syncWindowControls` calls `printMessages()` when a tail cut empties the rendered window of a non-empty chat or `syncChatHistoryWindowControls()` otherwise. The refusal changes nothing, where upstream still set the flag and hid the swipe buttons. Upstream's `.mes` click handler, `#dialogue_del_mes_ok` and `#dialogue_del_mes_cancel` handlers stay in the file and have no effect: the checkboxes they read are never shown, and the bar's buttons are replaced when the mode first starts. A selection that ends at the last message is cut in one step, as the delete bar did, with one `MESSAGE_DELETED` (`cutTail()` in the seam); any other selection goes through the exported `deleteMessage` once per message, as `/cut` does, then `saveChatConditional({ allowShrink: true })`. `removeRenderedMessagesFrom` is a new export of `script.js` for the cut (it calls the private `unobserveChatMessageResize`), marked `SillyBunny:`, and the export snapshot of `tests/script-export-surface.test.js` has it. A stylesheet key moved in `public/index.html` (`sillybunny-tabs.css`) and `public/scripts/power-user.js` (`sillybunny-chat-styles.css`). |
| Protecting tests | `tests/message-selection-roleplay.e2e.js`; `tests/unit/sillybunny-message-selection-utils.test.js`; `tests/unit/sillybunny-message-selection-races.test.js`; `tests/frontend/DeleteToolCalls.e2e.js`; `tests/foundation/message-actions.e2e.js` (`delete mode is the selection mode`); the `chat.roleplay.*` surface audit (state `delete-mode`); `tests/unit/sillybunny-selection-mode.test.js`. |
| Validation | 2026-11-25: root and `tests/` lint; the full unit run (756 suites); `npm run check:frontend-budgets`; `e2e-related --run efb8e0ff6` (165 tests in 11 specs); the foundation message-actions spec on port 5421 (94 passed; the edit-row Cancel test fails the same way on the commit before the selection mode); the foundation conversation spec on chromium-desktop (the same two failures as before the selection mode); the surface audit of `chat.roleplay.*`, `chat.conversation.*`, `menu.message.roleplay` and `menu.message.conversation` (13 of 13); the selection specs in Chromium and WebKit. |
| Rollback path | Put the body of `openMessageDelete()` back to upstream's (the `#dialogue_del_mes` bar, the `.del_checkbox` elements and `is_delete_mode`), remove the `removeRenderedMessagesFrom` export of `public/script.js` and its line in `tests/__snapshots__/script-export-surface.test.js.snap`, and delete `public/scripts/sillybunny-message-selection.js` and `public/scripts/sillybunny-message-selection-utils.js`. Upstream's click and button handlers are still in the file, so they work again at once. Conversation mode keeps its own use of `public/scripts/sillybunny-editor/message-selection.js`. No stored data changes. |
| Last reviewed | 2026-11-25, conversation mode rework, task 3C. |
| Owner | UI overhaul integrator. |

### `public/script.js` - the zoomed avatar opens through the avatar viewer
| Field | Value |
| --- | --- |
| File | `public/script.js` (the `$(document).on('click', '.mes .avatar', …)` handler; `dragElement` and `loadMovingUIState`, which only that handler used, leave the import lists); `public/index.html` (the cache key of `css/sillybunny-theme.css` only). |
| Area | The zoomed avatar of a message in roleplay, which conversation mode now opens through the same code. |
| Divergence reason | Upstream's click handler of a message avatar builds the zoomed window in place, and conversation mode had a second copy of that code that placed the picture at another corner and kept its Moving UI position apart. SillyBunny has one module that opens, toggles and closes the zoomed avatar, so the picture of one character opens at the same place and with the same saved position in both modes. |
| Target seam | `public/scripts/sillybunny-avatar-viewer.js` (`toggleZoomedAvatar`, `getZoomedAvatarKey`), on `#zoomed_avatar_template`, `dragElement` and `loadMovingUIState`. |
| Adapter shape | The handler keeps its DOM reading (the message's `is_user` and `is_system` attributes, the picture and thumbnail sources, the persona and character checks) and, in place of the code that built the window, calls `toggleZoomedAvatar({ file, src })` through a dynamic `import()`, so that the module is no part of the start-up. The key, the `zoomFor_<key>` id, the `forChar` attribute, the removal of other windows without Moving UI, the fade, `loadMovingUIState()`, `dragElement()` and the magnifier moved into the module unchanged, so a position that Moving UI saved before the change is still used. A message that gives no picture opens nothing, where upstream opened an empty window. The Close keydown handler above the click handler and the Escape handling of `RossAscends-mods.js` are unchanged. `chrome.js` of conversation mode calls the same function with the avatar file alone, which gives the card's own picture; the window has no class of its own there, and no rule of `sillybunny-conversation.css` places it, so roleplay's rules in `style.css` and `sillybunny-theme.css` do in both modes. |
| Protecting tests | `tests/avatar-viewer.e2e.js`; `tests/sillybunny-avatar-viewer.test.js`; `tests/android-avatar-resource-budget.test.js` (the handler's reading and its call); `tests/has-scope.e2e.js`; `tests/picture-overlays.e2e.js`; the `panel.moving.zoomed-avatar` audit surface. |
| Validation | 2026-11-25: root lint and `tests/` lint (0 errors); the full unit run (799 suites, 17,440 tests passed, 5 skipped); `npm run check:frontend-budgets`; `frontend-performance.e2e.js` (853 resources, as before the change); `e2e-related --run 8857a3bf4` (306 tests in 18 specs, all passed); `picture-overlays.e2e.js` (19 passed); the surface audit of `chat.conversation.timeline`, `chat.conversation.details`, `chat.conversation.composer`, `menu.message.conversation`, `header.conversation.content`, `header.conversation.group`, `header.conversation.sidebar` and `panel.moving.zoomed-avatar` (14 of 14); `tests/avatar-viewer.e2e.js` fails 7 of 9 on the code before the change. |
| Rollback path | Put the window code back in the handler in place of the `toggleZoomedAvatar()` call, restore the `dragElement` and `loadMovingUIState` imports, and delete `public/scripts/sillybunny-avatar-viewer.js`. Conversation mode then calls a module that is gone, so its avatar clicks in `chrome.js` go too, or its own copy of the window code comes back. A Moving UI position that was saved under `zoomFor_<key>` is still used by the handler. No stored data changes. |
| Last reviewed | 2026-11-25, conversation mode rework, task 7. |
| Owner | UI overhaul integrator. |

### `src/endpoints/users-admin.js` - conversation index cleanup on user purge
| Field | Value |
| --- | --- |
| File | `src/endpoints/users-admin.js` (`POST /delete`, when `request.body.purge` is truthy). |
| Area | Account administration: dropping purged user conversation previews from `_cache/conversations.sqlite`. |
| Divergence reason | `TODO(copy)` |
| Target seam | `conversationIndex.retain()` in `src/conversation-index.js`. |
| Adapter shape | Imports `conversationIndex` and calls `conversationIndex.retain(directories.conversations, [])` in a best-effort `try/catch` right after `fsPromises.rm(directories.root, { recursive: true, force: true })` removes a purged user's data folder; both hunks carry `SillyBunny:` markers. |
| Protecting tests | `tests/users-admin-routes.test.js` (`purge: true` removes purged user's rows from `conversationIndex`). |
| Validation | 2026-11-27: root lint and `tests/` lint; `npm run test:unit --prefix tests -- users-admin-routes.test.js conversation-index.test.js`; `bun test ./tests/conversation-index.test.js`. |
| Rollback path | `TODO(copy)` |
| Last reviewed | 2026-11-27, PR #1047 review fixes. |
| Owner | `TODO(copy)` |

### `public/script.js` - Continue saves stored message text
| Field | Value |
| --- | --- |
| File | `public/script.js` (`Generate()`: the `coreChat` map, both Continue prefix assignments, and the two removed `promptReasoning.removePrefix(continue_mag)` calls). |
| Area | Continue generation persistence when prompt-only regex, attachments, media titles, or prompt reasoning alter the prompt copy. |
| Divergence reason | The port of upstream SillyTavern PR #6130 (merge `c39479adc`, in upstream `staging` since 2026-11-15) matches upstream except for the source of `original_mes`: `chatItem.mes` instead of upstream's `message`. Upstream's `message` is the stored text before any regex. In SillyBunny the local `message` of the `coreChat` map is the prompt source: the substituted first message (`firstPromptMessage`, which SillyBunny does not write back to `chat[0].mes`), an empty string for a hidden companion history host, and the output of the in-chat agent regex scripts. Using it would save those values over the stored message on Continue. |
| Target seam | `Generate()` in `public/script.js`. |
| Adapter shape | One line, `original_mes: chatItem.mes`, in the object that the `coreChat` map returns, marked `SillyBunny:`. The two `continue_mag = coreChat[j].original_mes ?? coreChat[j].mes` assignments and the removal of both `promptReasoning.removePrefix(continue_mag)` calls are upstream's lines and carry no marker. |
| Protecting tests | `tests/story-mode-request-controls.test.js` (`Continue preserves stored message text`: OpenAI non-streaming, text completion non-streaming and streaming, in-chat agent regex, first message with a macro). All five fail without the change. |
| Validation | 2026-11-28: `npx eslint public/script.js`, `npx eslint story-mode-request-controls.test.js` in `tests/`, `npm run test:unit -- story-mode-request-controls.test.js`, `npm run check:frontend-budgets`. |
| Rollback path | Remove the `original_mes: chatItem.mes` line, restore `continue_mag = coreChat[j].mes` at both sites and the two `promptReasoning.removePrefix(continue_mag)` calls in `public/script.js`, and remove the five Continue tests from `tests/story-mode-request-controls.test.js`. Stored chats are unchanged. |
| Last reviewed | 2026-11-28, PR #1052 review (compared with upstream `c39479adc`). |
| Owner | Core frontend and generation runtime integrator. |

### `public/scripts/extensions/expressions/index.js` and `public/css/mobile-styles.css` - idle poll caching and simplified icon-control selectors
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/expressions/index.js`, `public/css/mobile-styles.css` |
| Area | Expressions 2-second `moduleWorker` poll and mobile icon-control `:has()` selector matching. |
| Divergence reason | Upstream `expressions/index.js` calls `removeExpression()`, `$('#visual-novel-wrapper').is(':visible')`, `offlineMode.is(':visible')`, and jQuery `.show()`/`.hide()` every 2 seconds even on the idle Home view or in hidden tabs, causing repeated computed-style reads and layout flushes. The fork's icon-control override in `mobile-styles.css` chained five `:has()` pseudo-classes per button; collapsing them to one `:has()` (two for the `input[hidden] +` branch) matches the same elements with less selector work during style recalculation. |
| Target seam | Local boolean state guards (`expressionRemovedForEmptyChat`, `lastVnMode`, `vnWrapperInitialized`, `lastOfflineModeDisplayed`, `pendingNewChat`) in `public/scripts/extensions/expressions/index.js`; shared icon-control sizing contract in `public/css/sillybunny-theme.css` and `tests/icon-control-sizing-css.test.js`. |
| Adapter shape | `expressions/index.js`: preserve `newChat` in `pendingNewChat` before skipping `moduleWorker()` when `document.hidden` and consume it into `isNewChat` once visible; run `removeExpression()` once per transition into an empty chat; cache visual-novel wrapper and offline banner visibility states so jQuery `.show()`/`.hide()` and `.is(':visible')` run only when state changes; reset `expressionRemovedForEmptyChat` in `setImage()` and `lastOfflineModeDisplayed` in `removeExpression()`. `mobile-styles.css`: mark the icon-control rule with `/* SillyBunny: ... */` and collapse the four `:not(:has(> ...))` predicates into `:not(span, small, b, strong)` on the `:only-child` branches and `:not(:has(> :is(span, small, b, strong)))` on the `input[hidden] +` branches. |
| Protecting tests | `tests/unit/sillybunny-idle-render-hotfixes.test.js`, `tests/icon-control-sizing-css.test.js`, `tests/mobile-css-budgets.test.js`, `tests/css-has-scope.test.js`. |
| Validation | 2026-11-27: `npm run lint`, `npm run lint --prefix tests`, `npm run check:frontend-budgets`, and focused unit suites covering idle Home, hidden-tab `newChat` preservation, and mobile icon-control sizing/markers. |
| Rollback path | Remove the cached state flags (`expressionRemovedForEmptyChat`, `lastVnMode`, `vnWrapperInitialized`, `lastOfflineModeDisplayed`, `pendingNewChat`), the `document.hidden` early return, and the state guards in `public/scripts/extensions/expressions/index.js` to restore unconditional 2-second jQuery calls. Restore the expanded `:not(:has(> ...))` chain in `public/css/mobile-styles.css` and `tests/icon-control-sizing-css.test.js`. No stored settings or user data change. |
| Last reviewed | 2026-11-27, PR #1019 review fixes. |
| Owner | Frontend performance owner. |

### `public/scripts/keyboard.js` and `public/scripts/a11y.js` - combined selector queries and scoped observer rescans
| Field | Value |
| --- | --- |
| File | `public/scripts/keyboard.js`, `public/scripts/a11y.js` |
| Area | Global `document.body` `MutationObserver` callbacks for keyboard focusability and ARIA roles. |
| Divergence reason | Upstream `keyboard.js` executes 30 separate `querySelectorAll` calls per mutated element and rescans the entire descendant subtree on every `class` attribute toggle (including unrelated classes on `document.body` or panel roots). Upstream `a11y.js` runs `querySelectorAll(a11ySelector)` and iterates all 8 rule entries on every added leaf node during chat streaming. Both caused thousands of redundant DOM queries and style checks during streaming, tab switches, and dialog opens. |
| Target seam | Cached combined selector and descendant-class set (`rebuildSelectorCaches()`, `collectDescendantAffectingClasses()`, `classChangeAffectsDescendants()`) in `public/scripts/keyboard.js`; leaf-element and root-match gate in `applyA11yRules()` in `public/scripts/a11y.js`. |
| Adapter shape | `keyboard.js`: build one comma-joined selector string (invalidated by `registerInteractableType()`), observe `class` with `attributeOldValue: true`, rescan descendants only when `disabled`, `not_focusable`, a class referenced as an ancestor in `interactableSelectors`, or a class named inside a `:not()`, `:is()`, `:where()` or `:has()` argument changed (a selector that cannot be read makes every class count), and skip descendant `querySelectorAll` when `childElementCount === 0`. `a11y.js`: test `element.matches(a11ySelector)` before running the rule loop and skip `element.querySelectorAll(a11ySelector)` when `element.childElementCount === 0`. |
| Protecting tests | `tests/unit/sillybunny-observer-search-hotfixes.test.js`, `tests/unit/sillybunny-keyboard-selector-cache.test.js`, `tests/unit/sillybunny-keyboard-enter.test.js`, `tests/unit/composer-control-roles.test.js`, `tests/unit/top-bar-control-roles.test.js`, `tests/unit/sillybunny-entity-tag-accessibility.test.js`. |
| Validation | 2026-11-23: `npm run lint`, `tests/` eslint on modified files, `npm run check:frontend-budgets`, `npm run check:design-rules`, `npm run check:frontend-contracts`, and focused keyboard/a11y/observer unit suites covering streaming leaf nodes, class toggles, and dynamic controls. |
| Rollback path | Remove `rebuildSelectorCaches()`, `collectDescendantAffectingClasses()`, `readClassName()`, `getCombinedInteractableSelector()`, `classChangeAffectsDescendants()`, `attributeOldValue: true`, and the `scanDescendants` gate in `public/scripts/keyboard.js` to restore upstream per-selector scans. Restore `[element, ...element.querySelectorAll(a11ySelector)]` in `public/scripts/a11y.js`. No stored settings or user data change. |
| Last reviewed | 2026-11-23, Track 1 Slice 1B performance pass. |
| Owner | Frontend performance owner. |

### `public/script.js`, `public/scripts/reasoning.js` and `public/scripts/util/stream-fadein.js` - streaming reasoning dirty-checks, scroll coalescing, and segmenter reuse
| Field | Value |
| --- | --- |
| File | `public/script.js`, `public/scripts/reasoning.js`, `public/scripts/util/stream-fadein.js` |
| Area | Streaming message updates, reasoning DOM/regex updates, `#chat` scroll viewport-anchor refreshes, and stream fade-in text segmentation. |
| Divergence reason | During prose streaming after a completed reasoning block, upstream `ReasoningHandler.updateDom()` re-formatted and morphed the unchanged reasoning block on every prose tick, `updateReasoning()` ran `getRegexedString()` twice per tick, `updateReasoningUI()` constructed a handler and morphed empty reasoning on every plain message, `refreshObservedChatMessageResizeViewportStates()` ran synchronously on every scroll event and forced full linear anchor scans, `setFirstSwipe()` deep-cloned `message.extra` on every intermediate tick, and `segmentTextInElement()` allocated a new `Intl.Segmenter` and wrote `innerText` on every tick. |
| Target seam | Binary search in `public/scripts/chat-render-lifecycle/anchor.js`; private dirty-tracking fields in `ReasoningHandler` (`public/scripts/reasoning.js`); module-level `segmenterCache` in `public/scripts/util/stream-fadein.js`; rAF coalescing and shallow intermediate swipe updates in `public/script.js`. |
| Adapter shape | `script.js`: skip anchor scans in `captureChatMessageResizeViewportState()` while pinned near the bottom during active streaming; coalesce `refreshObservedChatMessageResizeViewportStates()` to one `requestAnimationFrame` callback and cancel it in `disposeChatMessageResizeObserver()`; default `refreshChatMessageResizeState()` to the microtask-shared delivery viewport state; shallow-copy `extra` during intermediate `setFirstSwipe()` ticks while keeping full `structuredClone` on initial/final/stop paths. `reasoning.js`: fast-path plain messages without reasoning in `updateReasoningUI()`; cache raw/regexed reasoning inputs in `updateReasoning()` and rendered text/DOM in `updateDom()`. `stream-fadein.js`: cache `Intl.Segmenter` per granularity and assign `span.textContent`. |
| Protecting tests | `tests/chat-render-lifecycle-anchor.test.js`, `tests/chat-render-lifecycle-script-wiring.test.js`, `tests/mobile-streaming.test.js`, `tests/unit/sillybunny-streaming-hotfixes.test.js`, `tests/reasoning-token-accounting.test.js`. |
| Validation | 2026-11-23: `npm run lint`, `tests/` eslint on modified files, and focused streaming, reasoning, anchor, and chat-render-lifecycle unit suites covering long-chat scrolling, streaming after completed reasoning, and stream fade-in segmentation. |
| Rollback path | Remove `pendingChatMessageResizeViewportRefreshFrame`, the streaming near-bottom anchor skip, the delivery-state default, and the intermediate shallow copy in `public/script.js`; remove the plain-message fast path and `#last*` caches in `public/scripts/reasoning.js`; remove `segmenterCache` and restore `innerText` in `public/scripts/util/stream-fadein.js`. No stored settings or chat data change. |
| Last reviewed | 2026-11-23, Track 1 Slice 1C performance pass. |
| Owner | Frontend performance owner. |

### `public/scripts/PromptManager.js` and `public/scripts/openai.js` - deferred prompt renders, owned list skip, and batched preset saves
| Field | Value |
| --- | --- |
| File | `public/scripts/PromptManager.js`, `public/scripts/openai.js` |
| Area | Prompt Manager rendering, injection-position edit form listener lifecycle, OpenAI initial settings hydration, and preset switching. |
| Divergence reason | Upstream `PromptManager.render()` triggers dry-run generation and constructs hidden legacy prompt list DOM and jQuery UI sortables even when the prompt editor tab is closed or owned by SillyBunny's prompt editor, and leaks anonymous `change` listeners on `#completion_prompt_manager_popup_entry_form_injection_position`. Upstream `openai.js` scans `Object.values(settingsToUpdate)` inside the `default_settings` loop (`O(K^2)`) and triggers dozens of redundant `saveSettingsDebounced()` and cost-recalculation calls while applying a single preset in `onSettingsPresetChange()`. |
| Target seam | Deferred render state (`#isPromptSurfaceHidden()`, `flushDeferredRender()`) and `#isPromptEditorOwned()` guards in `public/scripts/PromptManager.js` paired with `public/scripts/sillybunny-prompt-editor.js`; `settingsToUpdateByKey` lookup map and `isApplyingOpenAiPreset` / `scheduleOpenAiSettingsSave()` batching in `public/scripts/openai.js`. |
| Adapter shape | `PromptManager.js`: defer `render()` while inside a closed drawer, inactive `.sb-shell-panel`, or hidden `#sb-settings-page` and flush on `sb:shell-tab-activated` for backend `editor` (`!shellKey || shellKey === 'left'`); keep the legacy shell once for contract controls when owned by `.sb-prompt-owned` without `<option>` elements, and skip `renderPromptManagerListItems()` and `makeDraggable()`; reuse `this.boundHandleInjectionPositionChange` on the injection-position select. `openai.js`: index `settingsToUpdate` once by setting key in `loadOpenAISettings()`; wrap `onSettingsPresetChange()` updates in `isApplyingOpenAiPreset = true`, recalculate provider costs once after the batch, cancel any pending debounced save, and route control handlers through `scheduleOpenAiSettingsSave()`. |
| Protecting tests | `tests/unit/sillybunny-prompt-preset-hotfixes.test.js`, `tests/prompt-manager-lifecycle-wiring.test.js`, `tests/prompt-manager-lifecycle.test.js`, `tests/unit/sillybunny-prompt-editor.test.js`, `tests/openai-sampling-profiles-wiring.test.js`, `tests/openai-proxy-preset-wiring.test.js`. |
| Validation | 2026-11-27: `npm run lint`, `npm run lint --prefix tests`, `npm run check:frontend-budgets`, and focused PromptManager, prompt editor, preset autosave, and OpenAI unit suites covering hidden-tab deferral, `shellKey` filtering, owned-tab skip, listener reuse, and preset switching. |
| Rollback path | Remove `pendingDeferredRender`, `forcingDeferredRender`, `boundHandleInjectionPositionChange`, `#isPromptEditorOwned()`, `#isPromptSurfaceHidden()`, and `flushDeferredRender()` in `public/scripts/PromptManager.js`; remove `settingsToUpdateByKey`, `isApplyingOpenAiPreset`, and `scheduleOpenAiSettingsSave()` in `public/scripts/openai.js` and restore direct `saveSettingsDebounced()` calls. No stored presets or settings change. |
| Last reviewed | 2026-11-27, PR #1019 review fixes. |
| Owner | Frontend performance owner. |

### `src/endpoints/chats.js`, `src/endpoints/characters.js`, `public/script.js`, `public/scripts/itemized-prompts.js`, `public/scripts/macros/engine/MacroEngine.js`, `public/scripts/world-info.js`, `public/scripts/backgrounds.js`, and `public/scripts/tokenizers.js` - chat OOM guards, bounded session caches, and macro/WI fast paths
| Field | Value |
| --- | --- |
| File | `src/endpoints/chats.js`, `src/endpoints/characters.js`, `public/script.js`, `public/scripts/itemized-prompts.js`, `public/scripts/macros/engine/MacroEngine.js`, `public/scripts/world-info.js`, `public/scripts/backgrounds.js`, `public/scripts/tokenizers.js` |
| Area | Chat save/delete memory ceilings (#980), long-session browser cache bounds (#911), bulk message deletion observer cleanup, MacroEngine evaluation, and World Info scanning. |
| Divergence reason | Deleting or loading a character's chats triggered parallel full-file reads of every `.jsonl` file via `POST /api/characters/chats` without `simple: true`, and `isSameChatSaveContent()` double-parsed identical JSONL payloads. In long sessions, `itemizedPrompts`, `tokenCache`, `THUMBNAIL_BLOBS`, and bulk `#dialogue_del_mes_ok` removals retained unbounded heap memory and detached DOM nodes. `substituteParams()` and `WorldInfoBuffer` repeated full environment construction, haystack concatenation, `.toLowerCase()`, and whole-word `RegExp` compilation on plain strings and repeated keywords. |
| Target seam | Streaming line scanner in `src/chat-recovery.js`; SHA-256 fingerprint in `public/scripts/sillybunny-settings-sync.js`; bounded helpers (`trimItemizedPrompts()`, `setTokenCacheEntry()`, `getPersistedTokenCache()`, `evictTokenCacheForChat()`, `cacheThumbnailBlobUrl()`, `MacroEngine.canFastReturnPlainText()`, `WorldInfoBuffer.#wholeWordRegexCache`, `#haystackCache`, `#lowerHaystackCache`) in their owning modules. |
| Adapter shape | `src/endpoints/chats.js`: short-circuit `isSameChatSaveContent()` when non-empty inputs are string-identical and start with a recognized chat header. `src/endpoints/characters.js`: in `simple: true` chat listings, give the date of each chat's last message as `last_mes` (read from the end of the file by `readChatLastMessageDate()` in `src/chat-last-message-date.js`) and keep the recoverable target fallback. `public/script.js`: pass `simple: true` in `getExistingCharacterChats()` and `deleteCharacterChatByName()`; fast-return plain strings in `substituteParams()` and `substituteParamsLegacy()`; trim `itemizedPrompts` after pushing; call `unobserveChatMessageResize()` before bulk removal in `#dialogue_del_mes_ok`. `itemized-prompts.js`: cap `itemizedPrompts` to `MAX_ITEMIZED_PROMPTS = 500` sets per chat when it loads and saves, and in `Generate()` when a set is added. `MacroEngine.js`: track non-core processors and fast-return plain strings in `canFastReturnPlainText()` / `evaluate()`. `world-info.js`: short-circuit non-slash strings in `parseRegexFromString()`, cache whole-word regexes, and memoize assembled and lowercased scan haystacks in `WorldInfoBuffer`. `backgrounds.js`: bound `THUMBNAIL_BLOBS` to 64 LRU entries and revoke evicted blob URLs. `tokenizers.js`: bound `tokenCache` in memory to 20 chats and 20,000 entries per chat, drop the oldest entries when an entry or a chat is inserted and when the cache loads, write at most the newest 500 entries per chat to IndexedDB, and evict buckets on `CHAT_DELETED`. |
| Protecting tests | `tests/unit/sillybunny-memory-engine-hotfixes.test.js`, `tests/chat-recovery.test.js`, `tests/chat-recovery-endpoints.test.js`, `tests/chat-files-hardening-wiring.test.js`, `tests/characters-chats-simple-listing.test.js`, `tests/unit/sillybunny-itemized-prompts-cap.test.js`, `tests/sillybunny-settings-sync.test.js`, `tests/macros-whitespace-markers.test.js`, `tests/token-cache-bounds.test.js`. |
| Validation | 2026-11-23: `npm run lint`, `tests/` eslint on modified files, and focused unit suites covering chat recovery, settings sync SHA-256 fingerprints, macro fast-paths, World Info haystack/regex caching, tokenizer eviction, and itemized prompt bounds. |
| Rollback path | Remove the string-equality check in `isSameChatSaveContent()`, `readChatLastMessageDate()` call and recovery addition in `simple` listings, `simple: true` flags, `canFastReturnPlainText()` fast paths, `trimItemizedPrompts()`, `unobserveChatMessageResize()` calls in `#dialogue_del_mes_ok`, `WorldInfoBuffer` caches, `cacheThumbnailBlobUrl()`, and `setTokenCacheEntry()`/`getPersistedTokenCache()`/`CHAT_DELETED` listener. No stored chats or settings formats change. |
| Last reviewed | 2026-11-23, Track 1 Slice 1E performance pass. |
| Owner | Frontend performance owner. |

### `public/script.js` - settings sync fingerprint call sites
| Field | Value |
| --- | --- |
| File | `public/script.js` |
| Area | Settings boot fingerprinting and debounced settings save unchanged-skip fast path. |
| Divergence reason | `settingsSync.getFingerprint()` returns a promise, because the SHA-256 digest of the settings runs in the browser's `crypto.subtle` where the page has it. Both call sites wait for it. |
| Target seam | `public/scripts/sillybunny-settings-sync.js` (`getFingerprint()` builds the canonical JSON as before, then digests it, and falls back to a JavaScript SHA-256 where `crypto.subtle` is missing, such as a LAN address over plain HTTP). |
| Adapter shape | Two marked call-site updates in `public/script.js`: `getSettings()` awaits the fingerprint of `data.settings`, and `saveSettingsInner()` builds `body` first and awaits the fingerprint of `body`, so the remembered fingerprint is of the text that the server receives. |
| Protecting tests | `tests/sillybunny-settings-sync.test.js`, `tests/unit/sillybunny-memory-engine-hotfixes.test.js`, `tests/openai-custom-endpoint-credentials.test.js`. |
| Validation | 2026-11-27: root and `tests/` lint, and focused Jest suites (`sillybunny-settings-sync.test.js`, `unit/sillybunny-memory-engine-hotfixes.test.js`, `openai-custom-endpoint-credentials.test.js`, `temporary-chat-navigation.test.js`). |
| Rollback path | Remove the two `await` keywords and the marker comments in `public/script.js`, and revert `sillybunny-settings-sync.js` to a function that returns the canonical JSON string. No stored settings format or sync contract changes, because the fingerprint stays in page memory. |
| Last reviewed | 2026-11-27, PR #1019 review fix for the settings sync fingerprint. |
| Owner | Frontend performance integrator. |

### Lazy heavy routers, lazy heavy dependencies, and hot API scaling
| Field | Value |
| --- | --- |
| File | `src/server-startup.js`; `src/transformers.js`; `src/request-proxy.js`; `src/users.js`; `src/endpoints/avatars.js`; `src/endpoints/backgrounds.js`; `src/endpoints/characters.js`; `src/endpoints/content-manager.js`; `src/endpoints/extensions.js`; `src/endpoints/google.js`; `src/endpoints/horde.js`; `src/endpoints/image-metadata.js`; `src/endpoints/settings.js`; `src/endpoints/speech.js`; `src/endpoints/thumbnails.js`; `src/endpoints/tokenizers.js`; `src/endpoints/translate.js`; `src/endpoints/vectors.js`; `src/endpoints/worldinfo.js`. |
| Area | Server startup boot graph, optional integration routers, heavy package imports, and hot backend API routes (`/api/characters/all`, `/api/settings/get`, `/api/tokenizers/*`, `/api/extensions/*`, `/thumbnail`, `/api/backgrounds/*`, `/api/image-metadata/*`, `/api/worldinfo/*`). |
| Divergence reason | Upstream eagerly imports all optional integration routers, WASM tokenizers, Jimp, Transformers, and media/archive packages at server boot and performs redundant disk reads, full PNG decodes, and uncached scans on hot API routes. SillyBunny defers optional routers and heavy imports to first use and adds bounded stat-validated caches, zero-copy PNG chunk scanning, bulk SQLite indexing, and batch tokenization while preserving all upstream route contracts. |
| Target seam | `lazyRouter()` in `src/server-startup.js`; `src/file-stamp.js` (`createFileStamp`, `isFileStampCurrent`, shared by the stat-validated caches in `settings.js`, `worldinfo.js`, `image-metadata.js`, `extensions.js` and `secrets.js`); `src/character-index.js` (`getDirectoryEntries`, `setMany`); `src/entity-date-added.js` (lock-free read-first `reconcileEntityDateAdded`); `src/png/extract.js` (`extractTextChunks`, `extractCharacterCardText`); `src/transformers-image.js` (lazy decoder). |
| Adapter shape | Marked `SillyBunny:` blocks in each file while preserving all exported symbols and route contracts. `src/server-startup.js`: `lazyRouter()` mounts 13 optional integration routers (`novelai`, `stable-diffusion`, `horde`, `vectors`, `translate`, `classify`, `caption`, `search`, `speech`, `azure`, `volcengine`, `minimax`, `data-maid`) in exact mount order with coalescing, retry on failed import, and one `console.error` line with the mount path for each failed load. Lazy dynamic imports on first use for `sillytavern-transformers` (`src/transformers.js`, `src/transformers-image.js`), `vectra` (`src/endpoints/vectors.js`), `bing-translate-api` and `google-translate-api-x` (`src/endpoints/translate.js`, `src/endpoints/google.js`), `@zeldafan0225/ai_horde` (`src/endpoints/horde.js`), `wavefile` (`src/endpoints/speech.js`), `archiver` (`src/users.js`), `proxy-agent` (`src/request-proxy.js` via `createRequire`), and `src/jimp.js` (`src/endpoints/avatars.js`, `src/endpoints/characters.js`, `src/endpoints/content-manager.js`, `src/endpoints/image-metadata.js`, `src/endpoints/thumbnails.js`, `src/transformers-image.js`). `src/endpoints/characters.js`: bulk `getDirectoryEntries` / `setMany`, preloaded `fileStat` passthrough, `memoryCache` population on SQLite hits, fast `extractCharacterCardText` on bulk `/all` (zero-copy chunk walk that checks every chunk CRC, so it rejects the files that `read()` rejects), and bounded async per-file `calculateChatSize` cache. `src/endpoints/settings.js`: file cache keyed by file stamp (inode, size, mtime, ctime; keyed with extension), serialized `/get` response cache, weak `ETag`/`304`, and `stat.size` + `Buffer.equals` in `areFilesEqual`. `src/endpoints/tokenizers.js`: lazy WASM packages, `#loadPromise` load coalescing, canonical Tiktoken encoding cache, 4,096-entry `(encoding, sha1(text))` LRU + in-flight dedupe, `POST /count-batch` with per-entry fallback isolation and an `estimated` array (also on `POST /openai/count?per_message=1`) that names the counts that are estimates, and hot-loop refactors. `src/endpoints/extensions.js`: `GET /discover?manifests=1` cached inline manifests (validated by file stamp) and single `git.fetch('origin')` in `/version` & `/update`. `src/endpoints/thumbnails.js`: single `stat`, bounded content-type LRU, in-flight generation dedupe with invalidation/`forceGenerate` safety, in-place resize, and `private` `Cache-Control` (`private, max-age=86400` on `?t=`, `private, no-cache` on unversioned requests, Firefox `no-store` preserved for both). `src/endpoints/backgrounds.js` & `src/endpoints/image-metadata.js`: `image-metadata.json` cached by file stamp, header-byte `isAnimated` detection, a background metadata queue without resurrecting deleted files, and `ensureAddedTimestamps()`, which `POST /api/backgrounds/all` awaits before it answers so that the client's date sort has the added time in the same load. `src/endpoints/worldinfo.js`: file-stamp header cache on `/list` with write invalidation and raw validated JSON pass-through on `/get`. |
| Protecting tests | `tests/perf-hot-apis-and-lazy-routers.test.js`; `tests/character-index.test.js`; `tests/card-import-corpus.test.js`; `tests/character-archive-assets.test.js`; `tests/character-card-metadata-preservation.test.js`; `tests/png-chunk-bounds.test.js`; `tests/png-chunk-fuzz.test.js`; `tests/entity-date-added.test.js`; `tests/entity-date-added-endpoints.test.js`; `tests/settings-save-unchanged.test.js`; `tests/settings-version-guard.test.js`; `tests/tokenizers-runtime.test.js`; `tests/tokenizers-openai-count-fallback.test.js`; `tests/tokenizer-cache-priming.test.js`; `tests/extensions-discover.test.js`; `tests/thumbnails-endpoint.test.js`; `tests/mobile-thumbnail-preset.test.js`; `tests/world-info-endpoint-utils.test.js`; `tests/world-info-save.test.js`; `tests/transformers-image.test.js`; `tests/managed-content-app-roundtrip.test.js`; `tests/users-backup-zip-failures.test.js`. |
| Validation | 2026-11-26 (fresh install boot, restart after update, stale assets, settings save): `npm run lint` (0 errors) and `npm run lint --prefix tests` (0 errors); `tests/perf-hot-apis-and-lazy-routers.test.js` passes 54/54 on Node Jest and 54/54 on `bun test`; 30/30 non-junction-affected related Node Jest suites pass (605 tests, 2 skipped), plus Bun `--preserve-symlinks` passes on `character-index` (13/13, 1 skip), `transformers-image` (3/3), `card-import-corpus` (94/94), `character-archive-assets` (8/8), and `managed-content-app-roundtrip` (14/14); Node and Bun read-only `src/server-startup.js` import smoke passes. |
| Rollback path | Revert the marked `SillyBunny:` hunks across the 19 listed files to restore eager top-level imports and direct uncached route handlers, remove `src/png/extract.js` and `tests/perf-hot-apis-and-lazy-routers.test.js`, and revert the bulk helpers in `src/character-index.js` and `src/entity-date-added.js`. All caches are in-memory and no saved user data format changes. |
| Last reviewed | 2026-11-26, PR #1032 (Performance Optimization Series: PR 4). |
| Owner | Server runtime integrator. |

### `src/encryption.js` and `src/endpoints/secrets.js` - scrypt `maxmem` parity and bounded secrets file cache
| Field | Value |
| --- | --- |
| File | `src/encryption.js`; `src/endpoints/secrets.js`. |
| Area | Secrets-at-rest `scryptSync` key derivation and hot-path `secrets.json` read caching. |
| Divergence reason | Upstream's `SCRYPT_OPTIONS` (`N = 32768, r = 8, p = 1`) omits `maxmem`, exceeding OpenSSL/BoringSSL's 32 MiB default on Node 24 and Bun 1.4+ and throwing `ERR_CRYPTO_INVALID_SCRYPT_PARAMS`. In addition, `readSecret()` synchronously reads, parses, and decrypts `secrets.json` on every API call (~43 ms + 32 MiB scrypt work per call when encrypted). |
| Target seam | `SCRYPT_OPTIONS` in `src/encryption.js` and bounded `secretsFileCache` / `clearSecretsCache()` in `src/endpoints/secrets.js`. |
| Adapter shape | `src/encryption.js`: sets `maxmem: 64 * 1024 * 1024` on `SCRYPT_OPTIONS` so `N = 32768, r = 8` succeeds under Node 24 and Bun 1.4.4 default 32 MiB OpenSSL/BoringSSL limits. `src/endpoints/secrets.js`: caches decrypted `secrets.json` entries (bounded to 64 files) by file stamp and `passphraseDigest` only when the file was decrypted with a passphrase, drops each entry after `SECRETS_CACHE_TTL_MS` (30 seconds), returns `structuredClone` copies, and invalidates on write. A plaintext file is read directly and never cached. Marked with `// SillyBunny:` comments. |
| Protecting tests | `tests/perf-secrets-encryption-datamaid.test.js`; `tests/secrets.test.js`; `tests/secrets-cache.test.js`. |
| Validation | 2026-11-26 (fresh install, restart, settings save): root and `tests/` lint, focused Jest unit tests, and Node 24 + Bun 1.4.4 encryption roundtrip checks. |
| Rollback path | Remove `maxmem` from `SCRYPT_OPTIONS` in `src/encryption.js` (note: breaks encrypted secrets on Node 24/Bun 1.4+) and revert the marked `secretsFileCache` lookup/invalidation helpers in `src/endpoints/secrets.js`. The on-disk `secrets.json` and `STENC01` ciphertext format are unchanged. |
| Last reviewed | 2026-11-26, PR #1032 Wave-1 follow-up. |
| Owner | Server runtime integrator. |

### `src/endpoints/data-maid.js` - single-pass streaming scan, Conversation Mode media protection, and mobile thumbnails
| Field | Value |
| --- | --- |
| File | `src/endpoints/data-maid.js`. |
| Area | Data Maid loose-asset scanning, orphan safety, and mobile thumbnail cleanup. |
| Divergence reason | Upstream reads and parses every `.jsonl` chat file four separate times serially into memory per report, misses SillyBunny's mobile avatar/persona thumbnail directories, and does not inspect `extension_settings.sillybunny_conversation` — risking flagging live Conversation Mode attachments and group avatars as orphaned files for deletion. |
| Target seam | `collectConversationModeReferences()` and `#collectChatAndGroupReferences()` inside `src/endpoints/data-maid.js`. |
| Adapter shape | Marked `SillyBunny:` additions: streams `.jsonl` chat files once via `node:readline` instead of reading/parsing all chats four times, includes migrated conversation chats via `readConversationChatMessages()`, caches `settings.json` per report pass, rejects the report when any directory, chat file, group file, conversation chat or `settings.json` fails to read for a reason other than "does not exist" (a missing one counts as empty), so a failed scan never lists a referenced file as loose and `/report` creates no deletion token, records legacy `extension_settings.sillybunny_conversation` message media/files/attachments and group avatars as known references, and scans `thumbnailsAvatarMobile` and `thumbnailsPersonaMobile` alongside desktop thumbnail directories. |
| Protecting tests | `tests/perf-secrets-encryption-datamaid.test.js`; `tests/data-maid-conversations.test.js`; `tests/data-maid-precise-reference.test.js`; `tests/data-maid-external-media.test.js`; `tests/data-maid-fonts.test.js`. |
| Validation | 2026-11-26 (long chat, Data Maid scan): root and `tests/` lint and focused Data Maid Jest suites. |
| Rollback path | Revert the marked streaming reference collector, `collectConversationModeReferences()`, and mobile thumbnail directory checks in `src/endpoints/data-maid.js` to restore upstream's `#parseAllChats`/`#parseAllMetadata` scans. No saved user data formats change. |
| Last reviewed | 2026-11-26, PR #1032 Wave-1 follow-up. |
| Owner | Server runtime integrator. |

### `public/scripts/utils.js`, `public/scripts/dom-handlers.js`, `public/scripts/BulkEditOverlay.js`, `public/scripts/dynamic-styles.js`, and `public/index.html` - compositor scroll and deferred CSS priority
| Field | Value |
| --- | --- |
| File | `public/scripts/utils.js`; `public/scripts/dom-handlers.js`; `public/scripts/BulkEditOverlay.js`; `public/scripts/dynamic-styles.js`; `public/index.html`. |
| Area | Compositor scrolling, deferred stylesheet priority/cascade, and `--doc-height` resize coalescing. |
| Divergence reason | Upstream attaches non-passive document-level touch and wheel listeners that force main-thread scroll hit-testing at 60/120 Hz, and competes for startup sockets with `rel="preload" as="style"` on deferred panel/font stylesheets. SillyBunny switches safe touch/wheel listeners to passive or focused-element scope, adopts deferred panel placeholders in place before `css/user.css`, and coalesces `--doc-height` resize writes. |
| Target seam | `public/scripts/performance-loader.js`; `public/scripts/dynamic-styles.js`; `public/scripts/mobile-shell-lifecycle/index.js`. |
| Adapter shape | `utils.js`: `addLongPressEvent()` shares one delegated `{ passive: true }` touch listener set without the dead `setTimeout` `preventDefault()` while preserving capture click suppression and iOS `Text`-node parent fallback. Each pending press belongs to the touch that started it, so a finger that lands elsewhere, or a touch that moves, ends or is cancelled, affects only its own press, as with one listener set per registration. `dom-handlers.js`: scopes `{ passive: false }` `wheel` handling dynamically via `focusin`/`focusout` to focused `input[type="number"][step]`. `BulkEditOverlay.js`: marks non-canceling long-press touch listeners `{ passive: true }`. `dynamic-styles.js`: `findStylesheetLink()` and `loadStylesheetAsync()` adopt `<link data-sb-deferred-style data-sb-href|data-sb-source-href>` placeholders in place before `css/user.css`. `loadStylesheetAsync()` gives its link the final `media` before the first request and never switches it afterwards, and `activateDeferredStyles()` in `performance-loader.js` sets `media` before `rel`, because WebKit restarts a link's load when `media` changes. `matchesLinkHref()` compares a deferred placeholder with the requested URL both exactly and with the query and fragment removed on both sides, because the frontend build replaces `data-sb-href` with a hashed path and keeps only the unversioned path in `data-sb-source-href`. Links that are not deferred placeholders keep the exact comparison. `index.html` (Conversation Mode is not changed: it still loads `scripts/sillybunny-conversation.js`, which `staging` already splits into a startup shell and parts that `lazy-parts.js` loads on demand since PR #1047, and this change adds no startup gate or file for it): gates `sillybunny-mobile-navigation.css` to `media="(max-width: 768px), (pointer: coarse) and (max-height: 450px)"`, replaces High-priority `rel="preload" as="style"` on deferred font/brands and panel sheets with `data-sb-deferred-style` + `data-sb-href` (`data-sb-panel-style` for on-demand panels), and coalesces `--doc-height` resize updates into a single rAF. |
| Protecting tests | `tests/unit/perf-compositor-scroll-and-preload.test.js`; `tests/unit/sillybunny-performance-loader.test.js`; `tests/unit/dynamic-styles-deferred-adoption.test.js`; `tests/unit/add-long-press-event.test.js`; `tests/sillybunny-color-picker-theme-contrast.test.js`; `tests/unit/sillybunny-home-recent-chat.test.js`; `tests/mobile-shell-lifecycle-wiring.test.js`; `tests/persona-management-ui.test.js`; `tests/frontend-contract-audit.test.js`; `tests/mobile-css-budgets.test.js`; `tests/unit/stylesheet-cache-keys.test.js`; `tests/dynamic-styles-applied.e2e.js`. |
| Validation | 2026-11-27: `npm run lint`, `npm run lint --prefix tests`, `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, and focused Jest unit suites (`--maxWorkers=2`) after rebasing onto PR #1047. 2026-12-01 (media fixed before the request): `tests/dynamic-styles-applied.e2e.js` and `tests/window-content-dialogs.e2e.js` in WebKit, Chromium and Firefox, `npm run lint`, `npm run lint --prefix tests`, `npm run check:frontend-budgets` and the full unit suite. |
| Rollback path | Revert the marked `SillyBunny:` hunks in the 5 listed files and remove `tests/unit/perf-compositor-scroll-and-preload.test.js`. No persisted settings or user data formats change. |
| Last reviewed | 2026-12-01, `fix/webkit-stylesheet-load` (after PR #1033 rebased onto PR #1047). |

### Streaming, reasoning, sanitization, and `#chat` observer hot-path hardening (PR #1034)
| Field | Value |
| --- | --- |
| File | `public/script.js`; `public/scripts/sse-stream.js`; `public/scripts/reasoning.js`; `public/scripts/util/stream-fadein.js`; `public/scripts/chats.js`; `public/scripts/streaming-display.js`; `public/scripts/i18n.js`; `public/scripts/keyboard.js`; `public/scripts/a11y.js`; `public/scripts/RossAscends-mods.js`; `public/scripts/extensions/regex/engine.js`; `public/scripts/message-formatter.js`; `public/scripts/slash-commands.js`; `public/scripts/extensions/quick-image-gen/index.js`. |
| Area | Streaming SSE pacing, incremental block formatting, tail-only fade-in, universal zero-work closed reasoning, `<style>` / DOMPurify external-media hot paths, `StreamingDisplay` coalescing, regex bucket caching, and `#chat` MutationObserver firewalls. |
| Divergence reason | During live token streaming, upstream re-formats the entire message and closed `<details>` reasoning blocks on every tick, clones every character with `structuredClone`, accumulates unbounded `.text_segment` spans, and wakes eight broad `MutationObserver`s on every `.mes_text` prose mutation. SillyBunny adds incremental block formatting, tail-only span capping, zero-work closed reasoning with lazy toggle rendering, rAF SSE pacing, sanitized CSS/policy caching, compiled regex buckets, and observer prose short-circuits while preserving 100% final render and sanitization parity. |
| Target seam | `public/scripts/util/stream-fadein.js` (`splitStreamingBlocks`, `createIncrementalBlockFormatter`, tail-only `applyStreamFadeIn`); `public/scripts/mobile-streaming.js` (universal closed-reasoning gate and iOS WebKit adaptive thresholds); `public/scripts/sse-stream.js` (`StreamPacer`); thin marked guards in the remaining upstream-origin files and `public/scripts/extensions/quick-image-gen/index.js`. |
| Adapter shape | Marked `SillyBunny:` hunks: `public/script.js` wires `createIncrementalBlockFormatter` with `getStreamingBlockFormatSignature()` (which answers `null`, and so formats the whole message, while a regex script, an agent script, a `MessageFormatter` hook, a card script, a prompt-bias strip, a reasoning marker, a `noscript`, `frameset` or unencoded `style` element, or an indented `>` with `encode_tags` on can make a block render differently alone; its key includes the external media policy), takes the regex placement from the new `getDisplayRegexPlacement()`, and gives `messageFormatting` an eighth parameter, `onConvertedHtml`, that receives the HTML before the sanitiser; `regex/engine.js` exports `hasApplicableRegexScripts()`; `message-formatter.js` has `hasHooks()`; `slash-commands.js` dispatches the `sb:guided-generations-guides-changed` DOM event when `/inject`, an ephemeral inject's removal or `/flushinject` changes the injects of the chat, which the Guided Generations flush button listens for; the block formatter reuses a settled block only when the block stands alone (`isHtmlSelfContained`, `hasCrossBlockTextHazard`); `script.js` also forwards `isFinal` to `applyStreamFadeIn`, and passes `isIOSWebKit` / `renderDurationMs` to `shouldReduceStreamingDomWork` and `shouldUsePlainTextStreamingPreview`; `sse-stream.js` replaces per-char `structuredClone` with shallow builders, grapheme/code-point splitting, single-event `smooth_streaming_no_think`, and rAF-with-timer-fallback `StreamPacer`; `reasoning.js` skips closed-`<details>` formatting during thinking with a WeakMap-deduplicated lazy `toggle` listener and passes `isFinal` on completion; `stream-fadein.js` segments only the active tail (`<= 48` live `.text_segment` spans) with non-starved settle collapse and exports `splitStreamingBlocks`/`createIncrementalBlockFormatter`; `chats.js` fast-paths `<style>`/`<custom-style>`, LRU-caches 128 sanitized CSS blocks, and caches `isExternalMediaAllowed()` per detached DOMPurify document only on media elements; `streaming-display.js` coalesces updates onto rAF with a 66 ms floor; `regex/engine.js` caches compiled `(placement, mode)` buckets with macro-syntax guard (`{{`, legacy `<USER>`/`<BOT>`/`<CHAR>`/`<GROUP>`/`<CHARIFNOTGROUP>`, `\{`/`\}`); `i18n.js`, `keyboard.js`, `a11y.js`, and `RossAscends-mods.js` short-circuit `.mes_text`/`.mes_reasoning` prose churn; `quick-image-gen/index.js` defers 12 top-level `localStorage` parses, narrows `#chat` observer to `subtree: false` `addedNodes`-only, and refreshes remote context media privacy on `MESSAGE_SWIPED`/`CHARACTER_MESSAGE_RENDERED`. |
| Protecting tests | `tests/unit/perf-streaming-and-observers.test.js`; `tests/unit/streaming-block-format.test.js`; `tests/unit/message-prose-observers.test.js`; `tests/unit/script-injects-notification.test.js`; `tests/mobile-streaming.test.js`; `tests/sse-stream.test.js`; `tests/frontend/SseStream.e2e.js`; `tests/streaming-render-work.e2e.js`; `tests/pathfinder-streaming-origin.test.js`; `tests/story-mode-request-controls.test.js`; `tests/chat-render-lifecycle-script-wiring.test.js`; `tests/sillybunny-extension-media-integration.test.js`; `tests/quick-image-gen-precise-reference.test.js`. |
| Validation | 2026-11-26 (streaming, swipe, long chat, mobile viewport): root and `tests/` ESLint (0 errors), `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, and Jest unit suites (`perf-streaming-and-observers`, `mobile-streaming`, `sse-stream`, `pathfinder-streaming-origin`, `story-mode-request-controls`, `sillybunny-extension-media-integration`, `quick-image-gen-*`, `guided-generations-*`, `in-chat-agents-*`, `chat-render-lifecycle-*`, `ooc-blocks`, `reasoning-token-accounting`). |
| Rollback path | Revert the marked `SillyBunny:` hunks in the 12 listed files (and the companion SillyBunny-owned streaming helpers in `mobile-streaming.js`, `ooc-blocks.js`, `markdown-engine.js`, `guided-generations`, and `in-chat-agents`) and remove `tests/unit/perf-streaming-and-observers.test.js`. All caches and incremental format state live in memory only, so no saved chats or settings change. |
| Last reviewed | 2026-11-26, PR #1034. |
| Owner | Frontend runtime integrator. |

### `default/config.yaml`, `src/server-main.js`, `src/endpoints/extensions.js`, `src/endpoints/users-private.js`, `src/endpoints/content-manager.js`, `src/endpoints/groups.js`, `src/express-common.js` and `src/middleware/whitelist.js` - content-fingerprint cache clear, compression LRU, precompiled whitelist and boot markers
| Field | Value |
| --- | --- |
| File | `default/config.yaml`; `src/server-main.js`; `src/endpoints/extensions.js`; `src/endpoints/users-private.js`; `src/endpoints/content-manager.js`; `src/endpoints/groups.js`; `src/express-common.js`; `src/middleware/whitelist.js`. |
| Area | Startup caching, static/dynamic response compression, IP whitelist matching and cold-boot content/group reconciliation markers. |
| Divergence reason | Upstream forces browser cache-clear reloads on every server restart even when frontend assets are unchanged, compresses direct loopback traffic without a static cache, re-parses CIDR whitelists per request and loads `handlebars` for 403 pages, and re-runs full content and group-metadata reconciliation scans on every cold boot. SillyBunny fingerprints frontend content for restart cache clearing, bypasses direct-loopback dynamic compression while caching proxied static assets, precompiles whitelist CIDRs, and skips no-op boot reconciliations with stat-signature markers. |
| Target seam | `src/server-boot-marker.js` (`computeContentBootId`, `getRestartCacheBootId`, `bumpRestartCacheGeneration`); `src/middleware/restartCacheClear.js`; `src/middleware/response-compression.js` (`getResponseCompressionMiddleware`, `createStaticCompressionCache`, `createCompressedStaticMiddleware`, whose optional `canServe(filePath, stat)` predicate lets the route behind it veto a file before the cache reads, warms or answers for it, and `resolveStaticRequest(rootDir, requestPath)`, the one decision about which file a request names, which the cache and `src/middleware/frontend-assets.js` share); `src/loopback-request.js` (`hasForwardingHeaders(request, headerNames)`, `isLoopbackAddress`), the loopback test that the compression bypass shares with `src/middleware/requireHttps.js`; the caller passes its header list, `requireHttps` keeps its original five and the bypass adds `x-forwarded-host` and `via`; `src/sillybunny-managed-content.js` (`describePathSignature`, `readAppVersionSignature`, `readReconcileMarker`, `writeReconcileMarker`, `reconcileManagedContentWithStatus`). |
| Adapter shape | Marked edits: `default/config.yaml` adds `performance.compression.loopbackBypass: auto` and `restartCacheClear.mode: content`; `src/server-main.js` mounts `createCompressedStaticMiddleware(publicDirectory, { setHeaders: setPublicAssetHeaders })` ahead of `express.static`, plus `createCompressedStaticMiddleware(FRONTEND_DIST_ROOT, ...)` ahead of `frontendAssetMiddleware.immutableAssets` and `frontendAssetMiddleware.publicAssets`, where only the mount ahead of `immutableAssets` passes `canServe: frontendAssetMiddleware.canServeImmutable`, so that a hashed file that fails the route's integrity check is not answered from the cache (the `publicAssets` route checks no hash and never sends `immutable`, so its mount passes none); `src/endpoints/extensions.js` (`/install`, `/update`, `/switch`, `/delete`) call `invalidateBrowserCaches()`, which bumps only the acting user's cache-clear value unless the request is `global` (admin only), and `/move` and `/sync` (admin only) plus `src/endpoints/users-private.js` (`/import-sillytavern/extensions`, admin only) call `bumpRestartCacheGeneration()` for the shared value; `src/express-common.js` adds WeakMap-cached `compileIpPatterns()`, loopback fast-paths, `getForwardedIps()` header short-circuit and value-compared `getTrustedProxies()` caching; `src/middleware/whitelist.js` precompiles `whitelist` at startup and escapes `{{ipDetails}}` directly without importing `handlebars`; `src/endpoints/content-manager.js` hoists `getDefaultPresetDeletions()`, caches `getContentIndex()` by file stat signature, skips rewriting unchanged `content.log`, and gates bundled QR/theme/managed reconciliation behind `<user>/.sillybunny-reconcile-marker.json` on clean passes; `src/endpoints/groups.js` persists a `groups/*.json` signature, prefixed with `GROUPS_MIGRATION_VERSION`, in `<user>/_groups_metadata/.migrated-v1` on clean migration passes only (a group skipped for a missing `chats` array makes the pass unclean). |
| Protecting tests | `tests/perf-caching-compression-markers.test.js`; `tests/response-compression.test.js`; `tests/restart-cache-clear.test.js`; `tests/restart-cache-clear-seed.test.js`; `tests/middleware-whitelist.test.js`; `tests/forwarded-client-address.test.js`; `tests/require-https-client-address.test.js`; `tests/default-preset-deletions.test.js`; `tests/managed-content-seeding.test.js`; `tests/startup-data-migrations.test.js`; `tests/frontend-performance.e2e.js`; `tests/perf-esm-importmap-and-slim-lib.test.js` (cases (q) to (y): the compressed cache in front of the immutable route and of the public dist mount, and every spelling of a file name). |
| Validation | 2026-11-26 (restart after update, stale assets, fresh install, streaming): root and `tests/` ESLint (0 errors), focused Jest suites (`perf-caching-compression-markers.test.js`, `response-compression.test.js`), and Bun 1.4.4 + Node.js 24.22.1 live compression and ESM import checks. 2026-11-28 (compressed cache in front of the immutable route): `perf-esm-importmap-and-slim-lib.test.js`, `perf-caching-compression-markers.test.js`, `response-compression.test.js`, root and `tests/` ESLint (0 errors); throwaway servers on Bun 1.4.4 and Node.js 24.22.3 with a built `dist/frontend` answered `/scripts/utils.js` and a hashed `/frontend-assets/` file from the cache on the second proxied gzip request, and a hashed file with one byte flipped got 404 on three requests in a row. 2026-11-28 (encoded names): the cache and the immutable route took the same file for a request path through `resolveStaticRequest()`, checked by `tests/response-compression.test.js` and by cases (u) to (y) of `tests/perf-esm-importmap-and-slim-lib.test.js`, and by throwaway servers on Node.js and Bun. |
| Rollback path | Revert the marked `SillyBunny:` hunks in the 8 listed upstream-origin files and the companion updates in `src/server-boot-marker.js`, `src/middleware/restartCacheClear.js`, `src/middleware/response-compression.js`, `public/sw.js`, and `public/scripts/sillybunny-restart-cache-clear.js`, and remove `tests/perf-caching-compression-markers.test.js`. Removing only the `canServe` line of the `/frontend-assets/` mount in `src/server-main.js` lets the cache answer for a damaged hashed file again. Any `<user>/.sillybunny-reconcile-marker.json` or `<user>/_groups_metadata/.migrated-v1` markers are non-destructive cache hints and safe to leave or delete. |
| Last reviewed | 2026-11-28, compressed cache in front of the PR #1042 integrity guard; 2026-11-26, PR #1037. |
| Owner | Server runtime integrator. |

### `src/middleware/webpack-serve.js` - compressed static LRU ahead of `/lib.js`
| Field | Value |
| --- | --- |
| File | `src/middleware/webpack-serve.js`. |
| Area | Vendor bundle (`/lib.js`) HTTP delivery and response compression caching. |
| Divergence reason | Upstream serves `/lib.js` directly via `res.sendFile()`, bypassing the bounded static compression LRU and forcing dynamic recompression of the ~1–2 MB vendor bundle on every remote or proxied page load. Mounting `createCompressedStaticMiddleware` ahead of `res.sendFile()` serves pre-compressed responses from RAM for proxied/remote clients while keeping loopback bypass and `ENOENT` rebuild recovery intact. |
| Target seam | `src/middleware/response-compression.js` (`createCompressedStaticMiddleware`). |
| Adapter shape | Marked `SillyBunny:` import and `getCompressedLibHandler()` wrapper inside `sendPublicLib()` serving `/lib.js` from the bounded compressed static LRU ahead of `res.sendFile`, preserving `Cache-Control: no-cache`, loopback bypass, and `ENOENT` auto-rebuild recovery. |
| Protecting tests | `tests/perf-caching-compression-markers.test.js`; `tests/response-compression.test.js`. |
| Validation | 2026-11-26 (restart after update, stale assets, fresh install): root and `tests/` ESLint (0 errors) and focused Jest suites (`perf-caching-compression-markers.test.js`, `response-compression.test.js`). |
| Rollback path | Remove the marked `createCompressedStaticMiddleware` import and `getCompressedLibHandler()` call in `src/middleware/webpack-serve.js` so `sendPublicLib()` falls straight through to `res.sendFile()`. Cache is in-memory only and no user data changes. |
| Last reviewed | 2026-11-26, PR #1037 Wave-1 follow-up. |
| Owner | Server runtime integrator. |

### `public/index.html`, `public/script.js`, `public/scripts/backgrounds.js`, `public/scripts/extensions.js`, `public/scripts/system-messages.js`, `public/scripts/tokenizers.js`, `public/scripts/extensions/quick-reply/index.js`, `public/scripts/extensions/token-counter/index.js` and `public/scripts/extensions/tts/index.js` - boot waterfall parallelization, loopback SW retirement, lazy bundled extensions, and tokenizer batching/LRU
| Field | Value |
| --- | --- |
| File | `public/index.html`; `public/script.js`; `public/scripts/backgrounds.js`; `public/scripts/extensions.js`; `public/scripts/system-messages.js`; `public/scripts/tokenizers.js`; `public/scripts/extensions/quick-reply/index.js`; `public/scripts/extensions/token-counter/index.js`; `public/scripts/extensions/tts/index.js`. |
| Area | Boot waterfall, Service Worker lifecycle, extension discovery/activation, chat rendering hot paths, and client tokenization. |
| Divergence reason | Upstream serializes startup behind `window.load` and sequential API/template/manifest fetches, registers a loopback Service Worker that thrushes Cache Storage, eagerly imports all 28 TTS providers and re-fetches `/api/settings/get` across bundled extensions, eagerly highlights offscreen code blocks and full-size desktop avatars, and uses plain-object tokenizer caches with unbatched per-message requests. SillyBunny parallelizes and prefetches the boot waterfall, retires loopback/WebView Service Workers, lazy-loads bundled extensions, defers offscreen highlighting, and upgrades client tokenization to an O(1) dirty-flagged LRU with batched counting. |
| Target seam | none yet (cross-cutting startup/runtime hot paths in upstream-origin boot and tokenizer modules). |
| Adapter shape | Marked `SillyBunny:` hunks: `public/index.html` starts one-shot `window.__sbBootPrefetch` (`csrf` with `cache: 'no-store'`, `version`, `lang`, `extensionsDiscover`) and adds `<link rel="modulepreload" href="lib.js">` before `script.js`; `public/script.js` gates startup on `DOMContentLoaded`, consumes `window.__sbBootPrefetch`, parallelizes post-CSRF reads while preserving `SETTINGS_LOADED -> APP_INITIALIZED -> APP_READY`, makes `dismissPreloader()` non-blocking, retires the `/sw.js` registration (other registrations on the origin stay) and `sillybunny-cache-*` caches on loopback and Android WebView (the `wv` token) while syncing remote registration to `/sw.js?v=20261124a`, scopes `routeShellWheelToChat` to `#top-bar` and `#form_sheld`, uses desktop thumbnail `avatarImg` with `data-original-src` zoom and bottom-up `loading="lazy"`, memoizes rollout flags, shallow-copies `extra` on intermediate streaming ticks (deep-cloning on final/cancel), uses numeric streaming timer math, removes the dead code-block `\n -> \0 -> \n` pass, and defers offscreen `hljs` via `IntersectionObserver` + `beforeprint`; `public/scripts/backgrounds.js` coalesces loads (`ensureBackgroundsLoaded()` joins a running load, while `getBackgrounds()` queues one more load after it so a refresh sees the change that asked for it) and parallelizes `loadFolders()` + `preloadImageMetadata()`, and `public/script.js` starts the background list request beside the avatar and character reads and awaits it before `APP_INITIALIZED`; `public/scripts/system-messages.js` defers template XHRs to post-`APP_READY` idle with sync fallback; `public/scripts/extensions.js` consumes `/api/extensions/discover?manifests=1` inline manifests with fallback, parallelizes wand templates, gates Kokoro prefetch on active Kokoro TTS, exposes the boot `/api/settings/get` snapshot to `quick-reply` and `in-chat-agents`, and scopes `extensionSettingsDedupeObserver` to `subtree: false`; `public/scripts/extensions/tts/index.js` lazy-imports all 28 providers and gates the 1s worker interval on active TTS work; `public/scripts/tokenizers.js` and `public/scripts/extensions/token-counter/index.js` use a two-level `Map` LRU (`20` chats x `20000` entries in memory, `500` entries per chat in IndexedDB) with dirty-flag IDB saves, in-flight dedupe (an estimate that replaces a failed count request is returned but not cached), `/api/tokenizers/openai/count?per_message=1` batching for OpenAI messages, `/api/tokenizers/count-batch` (with `404` fallback) for local plain-text tokenizers, O(1) media-only multimodal hashing/estimation, `getTextTokensAsync`, and `DocumentFragment` `drawChunks`. |
| Protecting tests | `tests/unit/perf-boot-waterfall-and-tokenizers.test.js`; `tests/android-avatar-resource-budget.test.js`; `tests/chat-render-lifecycle-script-wiring.test.js`; `tests/tokenizer-cache-priming.test.js`; `tests/tokenizers-openai-count-fallback.test.js`; `tests/extensions-discover.test.js`; `tests/extensions-disable.test.js`; `tests/tts-conversation-integration.test.js`; `tests/csrf-token-refresh.test.js`; `tests/sillybunny-conversation-core-data-regressions.test.js`; `tests/startup-module-graph.test.js`. |
| Validation | 2026-11-26: `npm run lint`, `npm run lint --prefix tests`, `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, `git diff --check`, and focused Jest unit suites (`unit/perf-boot-waterfall-and-tokenizers.test.js`, `startup-module-graph.test.js`). |
| Rollback path | Revert the marked `SillyBunny:` hunks in the 9 listed upstream-origin files (plus the companion SillyBunny-owned updates in `sillybunny-splash.js`, `sillybunny-conversation/context.js`, and `in-chat-agents/index.js`) and remove `tests/unit/perf-boot-waterfall-and-tokenizers.test.js`. No persisted settings schema changes; the `sillybunny_conv_unread_cleaned_v1` `localStorage` flag is harmless if left behind. |
| Last reviewed | 2026-11-26, PR #1038. |
| Owner | Frontend runtime integrator. |

### `src/middleware/webpack-serve.js` - prebuilt vendor bundle seeding
| Field | Value |
| --- | --- |
| File | `src/middleware/webpack-serve.js`. |
| Area | Frontend vendor bundle (`lib.js`) startup caching. |
| Divergence reason | Upstream compiles `public/lib.js` with Webpack on the first boot of every fresh install or version bump, which is slow and memory-intensive on Android/Termux and low-power machines. SillyBunny verifies a release-built `dist/lib/lib.js` and its `lib.js.LICENSE.txt` against `inputsHash`, `webpackVersion`, `cacheVersion` (Node.js only) and SHA-256 and seeds the existing Webpack output directory before invoking Webpack, falling back automatically to live compilation, with one log line that names the reason, on any mismatch. The build is reproducible for the same repository layout (path depth and `node_modules` placement), not across layouts. |
| Target seam | `src/prebuilt-lib.js` (`computePublicLibInputsHash()`, `trySeedPrebuiltPublicLib()`, `tryReusePrebuiltPublicLib()`). |
| Adapter shape | One marked import and one marked `trySeedPrebuiltPublicLib()` call ahead of the existing `Reusing precompiled frontend libraries...` check in `compilePublicLib()`, falling back cleanly to live Webpack compilation on any missing, stale, symlinked, or corrupted artifact. |
| Protecting tests | `tests/perf-prebuilt-lib-and-zip.test.js`. |
| Validation | 2026-11-26: root and `tests/` lint, `npm run test:unit --prefix tests -- --maxWorkers=2 perf-prebuilt-lib-and-zip.test.js`, and Bun 1.4.4 + Node 24.22.1 seeding parity checks (canonical PR 11 and PR `#918` Android manifest schemas). |
| Rollback path | Remove the marked `trySeedPrebuiltPublicLib()` import and call from `src/middleware/webpack-serve.js`, delete `src/prebuilt-lib.js` and `scripts/build-prebuilt-lib.js`, and remove the prebuilt-lib step from `.github/workflows/release.yml`. `webpack-serve.js` resumes live Webpack compilation with no user data changes. |
| Last reviewed | 2026-11-26, PR `#1040`. |
| Owner | Runtime and release integrator. |

### `src/users.js` - lazy streaming fflate backup ZIP with ZIP64 fallback
| Field | Value |
| --- | --- |
| File | `src/users.js`. |
| Area | Full account data backup export (`POST /api/users/backup`, `createBackupArchive()`). |
| Divergence reason | Upstream eagerly imports `archiver` (81 transitive packages) at server startup via `src/users.js`, adding cold-boot latency and ~12 MB RSS even when users never export a backup. SillyBunny streams routine account backups with lazy-loaded `fflate` (STORE for already-compressed media, clamped DOS mtimes) and falls back to lazy `archiver` only when ZIP64 limits are exceeded. |
| Target seam | `src/zip-native-deflate.js` (`NativeDeflateZipEntry`, `crc32()`, `BACKUP_DEFLATE_LEVEL`); the streaming backup helpers stay inside `src/users.js`. |
| Adapter shape | Top-level `import archiver from 'archiver'` removed; `createBackupArchive()` streams regular files via lazy `import('fflate')` (`Zip` as the container writer, `NativeDeflateZipEntry` for compressible files, which native zlib deflates at level 1 as `archiver('zip')` did, `ZipPassThrough` STORE for already-compressed media, clamped DOS mtimes, 64 KiB backpressured reads, symlink and secret exclusions, `ENOENT` tolerance, empty folders as directory entries), and falls back to lazy `import('archiver')` with `forceZip64: true` (at the same deflate level) when entry counts or sizes exceed ZIP32 limits, walking the account again lazily. The account folder is resolved with `realpath()` and files open with `O_NOFOLLOW` where the platform has it. Files and empty folders carry their Unix mode (`os` 3 and `attrs`, as `archiver` wrote them). The archive has no entries for non-empty folders or symlinks, which the earlier `archiver` archive had; a restore creates folders from the file paths and writes symlink entries as regular files. Entry names are cleaned as `archiver` cleaned them (`getZipEntryName()`), so that the restore's reader accepts the archive. The ZIP64 fallback listens for errors of each file's read stream, which `archiver` does not forward, and closes a file that it opened after the client left. A deflated entry releases its streams when it is done. Marked with `SillyBunny:` comments. |
| Protecting tests | `tests/perf-prebuilt-lib-and-zip.test.js`, `tests/zip-native-deflate.test.js`, `tests/users-backup-restore-names.test.js`, `tests/users-private-routes.test.js`, `tests/users-folder-guards.test.js`, `tests/users-backup-zip-failures.test.js`. |
| Validation | 2026-11-28: lint of the changed files in the root and in `tests/`; `npm run test:unit` for `zip-native-deflate`, `users-backup-restore-names`, `perf-prebuilt-lib-and-zip`, `users-backup-zip-failures` and `users-folder-guards` (121 tests) and for `users-private-routes`, `users-import-guards`, `users-import-sillytavern` and `server-parity` (101 tests); probes on Node 24.22.3 and Bun 1.4.4 for a read error in both paths, a client that leaves at many points, retained memory for 20,000 entries, and `unzip -t` and Python `zipfile` on both paths. |
| Rollback path | Restore the top-level `archiver` import and prior `createBackupArchive()` body in `src/users.js` and remove the backup ZIP tests from `tests/perf-prebuilt-lib-and-zip.test.js`. Exported backup ZIP format stays standard ZIP/ZIP64 and no saved user data changes. |
| Last reviewed | 2026-11-28, PR `#1040`. |
| Owner | Server and data compatibility integrator. |

### `Dockerfile` and `docker/docker-entrypoint.sh` - cached layer install, prebuilt dist assets, and direct init
| Field | Value |
| --- | --- |
| File | `Dockerfile`; `docker/docker-entrypoint.sh`. |
| Area | Docker image build caching, prebuilt vendor/frontend asset baking, and container startup initialization. |
| Divergence reason | Upstream copies the entire repository before `bun install` (invalidating the dependency layer on every commit), builds an unminified Bun `/lib.js` without prebuilt `dist/frontend/` assets, and spawns `bun run init` package-manager wrapper overhead on every container start. Copying manifests first, baking Node-minified `dist/` assets when available, and invoking `bun src/server-init.js` directly cut rebuild and container boot times. |
| Target seam | `scripts/build-prebuilt-lib.js`, `scripts/build-frontend-assets.js`, and `src/server-init.js`. |
| Adapter shape | `Dockerfile`: copies `package.json`, `bun.lock`, and `.npmrc` before `bun install --frozen-lockfile --production`, copies app source after, and conditionally runs `node ./scripts/build-prebuilt-lib.js` (falling back to `bun ./docker/build-lib.js`) plus `node ./scripts/build-frontend-assets.js` when present with `chown -R bun:bun dist`. A failed prebuilt-library build fails the image; a failed frontend build removes `dist/frontend`, prints one line with its exit code, and does not fail the image; `docker/docker-entrypoint.sh`: invokes `bun src/server-init.js` directly in place of `bun run init`. Marked with `# SillyBunny:` comments. |
| Protecting tests | `tests/sillybunny-launcher-smol.test.js`; `tests/perf-seed-release-assets.test.js`. |
| Validation | 2026-11-26 (fresh install, container startup): `bash -n scripts/self-update.sh docker/docker-entrypoint.sh`, root and `tests/` ESLint, Jest unit suites (`perf-cross-platform-launchers.test.js`, `sillybunny-launcher-smol.test.js`, `perf-seed-release-assets.test.js`). 2026-11-27 (no Docker daemon): the `RUN` step run with `/bin/sh -c` in a scratch copy of the tree, as it is (exit status 0, 2,730 files in `dist/frontend`) and with the frontend build replaced by `false` (exit status 0, one line naming exit code 1, no `dist/frontend`). |
| Rollback path | Restore `COPY --chown=bun:bun . ./` before `bun install` and `bun "./docker/build-lib.js"` in `Dockerfile`, and restore `$PREFIX bun run init` in `docker/docker-entrypoint.sh`. No persisted user volume or config format changes. |
| Last reviewed | 2026-11-26, PR `#1041`. |

### `webpack.config.js`, `public/scripts/dynamic-styles.js`, `public/scripts/extensions.js`, `default/config.yaml`, and `src/server-main.js` - extension-safe ESM importmap, flattened CSS, and Bun pre-minified `/lib.js` vendors
| Field | Value |
| --- | --- |
| File | `webpack.config.js`, `public/scripts/dynamic-styles.js`, `public/scripts/extensions.js`, `default/config.yaml`, `src/server-main.js`. |
| Area | Frontend asset pipeline, `/lib.js` bundling, deferred CSS adoption, and extension module loading. |
| Divergence reason | Upstream chains 19 serial CSS `@import` requests from `style.css` and serves hundreds of unhashed ESM modules that force warm-reload `304` revalidations. SillyBunny flattens CSS `@import` chains, and serves content-hashed immutable ESM assets via a single `<script type="importmap">` that preserves live-binding singleton identity for unbundled third-party extensions. |
| Target seam | `scripts/build-frontend-assets.js`, `src/frontend-assets.js`, and `src/middleware/frontend-assets.js`. |
| Adapter shape | `webpack.config.js`: aliases large vendor packages to official pre-minified builds on Bun and hashes `webpack.config.js` in `getPublicLibInputsSignature()`. `public/scripts/dynamic-styles.js`: matches rewritten deferred stylesheet links by `data-sb-source-href` in `findStylesheetLink()`. `public/scripts/extensions.js`: resolves built-in extension module URLs through `import.meta.resolve()` in `prefetchExtensionAsset()` and `addExtensionScript()`. `default/config.yaml`: defaults `performance.frontendBuild.enabled` to `auto` so `dist/frontend/` activates automatically whenever a verified manifest exists and `SB_DEV` is unset. `src/server-main.js`: serves `GET /` through RAM-cached `readRewrittenFrontendHtml()` when prebuilt frontend assets are active, falls through to `sendFile()` when that file cannot be read, and answers the plain page when the query flag `sbRawFrontend=1` is set. It also passes `canServe: frontendAssetMiddleware.canServeImmutable` to the compressed static cache of `/frontend-assets/`, so that the cache never answers for a hashed file that the immutable route refuses. `src/middleware/frontend-assets.js` takes the file of every `/frontend-assets/` request from `resolveStaticRequest()` (`src/middleware/response-compression.js`), makes the hash check, the `canServeImmutable` test and the `public/` fallback rule from that file's name and not from the raw request path, and gives both `express.static` senders the canonical URL of that file; an encoded `/` or `\` is refused. |
| Protecting tests | `tests/perf-esm-importmap-and-slim-lib.test.js`, `tests/frontend-assets.test.js`, `tests/frontend-asset-middleware.test.js`, `tests/script-module-identity.test.js`, `tests/startup-module-graph.test.js`, `tests/markdown-engine-wiring.test.js`, `tests/extension-boot-lifecycle.test.js`, `tests/extension-boot-lifecycle-wiring.test.js`, `tests/perf-caching-compression-markers.test.js` (the `canServe` option and the `server-main.js` wiring), `tests/response-compression.test.js` (`resolveStaticRequest`); cases (u) to (y) of `tests/perf-esm-importmap-and-slim-lib.test.js` cover every spelling of a hashed name, directory requests, the URL that the next handler sees, and a generated comparison with `express.static`. |
| Validation | 2026-11-27 (review fixes): the Node.js `/lib.js` bundle is byte-identical to the base and the Bun bundle has the same exports; a throwaway server on Node.js and on Bun served the hashed page, the plain page for `?sbRawFrontend=1`, and answered 404 for a damaged hashed file; Chromium without `HTMLScriptElement.supports` reached the plain page and booted. `npm run lint`, `npm run lint` in `tests/`, `node scripts/check-frontend-budgets.js`, and Jest: `perf-esm-importmap-and-slim-lib.test.js`, `frontend-assets.test.js`, `frontend-asset-middleware.test.js`, `script-module-identity.test.js`, `startup-module-graph.test.js`, `markdown-engine-wiring.test.js`, `extension-boot-lifecycle.test.js`, `extension-boot-lifecycle-wiring.test.js`. 2026-11-28 (compressed cache in front of the immutable route): throwaway servers on Node.js and on Bun answered 404 on three requests in a row for a hashed file with one byte flipped, while the first proxied gzip requests for intact hashed files came from the compressed cache. 2026-11-28 (encoded names): throwaway servers on Node.js 24.22.3 and Bun 1.4.4 with a built `dist/frontend` answered 404 on three proxied gzip requests in a row for a hashed file with one byte flipped under six spellings of its name (plain, `%2e`, `%2d`, an encoded hash digit, an encoded extension letter, a trailing `/.`), and 200 with `immutable` for the intact file under each; a probe over the same modules on the unfixed source answered 200 with `immutable` and the damaged bytes for `%2e`, `%2d`, an encoded hash digit, an encoded extension letter and a trailing `/.`. |
| Rollback path | Set `performance.frontendBuild.enabled: false` or `SB_DEV=1` for immediate raw `public/` serving; for full code rollback, revert the marked `SillyBunny:` hunks in the 5 listed files, revert `scripts/build-frontend-assets.js`, `src/frontend-assets.js`, `src/middleware/frontend-assets.js`, and `.github/workflows/release.yml`, and remove `tests/perf-esm-importmap-and-slim-lib.test.js`. Generated `dist/frontend/` artifacts are gitignored and no saved user data changes. |
| Last reviewed | 2026-11-28, PR #1042 review fixes. |
| Owner | Runtime and release integrator. |

### `public/scripts/world-info.js`, `public/scripts/openai.js`, `public/script.js`, `public/scripts/itemized-prompts.js`, `public/scripts/macros/engine/MacroEngine.js`, `public/scripts/macros/definitions/core-macros.js` and `public/scripts/power-user.js` - client TTFT tokenization, pre-send waterfall, and macro/template caching
| Field | Value |
| --- | --- |
| File | `public/scripts/world-info.js`; `public/scripts/openai.js`; `public/script.js`; `public/scripts/itemized-prompts.js`; `public/scripts/macros/engine/MacroEngine.js`; `public/scripts/macros/definitions/core-macros.js`; `public/scripts/power-user.js`. |
| Area | Prompt assembly and pre-send pipeline: World Info scanning and budgeting, OpenAI prompt preparation and multimodal media inlining, `Generate()` pre-send checks, itemized prompt IDB saves, macro CST parsing and `{{if}}` splitting, and Handlebars story-string compilation. |
| Divergence reason | Upstream's click-Send-to-fetch pipeline serializes token counting inside `O(K²)` World Info and `O(S²)` `squashSystemMessages` loops, re-clones full World Info books on read-only scans, re-fetches and canvas-recompresses multimodal chat attachments every turn, flushes all itemized prompts to IndexedDB and runs `pingServer()` unconditionally before every generation, fires redundant shadow-prompt counts on OpenAI, substitutes unused `alternate_greetings[]`, and re-parses macro CSTs and Handlebars templates from scratch on every turn. |
| Target seam | `public/scripts/world-info.js` (`loadWorldInfo({ readOnly })`, `WorldInfoBuffer` per-scan regex caches, batched `Promise.all` token counting in `checkWorldInfo()`); `public/scripts/openai.js` (`prepareMultimodalImage()` 32-entry LRU, single-pass `squashSystemMessages()`, `Message.createAsync(..., name)`, `buildRuntimeAgentMessages()` with its collection set before the token counts finish); `public/scripts/itemized-prompts.js` (`markItemizedPromptsDirty()` / `itemizedPromptsLoadedChatId`); `public/scripts/macros/engine/MacroEngine.js` (`parseDocumentCached()` 512-entry CST LRU); `public/scripts/power-user.js` (`getCompiledStoryStringTemplate()` 64-entry LRU). |
| Adapter shape | `world-info.js`: marked `{ readOnly }` fast-path skipping `originalData` clones and editor snapshots on scan loads, parallel `Promise.all` book loads in `getCharacterLore()` and `getGlobalLore()`, per-scan `#regexCache` / `#wholeWordRegexCache` on `WorldInfoBuffer`, and batched `Promise.all` per-entry counting in `checkWorldInfo()` with exact joined verification near budget. Only an entry whose macros are all `{{char}}`, `{{user}}`, `{{group}}`, `{{trim}}` or comments is expanded and counted ahead of the loop; every other entry is expanded in the loop, in activation order, after its probability and budget checks, as upstream does. `openai.js`: marked single-pass `Promise.all` run counting in `squashSystemMessages()` preserving upstream squashing boundaries verbatim, optional `name` on `Message.createAsync()` / `Message.fromPromptAsync()`, parallel `primeOpenAITokenCache()` calls in `populateChatCompletion()` and `populateDialogueExamples()`, `buildRuntimeAgentMessages()` that collects the Agents records on every send and counts their tokens off the send path, with the send waiting for the counts only on `dryRun` or an open Prompt Manager UI, and a second `setChatCompletion()` and `render()` when the counts finish, and bounded 32-entry `prepareMultimodalImage()` LRU with parallel attachment loading. `itemized-prompts.js`: marked `itemizedPromptsDirty` and `itemizedPromptsLoadedChatId` guard in `saveItemizedPrompts()` (still writing cross-chat bookmark copies). `script.js`: marked 5-second `lastSuccessfulServerContactAt` freshness skip in `pingServer({ allowRecentContact: true })`, lazy card field access (`getCharacterCardFieldsLazy()`), `main_api !== 'openai'` guard around shadow-prompt counting, `markItemizedPromptsDirty()` on writes, and `countLastMessageForAutoContinue()`, which calls `getTokenCountAsync()` only when `isAutoContinueAllowed()` (the checks of `shouldAutoContinue()` that need no token count) and the group check of `triggerAutoContinue()` pass, before `triggerAutoContinue()` / `shouldAutoContinue()`. `MacroEngine.js`: marked 512-entry CST parse LRU in `parseDocumentCached()` wired into `evaluate()`. `core-macros.js`: marked module-scoped `{{if}}` regexes, no-`{{else}}` parse skip, and 256-entry `elseSplitCache` in `splitOnTopLevelElse()`. `power-user.js`: marked 64-entry Handlebars template LRU in `getCompiledStoryStringTemplate()` and direct read of `instruct`/`context` settings in `renderStoryString()`. |
| Protecting tests | `tests/perf-ttft-and-kv-cache.test.js`; `tests/world-info-macro-order.test.js`; `tests/world-info-activation.test.js`; `tests/world-info-scan-core.test.js`; `tests/world-info-scan-target.test.js`; `tests/world-info-scan-chat.test.js`; `tests/world-info-save.test.js`; `tests/world-info-legacy-layout.test.js`; `tests/story-mode-request-controls.test.js`; `tests/upstream-provider-parity.test.js`; `tests/in-chat-agent-inspection.test.js`; `tests/in-chat-agent-runtime-row.test.js`; `tests/tokenizer-cache-priming.test.js`; `tests/tokenizers-openai-count-fallback.test.js`; `tests/tokenizers-runtime.test.js`; `tests/macro-comment-pipes.test.js`; `tests/sillybunny-macro-whitespace.test.js`; `tests/expressions-macro-parity.test.js`. |
| Validation | 2026-11-26 (long chat, streaming, settings save): root lint (0 errors), `tests/` lint (0 errors), `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, focused Jest suites (including 23/23 in `tests/perf-ttft-and-kv-cache.test.js`), Bun 1.4.4 and Node.js v24.22.1 live boot smokes (`GET /version` 200), and `git diff --check`. |
| Rollback path | Revert the marked `SillyBunny:` hunks across the 7 listed client modules and remove `tests/perf-ttft-and-kv-cache.test.js`. All caches and dirty flags live strictly in memory; no saved chats, presets, or settings formats change. |
| Last reviewed | 2026-11-26, Wave-2 Track A (`perf/pr15-ttft-and-kv-cache`). |
| Owner | Frontend runtime and generation pipeline integrator. |

### `src/server-main.js`, `src/endpoints/google.js`, `src/endpoints/backends/chat-completions.js` and `src/util.js` - server TTFT pooling, Vertex OAuth2 cache, OpenRouter catalog SWR, SSE UTF-8 and Node netstat skip
| Field | Value |
| --- | --- |
| File | `src/server-main.js`; `src/private-request-filter.js`; `src/endpoints/google.js`; `src/endpoints/backends/chat-completions.js`; `src/util.js`. |
| Area | Outbound HTTP/HTTPS pooling, Vertex AI Service Account OAuth2 token minting, OpenRouter `/models` catalog stale-while-revalidate refresh, Gemini/Responses/Interactions SSE streaming, and streaming disconnect polling. |
| Divergence reason | Upstream lets a pooled outbound socket stay idle until the server closes it, which can fail the next request that reuses it, mints a fresh RSA-signed Vertex AI OAuth2 JWT on every turn, stalls `/generate` up to 5 seconds when OpenRouter's 15-minute `/models` catalog TTL expires, parses every chunk of Gemini streams with regex and `JSON.parse`, decodes Responses/Interactions SSE chunks via `chunk.toString()` without `StringDecoder`, and polls `netstat` every 150 ms even on Node where native socket close events fire reliably. |
| Target seam | `src/prompt-caching.js` (stale-while-revalidate OpenRouter `/models` catalog lookup without modifying marker placement or TTLs); `src/gemini-long-decode.js` (plain-chunk fast-path in the stitcher); `src/connection-state-checker.js` (`usesNetstatPolling()`); `src/outbound-keep-alive.js` (`getKeepAliveAgentOptions()`); `src/generation-journal.js` (coalesced async atomic writes with `flushJournal()` / `flushJournalSync()`). |
| Adapter shape | `server-main.js`: marked `getKeepAliveAgentOptions(cliArgs.enableKeepAlive)` in the options of `http.globalAgent` and `https.globalAgent`, so keep-alive follows `enableKeepAlive` (command line and `config.yaml`) on Node and Bun, and a free socket is closed by this process after an idle timeout. `private-request-filter.js`: marked `PrivateRequestAgent` takes the same options. `google.js`: marked bounded 16-entry `sha256(saJson)` LRU cache with a 21-minute expiry safety margin (a cached token must outlast one 20-minute streaming hop of a long decode reply) and in-flight deduplication in `getVertexAIAuth()`, plus `invalidateVertexAIAuthCache()` and cached `projectId` reuse in `getGoogleApiConfig()`. `chat-completions.js`: marked Vertex cached `projectId` reuse and HTTP `401` cache eviction in `sendMakerSuiteRequest()`, every Gemini stream through `continueGenerateContentStream()`, and `StringDecoder('utf8')` decoding in `forwardResponsesStream()` and `forwardInteractionStream()`. `util.js`: marked `!isBunRuntime() && usesNetstatPolling()` early return in `pollStreamingRequestConnection()`. |
| Protecting tests | `tests/perf-ttft-and-kv-cache.test.js`; `tests/outbound-keep-alive.test.js`; `tests/private-request-filter.test.js`; `tests/prompt-caching.test.js`; `tests/prompt-converters.test.js`; `tests/upstream-provider-parity.test.js`; `tests/gemini-long-decode.test.js`; `tests/google-model-request.test.js`; `tests/resumable-generations.test.js`; `tests/server-generation-commit.test.js`; `tests/connection-state-checker.test.js`. |
| Validation | 2026-11-26 (fresh install boot, streaming, long chat): root lint (0 errors), `tests/` lint (0 errors), `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, focused Jest suites, Bun 1.4.4 and Node.js v24.22.1 live boot smokes (`GET /version` 200), and `git diff --check`. |
| Rollback path | Revert the marked `SillyBunny:` hunks in `src/server-main.js`, `src/endpoints/google.js`, `src/endpoints/backends/chat-completions.js`, `src/util.js`, and the companion helpers in `src/prompt-caching.js`, `src/gemini-long-decode.js`, `src/connection-state-checker.js`, and `src/generation-journal.js`. No stored user credentials, chats, or configuration files change. |
| Last reviewed | 2026-11-26, Wave-2 Track A (`perf/pr15-ttft-and-kv-cache`). |
| Owner | Server runtime and provider backend integrator. |

### `src/endpoints/tokenizers.js` - bounded WASM tokenizer residency and idle disposal
| Field | Value |
| --- | --- |
| File | `src/endpoints/tokenizers.js` |
| Area | Server tokenizers (`SentencePieceTokenizer`, `WebTokenizer`, `ClaudeTokenizerInstance`, and Tiktoken encoders). |
| Divergence reason | Upstream keeps every loaded WASM tokenizer pinned in off-heap linear memory permanently (`+100–225+ MB` RSS across Llama3, Gemma, Claude, and Tiktoken encoders), invisible to V8/JSC heap flags and causing Android low-memory kills when users switch model families. Bounding active WASMs and freeing idle instances reclaims off-heap RSS while keeping the lightweight JS token-count cache warm. |
| Target seam | `TokenizerResidencyManager`, `tokenizerResidencyManager`, `isLowMemoryTokenizerHost()`, `getTokenizerResidencyStatus()`, `disposeAllTokenizers()`, `clearTokenCountCache()` in `src/endpoints/tokenizers.js`. |
| Adapter shape | Tracks resident heavy WASM tokenizer instances in an LRU bounded at `1` active instance on Android/Termux (`90_000 ms` `unref()`ed idle TTL) and `2` on desktop (`300_000 ms` `unref()`ed idle TTL). Eviction and TTL expiry call `.free()` on Tiktoken/Claude encoders, `.dispose()` on `@agnai/web-tokenizers`, and `processor.delete()` plus `sentencepiece.FS.unlink('sentencepiece.model')` and `#pieceIdCache.clear()` on `SentencePieceProcessor`, while retaining a 2,048-entry JS token-count LRU and lazily reloading on the next cache miss. The LRU keys are a tokenizer or model namespace plus a SHA-256 digest of the counted text (`buildTokenCountCacheKey()`), so the shared cache holds no prompt or message text. |
| Protecting tests | `tests/perf-memory-media-platform.test.js` (`1. Tokenizer WASM Residency Manager`), `tests/tokenizers-runtime.test.js`, `tests/tokenizers-openai-count-fallback.test.js`, `tests/tokenizer-cache-priming.test.js`. |
| Validation | 2026-11-26: root and `tests/` ESLint (0 errors), focused Jest suites, `tests/perf-memory-media-platform.test.js` (22 passed), Bun 1.4.4 and Node.js 24.22.1 boot smokes. |
| Rollback path | Remove `TokenizerResidencyManager`, the disposal hooks, and the JS count LRU in `src/endpoints/tokenizers.js` so loaded WASM encoders remain resident for the lifetime of the process. All state is in-memory and no saved user data changes. |
| Last reviewed | 2026-11-26, Wave-2 Track B (`perf/pr16-memory-media-platform`). |
| Owner | Server runtime and memory integrator. |

### `src/jimp.js`, `src/endpoints/thumbnails.js`, `src/endpoints/image-metadata.js`, and `default/config.yaml` - thumbnail and image pipeline efficiency
| Field | Value |
| --- | --- |
| File | `src/jimp.js`, `src/endpoints/thumbnails.js`, `src/endpoints/image-metadata.js`, `default/config.yaml`. |
| Area | Thumbnail generation, format support, warm cache dimension checks, Jimp plugin surface, and average color sampling. |
| Divergence reason | Upstream loads 13 unused Jimp plugins at startup, upscales small cards past their natural dimensions, blocks WebP thumbnail encoding even though `@jimp/wasm-webp` is already installed, reads entire multi-megabyte cached thumbnails synchronously just to inspect image dimensions, and samples average color over full 4K RGBA bitmaps. |
| Target seam | `safeCover()` in `src/jimp-safe.js` (`withoutEnlargement` defaults to `false`, as for the avatar crop in `src/endpoints/characters.js`; only `processSingleImage()` in `src/endpoints/thumbnails.js` passes `true`); `normalizeThumbnailFormat()`, `readFileHeader()`, and `readImageDimensionsHeaderFirst()` in `src/endpoints/thumbnails.js`; `AVERAGE_COLOR_MAX_DIMENSION` and `getAverageColorWithJimp()` in `src/endpoints/image-metadata.js`. |
| Adapter shape | `src/jimp.js` removes 13 unused Jimp plugins (retaining `@jimp/plugin-resize`) and exposes `JimpMime.webp`. `src/endpoints/thumbnails.js` accepts `'webp'` in format coercion, encodes WebP buffers, sniffs `RIFF....WEBP` cached headers in `setCachedThumbnailContentType()`, and replaces full-file sync reads on warm dimension and animation checks with async bounded `fs.promises.open` header reads (`4 KiB` -> `64 KiB` -> full fallback). `src/endpoints/image-metadata.js` pre-downscales bitmaps larger than 256px using `ResizeStrategy.NEAREST_NEIGHBOR` before 1x1 reduction. `default/config.yaml` documents `"webp"` while preserving the `"png"` desktop and `"jpg"` mobile defaults. |
| Protecting tests | `tests/perf-memory-media-platform.test.js` (`2. Image & Thumbnail Pipeline Modernization`), `tests/thumbnails-endpoint.test.js`, `tests/mobile-thumbnail-preset.test.js`, `tests/android-avatar-resource-budget.test.js`. |
| Validation | 2026-11-26: root and `tests/` ESLint (0 errors), focused Jest thumbnail/media/budget suites, `tests/perf-memory-media-platform.test.js` (22 passed). |
| Rollback path | Revert the marked `SillyBunny:` hunks in `src/jimp.js`, `src/jimp-safe.js`, `src/endpoints/thumbnails.js`, `src/endpoints/image-metadata.js`, and `default/config.yaml`. Existing PNG/JPG thumbnails remain fully compatible and no user media files change. |
| Last reviewed | 2026-11-26, Wave-2 Track B (`perf/pr16-memory-media-platform`). |
| Owner | Server runtime and media pipeline integrator. |

### `src/server-startup.js` and `src/plugin-loader.js` - lazy router mounting and deferred plugin update imports
| Field | Value |
| --- | --- |
| File | `src/server-startup.js`, `src/plugin-loader.js`. |
| Area | Server startup memory footprint and router initialization. |
| Divergence reason | Upstream eagerly imports all non-boot Express routers at cold start, adding permanent idle RSS and cold-start latency on low-memory devices. |
| Target seam | `createLazyRouter()` in `src/server-startup.js`; deferred `simple-git` and `command-exists` imports inside `updatePlugins()` in `src/plugin-loader.js`. |
| Adapter shape | `src/server-startup.js` keeps boot-hot routers eager, mounts 21 optional integration routers (`novelai`, `chat-archive`, `stable-diffusion`, `horde`, `vectors`, `translate`, `classify`, `caption`, `search`, `openrouter`, `nanogpt`, `backends/kobold`, `backends/text-completions`, `speech`, `azure`, `minimax`, `data-maid`, `volcengine` and the three `sillybunny-*` routers) through `createLazyRouter()`, which imports and caches each module on first request and passes a synchronous throw of the first dispatch to `next(error)`. The core routers, including `users-admin`, `openai`, `google`, `anthropic`, `backends/chat-completions`, `backups` and `server-admin`, keep their static imports as in upstream. The `app.use()` mount lines are unchanged. `src/plugin-loader.js` inlines its three reserved marker constants and defers `simple-git` and `command-exists` imports to `updatePlugins()`. Plugin loading itself is not deferred: `src/server-main.js` still imports `src/plugin-loader.js` statically and calls `loadPlugins()` at the same point, which also prints the warning about plugins in the folder while server plugins are disabled. `src/util.js` imports `simple-git` and `command-exists` at the top, so the deferred imports in `updatePlugins()` do not change what loads at startup. |
| Protecting tests | `tests/perf-memory-media-platform.test.js` (`createLazyRouter defers module loading until the first request`, `createLazyRouter answers through next(error) when the cold router throws synchronously or fails to load`), `tests/plugin-loader.test.js`, `tests/conversation-mode-scoped-profile.test.js`. |
| Validation | 2026-11-26: root and `tests/` ESLint (0 errors), focused Jest suites, Bun 1.4.4 and Node.js 24.22.1 direct and supervised boot smokes (`/version` 200, `/` 200, `/style.css` 200 over `zstd`). |
| Rollback path | Restore static top-level imports for the 21 lazy routers in `src/server-startup.js` and top-level `simple-git`/`command-exists` imports in `src/plugin-loader.js`. All route mount paths and plugin contracts remain identical. |
| Last reviewed | 2026-11-26, Wave-2 Track B (`perf/pr16-memory-media-platform`). |
| Owner | Server runtime integrator. |

### `src/endpoints/groups.js`, `src/endpoints/sprites.js`, and `src/endpoints/assets.js` - bounded `(mtimeMs, size)` read caches
| Field | Value |
| --- | --- |
| File | `src/endpoints/groups.js`, `src/endpoints/sprites.js`, `src/endpoints/assets.js`. |
| Area | Synchronous JSON and directory listing reads for groups, character sprites, and assets. |
| Divergence reason | Upstream performs uncached synchronous disk reads and `JSON.parse()`/`readdirSync()` scans across all group definitions, character sprite directories, and asset directories on every request. Bounded `(mtimeMs, size)` caches with write invalidation eliminate repeated filesystem I/O while remaining immediately consistent on mutations. |
| Target seam | Bounded `(mtimeMs, size)` LRU caches with exported test helpers (`clearGroupsCache`/`getGroupsCacheStats`, `clearSpritesCache`/`getSpritesCacheStats`, `clearAssetsCache`/`getAssetsCacheStats`) inside each endpoint module. |
| Adapter shape | Caches parsed group JSON files (cap 512), sprite directory listings (cap 256), and global/character asset directory listings (cap 128) validated against `(mtimeMs, size)` stat stamps, invalidating affected entries on every create, edit, upload, migration, and delete route. |
| Protecting tests | `tests/perf-memory-media-platform.test.js` (`groups, sprites, and assets endpoints cache reads by (mtimeMs, size) and invalidate on writes/deletes`), `tests/entity-date-added-endpoints.test.js`, `tests/entity-last-chat-endpoints.test.js`. |
| Validation | 2026-11-26: root and `tests/` ESLint (0 errors), focused Jest suites, `tests/perf-memory-media-platform.test.js` (22 passed). |
| Rollback path | Remove the marked bounded cache maps and invalidation hooks in `src/endpoints/groups.js`, `src/endpoints/sprites.js`, and `src/endpoints/assets.js`. All caches are strictly in-memory and no on-disk file formats change. |
| Last reviewed | 2026-11-26, Wave-2 Track B (`perf/pr16-memory-media-platform`). |
| Owner | Server runtime integrator. |

### `src/endpoints/stats.js`, `public/scripts/stats.js`, `public/scripts/request-compression.js`, `public/scripts/utils.js`, and `public/scripts/extensions/vectors/index.js` - incremental stats, native gzip compression, zero-copy PNG scan, and bounded caches
| Field | Value |
| --- | --- |
| File | `src/endpoints/stats.js`, `public/scripts/stats.js`, `public/scripts/request-compression.js`, `public/scripts/utils.js`, `public/scripts/extensions/vectors/index.js`. |
| Area | Per-turn character stats persistence, client request compression, PNG card chunk extraction, and long-session browser caches. |
| Divergence reason | Upstream downloads and re-uploads the entire multi-character `stats.json` map on every message and swipe, runs `fflate.gzip` synchronously on the browser main thread, copies every `IDAT` pixel byte in JS during PNG card metadata extraction, and retains unbounded `dateCache` and `vectors` `hashCache` maps across long sessions. |
| Target seam | `applyStatIncrements()` and `POST /api/stats/increment` in `src/endpoints/stats.js`; debounced delta queue (`flushPendingStatIncrements`) in `public/scripts/stats.js`; `CompressionStream('gzip')` fast path in `public/scripts/request-compression.js`; zero-copy `DataView` scanner and bounded `dateCache` in `public/scripts/utils.js`; bounded `hashCache` in `public/scripts/extensions/vectors/index.js`. |
| Adapter shape | `src/endpoints/stats.js` adds `POST /api/stats/increment` for single or batched deltas (rejecting prototype-pollution keys) while leaving `/get`, `/update`, and `/recreate` unchanged. `public/scripts/stats.js` batches `statMesProcess()` updates over a 1,500 ms debounce window to `/api/stats/increment` (flushing before `getStats()` and on `pagehide`, falling back to legacy `/get` + `/update` on 404). `public/scripts/request-compression.js` uses native `CompressionStream('gzip')` when available and falls back to `fflate`. `public/scripts/utils.js` scans PNG chunk headers via `DataView` without copying `IDAT` bytes and caps `dateCache` at 500 LRU entries. `public/scripts/extensions/vectors/index.js` caps `hashCache` at 2,000 LRU entries. |
| Protecting tests | `tests/perf-memory-media-platform.test.js` (`4. Per-Turn charStats Delta & Browser Memory / Off-Thread Helpers`), `tests/stats-temporary-chat.test.js`, `tests/png-chunk-bounds.test.js`, `tests/png-chunk-fuzz.test.js`. |
| Validation | 2026-11-26: root and `tests/` ESLint (0 errors), `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, focused Jest suites, `tests/perf-memory-media-platform.test.js` (22 passed). |
| Rollback path | Revert the marked `SillyBunny:` hunks in the 5 listed files (and remove the `/api/stats/increment` route). Legacy `/api/stats/get` and `/api/stats/update` remain intact, and `stats.json` / PNG card formats do not change. |
| Last reviewed | 2026-11-26, Wave-2 Track B (`perf/pr16-memory-media-platform`). |
| Owner | Runtime and memory integrator. |

### `public/scripts/slash-commands/SlashCommandParser.js` and `public/scripts/autocomplete/MacroAutoComplete.js` - O(N) STScript parsing and MacroAutoComplete parse gate
| Field | Value |
| --- | --- |
| File | `public/scripts/slash-commands/SlashCommandParser.js`; `public/scripts/autocomplete/MacroAutoComplete.js`. |
| Area | STScript parser performance and free-text macro autocomplete gating. |
| Divergence reason | Upstream's `SlashCommandParser` rescans `this.text.slice(0, this.index)` on every `|` and allocates per-token slices and regexes (`O(pipes × N)`, freezing the UI for ~2.5 s on large Quick Reply packs), and `MacroAutoComplete` runs synchronous `MacroParser.parseDocument()` on every keystroke. |
| Target seam | none yet; incremental brace tracking, sticky regex cache and lazy `Error.stack` getters live directly in `SlashCommandParser.js`, and the `{{` gate with a leaf-element skip in `MacroAutoComplete.js`. |
| Adapter shape | Marked `SillyBunny:` blocks in both files: incremental `macroBraceDepth`/`macroBraceScannedIndex`, cached sticky (`y`) regexes, lazy `isExtension`/`isThirdParty`/`source` getters and a one-time `hljs.registerLanguage` guard in `SlashCommandParser.js`; `shouldShowNormally && text.includes('{{')` short-circuit and the leaf-element skip in `MacroAutoComplete.js`. |
| Protecting tests | `tests/perf-ui-smoothness-cold-load.test.js` (STScript parse time that grows linearly with the command count, split-brace & strict-escape edge cases, lazy `Error.stack`, Quick Reply run isolation, `MacroAutoComplete` gate and observer wiring inside message text); `tests/macro-comment-pipes.test.js`. |
| Validation | 2026-11-26: root and `tests/` lint (0 errors), `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, and focused Jest suites (`tests/perf-ui-smoothness-cold-load.test.js` 23/23, 2,000-command parse in ~25 ms). |
| Rollback path | Revert the marked `SillyBunny:` blocks in `SlashCommandParser.js` and `MacroAutoComplete.js` to restore upstream parsing and observer handling. All caches are in-memory only and no script formats change. |
| Last reviewed | 2026-11-26, Wave-2 Track C (`perf/pr17-ui-smoothness-cold-load`). |
| Owner | Frontend runtime and UI performance integrator. |

### `public/scripts/extensions/quick-reply/src/QuickReply.js` and `public/scripts/extensions/quick-reply/style.css` - modal editor observer teardown, event-driven syntax highlighting, template cache and popup class toggles
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/quick-reply/src/QuickReply.js`; `public/scripts/extensions/quick-reply/style.css`. |
| Area | Quick Reply modal editor lifecycle, syntax highlight loop, template fetch caching, and modal popup CSS selector scoping. |
| Divergence reason | Upstream leaks `document.body` `MutationObserver` instances when the Quick Reply modal editor closes, runs a continuous 60 Hz `requestAnimationFrame` copy loop while open, refetches `qrEditor.html` with `no-store` on every open, and matches 237 `.popup:has(#qr--modalEditor...)` selectors that force wide `:has()` invalidations across modal popups. |
| Target seam | none yet; popup state class sync (`sb-qr-modal-editor-popup`, `sb-qr-modal-editor-executing`, `sb-qr-modal-editor-minimized`), session-cached `qrEditor.html`, event-driven `scheduleSyntaxUpdate()`, and `try/finally` observer/listener teardown live in `QuickReply.js` paired with class selectors in `quick-reply/style.css`. |
| Adapter shape | Marked `SillyBunny:` blocks in `QuickReply.js` and `quick-reply/style.css` replacing all 237 `:has(#qr--modalEditor...)` selector prefixes with `:where(.sb-qr-modal-editor-popup):not(#qr--modalEditor)` plus `.sb-qr-modal-editor-executing` / `-minimized` while preserving `-webkit-backdrop-filter` companions. `:where()` adds no specificity and `:not(#qr--modalEditor)` always matches (the ID is on a descendant of the popup), so each selector has the same specificity as the `:has()` form it replaced. |
| Protecting tests | `tests/perf-ui-smoothness-cold-load.test.js` (specificity of every marker selector, and of the rule that hides the popup buttons while a script runs against the dialog chrome rule); `tests/css-has-scope.test.js`; `tests/webkit-prefix-companions.test.js`; `npm run check:design-rules`. |
| Validation | 2026-11-26: root and `tests/` lint (0 errors), `npm run check:design-rules`, `tests/css-has-scope.test.js`, `tests/webkit-prefix-companions.test.js`, and `tests/perf-ui-smoothness-cold-load.test.js`. |
| Rollback path | Revert the marked `SillyBunny:` blocks in `QuickReply.js` and `quick-reply/style.css` to restore `:has(#qr--modalEditor)` selectors and upstream's modal editor lifecycle. No saved Quick Reply sets or user settings change. |
| Last reviewed | 2026-11-26, Wave-2 Track C (`perf/pr17-ui-smoothness-cold-load`). |
| Owner | UI shell and performance integrator. |

### `public/css/brands.min.css` and `public/scripts/extensions.js` - cold-load font swap and wand-menu observer
| Field | Value |
| --- | --- |
| File | `public/css/brands.min.css`; `public/scripts/extensions.js`. |
| Area | Cold-load font rendering (`font-display`), extensions wand-menu visibility watcher. |
| Divergence reason | Upstream's `brands.min.css` blocks icon paint with `font-display: block`, and `extensions.js` leaks a 1-second `setInterval(showHideExtensionsMenu, 1000)` when the wand menu is empty. |
| Target seam | none yet; direct marked edits in each upstream-origin file. |
| Adapter shape | Marked `SillyBunny:` blocks: `font-display:swap` in `public/css/brands.min.css`; `#extensionsMenu` `MutationObserver` + `APP_READY` check replacing `setInterval(showHideExtensionsMenu, 1000)` in `public/scripts/extensions.js`. |
| Protecting tests | `tests/perf-ui-smoothness-cold-load.test.js`; `tests/css-has-scope.test.js`; `tests/webkit-prefix-companions.test.js`; `tests/audit-design-rules.test.js`; `tests/startup-module-graph.test.js`. |
| Validation | 2026-11-26: root and `tests/` lint (0 errors), `npm run check:frontend-budgets`, `npm run check:frontend-contracts`, `npm run check:design-rules`, and focused Jest suites. |
| Rollback path | Revert the marked `SillyBunny:` hunks in `brands.min.css` and `extensions.js`. No saved user data, locale files, or settings keys change. |
| Last reviewed | 2026-11-26, Wave-2 Track C (`perf/pr17-ui-smoothness-cold-load`). |
| Owner | UI shell and performance integrator. |

### `public/scripts/chats.js` - callers of `getFileAttachment()` stop on a failed download
| Field | Value |
| --- | --- |
| File | `public/scripts/chats.js` (`openFilePopup()`, `editAttachment()`, `downloadAttachment()`, `moveAttachment()`). |
| Area | Chat and Data Bank attachment viewing, editing, downloading and moving when the attachment file cannot be fetched. |
| Divergence reason | The port of upstream SillyTavern PR #6113 (merge `836753271`, in upstream `staging` since 2026-11-15) matches upstream in `getFileAttachment()` and `appendFileContent()`. Upstream's `getFileAttachment()` now resolves to `undefined` after a failed fetch, where the `TypeError` of `toastr.error(error)` used to reject it. Upstream's four callers above do not check the result: `moveAttachment()` deletes the original and uploads `new File([undefined])`, whose text is "undefined", and `editAttachment()` replaces the original with the edit text or a renamed "undefined". SillyBunny keeps a `typeof ... !== 'string'` return in each of the four. |
| Target seam | The first line after each `getFileAttachment()` call in the four functions. |
| Adapter shape | Four `if (typeof <content> !== 'string') { return; }` blocks, each marked `SillyBunny:`. The check is `typeof`, so an empty attachment still opens, downloads and moves. The other callers need no guard: `vectorizeFile()` in `public/scripts/extensions/vectors/index.js` catches the `TypeError` of an `undefined` text and shows a toast. |
| Protecting tests | `tests/attachment-fetch-resilience.test.js` (one test for each guard; each fails when only that guard is removed). |
| Validation | 2026-11-28: `npx eslint public/scripts/chats.js`, `npx eslint attachment-fetch-resilience.test.js` in `tests/`, `npm run test:unit -- attachment-fetch-resilience.test.js in-chat-agents-generation-ui-wiring.test.js`, `npm run check:frontend-budgets`. |
| Rollback path | Remove the four `typeof` blocks in `public/scripts/chats.js` and the matching tests. Stored chats and files in `user/files` are untouched. Drop this entry if a later upstream sync adds equivalent checks. |
| Last reviewed | 2026-11-28, PR #1054 review (compared with upstream `836753271`). |
| Owner | Core frontend and chat data integrator. |

### `public/scripts/extensions/tts/index.js` - auto narration holds a job while the voice map initialises
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/tts/index.js` (`createTtsVoiceMapInitializer()`, `processTtsQueue()`, the imports, `onChatChanged()` with `waitForVoiceMapInit()`). |
| Area | TTS auto narration after a chat switch while a slow provider's `checkReady()` and voice list request are still running. |
| Divergence reason | The port of upstream SillyTavern PR #6097 (commit `34c64d4ec`, in upstream `staging` since 2026-11-15) has upstream's `onChatChanged()`, `waitForVoiceMapInit()`, `VOICE_MAP_INIT_TIMEOUT` (3 s) and the removed `debounce_timeout` import. It differs in `processTtsQueue()`. Upstream awaits the in-flight voice map initialisation there, inside the segment branch. In SillyBunny `moduleWorker()` awaits `processTtsQueue()` and then `processAudioJobQueue()` under a `SimpleMutex`, which skips all calls while busy, so that await would stop the audio queue for as long as the provider takes, and `tts()` takes `ttsPlaybackEpoch` when it starts, so a chat switch during the await would narrate the old job in the new chat. SillyBunny leaves the job in `ttsJobQueue` instead (a switch clears it through `resetTtsPlayback()`) and has no `currentInitVoiceMapPromise`. |
| Target seam | `requestVoiceMapInitialization.pending()` and the hold at the top of `processTtsQueue()`. |
| Adapter shape | `createTtsVoiceMapInitializer()` returns a named function with a `pending()` property that reads the in-flight promise. `processTtsQueue()` returns before it shifts the head job while `pending()` is set and `hasVoiceMapForSpeaker()` is false for its speaker, for at most `VOICE_MAP_HOLD_TIMEOUT` (10 s) from the first hold, and then logs a warning and proceeds. It calls `scheduleTtsQueueWakeup()` once for each promise when the initialisation settles. The hold constant has its own name so that upstream's `VOICE_MAP_INIT_TIMEOUT` does not become a second `const` at the sync. Upstream's `if (currentInitVoiceMapPromise)` hunk in `processTtsQueue()` must be dropped at the sync: it would merge cleanly and then throw a `ReferenceError` into the `catch` of the segment branch. |
| Protecting tests | `tests/tts-conversation-integration.test.js` (`pending()`, the hold, the wake-up and the hold timeout, `onChatChanged()` with a hung initialisation, and the first job after a chat switch narrating with the new voice map). |
| Validation | 2026-11-28: `npx eslint public/scripts/extensions/tts/index.js`, `npx eslint tts-conversation-integration.test.js` in `tests/`, `npm run test:unit -- tts-conversation-integration.test.js tts-body-class.test.js tts-quoted-only-filtering.test.js tts-voices-dialog.test.js`, `npm run check:frontend-budgets`. |
| Rollback path | Remove `requestVoiceMapInitialization.pending`, `VOICE_MAP_HOLD_TIMEOUT`, `voiceMapWakeupAttachedPromises` and the hold at the top of `processTtsQueue()` in `public/scripts/extensions/tts/index.js`, restore `return function requestVoiceMapInitialization(...)` in `createTtsVoiceMapInitializer()`, and remove the hold tests from `tests/tts-conversation-integration.test.js`. Saved TTS settings and voice maps are unaffected. |
| Last reviewed | 2026-11-28, PR #1057 review (compared with upstream `34c64d4ec`). |
| Owner | Built-in extensions and TTS integrator. |

### `public/scripts/openai.js` and `src/endpoints/backends/chat-completions.js` - Claude Sonnet 5.5 and Haiku 5.5
| Field | Value |
| --- | --- |
| File | `public/index.html` and `public/scripts/extensions/caption/settings.html` (the `claude-sonnet-5-5` and `claude-haiku-5-5` rows, identical to upstream's), `public/scripts/openai.js` (the 1M-context regex in `onModelChange()` and the `claude-haiku-5` entry of `isImageInliningSupported()`), `src/endpoints/backends/chat-completions.js` (`sendClaudeRequest()` and the Custom endpoint thinking guard in `handleChatCompletionsGenerate()`), and the SillyBunny-owned `public/scripts/openai-model-capabilities.js`. |
| Area | Claude 5.5 model catalog, 1M context, vision detection, native JSON output, and the thinking type that is sent for each model. |
| Divergence reason | Early port of upstream SillyTavern PRs #6129 and #6213, which upstream merged into `staging` on 2026-11-15. The picker rows, the vision entry, the `isClaude5Model` and `useNativeJsonOutput` patterns and the `json_schema` comment are upstream's. What differs from upstream: SillyBunny keeps the Claude sampling strip in `applyClaudeModelParameterConstraints()` instead of an inline regex in `createGenerationParameters()`, so `haiku-5` is added there. SillyBunny sends an explicit thinking type when no effort is picked, which upstream does not, and Claude Sonnet 5.5 answers HTTP 400 to `thinking: { type: 'disabled' }`, so that branch sends `between_tools` for it. The Custom endpoint guard for models that reject legacy thinking types (SillyBunny-only for Fable 5.1 and Opus 5.5) now also covers Sonnet 5.5 and Haiku 5.5. The default `claude_model` stays `claude-opus-5`, unlike upstream's default. |
| Target seam | `applyClaudeModelParameterConstraints()` in `public/scripts/openai-model-capabilities.js`; the marked null-budget branch of `sendClaudeRequest()` and the marked Custom endpoint guard in `src/endpoints/backends/chat-completions.js`. |
| Adapter shape | `hasRestrictedSampling` and the 1M-context regex list `haiku-5`. `isClaude5Model` is `/claude-(opus-5|sonnet-5|haiku-5)/`, the name and pattern that upstream uses. `isOpus55Model` and `isSonnet55Model` choose the thinking type of the null-budget branch (`adaptive` for Opus 5.5, `between_tools` for Sonnet 5.5, `disabled` for the other Claude 5 models). The Custom guard turns a legacy `enabled` or budgeted `thinking` of a Sonnet 5.5 or Haiku 5.5 request into `adaptive`, keeps `between_tools` for Sonnet 5.5 and `disabled` for Haiku 5.5, and removes `budget_tokens`. |
| Protecting tests | `tests/claude-sonnet5.test.js`, `tests/openai-model-capabilities.test.js`, `tests/openai-static-models.test.js`. |
| Validation | 2026-11-28: `npx eslint` on the changed files, `npm run test:unit -- claude-sonnet5.test.js openai-model-capabilities.test.js openai-static-models.test.js` in `tests/`. |
| Rollback path | Remove the `claude-sonnet-5-5` and `claude-haiku-5-5` rows from `public/index.html` and `public/scripts/extensions/caption/settings.html`, `haiku-5` from `public/scripts/openai-model-capabilities.js` and `public/scripts/openai.js`, and the Sonnet 5.5 and Haiku 5.5 patterns from `useNativeJsonOutput` and the Custom guard. Restore `isSonnetOrOpus5` and the Opus-only null-budget thinking branch in `src/endpoints/backends/chat-completions.js`, and revert the added cases in the three test files. Saved presets and chats are unaffected. Drop the entry that this PR adds on the upstream sync that carries ST #6129 and #6213, keeping the lines that differ from upstream. |
| Last reviewed | 2026-11-28, review of the early port of ST #6129 and #6213. |
| Owner | Server and API compatibility integrator. |

### `src/endpoints/backends/chat-completions.js` - DeepSeek thinking-model detection for deepseek-flash
| Field | Value |
| --- | --- |
| File | `src/endpoints/backends/chat-completions.js` (`isThinkingModel` in `sendDeepSeekRequest()`). The DeepSeek changes in `public/index.html` and `public/scripts/openai.js` of the same PR are upstream's. |
| Area | Forwarding of `reasoning_effort` and the tool-call `reasoning_content` for DeepSeek models. |
| Divergence reason | Early port of upstream SillyTavern PRs #6041 and #6213, which upstream merged into `staging` on 2026-11-15. Upstream's `sendDeepSeekRequest()` has no model check, so the PR needs nothing there. SillyBunny's handler sends `reasoning_effort`, drops `logprobs` and keeps `reasoning_content` only when the model id matches `isThinkingModel`, so the new default `deepseek-flash` has to match, or none of that applies to it. |
| Target seam | `isThinkingModel` in `sendDeepSeekRequest()`. |
| Adapter shape | One alternative added to the regex: `/(?:^|-)reasoner$|deepseek-v4|deepseek-flash/i`, under a `SillyBunny:` comment. |
| Protecting tests | `tests/deepseek-reasoning-effort.test.js` (the source check of `isThinkingModel`, and the request test that sends `deepseek-flash` with tools and `reasoning_effort`). |
| Validation | 2026-11-28: `npx eslint` on the changed files, `npm run test:unit -- deepseek-reasoning-effort.test.js openai-static-models.test.js` in `tests/`. |
| Rollback path | Remove `|deepseek-flash` from the regex and the matching assertions of `tests/deepseek-reasoning-effort.test.js`, only together with the `deepseek-flash` picker option and default of the same PR: a saved `deepseek-flash` selection gets no `reasoning_effort` without the alternative. `deepseek-v4-flash` selections keep matching `deepseek-v4`. |
| Last reviewed | 2026-11-28, review of the early port of ST #6041 and #6213. |
| Owner | Server and API compatibility integrator. |

### `public/scripts/openai.js`, `public/scripts/tool-calling.js` and `src/endpoints/backends/chat-completions.js` - GPT-6.1 Sol and Terra reasoning and tool rules
| Field | Value |
| --- | --- |
| File | `public/scripts/openai.js` (`getReasoningEffort()`), `public/scripts/tool-calling.js` (`ToolManager.isToolCallingSupported()`), `src/endpoints/backends/chat-completions.js` (the GPT-6 dispatch guard in `handleChatCompletionsGenerate()`), and the SillyBunny-owned `public/scripts/generation-request-controls.js`. The picker rows, `(deprecated)` labels, context, vision, verbosity, tokenizer and `OPENAI_REASONING_EFFORT_MODELS` changes of the same PR (`public/index.html`, `public/scripts/extensions/caption/settings.html`, `public/scripts/tokenizers.js`, `src/constants.js`, `src/endpoints/tokenizers.js`) and the `claude-fable-5-2` pattern in `sendClaudeRequest()` are upstream's. |
| Area | Reasoning effort, sampling parameters and Chat Completions tool calling for `gpt-6.1-sol` and `gpt-6.1-terra`. |
| Divergence reason | Early port of upstream SillyTavern PR #6213, commit `57f7b22d2` and commit `e725a86d6`, which upstream merged into `staging` on 2026-11-15. SillyBunny sends the effort None as `'none'` and the effort Min as `'minimal'`, where SillyTavern sends Min as `'none'` for the models that accept it. So the `gpt-6.1-terra` condition that upstream puts in its `min` branch goes in the `none` branch of SillyBunny's `getReasoningEffort()`, and `gpt-6.1-sol`, which has no `none`, sends no effort for None. SillyBunny's `isToolCallingSupported()` already tests `'none'` for GPT-6 Sol and Luna, so it only gains upstream's `gpt-6.1-sol` and `gpt-6.1-terra` alternative. SillyBunny's server dispatch guard, which upstream does not have, applies the same rules to profile overrides: GPT-6.1 Sol loses its sampling parameters, penalties, logit bias and stop sequences like GPT-6 Astra, GPT-6.1 Terra loses its sampling parameters unless the effort is `'none'`, and both lose tools on Chat Completions. `requestUsesReasoning()` treats `gpt-6.1-sol` as always reasoning and `gpt-6.1-terra` as reasoning unless the effort is none. The default `claude_model` stays `claude-opus-5`, unlike upstream's default. |
| Target seam | `getReasoningEffort()` in `public/scripts/openai.js`; the marked dispatch guard in `src/endpoints/backends/chat-completions.js`; `requestUsesReasoning()` in `public/scripts/generation-request-controls.js`. |
| Adapter shape | `getReasoningEffort()` lists `gpt-6\.1-terra` in its `none` case. `isToolCallingSupported()` tests `/^gpt-(?:6-astra|6\.1-(?:sol|terra))/` for Responses-only tools. The dispatch guard matches `gpt-(?:6-astra|6\.1-(?:sol|terra))`, always moves `max_tokens` to `max_completion_tokens`, keeps the sampling parameters of Terra at effort `'none'`, and removes tools for the `openai` and `azure_openai` sources. `requestUsesReasoning()` lists `gpt-6\.1-sol` among the models that always reason and `gpt-6\.1-terra` next to `gpt-5`. |
| Protecting tests | `tests/reasoning-effort-none.test.js`, `tests/upstream-provider-parity.test.js`, `tests/openai-responses.test.js` (the direct Azure OpenAI and OpenRouter requests of GPT-6.1 Sol and Terra), `tests/story-mode-request-controls.test.js`, `tests/openai-static-models.test.js`, `tests/claude-sonnet5.test.js`. |
| Validation | 2026-11-28: `npx eslint` on the changed files, and `npm run test:unit` in `tests/` for the six suites above and `tokenizer-cache-priming.test.js`. |
| Rollback path | Remove `gpt-6\.1-terra` from the `none` case of `getReasoningEffort()`, the 6.1 alternatives from `isToolCallingSupported()`, the dispatch guard and `requestUsesReasoning()`, and the 6.1 cases of the suites above. Restore the other upstream-origin lines to their previous patterns together with the picker rows. Saved presets and chats are unaffected. Drop this entry on the upstream sync that carries ST #6213, keeping the lines that differ from upstream. |
| Last reviewed | 2026-11-28, review of the early port of ST #6213, `57f7b22d2` and `e725a86d6`. |
| Owner | Server and API compatibility integrator. |

### `src/endpoints/characters.js` - preserve avatar when replacing from JSON or YAML
| Field | Value |
| --- | --- |
| File | `src/endpoints/characters.js` (`getImportAvatarPath`, `importFromYaml`, `importFromJson`). |
| Area | Character card replacement from image-less JSON and YAML uploads. |
| Divergence reason | Early port of upstream SillyTavern PR #6168 before the next full upstream sync, so replacing an existing character via JSON or YAML import keeps its existing avatar PNG instead of overwriting it with the default avatar. The code is the same as upstream's merged change, so it carries no `SillyBunny:` marker; the file differs from the sync base only until that sync. |
| Target seam | `getImportAvatarPath()` in `src/endpoints/characters.js` (early port of upstream SillyTavern PR #6168, merged into upstream `staging` on 2026-11-15). |
| Adapter shape | Resolve the existing `<characters>/<preservedFileName>.png` when replacing an existing character from YAML, V2 JSON, V1 JSON or Gradio JSON, falling back to `DEFAULT_AVATAR_PATH` for new imports. |
| Protecting tests | `tests/character-replace-import.test.js`, `tests/character-card-metadata-preservation.test.js`, `tests/character-index.test.js`. |
| Validation | Root and `tests/` lint, `npm run test:unit -- character-replace-import.test.js character-card-metadata-preservation.test.js character-index.test.js`. `tests/character-replace-import.test.js` is upstream's test plus a mobile thumbnail folder in the fake user directories (`invalidateThumbnail()` clears it) and the `preserved_name` path checks. |
| Rollback path | Remove `getImportAvatarPath()` and restore `DEFAULT_AVATAR_PATH` in the four `writeCharacterData()` calls in `src/endpoints/characters.js`, then delete `tests/character-replace-import.test.js`. Existing character files and thumbnails are untouched. Drop this entry on the upstream sync that brings ST #6168. |
| Last reviewed | 2026-11-28, PR #1053 review: `preserved_name` path handling checked (`getPreservedName()` and the `writeCharacterData()` file name guard keep reads and writes inside the characters folder). |
| Owner | Server and data compatibility integrator. |

### `src/endpoints/stable-diffusion.js` - NanoGPT URL image download and upstream error forwarding
| Field | Value |
| --- | --- |
| File | `src/endpoints/stable-diffusion.js` |
| Area | Image Generation backend: `POST /api/sd/nanogpt/generate`. |
| Divergence reason | Adapted early port of upstream SillyTavern PR #6107 before the next full upstream sync. The error forwarding and the `choice`/`image` lines are the same as upstream's merged change. Upstream downloads the URL with a bare `fetch(choice.url)`; SillyBunny calls `downloadProviderImage()` instead, because the URL is remote data: it must be HTTPS without credentials, every redirect hop gets the same check, the request goes through `getUntrustedRequestAgent()` and carries no API key, and the download has a 30-second limit and a 25 MiB limit. Bun aliases `node-fetch` to its built-in `fetch()`, which ignores `agent`, so on Bun the helper requests through `node:https` as `src/external-media-import.js` does. |
| Target seam | `downloadProviderImage()` in `src/provider-image-download.js` (SillyBunny-only file, with `readResponseBufferBounded()` and `requestWithNodeHttp()` from `src/external-media-import.js`) and `nanogpt.post('/generate')` in `src/endpoints/stable-diffusion.js` (adapted early port of upstream SillyTavern PR #6107, merged into upstream `staging` on 2026-11-15). |
| Adapter shape | Forward upstream NanoGPT non-OK error text with status 500 instead of a bare 500, as upstream does. When NanoGPT returns a download `url` instead of inline `b64_json`, download it with `downloadProviderImage()` and answer 500 with `NanoGPT <message>.` on failure; the message holds only the reason (invalid URL, HTTP status, too large, timed out), never the URL or text from the remote host. The TogetherAI, BFL and fal.ai handlers in the same file still use a bare `fetch()` for a returned URL, as upstream does. |
| Protecting tests | `tests/nanogpt-image-generation.test.js` (the route), `tests/provider-image-download.test.js` (the download helper), `tests/stable-diffusion.test.js` (unchanged from upstream), `tests/external-media-import.test.js`. |
| Validation | Root and `tests/` lint, `npm run test:unit -- nanogpt-image-generation.test.js provider-image-download.test.js stable-diffusion.test.js external-media-import.test.js private-request-filter.test.js`. Checked by hand on Node.js 24 and Bun 1.4.4: a download from `https://127.0.0.1:<port>` opens no connection through `downloadProviderImage()`, while a bare `fetch(url, { agent })` on Bun opens one. |
| Rollback path | Restore upstream's block in `nanogpt.post('/generate')` (a bare `fetch(choice.url)` and `sendStatus(500)` on failure), remove the `downloadProviderImage` import, delete `src/provider-image-download.js`, `tests/nanogpt-image-generation.test.js` and `tests/provider-image-download.test.js`, and drop the two `export` keywords added to `discardResponseBody()` and `readResponseBufferBounded()` in `src/external-media-import.js`. Saved settings and secrets are unaffected. Drop this entry on the upstream sync that brings ST #6107, keeping the `downloadProviderImage()` call. |
| Last reviewed | 2026-11-28, PR #1061 review: the PR's `getUntrustedRequestAgent()` guard had no effect on Bun, so the download moved to `downloadProviderImage()`. |
| Owner | Server and image-generation provider integrator. |

### `public/scripts/extensions/vectors/index.js`, `public/scripts/extensions/vectors/settings.html`, `src/endpoints/vectors.js` and `src/vectors/llamacpp-vectors.js` - llama.cpp vector model ID
| Field | Value |
| --- | --- |
| File | `public/scripts/extensions/vectors/index.js`, `public/scripts/extensions/vectors/settings.html`, `src/endpoints/vectors.js`, `src/vectors/llamacpp-vectors.js`. |
| Area | Vector Storage extension and embeddings backend: optional model ID for llama.cpp router-mode servers. |
| Divergence reason | Early port of upstream SillyTavern PR #6171 before the next full upstream sync, so router-mode llama.cpp embedding servers can receive a model ID. Every added line is the same as upstream's merged change, so the files carry no `SillyBunny:` marker. The one difference is in `src/vectors/llamacpp-vectors.js`: `getLlamaCppVector` stays SillyBunny's `createSingleVectorFn(getLlamaCppBatchVector)` export, which forwards `model` and `directories` through its rest arguments, where upstream writes the function out. |
| Target seam | `getLlamaCppBatchVector()` / `getLlamaCppVector` (`createSingleVectorFn`) in `src/vectors/llamacpp-vectors.js`, `getSourceSettings()` in `src/endpoints/vectors.js`, and `#vectors_llamacpp_model` in `public/scripts/extensions/vectors/` (early port of upstream SillyTavern PR #6171, merged into upstream `staging` on 2026-11-15). |
| Adapter shape | Add `llamacpp_model: ''` to vector settings, bind `#vectors_llamacpp_model` in `#llamacpp_vectorsModel`, forward `body.model` through `src/endpoints/vectors.js` into `getLlamaCppBatchVector(texts, apiUrl, model, directories)` (sending `model: model \|\| undefined`, so a blank model leaves the request body and the index folder as they were), and keep SillyBunny's `createSingleVectorFn(getLlamaCppBatchVector)` export for `getLlamaCppVector`. `tests/fixtures/settings-inventory.json` lists the new input. |
| Protecting tests | `tests/llamacpp-vectors.test.js` (request body, index folder and route behaviour), `tests/unit/settings-inventory.test.js`. |
| Validation | Root and `tests/` lint, `npm run test:unit -- llamacpp-vectors.test.js unit/settings-inventory.test.js unit/sillybunny-label-capitalisation.test.js unit/sillybunny-lexicon-coverage.test.js`, `npm run check:frontend-budgets`. |
| Rollback path | Remove `llamacpp_model` and the `#vectors_llamacpp_model` binding from `public/scripts/extensions/vectors/index.js`, remove the label and input from `public/scripts/extensions/vectors/settings.html`, stop forwarding `model` in `src/endpoints/vectors.js` and `src/vectors/llamacpp-vectors.js`, remove `#vectors_llamacpp_model` from `tests/fixtures/settings-inventory.json`, and remove the model cases from `tests/llamacpp-vectors.test.js`. Existing saved vector settings remain compatible; an index folder that a model ID created stays on disk. Drop this entry on the upstream sync that brings ST #6171, keeping `createSingleVectorFn`. |
| Last reviewed | 2026-11-28, PR #1062 review: markers on upstream-identical lines removed, route-level tests added. |
| Owner | Built-in extensions and server compatibility integrator. |

### `default/config.yaml`, `src/config-init.js`, `src/middleware/hostWhitelist.js`, `src/server-main.js` and `Remote-Link.cmd` - default host whitelist and CORS origin hardening
| Field | Value |
| --- | --- |
| File | `default/config.yaml`, `src/config-init.js`, `src/middleware/hostWhitelist.js`, `src/server-main.js`, `Remote-Link.cmd`. |
| Area | Server security defaults: host header validation against DNS rebinding, default CORS origins, config upgrade preservation, and Cloudflare Quick Tunnel launcher. |
| Divergence reason | Early port of upstream SillyTavern PR #6162, which is still open upstream and targets `release`. The changes to `default/config.yaml` (`hostWhitelist.enabled: true`, `cors.origin: []` and their comments), the `true` fallback in `src/middleware/hostWhitelist.js` and the `cors.origin` fallback and `"null"` warning in `src/server-main.js` are the same as upstream's PR, and carry no marker. SillyBunny adds three things. First, `src/config-init.js` writes `hostWhitelist.enabled: false` into an existing `config.yaml` that does not set it, so an install that ran without the check keeps running that way; upstream's PR has no migration, so such a config would turn the check on. A file that parses to nothing (empty, or only comments) counts as a new config and gets the defaults. Second, `Remote-Link.cmd` passes `--http-host-header localhost:4444` so a Quick Tunnel, whose `Host` is a random `trycloudflare.com` name, passes the check; upstream's PR does not change that file. Third, `hostWhitelist.enabled` keeps SillyBunny's `'boolean'` converter, so `SILLYTAVERN_HOSTWHITELIST_ENABLED=false` still turns the check off. |
| Target seam | `addMissingConfigValues()` in `src/config-init.js`, `hostWhitelistMiddleware` in `src/middleware/hostWhitelist.js`, CORS initialization in `src/server-main.js`, and `Remote-Link.cmd`. |
| Adapter shape | Set `hostWhitelist.enabled: true` and `cors.origin: []` in `default/config.yaml`; change the `hostWhitelist.js` fallback to `true` (keeping the `'boolean'` converter); in `config-init.js`, set `hostWhitelist.enabled: false` before `_.defaultsDeep` for an existing config that is an object without the key; in `server-main.js`, default `cors.origin` to `[]`, normalize it to an array and warn whenever it lists `"null"`, as upstream does; in `Remote-Link.cmd`, append `--http-host-header localhost:4444`. A new install, a Docker install whose `config/config.yaml` the entrypoint copies from `default/config.yaml`, and a config that parses to nothing get the check on. A config that sets the key keeps its value, and `SILLYTAVERN_HOSTWHITELIST_ENABLED` and `SILLYTAVERN_HOSTWHITELIST_HOSTS` override the file. |
| Protecting tests | `tests/config-init.test.js`, `tests/config-key-migration.test.js`, `tests/middleware-host-whitelist.test.js`, `tests/host-whitelist-enabled-switch.test.js`. |
| Validation | Root and `tests/` lint, `npm run test:unit -- config-init.test.js config-key-migration.test.js middleware-host-whitelist.test.js host-whitelist-enabled-switch.test.js`. Checked by hand on Bun 1.4.4 and Node.js 24 with a new config and with configs that lack the key: `GET /csrf-token` with `Host` set to `localhost`, `127.0.0.1`, `[::1]`, `foo.localhost` and a LAN IP gets 200, a name such as `attacker.example` or `mynas.local` gets the 403 page when the check is on, and `Origin: null` gets no `Access-Control-Allow-Origin` unless the config lists it. |
| Rollback path | Restore `hostWhitelist.enabled: false` and `cors.origin: ["null"]` in `default/config.yaml`, remove the `hostWhitelist.enabled` preservation block in `src/config-init.js`, restore `false` in `src/middleware/hostWhitelist.js`, restore `getConfigValue('cors.origin', 'null')` and drop the warning in `src/server-main.js`, remove `--http-host-header localhost:4444` from `Remote-Link.cmd`, and revert the test changes. Existing user `config.yaml` files remain valid. Reconcile on the upstream sync that brings ST #6162: keep the preservation block, the `Remote-Link.cmd` flag and the `'boolean'` converter. |
| Last reviewed | 2026-11-28, PR #1064 review: markers on upstream-identical lines removed, empty config handled, live Bun and Node.js probes. |
| Owner | Server runtime and security integrator. |

### `public/script.js`, `public/scripts/extensions.js`, and `public/scripts/browser-fixes.js` - mobile 60 FPS drawer, menu-sheet, and viewport-reset fast paths
| Field | Value |
| --- | --- |
| File | `public/script.js`, `public/scripts/extensions.js`, `public/scripts/browser-fixes.js`. |
| Area | Mobile UI responsiveness: `.inline-drawer-toggle`, `#options` / `#extensionsMenu` mobile sheets, and `focusout` viewport reset. |
| Divergence reason | Upstream's `.inline-drawer-toggle` runs jQuery `.slideToggle()` (a 13 ms inline-height timer that forces full layout every frame and stalls mobile below 1 FPS on large settings panels); upstream's `#options` and `#extensionsMenu` handlers run jQuery `.fadeIn()`/`.fadeOut()` plus `Popper.update()` even while `sheet-gestures.js` presents them as mobile bottom sheets; and `browser-fixes.js` unconditionally writes 11 empty inline style properties on `<html>`/`<body>` and schedules a document scroll reset on every non-editable `focusout`, dirtying the root style attribute on every tap and focus change. |
| Target seam | `showMenu()` / `hideMenu()` and `.inline-drawer-toggle` click handler in `public/script.js`; `#extensionsMenuButton` and outside-click handlers in `public/scripts/extensions.js`; `scheduleDocumentScrollReset()` and `resetTransientViewportPosition()` in `public/scripts/browser-fixes.js`. |
| Adapter shape | Marked `SillyBunny:` blocks: `public/script.js` switches `.inline-drawer-toggle` to instant `.show()`/`.hide()` plus a 180 ms compositor-only WAAPI `opacity`/`transform` reveal (skipped under reduced motion), and switches `#options` on `(max-width: 768px), (max-height: 360px)` to `.stop(true, true).css({ display: 'flex', opacity: '' })` / `.css('display', 'none')` without `optionsPopper.update()`; `public/scripts/extensions.js` uses the same mobile sheet `.css('display', ...)` fast path for `#extensionsMenu`; `public/scripts/browser-fixes.js` guards each of the 11 inline style clears in `resetTransientViewportPosition()` with `if (style[property])` and skips `scheduleDocumentScrollReset()` on `focusout` from non-editable targets. |
| Protecting tests | `tests/browser-fixes-viewport.test.js`, `tests/mobile-shell-lifecycle-wiring.test.js`, `tests/composer-menu-sheets.e2e.js`, `tests/sillybunny-mobile-overlays.e2e.js`. |
| Validation | Root and `tests/` lint, full `npm run test:unit`, `npm run check:frontend-budgets`, affected Playwright E2E specs, and before/after CDP 4x/1x CPU mobile frame-rate sweeps across Home, Backend, Customize, Characters, and Chat. |
| Rollback path | Revert the marked `SillyBunny:` hunks in `public/script.js`, `public/scripts/extensions.js`, and `public/scripts/browser-fixes.js`. No saved user data, locale files, or settings keys change. |
| Last reviewed | 2026-11-30, mobile 60 FPS sweep. |
| Owner | Mobile shell and UI performance maintainer. |

### `public/scripts/browser-fixes.js` and `public/index.html` - mobile visual-viewport pan anchor and stylesheet cache keys
| Field | Value |
| --- | --- |
| File | `public/scripts/browser-fixes.js`, `public/index.html`. |
| Area | Mobile viewport anchoring under `interactive-widget=resizes-visual` when text selection pans `visualViewport.offsetTop`. |
| Divergence reason | Under `interactive-widget=resizes-visual`, mobile browsers (notably Android Firefox) shrink `visualViewport.height` for the virtual keyboard while leaving the layout viewport at full screen height and `window.scrollY` at `0`. Dragging a text selection handle down in `#send_textarea` can pan `visualViewport.offsetTop > 0`, which previously escaped `resetDocumentScroll()` and `resetTransientViewportPosition()` because both early-returned whenever document scroll was `0`. Checking `window.visualViewport` offsets ensures `focusout` and `{ restoreScroll: true }` viewport resets clear stranded visual-viewport pans, and the `?v=20261130c` cache-key bumps in `public/index.html` prevent stale service-worker copies of the paired mobile shell stylesheets. |
| Target seam | `resetDocumentScroll()` and `resetTransientViewportPosition()` in `public/scripts/browser-fixes.js`; fork stylesheet `?v=` links in `public/index.html`. |
| Adapter shape | Marked `SillyBunny:` checks in `public/scripts/browser-fixes.js` include `window.visualViewport?.offsetTop` and `offsetLeft` before skipping `window.scrollTo(0, 0)` on `focusout` or `{ restoreScroll: true }` resets; `public/index.html` bumps `?v=20261130c` on `sillybunny-tabs.css`, `sillybunny-mobile-shell.css`, and `sillybunny-mobile-navigation.css`. |
| Protecting tests | `tests/browser-fixes-viewport.test.js`, `tests/mobile-firefox-selection-viewport.e2e.js`, `tests/mobile-ios26-keyboard-layout.e2e.js`, `tests/mobile-shell-lifecycle-wiring.test.js`. |
| Validation | Root and `tests/` lint, `npm run check:frontend-budgets`, `node scripts/audit-design-rules.js --check`, Jest unit suites (`browser-fixes-viewport`, `mobile-shell-lifecycle-wiring`, `mobile-css-budgets`, `sillybunny-css-comment-hygiene`, `mobile-keyboard-focused-input-scroll`), Playwright viewport specs (`mobile-firefox-selection-viewport.e2e.js`, `mobile-ios26-keyboard-layout.e2e.js`), and live-server mobile/topbar/composer E2E specs. |
| Rollback path | Revert the marked `visualViewport` offset checks in `resetDocumentScroll()` and `resetTransientViewportPosition()` in `public/scripts/browser-fixes.js`, restore the previous `?v=` stylesheet keys in `public/index.html` (if rolling back the paired CSS edits), remove the two visual-viewport reset cases in `tests/browser-fixes-viewport.test.js`, and drop `tests/mobile-firefox-selection-viewport.e2e.js`. No saved user data, locale files, or settings keys change. |
| Last reviewed | 2026-11-30, mobile Firefox text-selection viewport escape fix. |
| Owner | UI shell and mobile integrator. |

### `public/scripts/browser-fixes.js` and `public/index.html` - Android APK host IME keyboard inset guard and stylesheet cache keys
| Field | Value |
| --- | --- |
| File | `public/scripts/browser-fixes.js`, `public/index.html`. |
| Area | Mobile viewport anchoring when the Android APK WebView keeps a constant surface size and delivers native IME keyboard overlap through `--sb-keyboard-inset` / `ViewportCoordinator`. |
| Divergence reason | On Android 11+ WebView, resizing the WebView surface via `WindowInsets.safeDrawing` re-layouts the DOM on every frame of the IME animation. Keeping the WebView at `systemBars ∪ displayCutout` and streaming `WindowInsetsCompat.Type.ime()` through `ViewportCoordinator` (`host-ime` events) eliminates frame-by-frame relayouts, but `browser-fixes.js` would otherwise treat the large `host-ime` height delta after `focusout` as a funky viewport change (`documentElement.style.position = 'fixed'`) and would ignore host insets in `wouldResetHideFocusedEditable()`. Bumping `?v=20261201a` on `sillybunny-theme.css` and `sillybunny-message-actions.css` ensures bottom sheets pick up `--sb-keyboard-inset`. |
| Target seam | `wouldResetHideFocusedEditable()` and the `subscribeViewport()` callback in `public/scripts/browser-fixes.js`; fork stylesheet `?v=` links in `public/index.html`. |
| Adapter shape | Marked `SillyBunny:` hunks in `public/scripts/browser-fixes.js` fold `getHostKeyboardInset()` into the visible-height check of `wouldResetHideFocusedEditable()` and update `lastViewportHeight` without running `applyPositionFix()` on `meta?.types?.has('host-ime')`; `public/index.html` bumps `?v=20261201a` on `sillybunny-theme.css` and `sillybunny-message-actions.css`. |
| Protecting tests | `tests/android-host-bridge.test.js`, `tests/browser-fixes-viewport.test.js`, `tests/stylesheet-cache-keys.test.js`, `tests/perf-viewport-template-tabs-split.test.js`, `WebHostBridgeTest.kt`, `WebHostInsetsTest.kt`, `WebShellTest.kt`. |
| Validation | Root ESLint, `npm run check:frontend-budgets`, `npm run check:design-rules`, `npm run check:frontend-contracts`, Jest unit suites, Playwright mobile shell/sheet/picker E2E specs, and Gradle `:app:testDebugUnitTest :app:lintDebug`. |
| Rollback path | Revert the marked `SillyBunny:` hunks in `public/scripts/browser-fixes.js`, restore `?v=20261130b` in `public/index.html` along with the paired `--sb-keyboard-inset` CSS rules, and revert `WebHostInsets.kt` / `WebScreen.kt` to `WindowInsets.safeDrawing`. No saved user data, locale files, or settings keys change. |
| Last reviewed | 2026-12-01, Android APK Wave 2 (`APK-4`) host IME insets. |
| Owner | Android APK and mobile shell maintainer. |

### `public/scripts/utils.js` - `runAfterAnimation()` waits for the control's own `animationend`
| Field | Value |
| --- | --- |
| File | `public/scripts/utils.js`. |
| Area | Popup opening and exit: `Popup.show()` and `Popup.#hide()` in `public/scripts/popup.js` call `runAfterAnimation()` on the `<dialog>`. |
| Divergence reason | Upstream resolves on any `animationend` that reaches the control, and the event bubbles. A descendant whose animation ended first (the Extensions manager's delayed spinner reveal, a 0 s animation after a 200 ms delay) ended the dialog's opening phase early: `opening` was removed and `onOpen` ran while the dialog's own 472 ms animation was still running. WebKit starts animation clocks while `showModal()` computes style, so it showed this at the first frame. |
| Target seam | `runAfterAnimation()` in `public/scripts/utils.js`; no SillyBunny module owns the function because every popup goes through it. |
| Adapter shape | The `animationend` listener ignores events whose `target` is not the control, removes itself and clears the 500 ms fallback timer when the wait ends, and keeps the fallback. A `::backdrop` animation still counts, because its event targets the dialog. The only callers are the two in `public/scripts/popup.js`, and both pass the dialog. |
| Protecting tests | `tests/unit/run-after-animation.test.js`; `tests/utility-dialog-first-paint.e2e.js`; `tests/destructive-first-paint.e2e.js`. |
| Validation | 2026-11-30: the unit test fails on the unguarded listener and passes with the guard; the two first-paint specs in the WebKit, Chromium and Firefox configs; `npm run lint`, `npm run lint --prefix tests`, `npm run test:unit`, `npm run check:frontend-budgets`. |
| Rollback path | Restore the upstream `Promise.race` body of `runAfterAnimation()` and remove `tests/unit/run-after-animation.test.js`. No persisted settings or user data formats change. |
| Last reviewed | 2026-11-30. |
| Owner | Dialog surfaces integrator. |

## Review Checklist
- Does the upstream-origin file contain only adapter wiring and concise comments?
- Does the target seam have a small interface and concentrated implementation?
- Does at least one test protect the divergence?
- Does the rollback path avoid user data changes?
- Does the PR keep upstream sync work separate from fork feature work?
- Did validation name the lifecycle affected: fresh install, restart after update, stale assets, mobile viewport, long chat, streaming, swipe, or settings save?
