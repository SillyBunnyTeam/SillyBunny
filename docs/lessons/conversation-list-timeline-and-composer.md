# Conversation list, timeline and composer

**Read this when you change:** `public/scripts/sillybunny-conversation/conversation-list-view.js`, `public/scripts/sillybunny-conversation/conversation-list-controls.js`, `public/scripts/sillybunny-conversation/screen-target.js`, `public/scripts/sillybunny-conversation/composer-draft.js`, `public/scripts/sillybunny-conversation/attachments.js`, `public/scripts/sillybunny-conversation/chrome.js`, `public/scripts/sillybunny-conversation/message-menu.js`, `public/scripts/sillybunny-conversation/timeline-render.js`, `public/scripts/sillybunny-conversation/pin-events-ui.js`, `public/scripts/sillybunny-conversation/message-long-press.js`, `public/scripts/sillybunny-editor/message-selection.js`, `public/css/sillybunny-conversation.css`.

## Redraws keep the rows

- **Rule:** Draw the conversation list so that each row keeps its node. `renderConversationListView()` keys rows by conversation id, moves them with `placeRows()`, and never clears the list with `textContent`. A row that changes section is the same node. A pass that moves the focused control puts the focus back on it.
- **Why:** A rebuilt list drops the focus and the tab stop of the row that the user acts on.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-list-view.test.js` (same node, focus kept, sections kept). The test covers this list only.

## Click after a list gesture

- **Rule:** `bindRowDrag()` in `conversation-list-drag.js` arms a click swallow (`CLICK_SWALLOW_MS`, 600) at a drop, at a menu that a long press opened, and at an Escape. A trusted click that lands in that time is ignored.
- **Why:** The click that follows the release falls on the row or on the menu that just opened, and it picks an item.
- **Guard:** `tests/e2e/conversation/conversation-list.e2e.js` (the menu case: 900 ms later the menu still has six items and Favorites is empty), `tests/unit/conversation/sillybunny-conversation-list-drag-controls.test.js` (`the click after a gesture`: the drop and Escape cases)

## Entry points that open another conversation

- **Rule:** An entry point that waits for the server before the selection changes runs inside `withConversationSwitch()` (`screen-target.js`). `refreshConversationInterface()` disables the entry, Send and the composer tools while a switch is under way. Examples: `selectConversation()`, `createAndOpenConversationGroup()`, `openDirectConversationWith()`. A new one does the same.
- **Why:** For the length of the request, the old conversation stays enabled and a send goes to it.
- **Guard:** partial: `tests/e2e/conversation/conversation-switch-guard.e2e.js` (disabled from the pick, from Create Group, and while a character with no conversation opens), `tests/unit/conversation/sillybunny-conversation-interface-connection.test.js` and `tests/unit/conversation/sillybunny-conversation-screen-target.test.js`. A new entry point has no test.

## Actions on the conversation on screen

- **Rule:** A send, or an action that writes to or starts work in the selected conversation, returns while `isComposerHeld()` is true. The held send leaves the draft in the box and asks for a draw. Add such an action to `ACTIONS_ON_THE_CONVERSATION_ON_SCREEN` in `chrome.js`.
- **Why:** After a selection change the state names the new conversation for one frame, while the screen still shows the old one.
- **Guard:** `tests/e2e/conversation/conversation-switch-guard.e2e.js` (a send in that frame goes nowhere and the draft stays), `tests/unit/conversation/sillybunny-conversation-chrome-pickers.test.js` (each action of the set does nothing while the composer is held).

## State that belongs to one conversation

- **Rule:** The composer is one textarea and one file input for every conversation. `swapComposerDraft()` moves the text and files out when another conversation is drawn, and back on return. The key is persona, character and group, and a draft carries the conversation id. The text is also in `sessionStorage`, read once the list is loaded. New composer state joins `composer-draft.js`.
- **Why:** A draft typed in one conversation is sent to the next.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-composer-draft.test.js` (per conversation, removal, reload, pagehide), `tests/e2e/conversation/conversation-switch-guard.e2e.js` (attachments, closed workspace, deleted conversation). Only text and files are covered.

## Uploads that fail without rejecting

- **Rule:** `populateFileAttachment()` in `public/scripts/chats.js` never rejects. It shows its own toast, resolves, and skips a file with no URL. A caller that must not lose a file compares the entries it got with the files it held, as `populateConversationUserAttachments()` does, and returns before it clears the composer.
- **Why:** The text goes out without the file, and the draft is gone.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-attachments-submit.test.js` (a failed or partial upload keeps the draft and the files), `tests/e2e/conversation/conversation-composer-connection.e2e.js`. The classic send path (`sendMessageAsUser()` in `public/script.js`) still loses the file.

## Toolbar size

- **Rule:** Mark an action that belongs only in the message menu with `menuOnly: true` in the action list of `timeline-render.js`, so the toolbar never draws it. The toolbar of a message with a name row shares the bubble's grid cell, so its size sets the minimum height of a single-line bubble; a continuation's toolbar is out of the layout.
- **Why:** One more visible button wraps the expanded toolbar over the message above.
- **Guard:** partial: `tests/e2e/chat/message-selection.e2e.js` (the toolbar is under 48px high with every action expanded; Select Message is hidden). No test covers the bubble height.

## Controls with a long press of their own

- **Rule:** A control inside a message row that handles its own long press carries `data-sb-own-long-press`, unless it is a native control (`a[href]`, `button`, `input`, `textarea`, `select`, `summary`, `audio`, `video`, `[contenteditable]`, `[role="button"]`). `message-long-press.js` and `sillybunny-editor/selection-mode.js` both read the attribute.
- **Why:** One finger would open the message menu, or start selection, over the control's own menu.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-message-long-press.test.js` (native controls) and `tests/unit/lists/sillybunny-selection-mode.test.js` (the attribute). No markup uses the attribute today.

## Selection mode and another chat

- **Rule:** `createMessageSelection()` ends selection mode when `isStale()` is true. For Conversation, `isStale()` compares `lastRenderedConversationKey` with the key at entry. It also checks `isStale()` again after the delete confirmation closes. A render that keeps the chat keeps the mode and calls `decorate({ prune: true })`.
- **Why:** Otherwise the delete acts on keys from a chat that the user no longer sees.
- **Guard:** `tests/unit/chat/sillybunny-message-selection-races.test.js` (stale while the alert is open: no delete; `createMessageSelection when the list changes under the mode`: the observer path)

## Pointers to a deleted message

- **Rule:** Repair every stored value that names a message id when messages are deleted. `deleteMessagesInChat()` moves `readThrough` to the nearest earlier message that stays, clears a reply target that names a deleted message, and drops queue items whose `messageIds` name one. A new such value joins that path.
- **Why:** `summarizeChat()` counts a marker that names no message as "all read", so the unread count falls to 0.
- **Guard:** partial: `tests/e2e/chat/message-selection.e2e.js` and `tests/unit/conversation/sillybunny-conversation-message-deletion.test.js`. A new kind of stored message id has no test.

## Rows in the timeline that are not messages

- **Rule:** `reconcileConversationMessageNodes()` places each message by `timeline.children[index]`. Detach any other row first (`detachPinEventRows()`) and put the same elements back after the day dividers (`placePinEventRows()`). A new kind of row in the timeline does the same.
- **Why:** A foreign row shifts the indexes and messages swap places. A new element loses the focus of its button.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-pin-events-ui.test.js` (same element, focus kept; detach leaves only messages), `tests/unit/conversation/sillybunny-conversation-focus-and-popovers.test.js` (the whole render with a line: same nodes, order, a message before or after the line), `tests/e2e/conversation/conversation-pins.e2e.js`.
