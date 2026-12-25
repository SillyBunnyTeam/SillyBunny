# Conversation details window

**Read this when you change:** `public/scripts/sillybunny-conversation/details/**`, `public/css/sillybunny-conversation-details.css`, `public/scripts/sillybunny-conversation/timeline-render.js` (`deleteMessagesInChat`).

## Rows save through one writer

- **Rule:** A row of a details page saves its own key as it changes, through `describeSettingWrite()` in `details/details-logic.js`. The writer names the stored key, clamps a number to its row's range, sends a value equal to the default as `null` (which removes the key), and keeps mode-wide keys apart.
- **Why:** A row that skips the writer stores defaults and out-of-range values, so the file keeps more than what differs.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-details-logic.test.js` (what the writer returns) and `tests/e2e/conversation/conversation-details.e2e.js` (Behaviour saves per row and clears a key that returns to its default). A row with its own write path is not caught.

## Pages redraw by signature

- **Rule:** A page that shows data redraws when `watchConversation()` finds that the string it draws from changed (`getGeneralSignature()`, `getChatsSignature()`). A signature holds only what its page shows. General leaves out the counts and preview that a new message changes, and the Notifications row, which changes in place.
- **Why:** The worker raises a `list` event for every message, and a redraw under the user's hand loses focus and typed text.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-details-logic.test.js` (General; Chats: a read that changes nothing it shows). A page with its own signature, such as Advanced (`advanced.js`), has no such test.

## Pages and a deleted conversation

- **Rule:** Async work of a details page checks, when it ends, that the conversation still exists and the page is not disposed. This covers the load and chat events of Advanced, the Undo of an unpin (it uses the `chatId` captured at the unpin), and `onResponse` of Add Member.
- **Why:** A late answer throws, or writes into another chat.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-details-pages.test.js` (Advanced; Undo; Add Member). A new page has no test.

## Plan again after the alert

- **Rule:** A bulk action that asks first plans again after the alert closes. `deleteChats()` and `removeAttachmentsFromChat()` do this. They send nothing when the plan is empty.
- **Why:** The chat can change while the alert is open. A chat that is gone is deleted again, or a message that lost its attachment is rendered.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-bulk-actions.test.js` (a chat removed while the alert is open is not deleted; an attachment that disappeared leaves the chat alone). A new bulk action has no test.

## Icons that the bundled font has

- **Rule:** Name only Font Awesome classes that `public/css/fontawesome.min.css` defines. Use `fa-thumbtack` for Unpin, not `fa-thumbtack-slash`.
- **Why:** An unknown class draws nothing, and an icon-only button on a phone is empty.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-bulk-icons.test.js` reads four files (`pages/chats.js`, `pages/shared.js`, `bulk-selection.js`, `window.js`). Other Conversation files have no such test.

## Hover check on Media cells

- **Rule:** Show the hover check of a Media cell on `:hover` only (`.sb-details-media-item:hover > .sb-details-media-check`). Do not add `:focus-within`.
- **Why:** A focus-within check would offer the keyboard a control that Tab cannot reach.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-details-css.test.js` (no selector of the check or its cell asks for `:focus-within`), `tests/e2e/conversation/conversation-details-bulk.e2e.js` (the hover and the press)
