# Conversation data in the browser and background work

**Read this when you change:** `public/scripts/sillybunny-conversation/conversation-data.js`, `public/scripts/sillybunny-conversation/reply-finalizer.js`, `public/scripts/sillybunny-conversation/deletion-guards.js`, `public/scripts/sillybunny-conversation/auto-engine.js`, `public/scripts/sillybunny-conversation/generation.js`, `public/scripts/sillybunny-conversation/reminders.js`, `public/scripts/sillybunny-conversation/send-queue.js`, `public/scripts/sillybunny-conversation/schedule.js`, `src/conversation-generation-commit.js`.

## Writes to a chat that is not loaded

- **Rule:** A caller that may meet an unloaded chat awaits `ensureConversationChatLoaded()` before `commitChat()`. A caller that shortens the chat passes `shrink: true`, which the module sends as `allowShrink`.
- **Why:** `commitChat()` throws `ChatNotLoadedError` for a chat that was never read, and the server refuses a save that drops most of a chat with 409 `destructive`.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-data.test.js` (`answers null for a chat that is not loaded…`, shrink sent and refused). Nothing checks that each caller awaits the load.

## Server answers over local edits

- **Rule:** On every read of the server (answer to a patch, list refresh, chat create), put the patches that are in flight over what you read, then the pending ones. Keep a sent patch until it is answered or given up.
- **Why:** An old answer undoes a newer edit, and an edit that goes back to the old value is dropped as a no-op.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-data.test.js` (`metadata: edits that are made while an earlier patch is out`), `tests/unit/conversation/sillybunny-conversation-folders-data.test.js` (`changes that are made while an earlier request is out`).

## An answer that is older than what the page knows

- **Rule:** Stamp each list read with the clock value of its request (`ingestList(conversations, askedAt)`), and each new chat when `createChat()` adds it and when its create succeeds. Every answer keeps a chat whose create is out (`session.created`), and drops or adds nothing that this page made or removed after it asked.
- **Why:** Answers arrive out of request order. A late answer drops a new conversation or chat and cancels its queued reply.
- **Guard:** `tests/unit/conversation/conversation-data-late-list.test.js`, `tests/e2e/conversation/conversation-character-reactions.e2e.js` (an older answer of the list).

## Retry of a patch

- **Rule:** Wait for a retry with a timer that holds nothing. Never queue the retry on a per-key queue from inside the task that waits for it. Cut from the retry the fields that a later patch wrote.
- **Why:** The queue of that conversation stops for good after one 5xx, and an old retry undoes a newer edit on the server.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-data.test.js` (`a patch that got a 5xx is sent again…`, `the retry of a patch leaves out what a later patch wrote…`).

## A removal that is announced twice

- **Rule:** `onRemoval(listener)` fires before the request that removes a conversation or chat, and again when the cache loses it. A listener accepts the same target twice. An automatic path checks the conversation id with `createTargetCheck()`, not the chat id alone.
- **Why:** A new conversation of the same character also starts with the chat id `main`, so a reply to a deleted conversation would land in the new one.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-deletion-guards.test.js` (queue, generations, target check, two conversations with the chat id `main`), `tests/unit/conversation/sillybunny-conversation-core-data-regressions.test.js` (a deleted chat names no address).

## A reply landed by two tabs

- **Rule:** Land a pending reply under `navigator.locks` (`sb-conversation-finalize:<conversation>:<chat>`), and read the chat again before you look for the message. Give each bubble an id from the pending id (`<id>.<n>`) so a merge by id leaves one copy.
- **Why:** Without Web Locks both tabs replace the message, and the commands of the reply can run twice.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-reply-finalizer.test.js` (`two pages that load the same chat`).

## Landing that waits for the chat

- **Rule:** The landing of a reply never waits for work that calls `ensureConversationChatLoaded()`, such as a selfie. Start that work after the run is closed.
- **Why:** The picture joins the open run, and the run waits for the picture: a circular wait.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-reply-finalizer.test.js` (`a selfie that a reply asks for`).

## A pending message in readers

- **Rule:** `markRead()` sets the marker to the last message that is not pending. The timeline, the prompt and the search skip it (`isPendingServerReply()`). Do not teach `hasConversationMessageContent()` about it.
- **Why:** A marker on a message that the finalizer replaces counts no unread message for good. Content that counts it makes a save drop the message.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-data-reload.test.js` (`markRead`), `tests/unit/conversation/sillybunny-conversation-pending-hidden.test.js` (timeline, pinned, search, the content helpers, a read of stored messages), `tests/unit/conversation/sillybunny-conversation-prompt-identity.test.js` (transcript, memory summary).

## Reading a chat from the server

- **Rule:** Detect that a chat was read with `conversationData.onChatRead()`, not with `chat` events. Do not refresh the whole interface for a `chat` event with `local: true`.
- **Why:** `emit()` merges events by type in one tick, so a load can vanish behind another event. A full refresh drops the writer's pending timeline render.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-data-reload.test.js` (`onChatRead`), `tests/unit/conversation/sillybunny-conversation-data.test.js` (a writer's event carries `local`), `tests/unit/conversation/sillybunny-conversation-persona-runtime.test.js` (a `local` chat event draws nothing).

## Writers of automatic messages and a deleted target

- **Rule:** Every path that writes an automatic message passes a `validateTarget` from `createAutomaticTargetCheck()` to its writer. The writer calls it before it writes and between bubbles. Delete Chat and Delete Conversation announce `onRemoval` first, which cancels replies in progress and drops queue items by `chatId` and `conversationKey`.
- **Why:** The writers skip the check when none is given. A reply generated while its chat was deleted then lands in a new chat.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-writer-targets.test.js` (every caller of `postCharacterReply()`, `postMemberConversationReply()`, `generateSelfieFromContext()` and `maybeGenerateSpontaneousImage()` passes the check), `tests/unit/conversation/sillybunny-conversation-deletion-guards.test.js`, `tests/e2e/conversation/conversation-chatter-after-delete.e2e.js`. A path that calls `appendConversationMessage()` itself is not caught.

## Messages that the server writes after the page closed

- **Rule:** Write the record that a message is on its way before the request starts. Make the token from its place in the chat (`createAutomaticSlotToken()`) or the reminder id, so all pages make one. A page refuses a message whose token the chat holds. The server refuses with `reply-landed`, and the finalizer drops a duplicate (`dropDuplicate()`).
- **Why:** A page that closes mid-request writes nothing, so the next page sends it again.
- **Guard:** partial: `tests/unit/conversation/sillybunny-conversation-worker-closed-page.test.js`, `tests/unit/conversation/sillybunny-conversation-worker-messaging-first.test.js`. A new message `origin` fails the list in the closed-page test until it has a case.

## Spontaneous selfies

- **Rule:** A picture may follow an automatic message only when the caller passes `spontaneousImage: true`. The check-in to the user does (`auto-engine.js`); a reminder and the talk of members do not (the default is false). The selfie that goes with a reply to a user message is a reply and is not behind the messaging-first switch.
- **Why:** A picture that nobody asked for would follow a reminder or the members' talk.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-worker-messaging-first.test.js` (switch off: no image; a check-in may carry one; members' talk carries none), `tests/unit/conversation/sillybunny-conversation-worker-reminders.test.js` (a reminder carries none).

## Status of a character

- **Rule:** `getCharacterStatus()` answers in this order: the user's override (`statusOverride`), what the character set for itself with `[schedule_update]` while that lasts (`runtimeStatusOverrides`, read in `getCurrentActivityFromSchedule()`), the routine, and online with `source: 'manual'`.
- **Why:** In any other order a routine hides a status that the user or the character set.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-routine.test.js` (override over routine; routine again when the override goes; self-set status alone, over the routine, and until it runs out; override over self-set).
