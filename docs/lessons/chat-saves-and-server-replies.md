# Chat saves, temporary chats and server-written replies

**Read this when you change:** `public/script.js` (`Generate()`, chat reload and save), `public/scripts/server-generations.js`, `public/scripts/chats.js`, `public/scripts/resumable-generation.js`, `public/scripts/generation-commit-plan.js`, `src/generation-commit.js`, `public/scripts/sillybunny-temporary-chat*.js`, `public/scripts/sillybunny-conversation/reply-events*.js`, `src/endpoints/chats.js`, `src/chat-backup-store.js`, `src/chat-save-comparison.js`, `src/chat-io-fastpath.js`.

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

## Backup ring writes advance mtime and preserve the new file

- **Rule:** After writing a chat backup before pruning the ring, call `ensureBackupMtimeAfterSync()` (`tryHardLinkPreWriteBackupSync()` bumps hard links itself and falls back on `utimesSync` failure) and pass `{ preserveFilePath }` to `pruneBackupsByPrefix()`. Cache only post-bump stat tuples in `backupDedupeCache`.
- **Why:** Back-to-back saves within one millisecond on fast filesystems tie on `mtimeNs` and can unlink the backup just written.
- **Guard:** partial: `tests/chat-backup-ring-prune.test.js`, `tests/chat-save-fastpath-differential.test.js` (covers `trySaveChat()` and fast-path helpers; does not guard new backup writers or assert directly that `backupDedupeCache` holds only post-bump tuples)
