# SILLYBUNNY RELEASE PROCESS

## Release Cadence and Version Numbers

<!-- MOVED FROM CONTRIBUTING.md (We prefer release synchronisations in short, frequent updates…) -->
We prefer release synchronisations in short, frequent updates vs. long commit lists. This is to ensure that `staging` does not drift too far from `release` and to give people a frequent update target without relying on the `staging` branch. The `staging` branch should not accumulate a large backlog before synchronisation. As a guideline, aim for roughly one stable release a month so features have time to bake; this is not a commitment. Nightly CI opens a `release-reminder` issue when the latest stable release is over six weeks old and `staging` has unreleased commits.

Major releases (vX.0.0) are reserved for complete program redesigns or overhauls. In practice, this should only happen in very special circumstances.

Minor releases (vX.Y.0) are reserved for significant feature updates, improvements, or a large group of individual changes.

Patch releases (vX.Y.Z) are reserved for smaller bug fixes, performance improvements, and polish that do not introduce any significant new features.

Critical hotfixes may be released from `release` with a patch version bump, with the fix backported to `staging`.

---

## Release Notes

<!-- MOVED FROM CONTRIBUTING.md (If you're helping ship a SillyBunny release…) -->
<!-- PROPOSED CUT: wrong or not produced under the single-source flow: "README changelog" does not exist, README has no changelog section (contributor-docs-facts.md § 1, lines 114, 121); the "full list of merged PRs" for hotfixes was never produced (contributor-docs-facts.md § 1, line 116); hotfixes skipping the changelog is why v1.8.2 to v1.8.4 are missing (release-notes.md § 4); the merged-PR list is retired (decision-log.md Q12); replaced by the slot below -->
If you're helping ship a SillyBunny release, keep the release copy in sync with the code:

- Update the root `README.md` changelog, replacing the existing changelog with the most recent, then sync `.github/readme.md` by running `bash scripts/sync-readme-mirror.sh`. The GitHub README is a mirror, so do not edit it by hand.
- Hotfixes are an exception: bump only the patch version, and skip the README updates and changelog pass. Just include a short bulleted list of exactly what was hotfixed in the release notes.
- Every release, hotfixes included, needs a human-written update summary alongside the full list of merged PRs. The draft release's generated notes list the merged PRs; add the summary before publishing.
<!-- /PROPOSED CUT -->

TODO(copy)
<!-- facts: release-notes.md §§ 1, 2, 4, 7; ci-pr.md § Design; decision-log.md rounds 4 and 5 (A1 template headings, A2 checklist, A5 Prepare Release from staging, A6 the check also runs on hotfix/*) and 6 (R6-2). Cover: the single source docs/CHANGELOG.md (PR #1093 moves the changelog there); npm run release-notes:sync; the three template headings (Highlights, Breaking Changes and Upgrade Notes, Known Issues); the subset that GitHub, Discord and What's New all show; the ✅ Check What's New job on release/v* and hotfix/*; Prepare Release for v2.0.0 runs with "Use workflow from: staging"; release immutability is on (round 6) -->

---

## Preparing a Release

<!-- MOVED FROM CONTRIBUTING.md (1. A maintainer runs the **Prepare Release** workflow…) -->
1. A maintainer runs the **Prepare Release** workflow with the version (`X.Y.Z`). It opens a `release/vX.Y.Z` pull request into `release` that bumps every version reference (`npm run version:bump`) and records merged PRs in `changelog.md`. `npm run version:check` verifies that every version copy agrees.

<!-- PROPOSED CUT: wrong: README has no changelog section (contributor-docs-facts.md § 1, lines 114, 121); the README "Latest Release" line is retired (decision-log.md Q12) -->
2. On that branch, a human writes the README changelog and the changelog summary, then runs `bash scripts/sync-readme-mirror.sh`.
<!-- /PROPOSED CUT -->

TODO(copy)
<!-- facts: release-notes.md § 1, § 4 (the human writes the notes once, in docs/CHANGELOG.md); ci-pr.md § Design; replaces step 2 -->

3. Merge with a merge commit. Never squash release, back-merge or upstream sync pull requests.
4. Tag `vX.Y.Z` on `release` and push only that tag (`git push origin vX.Y.Z`). Never use `git push --tags`, which also pushes upstream SillyTavern tags. Tags cannot be moved or deleted once pushed.
5. The tag creates a draft GitHub release with generated notes that list the merged PRs. Add the human-written update summary, then publish.
6. Publishing opens a `sync: merge vX.Y.Z back into staging` pull request with the next minor `-dev` bump. Merge it with a merge commit.

<!-- facts: release-notes.md § 1 (step 1 says Prepare Release records merged PRs in changelog.md; scripts/update-changelog-merged-prs.js is removed by the CI PR #1093); contributor-docs-facts.md § 1 (verified: Prepare Release steps, draft release, back-merge PR) -->

---

## Hotfixes

<!-- MOVED FROM CONTRIBUTING.md (**Hotfixes:** branch `hotfix/<name>` from `release`…) -->
**Hotfixes:** branch `hotfix/<name>` from `release`, bump the patch version, and follow steps 3–6.

TODO(copy)
<!-- facts: decision-log.md Q12 (hotfixes write a short section), round 5 A6 (the check runs on hotfix/*); release-notes.md § 4 (hotfixes skipped the changelog) -->

## Release Candidates

<!-- MOVED FROM CONTRIBUTING.md (**Release candidates:** bump `staging`…) -->
**Release candidates:** bump `staging` in a `chore:` pull request (`npm run version:bump -- X.Y.Z-rc.N`), then tag `vX.Y.Z-rc.N` on `staging` or `release`. The draft is marked as a prerelease. Never reuse an RC number.

## Rollbacks

TODO(copy)
<!-- facts: release-notes.md § 2 (release-checks.yml: rollback/v* must match the package version and then exits 0; rollbacks and actions/* stay exempt from the What's New check, decision-log.md round 5) -->

---

## Android APK Versions

<!-- MOVED FROM CONTRIBUTING.md (**Android APK:** the APK has its own version…) -->
**Android APK:** the APK has its own version in `android/app-version.properties`, independent of SillyBunny's. Bump `versionCode` whenever an APK input changes (listed in `android/release/inputs-hash.mjs`). Android cannot install a lower `versionCode`, so a bad APK is replaced by shipping a higher one. `android/min-app-version` must never exceed the `versionCode` shipped in the same release.

<!-- MOVED FROM CONTRIBUTING.md (- **Keep versions and runtime pins in sync:**…) -->
- **Keep versions and runtime pins in sync:**
  - The APK tracks its own version in `android/app-version.properties`, separate from SillyBunny's main version. Bump `versionCode` whenever any APK input changes (tracked in `android/release/inputs-hash.mjs`), since Android won't downgrade to a lower `versionCode` and our release check requires a higher number for every new APK build.
  - Never set `android/min-app-version` higher than the `versionCode` shipping in the same release, or the update check will block users even on the newest APK.
  - Bundled Node.js, Bun, and Termux packages are pinned in `android/runtime.lock`. After changing the Node.js pin on `staging`, the runtime workflow rebuilds the Node.js binaries and opens a pull request to update the checksums in `android/runtime.lock` and `android/runtime/sources.lock`. Bun is not built here: the lock pins Bun's own release archives by their checksums.

<!-- MOVED FROM CONTRIBUTING.md (- **Source archives and GPL/LGPL rules:**…) -->
- **Source archives and GPL/LGPL rules:** Because the APK ships GPL and LGPL binaries (including `git` and `bash`), we have to provide the matching source code alongside them. Every release that builds new APKs attaches `SillyBunny-android-sources.tar.zst`, which also holds the source of Bun and of the WebKit code Bun links, and the GHCR input mirror keeps copies of the pinned Termux packages and Bun archives together with their source files.

<!-- facts: decision-log.md R6-3 (#918 merged on 2026-12-05; these lines came with it); plan.md § Open tasks of the #921 plan (old tasks 8.5, 8.7: recheck the APK steps); the "Android APK" line and the "Keep versions and runtime pins in sync" bullet say the same about versionCode and android/min-app-version -->

---

## Release Branch Rules

<!-- MOVED FROM CONTRIBUTING.md (You can still send a pull request for `release`…) -->
You can still send a pull request for `release` in the following scenarios, from a branch in this repository:
- Preparing a release (`release/vX.Y.Z`, opened by the Prepare Release workflow).
- Hotfixing a critical bug (`hotfix/<name>`). (Note: Hotfixes merged into release must also be backported to staging to prevent regression in the next update)
- Rolling back a release (`rollback/vX.Y.Z`).
- Changing GitHub Actions only (`actions/<name>`, limited to `.github/`, `tests/` and the release scripts).

<!-- facts: contributor-docs-facts.md § 1 (line 41: actions/* is limited to .github/, tests/ and three named scripts, pr-metadata.yml:54-60; the CI PR replaces the third name) -->

<!-- MOVED FROM CONTRIBUTING.md (**Maintainers: Never commit directly…) -->
**Maintainers: Never commit directly to the `staging` or `release` branches; every change goes through a PR. Do not merge your own PR. Another maintainer must review it, except for `docs` and `chore` PRs, which code owners may merge without a second review. Hotfixes are on a per-case basis, and can be merged as an exception to favour speed over thoroughness by maintainers/code owners.**

<!-- facts: contributor-docs-facts.md § 1 (Verified by the main session: both rulesets need 1 approving review and a code-owner review; two users have bypass_mode: pull_request) -->
