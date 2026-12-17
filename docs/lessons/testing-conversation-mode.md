# Testing Conversation mode

**Read this when you change:** `tests/support/helpers/conversation-isolation.js`, `tests/support/helpers/conversation-seed.js`, `tests/support/helpers/surfaces/chat-conversation-steps.js`, `tests/support/util/conversation-*.js`, `tests/e2e/conversation/conversation-startup.e2e.js`, `tests/e2e/chat/temporary-chat.e2e.js`, `tests/e2e/conversation/conversation-emoji-chooser.e2e.js`, `tests/e2e/conversation/conversation-switch-guard.e2e.js`, `tests/e2e/conversation/conversation-chatter-after-delete.e2e.js`, `tests/unit/conversation/sillybunny-conversation-*.test.js`.

## Seeds read their chats

- **Rule:** Seed a chat that is read through its last message: set `readThrough` to the last message id (`seedConversation()`, `addConversationChats()`).
- **Why:** An unread count shows as a badge on the rail and on the back button, and axe `label-content-name-mismatch` fires on both. The unread count is never stored, so a seed that writes messages without a marker starts unread.
- **Guard:** none: `tests/support/helpers/conversation-seed.js` sets the marker, and nothing tests a seed that does not.

## Counting fetches in a spec

- **Rule:** A spec that counts non-GET requests lists read-only POST routes, such as `POST /folders/get`, in `ALLOWED_NON_GET_PATHS` (`tests/e2e/chat/temporary-chat.e2e.js`).
- **Why:** A POST that only reads counts as a write.
- **Guard:** none: the list is written by hand.

## Lists of lazy modules

- **Rule:** Add each module that only the workspace or the runtime loads to `WORKSPACE_MODULES` or `RUNTIME_MODULES` in `tests/e2e/conversation/conversation-startup.e2e.js`.
- **Why:** A module that no list names is never checked for a fetch at start-up.
- **Guard:** none: the lists are written by hand.

## Emoji chooser specs

- **Rule:** Select `.sb-emoji-live`, not `[role="status"]`, while the table loads. Register a delayed `page.route()` after `bootConversationPage()`.
- **Why:** The chooser holds two `role="status"` elements then, and a Playwright `expect` on two elements fails at once with a strict-mode violation, with no retry. The catch-all route of the boot runs before an earlier route, so a delay set in `beforeEach` never applies.
- **Guard:** none: no test covers it.

## Selection state attribute

- **Rule:** To check "not selecting", use `not.toHaveAttribute('data-selection-mode', 'true')`. `createSelectionMode()` sets the attribute (`'false'`) when it is built, which for Conversation is the first `enterConversationSelection()`. Until then `#sheld` has no attribute.
- **Why:** `toHaveAttribute('data-selection-mode', 'false')` fails before the first selection.
- **Guard:** none: no test covers it.

## Changing a setting in a spec

- **Rule:** Change a Conversation setting from a spec with `conversationData.patchConversation()`. The live-DOM `saveSettings()` and the settings pane no longer exist.
- **Why:** A spec that calls the old functions fails on a missing export.
- **Guard:** none: no test covers it.

## Tests inside one frame

- **Rule:** A test that must reach the instant between a selection change and the next frame imports every module first. It then waits for the selection with a loop of `await Promise.resolve()` and acts in the same task.
- **Why:** A dynamic `import()` in that window can yield to a frame and let the draw happen.
- **Guard:** `tests/e2e/conversation/conversation-switch-guard.e2e.js` is the pattern; nothing enforces it.

## Specs that assert silence

- **Rule:** A spec that asserts that nothing happens (no message after Delete Chat) has controls that show the same harness sees it happen. Run its cases with messaging first on. To test the guard that needs a user message, seed `lastActivity` ten hours back and no user message.
- **Why:** A chat with no recorded activity is never due, so a silent case can pass for the wrong reason.
- **Guard:** `tests/e2e/conversation/conversation-chatter-after-delete.e2e.js` hold the controls. Break each guard once to see its test fail.

## Closed-page tests

- **Rule:** A test of a page that closes uses the real data module, routes, chat file and finalizer, and a worker whose request never ends. Clear `conversationState` when the test switches pages.
- **Why:** The `autoWorkerBusy` flag of the request that never ended makes the next page's tick return early, and the test passes with the record and the token doing nothing.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-worker-closed-page.test.js` is the pattern; nothing enforces it.

## Shared items need a safe address

- **Rule:** Seed a shared file with an address that `collectSharedItems()` accepts (`/robots.txt`), not a `data:text/plain` address.
- **Why:** The URL allowlist filters the item, so the Files count is 0.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-details-logic.test.js` holds the allowlist.
