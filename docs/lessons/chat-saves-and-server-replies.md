# Chat saves, temporary chats and server-written replies

**Read this when you change:** `public/script.js` (`Generate()`, chat reload and save), `public/scripts/server-generations.js`, `public/scripts/chats.js`, `public/scripts/resumable-generation.js`, `public/scripts/generation-commit-plan.js`, `src/generation-commit.js`, `public/scripts/sillybunny-temporary-chat*.js`, `public/scripts/sillybunny-conversation/reply-events*.js`, `public/scripts/sillybunny-chat-history-selection.js`, `public/scripts/slash-commands.js` (`openChat()`), `public/scripts/power-user.js` (`doRandomChat()`), `src/endpoints/chats.js` (`backupChat()`, `backupChatPreWrite()`), `src/chat-backup-store.js`, `src/chat-save-comparison.js`, `src/chat-io-fastpath.js`, or code in `public/scripts/extensions/**` that writes the result of a request into a chat.

## Server-written replies and the page's own save

- **Rule:** The server replaces an existing message only when it is the message the plan names (`plan.replaces`) or carries `extra.server_generation_placeholder` equal to the plan's start (`isOwnPlaceholder()`). The page sets the mark while it streams and deletes it when the reply finishes or stops. `Generate()` awaits `settleGenerationCommit()` before it saves; on `committed` it calls `reloadServerCommittedReply()` and does not save.
- **Why:** Two writers overwrite each other, or the page's save fails the integrity check.
- **Guard:** `tests/unit/chat/server-generation-commit.test.js`, `tests/unit/chat/server-generations-frontend.test.js`, `tests/e2e/chat/server-generation-commit.e2e.js` (e2e)

## One event stream per visible tab

- **Rule:** A tab keeps a server event stream (`public/scripts/server-generations.js`, and `reply-events.js` for Conversation) only while it is visible or reads a reply of its own. A user without conversations opens no Conversation stream. Follow this for every new per-tab stream.
- **Why:** A browser gives HTTP/1.1 about six connections per server for all its tabs. With a stream in every tab, a seventh tab never loads.
- **Guard:** partial: `tests/unit/chat/server-generations-frontend.test.js`, `tests/unit/conversation/sillybunny-conversation-reply-events.test.js`, `tests/e2e/chat/server-generation-commit.e2e.js` (e2e). A new stream has no test.

## Temporary chat writes nothing

- **Rule:** Check the one temporary-chat flag (`public/scripts/sillybunny-temporary-chat-state.js`) at every seam that reaches the server or a card, and add the check to each new save, rename, statistics, vector or settings path. Do not compare the selected card.
- **Why:** A save writes temporary messages into another card's real chat.
- **Guard:** partial: `tests/e2e/chat/temporary-chat.e2e.js` (`writesSince()` against an allowlist; e2e), `tests/unit/chat/temporary-chat-seams.test.js`. A new path is covered only if an e2e test sends from it.

## Leaving a chat

- **Rule:** Call `flushPendingChatSavesForNavigation()` before `setCharacterId()` in every route out of a chat. Decide "nothing changed since Discard" by comparing each message's `mes` and `swipe_id`, as `describeChatContents()` does, not `chat.length`.
- **Why:** A pending save goes out with the new card's file name, or Discard drops an edited temporary chat without asking.
- **Guard:** partial: `tests/unit/chat/temporary-chat-navigation-commands.test.js` (`/random`), `tests/unit/chat/temporary-chat-navigation-go.test.js` (`/go`). Nothing guards the message comparison or a new route.

## Opening a character with a reload

- **Rule:** Open a character with `selectCharacterById()`. Do not call `setCharacterId()` and then `reloadCurrentChat()`.
- **Why:** A reload only reads the file of the chat that is open. It stops when the file is missing, and the messages of the last character are then saved under the new one.
- **Guard:** partial: `tests/e2e/chat/open-character-commands.e2e.js` (`/go`, `/random`; e2e). A new command has no test.

## A run of requests over the chats of one owner

- **Rule:** Take the owner once, before the first request: the avatar of the character, not `this_chid`, or the id of the group. Pass it to every request. A run that deletes stops when another owner is open.
- **Why:** The user can open another character between two requests, or the character list can change its order, and the rest of the run then works on the files of another character.
- **Guard:** partial: `tests/unit/lists/sillybunny-chat-history-owner.test.js`, `tests/e2e/lists/chat-history-selection.e2e.js` (Chat History); no other bulk action is covered.

## A result that arrives after its chat was closed

- **Rule:** Keep the message object, or the chat's owner and id, before the first `await` of a request or a dialog. Compare it with `getContext()` before you write, save or draw the result. When the chat is closed, say so, or change its file through `queueChatFileChange()`.
- **Why:** `getContext().chat[index]` is then a message of another chat, and the result is saved there.
- **Guard:** partial: `tests/unit/extensions/translate-results.test.js`, `tests/e2e/extensions/caption-results.e2e.js` and `tests/unit/data/data-bank-owner.test.js` cover translations, captions and Data Bank files; no other request has a test.

## Work that has not ended, stored over the last result

- **Rule:** Keep the "pending" state of a request in the page only, and replace the stored result when the new one is there. The newest request, edit or deletion wins. The record of a failure keeps the earlier text.
- **Why:** Any save of the chat in between stores the empty placeholder, and a reload of the page then has neither result.
- **Guard:** partial: `tests/unit/extensions/in-chat-agents-runner.test.js` (`a note that is there while a companion writes it again`), `tests/e2e/extensions/companion-note-reload.e2e.js`. New code has no test.

## Faults are armed in code only

- **Rule:** Arm a chat I/O fault only through `armChatIoFault()` in `src/chat-io-fastpath.js`, called by the test's child process. Add no environment variable or setting that arms a fault.
- **Why:** A production server that reads such a variable can stop in the middle of a chat write.
- **Guard:** partial: `tests/unit/chat/chat-save-fastpath-differential.test.js` (a save completes with the old fault variables set). A variable with a new name is not covered.

## A backup write advances its mtime, and the prune keeps the file it wrote

- **Rule:** After a chat backup write, call `ensureBackupMtimeAfterSync()`, cache only the stat tuple read after it in `backupDedupeCache`, and pass `{ preserveFilePath: backupFile }` to every prune that follows. Build `backupFile` from the directory that the prune lists.
- **Why:** The prune sorts by modification time. Saves within one clock tick make the new backup tie with its peers, and the prune deletes it.
- **Guard:** partial: `tests/unit/data/chat-backup-ring-prune.test.js` (each of the five prune calls), `tests/unit/chat/chat-save-fastpath-differential.test.js`. A new backup writer is not covered.
