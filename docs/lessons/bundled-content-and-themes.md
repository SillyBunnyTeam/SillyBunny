# Bundled content, managed versions and themes

**Read this when you change:** `default/**`, `src/endpoints/content-manager.js`, `src/sillybunny-managed-content.js`, `src/endpoints/sillybunny-managed-content.js`, `scripts/build-managed-manifest.js`, `public/scripts/sillybunny-theme-revisions.js`, `public/scripts/power-user.js`.

## Seeding and restoring never overwrite a user file

- **Rule:** Copy a bundled file into user data with `fs.constants.COPYFILE_EXCL`, or through a create-only route. A refresh, reset, restore or update leaves an existing file as it is, edited or not, including a file that appears while the copy runs.
- **Why:** A restore resets presets, themes or backgrounds that the user edited.
- **Guard:** `tests/default-preset-deletions.test.js`, `tests/create-only-installs.test.js` (an existing theme keeps its bytes and mtime)

## Managed bundled content replaces only known earlier versions

- **Rule:** Replace a managed card, sprite, world, theme or Quick Reply only when its fingerprint or SHA-256 equals a listed earlier bundled version (`previousFingerprints`, `staleHashes` of `MANAGED_BUNDLED_THEMES` and `MANAGED_BUNDLED_QUICK_REPLIES`). Treat every other file as `modified` and leave it. Only an explicit apply or restore writes it, after a backup that aborts the write when it fails.
- **Why:** A user edit is lost, or a deleted default comes back.
- **Guard:** partial: `tests/unit/sillybunny-managed-content.test.js` (cards, worlds, sprites), `tests/bundled-theme-reconcile.test.js` (themes). `reconcileManagedBundledQuickReplies()` has no test.

## Fingerprint of a managed card survives an editor save

- **Rule:** Fingerprint a card's text with line breaks normalised to LF, an empty `depth_prompt` as absent, and a character book named after the linked world or a world of the manifest as absent. Pin literal hashes in tests, so the algorithm cannot drift.
- **Why:** Saving a bundled card in the editor without a change makes it look edited, and it stops updating.
- **Guard:** `tests/managed-content-app-roundtrip.test.js` (an editor save keeps `current`, a changed line gives `modified`)

## Fingerprints of pre-release versions

- **Rule:** Rebuild the manifest with `node scripts/build-managed-manifest.js default/content` once per branch, from the manifest at the branch base (`git show <base>:default/content/sillybunny-managed.json`). The build keeps hand-added history. A card's `character_version` must equal its manifest version.
- **Why:** A tester's unedited copy shows as `modified` and never updates. A second rebuild records the fingerprint of a version that never shipped.
- **Guard:** partial: `tests/unit/sillybunny-shipped-managed-content.test.js` (the pre-release fingerprints of the cards and of the Lexicon stay at the end, newest first); nothing checks that a branch rebuilds once.

## Revising a bundled theme

- **Rule:** A new bundled theme reaches users in three ways. A new install seeds `default/content/themes/*.json`, and its applied palette in `default/content/settings.json` must equal the default theme's file. `reconcileManagedBundledThemes()` replaces an existing copy only when its SHA-256 is in the `staleHashes` of that theme. `planThemeTextRepair()` changes saved colours once, behind `power_user.sb_theme_text_revision`, and only for an exact earlier palette.
- **Why:** A user keeps the old colours, or an edited theme is replaced.
- **Guard:** `tests/bundled-theme-reconcile.test.js`, `tests/libadwaita-theme-migration.test.js`, `tests/sillybunny-theme-revisions.test.js`

## Changing a bundled theme file

- **Rule:** When a bundled theme file changes, add the SHA-256 of the file it replaces, and of each pre-release revision, to `CONTRAST_REVISED_THEME_HASHES` in `src/endpoints/content-manager.js` (`git show <commit>:<path> | sha256sum`). When text colours or message tints change, also revise `public/scripts/sillybunny-theme-revisions.js` and bump `THEME_TEXT_REVISION` with its twin in `power-user.js`.
- **Why:** Seeding never overwrites a theme file, and a user who selected the theme keeps its old colours.
- **Guard:** partial: `tests/bundled-theme-reconcile.test.js` and `tests/sillybunny-theme-revisions.test.js` test the mechanism; `tests/bundled-theme-message-contrast.test.js` tests the contrast of every bundled theme. No test checks that a changed theme file has its old hash listed.

## Removing a shipped file

- **Rule:** Before you delete a bundled image, preset or card, search the history (`git log -S`) for it next to `system_avatar`, `force_avatar`, `char_thumbnail` and `avatar`. Keep the three saved-chat images in `public/img/`. Do not put the Bunny Guide card or Pura's preset files on a deletion list: existing users keep them.
- **Why:** Chats store image paths, and a removed file leaves a broken avatar in saved messages.
- **Guard:** partial: `tests/unit/sillybunny-saved-chat-images.test.js` (the three images stay, unchanged, and no retired key names them). Nothing guards the card and preset clause.

## Lexicon keys and budget

- **Rule:** A Lexicon key matches as a whole phrase (`world_info_match_whole_words`). Key each entry on the short phrase a user types ("cut off"). Keep an entry under about 2,000 characters: 3,795 tokens of prompt room hold about six. Set `excludeRecursion` on an entry that another entry's text pulls in. Add the question to `tests/world-info-scan-target.test.js`.
- **Why:** An assistant names the wrong tab, or earlier entries use the budget and cut the entry.
- **Guard:** `tests/world-info-scan-target.test.js` (each budget check runs at two prompt rooms), `tests/unit/sillybunny-lexicon-coverage.test.js`
