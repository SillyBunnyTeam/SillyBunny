# File caches, derived indexes and locks

**Read this when you change:** `src/file-stamp.js`, `src/chat-io-fastpath.js`, `src/chat-recovery.js`, `src/chat-backup-store.js`, `src/chat-file-lock.js`, `src/file-lock.js`, `src/sidecar-json-store.js`, `src/sqlite-cache.js`, `src/character-index.js`, `src/conversation-index.js`, `src/endpoints/thumbnails.js`, `src/endpoints/groups.js`, `src/endpoints/sprites.js`, `src/endpoints/assets.js`, `src/entity-date-added.js`, `src/entity-last-chat.js`, `src/endpoints/settings.js`, `src/endpoints/secrets.js`, `src/conversation-store.js`, `src/endpoints/chats.js`.

## Caches keyed on a file's stat use a settled stamp

- **Rule:** A cache that validates a file by its stat uses `src/file-stamp.js` (inode, size, `mtimeNs`, `ctimeNs`, `settled`) and `isFileStampCurrent()`. Take the stamp before the read. A stamp is not current while the newer of mtime and ctime is within `RACY_WINDOW_MS`. The chat caches do the same with `isStatTupleRacy()`.
- **Why:** A same-size rewrite in one clock tick keeps `(mtimeMs, size)`, and the cache serves the old content.
- **Guard:** partial: `tests/unit/data/file-stamp-caches.test.js`, `tests/unit/connections/secrets-cache.test.js`, `tests/unit/chat/chat-save-fastpath-differential.test.js`. `src/character-index.js` and `src/frontend-assets.js` still key on `(mtimeMs, size)`, and nothing finds a new cache that keys on stat fields directly.

## A new change time does not prove new content

- **Rule:** When a check before a write, or around a read, finds that only `ctimeNs` moved, compare the content, as `writeChatFileInPlaceFast()` does with `statTuplesEqualExceptCtime()`. Refuse when the content, the size, the inode or `mtimeNs` differs. A cache may drop its entry on any difference.
- **Why:** Antivirus software, backup tools and file sync change only the metadata of a file, and every save is then refused.
- **Guard:** partial: `tests/unit/chat/chat-save-metadata-changes.test.js` (chat saves and loads). A new check of another file is not covered.

## A lock is keyed by the file you pass

- **Rule:** Take the lock of a stored file through `src/file-lock.js`, which holds the 5 s wait budget, and pass each file's own path. Build a new JSON sidecar store with `createSidecarJsonStore()`.
- **Why:** `proper-lockfile` keys its registry on that path, not on `lockfilePath`. Two stores on one directory overwrite each other's entry, and the second release throws `ERELEASED`. A shorter wait throws `ELOCKED` while another process holds the lock.
- **Guard:** partial: `tests/unit/data/file-lock.test.js` (queue order, wait budget), `tests/unit/data/file-lock-use.test.js` (no direct `proper-lockfile`, own wait loop or own queue), `tests/unit/server/sidecar-json-store.test.js`. Nothing checks the path that a caller passes.

## A lock on a file of a user does not make the user's folder

- **Rule:** Give `lockFileAsync()` no `directory` for a file in a user root, and make no root before `lockFileSync()`. Work that outlives its request (a background queue, a timer, a waiting caller) then fails with ENOENT for a purged user and drops its result.
- **Why:** A lock that makes its directory brings back the empty folder of a purged user, and a check for the root takes it for an account.
- **Guard:** `tests/unit/data/image-metadata-purged-user.test.js`, `tests/unit/server/sidecar-json-store.test.js`, `tests/unit/data/file-lock.test.js`

## Chat-file locks in synchronous sections

- **Rule:** Hold `acquireChatFileLock()` only without `await`, and lock the conversation folder, not conversation.json. Async routes use `withChatFileLockAsync()` or `*Async` sidecar helpers, and `lockFileSync()` fast-fails with `ELOCKED` if an in-process async lock owns the path.
- **Why:** Reentering a sync lock throws `ELOCKED`, waiting in `Atomics.wait` on an async holder deadlocks for 5 s, and an inner lock goes with a deleted folder.
- **Guard:** `tests/unit/conversation/conversation-folders-store.test.js` (`ELOCKED` while held), `tests/unit/data/chat-file-lock-sections.test.js` (no `await` between taking and releasing, in every caller in `src/`), `tests/unit/data/file-lock.test.js` (sync-vs-async fast-fail).

## Async file locks release before HTTP send and never recreate deleted parents

- **Rule:** Send HTTP responses only after `withChatFileLockAsync()` or `withChatFileLocksAsync()` resolves, pass `createDirectory: false` when the parent folder must already exist, and keep retry timers referenced.
- **Why:** Early sends flush before `.lock` removal, recursive `mkdir` resurrects deleted folders while awaiting the mutex, and unrefed timers exit standalone processes early.
- **Guard:** partial: `tests/unit/server/hostile-file-names-chats.test.js` (`/rename` release before send), `tests/unit/data/file-lock.test.js` (`createDirectory: false`), `tests/unit/chat/chat-save-interprocess-lock.test.js` (child retries). Nothing checks new routes for early sends or missing `createDirectory: false`.

## A check made before awaiting a lock is stale once the lock is held

- **Rule:** Check again, once the lock is held, what a route checked before its `await`: pass `beforeSave` to `trySaveChat()`, or check in the lock callback. A delete unlists first, then awaits the same lock, and does not give up on an in-process holder.
- **Why:** Other requests run while a route waits, so a save that checked the chat list first writes back the file of a deleted chat.
- **Guard:** partial: `tests/unit/conversation/conversation-chat-delete-save-race.test.js`, `tests/unit/chat/groups-edit-delete-race.test.js`. Nothing finds a new route with a check before its await.

## Order of two locks

- **Rule:** Release the conversation lock before you take the lock of folders.json, never the other way. Run the folder rewrite after the delete or conversion, best effort.
- **Why:** A failed folder write must not undo a delete that is done, and a held conversation lock must not wait on the folders lock.
- **Guard:** `tests/unit/conversation/conversation-members.test.js` (`rewrites folders.json only after releasing the group folder lock`).

## A derived index of chat files

- **Rule:** Key a `ConversationIndex` row on the file's folder, name, size, modification time and read marker. Stat a file before you read it. After a save, write a row only if the file still carries your slug. Drop rows when a chat, conversation or user goes, and for files that are gone.
- **Why:** A row that misses an input shows an old summary or unread count as current.
- **Guard:** `tests/unit/conversation/conversation-store-index.test.js` (slug, stale file, read marker, removed file, delete), `tests/unit/server/users-admin-routes.test.js` (purge).

## An index that cannot open

- **Rule:** A derived index must never fail the read that it speeds up: any error turns it off until restart, and the list reads the files. `src/sqlite-cache.js` treats `ERR_UNKNOWN_BUILTIN_MODULE` from `node:sqlite` as the case of an old Node.js (`package.json` `engines`: `node >= 22.13`). There is no version compare.
- **Why:** A broken or missing database would otherwise fail every list.
- **Guard:** `tests/unit/conversation/conversation-index.test.js` (off after an error), `tests/unit/conversation/conversation-store-index.test.js` (lists from files), `tests/unit/data/sqlite-cache.test.js` (old Node.js).

## A SQLite cache stores only what every runtime reads back

- **Rule:** Put each SQLite file under `_cache` behind `SqliteCache` (`src/sqlite-cache.js`): any error turns the cache off with one warning. Never store a value with a NUL character (`hasNulCharacter()`, as `CharacterIndex.setMany()` and `ConversationIndex` do). Run SQL through `runSql()`.
- **Why:** Node.js 22 returns a stored TEXT value only up to its first NUL, so the cache returns a cut-off value (comment at `src/sqlite-cache.js`).
- **Guard:** `tests/unit/data/sqlite-cache.test.js`, `tests/unit/data/character-index.test.js`, `tests/unit/ci/pr-checks-workflow.test.js` (the Bun job)

## Image writers drop cached thumbnails

- **Rule:** Code that replaces an image file calls `invalidateThumbnail(directories, type, file)` once after each file it writes. `GET /thumbnail` serves a cached copy and never compares it with the original. A module that cannot import `thumbnails.js` takes the call as an option, as `createManagedContent({ invalidateThumbnail })` does.
- **Why:** Home keeps the old picture after an update, and clearing the browser cache does not help.
- **Guard:** partial: `tests/unit/data/sillybunny-managed-content.test.js`, `tests/unit/data/managed-content-app-roundtrip.test.js` (managed content only), `tests/unit/data/thumbnail-cache-drops.test.js` (persona, background and character routes; renames of a card are not covered).

## A busy chat lock is not a missing chat

- **Rule:** When `loadActiveChatWithRecovery()` returns `recoveryReason: 'locked'`, `loadChat()` throws `unavailable`, never `not_found`. A caller that reads `not_found` as "no chat", such as `readChatForConversion()`, must never see a locked result.
- **Why:** A save holds the lock while the file is mid-write or restorable, and a group conversion that carried the chat as blank loses its messages.
- **Guard:** partial: `tests/unit/conversation/conversation-members.test.js`, `tests/unit/conversation/conversation-store-chats.test.js` (`loadChat()` only). A new caller of `loadActiveChatWithRecovery()` is not found.
