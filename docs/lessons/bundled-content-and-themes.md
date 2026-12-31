# Bundled content, managed versions and themes

**Read this when you change:** `default/**`, `src/endpoints/content-manager.js`, `src/sillybunny-managed-content.js`, `src/endpoints/sillybunny-managed-content.js`, `scripts/build-managed-manifest.js`, `public/scripts/sillybunny-theme-revisions.js`, `public/scripts/power-user.js`.

## Seeding and restoring never overwrite a user file

- **Rule:** Copy a bundled file into user data with `fs.constants.COPYFILE_EXCL`, or through a create-only route. A refresh, reset, restore or update leaves an existing file as it is, edited or not, including a file that appears while the copy runs.
- **Why:** A restore resets presets, themes or backgrounds that the user edited.
- **Guard:** `tests/unit/data/default-preset-deletions.test.js`, `tests/unit/data/create-only-installs.test.js` (an existing theme keeps its bytes and mtime)

## Managed bundled content replaces only known earlier versions

- **Rule:** Replace a managed card, sprite, world, theme or Quick Reply only when its fingerprint or SHA-256 equals a listed earlier bundled version (`previousFingerprints`, `staleHashes` of `MANAGED_BUNDLED_THEMES` and `MANAGED_BUNDLED_QUICK_REPLIES`). Treat every other file as `modified` and leave it. Only an explicit apply or restore writes it, after a backup that aborts the write when it fails.
- **Why:** A user edit is lost, or a deleted default comes back.
- **Guard:** partial: `tests/unit/data/sillybunny-managed-content.test.js` (cards, worlds, sprites), `tests/unit/settings/bundled-theme-reconcile.test.js` (themes). `reconcileManagedBundledQuickReplies()` has no test.

## Fingerprint of a managed card survives an editor save

- **Rule:** Fingerprint a card's text with line breaks normalised to LF, an empty `depth_prompt` as absent, and a character book named after the linked world or a world of the manifest as absent. Pin literal hashes in tests, so the algorithm cannot drift.
- **Why:** Saving a bundled card in the editor without a change makes it look edited, and it stops updating.
- **Guard:** `tests/unit/data/managed-content-app-roundtrip.test.js` (an editor save keeps `current`, a changed line gives `modified`)

## Fingerprints of pre-release versions

- **Rule:** Rebuild the manifest with `node scripts/build-managed-manifest.js default/content` once per branch, from the manifest at the branch base (`git show <base>:default/content/sillybunny-managed.json`). The build keeps hand-added history. A card's `character_version` must equal its manifest version.
- **Why:** A tester's unedited copy shows as `modified` and never updates. A second rebuild records the fingerprint of a version that never shipped.
- **Guard:** partial: `tests/unit/data/sillybunny-shipped-managed-content.test.js` (the pre-release fingerprints of the cards and of the Lexicon stay at the end, newest first); nothing checks that a branch rebuilds once.

## Revising a bundled theme

- **Rule:** A new bundled theme reaches users in three ways. A new install seeds `default/content/themes/*.json`, and its applied palette in `default/content/settings.json` must equal the default theme's file. `reconcileManagedBundledThemes()` replaces an existing copy only when its SHA-256 is in the `staleHashes` of that theme. `planThemeTextRepair()` changes saved colours or CSS once per revision (`power_user.sb_theme_text_revision`), only for an exact bundled palette.
- **Why:** A user keeps the old colours, or an edited theme is replaced.
- **Guard:** `tests/unit/settings/bundled-theme-reconcile.test.js`, `tests/unit/settings/libadwaita-theme-migration.test.js`, `tests/unit/settings/sillybunny-theme-revisions.test.js`

## Changing a bundled theme file

- **Rule:** When a bundled theme file changes, add the SHA-256 of the file it replaces, and of each pre-release revision, to `CONTRAST_REVISED_THEME_HASHES` in `src/endpoints/content-manager.js` (`git show <commit>:<path> | sha256sum`). When its colours or `custom_css` change, also revise `public/scripts/sillybunny-theme-revisions.js` and bump `THEME_TEXT_REVISION` with its twin in `power-user.js`.
- **Why:** Seeding never overwrites a theme file, and a user who selected the theme keeps its old colours and CSS.
- **Guard:** `tests/unit/settings/bundled-theme-reconcile.test.js` (the mechanism), `tests/unit/settings/bundled-theme-hashes.test.js` (a changed file needs its old hash in the stale list; the table starts at the first contrast revision, and holds the older versions of Dark V 1.0 and Black Orange).

## Removing a shipped file

- **Rule:** Before you delete a bundled image, preset or card, search the history (`git log -S`) for it next to `system_avatar`, `force_avatar`, `char_thumbnail` and `avatar`. Keep the three saved-chat images in `public/img/`. Do not put the Bunny Guide card or Pura's preset files on a deletion list: existing users keep them.
- **Why:** Chats store image paths, and a removed file leaves a broken avatar in saved messages.
- **Guard:** partial: `tests/unit/chat/sillybunny-saved-chat-images.test.js` (the three images stay, unchanged, and no retired key names them). Nothing guards the card and preset clause.

## A default list in `default/config.yaml`

- **Rule:** An entry that you add to a list in `default/config.yaml` does not reach a config that already has the list: `addMissingConfigValues()` in `src/config-init.js` adds only missing keys. Tell existing users in the release notes, and add no migration for a list that grants access.
- **Why:** A list that the user shortened looks the same as an old default, so a migration lets in a network that the user left out.
- **Guard:** partial: `tests/unit/server/config-init.test.js` (a shorter, an empty and a missing list); nothing finds a default list that grew.

## Lexicon keys and budget

- **Rule:** Key an entry on a short phrase a user types ("cut off"), never on words that a bundled card's greeting holds. Keep `preventRecursion` on every entry, and an entry under about 2,000 characters.
- **Why:** The overview is constant and a greeting is in every scan of a new chat, so entries wake each other until the budget is spent.
- **Guard:** `tests/unit/editors/world-info-scan-target.test.js` (a new chat wakes only the overview at three prompt rooms; add each new question there), `tests/unit/ci/sillybunny-lexicon-coverage.test.js`
