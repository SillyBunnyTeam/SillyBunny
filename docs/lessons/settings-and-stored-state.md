# Settings, stored keys and boot-time state

**Read this when you change:** `src/endpoints/groups.js` (`migrateGroupChatsMetadataFormat()`), `public/scripts/sillybunny-retired-keys.js`, `public/scripts/sillybunny-folders.js`, `public/scripts/sillybunny-chat-mode-memory.js`, `public/scripts/sillybunny-splash-preferences.js`, `public/script.js` (`rememberBootSurface()`), `public/scripts/power-user.js`, `public/scripts/sillybunny-roleplay-drafts.js`, `public/scripts/sillybunny-roleplay-draft-store.js`, `public/scripts/personas.js` (`normalizePersonaAppendixSelections()`), `public/scripts/sillybunny-conversation/personas.js`, `public/scripts/world-info.js`, `public/scripts/world-info-character-book.js`.

## Version of a migration marker

- **Rule:** Raise `GROUPS_MIGRATION_VERSION` in `src/endpoints/groups.js` when `migrateGroupChatsMetadataFormat()` gains or changes a step. A pass that skips a group that still needs migration sets `migrationClean = false` and writes no marker.
- **Why:** The marker is `v<version>:` plus each group file's name, size and mtime. Without a new version, a user with unchanged files never runs the changed migration.
- **Guard:** `tests/unit/data/boot-reconciliation-markers.test.js` (no marker after a skipped group; a marker once the group is fixed; an older marker runs the migration again), `tests/unit/data/groups-migration-version.test.js` (the version is pinned to the code of the migration).

## Retired setting keys

- **Rule:** When a setting is retired, nothing reads or writes its stored keys (`sb-paper-texture-enabled`, `sb-topbar-scale-desktop`) or sets its `data-` attribute. Do not list them in `public/scripts/sillybunny-retired-keys.js`, which deletes keys at every start. Keep the public shell methods that took it: `setTopbarScale()` does nothing, `getTopbarScale()` returns 100.
- **Why:** A public method that goes away breaks extensions. A user theme that targets the old attribute must match nothing.
- **Guard:** `tests/unit/settings/topbar-scale-retired.test.js`, `tests/unit/settings/paper-texture-retired.test.js` (boot reads and writes no retired key and sets no attribute), `tests/unit/settings/sillybunny-retired-keys.test.js` (no listing of a key that the test names)

## A folder scope in `power_user.sb_folders`

- **Rule:** A new folder scope stays lazy: `normalizeFoldersData()` keeps it only when the saved data has it, and writers create it on first write. Never prune members at load. Count only the entities a list still holds (`liveMemberCount()`).
- **Why:** Settings saved before the scope existed must load and save back unchanged, and pruning at load rewrites other scopes.
- **Guard:** `tests/unit/lists/sillybunny-folders.test.js` (a scope the source lacks stays absent and saves byte for byte; `creates the scope on the first write…`; `loading keeps a membership whose persona no longer exists…`), `tests/unit/lists/sillybunny-folder-manager.test.js` (`the %s folder count leaves out members that no longer exist`)

## Account storage before it is initialised

- **Rule:** Do not rely on `accountStorage.setItem()` before `getSettings()` has run, because `accountStorage.init(state)` merges the saved settings over the current state. Keep an early value in memory and write it again on `SETTINGS_LOADED`, as `sillybunny-chat-mode-memory.js` does.
- **Why:** The saved value replaces the early write.
- **Guard:** partial: `tests/unit/chat/sillybunny-chat-mode-memory.test.js` ("keeps a mode recorded before the account storage loads"; it covers that module only)

## Boot code that runs before settings

- **Rule:** The inline boot script and the splash read `localStorage` only, because they run before modules and settings. Mirror each value that they need into `localStorage` when settings load and on each save (`sillybunny-splash-preferences.js`, `rememberBootSurface()` in `public/script.js`).
- **Why:** A value that sits only in account settings is not there for the first paint.
- **Guard:** partial: `tests/unit/home/sillybunny-splash-preferences.test.js`, `tests/e2e/home/splash.e2e.js` (the boot surface is stored and painted)

## An unset slot of a saved array

- **Rule:** When you rebuild an array that is saved as JSON, give each slot a value or leave the slot out. `mergeWorldInfoData()` in `public/scripts/world-info.js` keeps only plain card records and then calls `repairCardRecords()`.
- **Why:** JSON saves `undefined` and a hole as `null`, and a later read of a property of that slot throws.
- **Guard:** partial: `tests/unit/editors/world-info-save.test.js` (a merge saves no `null`) covers World Info only.

## One lookup for the card record of a lorebook entry

- **Rule:** Find the card record of an entry of an imported lorebook with `findCardRecordIndex()` in `public/scripts/world-info-character-book.js`. A card ID can equal the UID of another entry, so a search of `originalData.entries` by card ID is wrong.
- **Why:** A write then changes the record of another entry, and the character card keeps old text.
- **Guard:** partial: `tests/unit/editors/world-info-character-book.test.js` (the lookup); nothing finds a new search by card ID.

## One normaliser for a stored value that two modes read

- **Rule:** A stored shape has one conversion. A reader that may write calls the shared normaliser (`normalizePersonaAppendixSelections()` for `activeAppendices`, which keeps a plain list as the `__default__` scope). A reader that must not write converts the same shapes without writing.
- **Why:** The first reader to run drops what the second would have migrated, and the user's selection is gone.
- **Guard:** partial: `tests/unit/editors/persona-appendix-selections.test.js` (a plain list survives the start-up of roleplay mode and is read by Conversation Mode), `tests/unit/editors/persona-management-ui.test.js` (the picker shows a plain list without writing); nothing finds a new reader with its own shape check

## A draft that waits for the chat to open again

- **Rule:** `clearChat()` cancels an open edit and emits `MESSAGE_UPDATED`, as the Cancel button does. A listener that drops a stored edit draft on that event waits one task, and drops it only when the event names its message and messages are still on screen (`settleEditAfterUpdate()` in `sillybunny-roleplay-drafts.js`).
- **Why:** A chat switch or a reopen of the same chat would drop the draft that the chat is about to restore.
- **Guard:** `tests/unit/chat/sillybunny-roleplay-drafts.test.js` (`is dropped by Save and Cancel…`), `tests/e2e/chat/roleplay-drafts.e2e.js` (a reopen of the open chat keeps the restored edit)

## A text that code puts in the composer

- **Rule:** Send an `input` event on `#send_textarea` only for a text that is now the user's own. To put a text back, set the value and call `autoFitSendTextAreaDebounced()`, as `fillBox()` in `sillybunny-roleplay-drafts.js` does.
- **Why:** On `input`, upstream copies the box into the text that it keeps for all tabs of the account, and the open chat takes the text as its draft.
- **Guard:** partial: `tests/unit/chat/sillybunny-roleplay-drafts.test.js` (a restore sends no `input`); nothing finds other code that sends one.

## State that is stored under the name of a chat

- **Rule:** A chat has no fixed id: the server changes `chat_metadata.integrity` when it saves a changed chat. State that is stored under the avatar or group and the file name follows `CHAT_RENAMED`, `CHARACTER_RENAMED` and the three delete events (`rekeyDrafts()` in `sillybunny-roleplay-drafts.js`).
- **Why:** Another chat that takes the name gets the state of the old one.
- **Guard:** partial: `tests/unit/chat/sillybunny-roleplay-drafts.test.js` (drafts); a delete or rename in another tab sends no event to this one.
