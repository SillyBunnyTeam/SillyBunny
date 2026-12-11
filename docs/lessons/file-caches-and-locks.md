# File caches, derived indexes and locks

**Read this when you change:** `src/file-stamp.js`, `src/chat-io-fastpath.js`, `src/chat-file-lock.js`, `src/file-lock.js`, `src/sidecar-json-store.js`, `src/sqlite-cache.js`, `src/character-index.js`, `src/conversation-index.js`, `src/endpoints/thumbnails.js`, `src/endpoints/groups.js`, `src/endpoints/sprites.js`, `src/endpoints/assets.js`, `src/entity-date-added.js`, `src/entity-last-chat.js`, `src/endpoints/settings.js`, `src/endpoints/secrets.js`.

## Caches keyed on a file's stat use a settled stamp

- **Rule:** A cache that validates a file by its stat uses `src/file-stamp.js` (inode, size, `mtimeNs`, `ctimeNs`, `settled`) and `isFileStampCurrent()`. Take the stamp before the read. A stamp is not current while the newer of mtime and ctime is within `RACY_WINDOW_MS`. The chat caches do the same with `isStatTupleRacy()`.
- **Why:** A same-size rewrite in one clock tick keeps `(mtimeMs, size)`, and the cache serves the old content.
- **Guard:** partial: `tests/file-stamp-caches.test.js`, `tests/secrets-cache.test.js`, `tests/chat-save-fastpath-differential.test.js`. `src/character-index.js` and `src/frontend-assets.js` still key on `(mtimeMs, size)`, and nothing finds a new cache that keys on stat fields directly.

## A lock is keyed by the file you pass

- **Rule:** Take the lock of a stored file through `src/file-lock.js`, which holds the 5 s wait budget, and pass each file's own path. Build a new JSON sidecar store with `createSidecarJsonStore()`.
- **Why:** `proper-lockfile` keys its registry on that path, not on `lockfilePath`. Two stores on one directory overwrite each other's entry, and the second release throws `ERELEASED`. A shorter wait throws `ELOCKED` while another process holds the lock.
- **Guard:** partial: `tests/file-lock.test.js`, `tests/file-lock-use.test.js` (no direct `proper-lockfile`, own wait loop or own queue; new locking modules are listed), `tests/sidecar-json-store.test.js`. Other kinds of lock are not found.

## A lock on a file of a user does not make the user's folder

- **Rule:** Give `lockFileAsync()` no `directory` for a file in a user root, and make no root before `lockFileSync()`. Work that outlives its request (a background queue, a timer, a waiting caller) then fails with ENOENT for a purged user and drops its result.
- **Why:** A lock that makes its directory brings back the empty folder of a purged user, and a check for the root takes it for an account.
- **Guard:** `tests/image-metadata-purged-user.test.js`, `tests/sidecar-json-store.test.js`, `tests/file-lock.test.js`

## Chat-file locks in synchronous sections

- **Rule:** Hold `acquireChatFileLock()` only in a section with no `await`. Lock the folder of the conversation, not conversation.json.
- **Why:** The lock is not reentrant: the same process that asks again gets `ELOCKED` at once. A lock beside a file inside the folder goes with the folder when a deleter removes it.
- **Guard:** `tests/conversation-folders-store.test.js` (`ELOCKED` while the path is held), `tests/chat-file-lock-sections.test.js` (no `await` between taking and releasing, in every caller in `src/`).

## Order of two locks

- **Rule:** Release the conversation lock before you take the lock of folders.json, never the other way. Run the folder rewrite after the delete or conversion, best effort.
- **Why:** A failed folder write must not undo a delete that is done, and a held conversation lock must not wait on the folders lock.
- **Guard:** `tests/conversation-members.test.js` (`rewrites folders.json only after releasing the group folder lock`).

## A derived index of chat files

- **Rule:** Key a `ConversationIndex` row on the file's folder, name, size, modification time and read marker. Stat a file before you read it. After a save, write a row only if the file still carries your slug. Drop rows when a chat, conversation or user goes, and for files that are gone.
- **Why:** A row that misses an input shows an old summary or unread count as current.
- **Guard:** `tests/conversation-store-index.test.js` (slug, stale file, read marker, removed file, delete), `tests/users-admin-routes.test.js` (purge).

## An index that cannot open

- **Rule:** A derived index must never fail the read that it speeds up: any error turns it off until restart, and the list reads the files. `src/sqlite-cache.js` treats `ERR_UNKNOWN_BUILTIN_MODULE` from `node:sqlite` as the case of an old Node.js (`package.json` `engines`: `node >= 22.13`). There is no version compare.
- **Why:** A broken or missing database would otherwise fail every list.
- **Guard:** `tests/conversation-index.test.js` (off after an error), `tests/conversation-store-index.test.js` (lists from files), `tests/sqlite-cache.test.js` (old Node.js).

## A SQLite cache stores only what every runtime reads back

- **Rule:** Put each SQLite file under `_cache` behind `SqliteCache` (`src/sqlite-cache.js`): any error turns the cache off with one warning. Never store a value with a NUL character (`hasNulCharacter()`, as `CharacterIndex.setMany()` and `ConversationIndex` do). Run SQL through `runSql()`.
- **Why:** Node.js 22 returns a stored TEXT value only up to its first NUL, so the cache returns a cut-off value (comment at `src/sqlite-cache.js`).
- **Guard:** `tests/sqlite-cache.test.js`, `tests/character-index.test.js`, `tests/pr-checks-workflow.test.js` (the Bun job)

## Image writers drop cached thumbnails

- **Rule:** Code that replaces an image file calls `invalidateThumbnail(directories, type, file)` once after each file it writes. `GET /thumbnail` serves a cached copy and never compares it with the original. A module that cannot import `thumbnails.js` takes the call as an option, as `createManagedContent({ invalidateThumbnail })` does.
- **Why:** Home keeps the old picture after an update, and clearing the browser cache does not help.
- **Guard:** partial: `tests/unit/sillybunny-managed-content.test.js`, `tests/managed-content-app-roundtrip.test.js` (managed content only), `tests/thumbnail-cache-drops.test.js` (persona, background and character routes; renames of a card are not covered).
