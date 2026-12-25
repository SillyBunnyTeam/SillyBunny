# Conversation storage on the server

**Read this when you change:** `src/conversation-*.js`, `public/scripts/sillybunny-conversation/legacy-import.js`, `public/scripts/sillybunny-conversation/constants.js`, `public/scripts/sillybunny-conversation/context.js`, `public/scripts/sillybunny-conversation/conversation-data-browser.js`, `src/endpoints/sillybunny-conversation.js`, `src/endpoints/data-maid.js`, `src/chat-file-lock.js`, `src/chat-recovery.js`, `src/endpoints/chats.js`, `src/endpoints/settings.js`, `src/endpoints/characters.js`, `src/endpoints/avatars.js`, `src/endpoints/users-admin.js`.

## Chat ids made in a loop

- **Rule:** `createChatId()` keeps 48 random bits after the time. Do not shorten them.
- **Why:** The migration and a group conversion make ids within one millisecond, and a repeat overwrites a chat.
- **Guard:** `tests/unit/conversation/conversation-paths.test.js` (the width of the random part, and no repeat in 20000 ids of one millisecond).

## Order of a chat file and its listing

- **Rule:** Write a chat file before conversation.json lists it. Unlist a chat before its file goes. Treat a file that no `chats[]` entry names as not found, and refuse its id on create (`exists`).
- **Why:** A crash then leaves a stray file. The other order leaves a listed chat with no file.
- **Guard:** `tests/unit/conversation/conversation-chat-create-messages.test.js` (stray file is kept and refused), `tests/unit/conversation/conversation-store-chats.test.js` (listed chat with no file), `tests/unit/conversation/conversation-store-write-order.test.js` (the order of the two writes, create and delete).

## Writes of a conversation chat file

- **Rule:** Write a chat file only through `trySaveChat()` or `updateChatRecords()` with `{ conversationChat }`. A route takes no `force`. Write a new file with `expectedFileAbsent`.
- **Why:** A direct write loses the slug check (409 `integrity`), the shrink guard (409 `destructive`), the backups and the recovery copy.
- **Guard:** partial: `tests/unit/conversation/conversation-routes.test.js` (409 `integrity`, 409 `destructive`, backup and recovery copy on the save route), `tests/unit/conversation/conversation-update-chat-records.test.js` (backup and recovery copy, conflict, refused shrink). A new writer that does not use these functions has no test.

## Card and persona changes that reach the conversations

- **Rule:** The hooks in `src/conversation-cleanup.js` run after the card or persona changed, so they never throw: they count a failed conversation in `failed`. Keep them synchronous. Put each store of a card file name or persona id in the rename and delete hooks.
- **Why:** A throw fails a delete that happened. An `async` route turns a `sanitize()` throw into a request never answered.
- **Guard:** partial: `tests/unit/conversation/conversation-cleanup-routes.test.js` (200 with a failed conversation), `tests/unit/conversation/conversation-cleanup.test.js` (rename, `failed` count). `tests/unit/conversation/conversation-persona-delete-route.test.js` (a name that is not a string deletes nothing). A new store is not covered.

## State that must survive Reset settings or a snapshot restore

- **Rule:** Keep the record that a one-time job ran, and user data of a feature, outside settings.json: in `conversations/` (migration-done.json, folders.json, characters.json). Reset and restore replace settings.json only.
- **Why:** An older copy of settings.json clears the flag, and the job writes every conversation again.
- **Guard:** `tests/unit/conversation/conversation-settings-restore.test.js`, `tests/unit/conversation/conversation-settings-reset.test.js` (import and migration do not run twice; folders stay).

## Background writers of settings.json

- **Rule:** Run the migration inside `POST /api/settings/get` before the file is read. Raise `_version` when it writes. A client never writes `version: 1` or the old parts of the mode object.
- **Why:** A page that read the old version gets 409 `settings_conflict` on its first save, or writes the old conversations back.
- **Guard:** `tests/unit/conversation/conversation-settings-read-migration.test.js`, `tests/unit/conversation/conversation-migration.test.js` (409 for a stale page).

## Clean-up after the commit step

- **Rule:** Keep clean-up after the last committing step (marker removal, removal of copies or files) outside the rollback `try`, and best effort. When another process has made the target already, take the append path.
- **Why:** A transient `EBUSY` or `EPERM` on Windows then undoes data that is committed.
- **Guard:** partial: `tests/unit/conversation/conversation-migration.test.js`, `tests/unit/conversation/conversation-members.test.js` (a failed `rmSync` keeps the result). Other callers are not covered.

## A reply that the server wrote for a closed page

- **Rule:** The server appends one pending message and leaves conversation.json alone. No page sets `readThrough` to that message. A page stamps `extra.reply_token` on every bubble that it saves. Ids in a commit plan carry no colon.
- **Why:** A marker on a replaced message counts nothing for good. A bubble with no token lets the reply land twice. A colon splits `conversation:<id>:<chat>` two ways.
- **Guard:** partial: `tests/unit/conversation/conversation-generation-commit.test.js` (unread, conversation.json unchanged; it also pins the server-side order of refusals), `tests/unit/conversation/conversation-commit-plan.test.js` (colon), `tests/unit/conversation/sillybunny-conversation-reply-finalizer.test.js` (token on each bubble)

## Names of the old conversation format

- **Rule:** Keep the stored names of the old format (`branches`, `activeBranchId`, `threadAvatar`, `branchId`, `legacyThreadPersonaAssignments`, `partner_avatar`, `role: 'partner'`, `sb_conv_thread_`, `_branch_`, `conversation_branch_id`, report `threads`) in legacy readers, migration, browser import, Data Maid, and fixtures. Outside these legacy paths, use the new terms.
- **Why:** Migration reads old settings and localStorage by these names, and Data Maid scans `branches` so legacy media is not flagged as loose.
- **Guard:** partial: `tests/unit/conversation/conversation-legacy.test.js`, `tests/unit/conversation/conversation-migration.test.js`, `tests/unit/conversation/sillybunny-conversation-legacy-import.test.js` read old-format fixtures. No test stops a paired rename of both source and fixtures, or a key no fixture reads.
