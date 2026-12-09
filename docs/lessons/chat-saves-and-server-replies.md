# Chat saves, temporary chats and server-written replies

**Read this when you change:** `public/script.js` (`Generate()`, chat reload and save), `public/scripts/server-generations.js`, `public/scripts/chats.js`, `public/scripts/resumable-generation.js`, `public/scripts/generation-commit-plan.js`, `src/generation-commit.js`, `public/scripts/sillybunny-temporary-chat*.js`, `public/scripts/sillybunny-conversation/reply-events*.js`, `src/chat-io-fastpath.js`, `src/endpoints/chats.js` (`backupChat()`, `backupChatPreWrite()`).

## Server-written replies and the page's own save

- **Rule:** The server replaces an existing message only when it is the message the plan names (`plan.replaces`) or carries `extra.server_generation_placeholder` equal to the plan's start (`isOwnPlaceholder()`). The page sets the mark while it streams and deletes it when the reply finishes or stops. `Generate()` awaits `settleGenerationCommit()` before it saves; on `committed` it calls `reloadServerCommittedReply()` and does not save.
- **Why:** Two writers overwrite each other, or the page's save fails the integrity check.
- **Guard:** `tests/server-generation-commit.test.js`, `tests/server-generations-frontend.test.js`, `tests/server-generation-commit.e2e.js` (e2e)

## One event stream per visible tab

- **Rule:** A tab keeps a server event stream (`public/scripts/server-generations.js`, and `reply-events.js` for Conversation) only while it is visible or reads a reply of its own. A user without conversations opens no Conversation stream. Follow this for every new per-tab stream.
- **Why:** A browser gives HTTP/1.1 about six connections per server for all its tabs. With a stream in every tab, a seventh tab never loads.
- **Guard:** partial: `tests/server-generations-frontend.test.js`, `tests/sillybunny-conversation-reply-events.test.js`, `tests/server-generation-commit.e2e.js` (e2e). A new stream has no test.

## Temporary chat writes nothing

- **Rule:** Check the one temporary-chat flag (`public/scripts/sillybunny-temporary-chat-state.js`) at every seam that reaches the server or a card, and add the check to each new save, rename, statistics, vector or settings path. Do not compare the selected card.
- **Why:** A save writes temporary messages into another card's real chat.
- **Guard:** partial: `tests/temporary-chat.e2e.js` (`writesSince()` against an allowlist; e2e), `tests/temporary-chat-seams.test.js`. A new path is covered only if an e2e test sends from it.

## Leaving a chat

- **Rule:** Call `flushPendingChatSavesForNavigation()` before `setCharacterId()` in every route out of a chat. Decide "nothing changed since Discard" by comparing each message's `mes` and `swipe_id`, as `describeChatContents()` does, not `chat.length`.
- **Why:** A pending save goes out with the new card's file name, or Discard drops an edited temporary chat without asking.
- **Guard:** partial: `tests/temporary-chat-navigation-commands.test.js` (`/random`), `tests/temporary-chat-navigation-go.test.js` (`/go`). Nothing guards the message comparison or a new route.

## Faults are armed in code only

- **Rule:** Arm a chat I/O fault only through `armChatIoFault()` in `src/chat-io-fastpath.js`, called by the test's child process. Add no environment variable or setting that arms a fault.
- **Why:** A production server that reads such a variable can stop in the middle of a chat write.
- **Guard:** partial: `tests/chat-save-fastpath-differential.test.js` (a save completes with the old fault variables set). A variable with a new name is not covered.

## A backup write advances its mtime, and the prune keeps the file it wrote

- **Rule:** After a chat backup write, call `ensureBackupMtimeAfterSync()` (`tryHardLinkPreWriteBackupSync()` bumps a hard link itself), cache only the stat tuple read after the bump in `backupDedupeCache`, and pass `{ preserveFilePath: backupFile }` to every `pruneBackupsByPrefix()` and `removeOldRegularChatBackups()` call that follows (`src/endpoints/chats.js`). Build `backupFile` from the directory that the prune lists, because the match is by resolved path.
- **Why:** The prune sorts by modification time. Saves within one clock tick, a coarse clock, or a file system that refuses timestamp updates make the new backup tie with its peers or trail them, and the prune deletes it.
- **Guard:** partial: `tests/chat-backup-ring-prune.test.js` (each of the five prune calls in `backupChat()` and `backupChatPreWrite()` fails a test without the option), `tests/chat-save-fastpath-differential.test.js` (`trySaveChat()` and the fast-path helpers). A new backup writer is not covered, and no test reads the tuples in `backupDedupeCache`.
