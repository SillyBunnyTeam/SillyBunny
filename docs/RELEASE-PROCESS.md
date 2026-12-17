# SILLYBUNNY RELEASE PROCESS

This document explains how SillyBunny's maintainers prepare, check, tag and publish a SillyBunny release. If you are a contributor, you only need to read the section "What Happens to a Merged Pull Request".

SillyBunny has two long-lived branches:

- **`staging`** — every pull request (PR) targets this branch.
- **`release`** — this branch holds the stable releases. It is the default branch of the repository, and git installs update from it.

## Table of Contents

- [Release Cadence and Version Numbers](#release-cadence-and-version-numbers)
- [What Happens to a Merged Pull Request](#what-happens-to-a-merged-pull-request)
- [Release Notes](#release-notes)
- [Preparing a Release](#preparing-a-release)
- [Hotfixes](#hotfixes)
- [Release Candidates](#release-candidates)
- [Rollbacks](#rollbacks)
- [Android APK Versions](#android-apk-versions)
- [Release Branch Rules](#release-branch-rules)

---

## Release Cadence and Version Numbers

We prefer short, frequent releases to long lists of commits. This keeps `staging` close to `release` and gives people an update target that is not `staging`. As a guideline, aim for one stable release a month. This is not a commitment, but a suggestion.

The nightly CI run opens an issue with the label `release-reminder` when two things are true. The latest stable release is older than 42 days. `staging` has commits that no release contains.

Version numbers follow these rules:

- **Overhaul** (`vX.0.0`) — a complete redesign or overhaul. This happens only in very special circumstances, and longer than one month dev times are expected for these.
- **Major** (`vX.Y.0`) — a significant feature update, an improvement, or a large group of changes.
- **Minor** (`vX.Y.Z`) — a smaller bug fix, a performance improvement, or polish with no significant new feature.
- **Hotfix** — a critical fix that is released from `release` with a new minor version (`vX.Y.Z`).

Between releases, `staging` carries the next major version (`vX.Y.0`) with the suffix `-dev` (for example `2.1.0-dev`). A release candidate has the suffix `-rc.N`.

The script `scripts/bump-version.js` owns every copy of the version. Never edit a version string by hand. Run this command to set the version:

```
npm run version:bump -- X.Y.Z
```

Run this command to check that all copies agree with `package.json`:

```
npm run version:check
```

---

## What Happens to a Merged Pull Request

1. A maintainer merges your PR into `staging`.
2. The push refreshes the Docker image tag `staging`. It does not when the push changes only Markdown files, `.github/`, `tests/`, `docs/`, `screenshots/` or `assets-src/`. Markdown files under `public/` and `default/` count as code.
3. The nightly CI run tests `staging`.
4. A maintainer starts the **Prepare Release** workflow. It cuts a `release/vX.Y.Z` branch from `staging`, so your change joins that release.
5. After the maintainers publish the release, your change is in a stable version. The release body lists your PR in GitHub's generated list of merged PRs.

---

## Release Notes

Every release has one written release note. It must be written once, in `docs/CHANGELOG.md`. The draft release and the What's New page in the app both automatically share the changelog text.

- **The section** — the text of a release is a section with the heading `## vX.Y.Z` or `## vX.Y.Z: Title`. The What's New page shows the newest section. The draft release uses the section for its own version.
- **The template** — Prepare Release adds the section from `.github/release-notes-template.md`. The template has three headings: `### Highlights`, `### Breaking Changes and Upgrade Notes` and `### Known Issues`. Each heading starts with `TODO(copy)`.
- **The What's New module** — `public/scripts/sillybunny-whats-new.js` holds the newest section for the app. Never edit it by hand. After each edit of the newest section, run `npm run release-notes:sync`.
- **The release body** — the draft release starts with the section for its version. GitHub's generated list of merged PRs follows it. `.github/release.yml` sets the categories of that list.

The text uses a small subset of Markdown. GitHub and the What's New page show the subset in the same way. The subset allows:

- paragraphs;
- `###` headings, and no other heading level;
- lists with `-`, with one level of nesting of two spaces;
- inline code, `*emphasis*`, `**strong**` and links that start with `https:`.

The subset does not allow raw HTML, images, tables, code blocks, block quotes, numbered lists, horizontal rules, `_` emphasis or `~~`. The check names the line of the first problem.

Only the newest section is checked. Older sections stay as they are. The section of a hotfix is short: a list of what the hotfix fixed.

---

## Preparing a Release

Please note that releases are immutable once published, and must be carefully checked. Do these steps in order. Check the result of each step before you start the next.

1. Open the **Prepare Release** workflow in GitHub Actions. Choose "Run workflow", and enter the version as `X.Y.Z`.
   - Use a plain `X.Y.Z` version. The workflow rejects a release candidate version.
   - The workflow stops when the tag `vX.Y.Z` or the branch `release/vX.Y.Z` exists already.
   - For v2.0.0 only, choose "Use workflow from: `staging`". The copy on `release` is older. It still calls a script that PR #1093 removes. Delete this note after v2.0.0 is on `release`.
2. Wait for the workflow to finish. Check that it opened a PR named `chore: release vX.Y.Z` from `release/vX.Y.Z` into `release`.
   - The workflow cuts the branch from `staging`.
   - The commit sets the version in `package.json`, `package-lock.json`, `public/script.js` and `src/endpoints/horde.js`.
   - The commit also adds the section to `docs/CHANGELOG.md` and writes `public/scripts/sillybunny-whats-new.js`.
   - The PR body is a checklist. Use it.
3. Check out `release/vX.Y.Z`. In the new section of `docs/CHANGELOG.md`, replace each `TODO(copy)` with the release notes. Also name the SillyTavern release that this version is based on. See [docs/UPSTREAM-SYNC.md](UPSTREAM-SYNC.md).
4. Run this command, and commit both files:

   ```
   npm run release-notes:sync
   ```

   The command fails when the text is outside the subset. The message names the line.
5. Push the branch. Wait for the checks on the PR. These checks run only on PRs into `release`:
   - `✅ Check Release Version` — the branch name matches `package.json`, and all version copies agree.
   - `✅ Check What's New` — the section has the version of `package.json`, holds text and no placeholder, and differs from the newest notes on `release`. The check also fails when the What's New module is not current.
   - `✅ Check Placeholder Copy` — no `TODO(copy)` or `lorum ipsum` remains in shipped files.
   - `✅ Check README Mirror` — `.github/readme.md` matches `README.md`. If you changed `README.md`, run `bash scripts/sync-readme-mirror.sh`.
   - `✅ Check Android APK Version` — see "Android APK Versions".
   - `Run Chromium E2E suite` — the browser tests pass.
6. Get a review from another maintainer. Make sure that the branch is up to date with `release`. Merge the PR with a merge commit. Never squash it. The ruleset for `release` allows merge commits only.
7. Tag the merge commit, and push only that tag:

   ```
   git fetch origin
   git tag vX.Y.Z origin/release
   git push origin vX.Y.Z
   ```

   Never run `git push --tags`. It pushes every local tag, and this includes upstream SillyTavern tags. Push one tag at a time. A pushed tag cannot be moved or deleted.
8. Open the **🏷️ Draft Release** run for the tag in GitHub Actions. Wait for it to pass.
   - The run fails when the tag does not match `package.json`, or when `release` does not contain the tagged commit.
   - The run creates a draft release. It attaches the release tarballs, the bootstrap installers, `SHA256SUMS` and `release-attestations.jsonl`. It also attaches the APKs, `android-update.json` and the sources archive, when the Android decision requires them.
9. Open the draft release. Check the notes and the files. If the draft has APKs but no `android-update.json`, do not publish it. Publish the draft when it is correct. After that, the tag and the files cannot change. You can still edit the title and the notes.
10. Wait for the **🔁 Post-Release** run. It opens a PR named `sync: merge vX.Y.Z back into staging` from the branch `sync/release-vX.Y.Z-to-staging`. The PR also bumps `staging` to the next `-dev` version, unless `staging` is at or past that version already.
    - Merge this PR with a merge commit. Never squash it: a squash drops the `release` parent.
    - If the automatic merge conflicts, the workflow opens a plain PR from `release` into `staging` and bumps no version. Follow [Resolving a Conflicted Back-Merge](#resolving-a-conflicted-back-merge).
11. Check that the **🐋 Publish Docker Image** run for the release passes. It publishes the image tags `X.Y.Z`, `X.Y`, `X` and `latest`.
12. Open our [DeepWiki page](https://deepwiki.com/SillyBunnyTeam/SillyBunny). Compare the commit in its "Last indexed" line with the release's merge commit. If the wiki is older, select **Refresh this wiki** and enter your email address.
    - DeepWiki indexes only `release`, and a push does not refresh the wiki, so it can still show the previous release.
    - A refresh is possible once every 7 days. When the page says that the wiki was recently refreshed, try again after the date it gives.
    - DeepWiki also refreshes the wiki on its own schedule, because `README.md` has its badge. It does not say when.

### Resolving a Conflicted Back-Merge

The plain PR has `release` as its source branch. You cannot push a conflict resolution to `release`, so build the back-merge on a new branch.

1. Create the branch from `staging`, and merge `release` into it:

   ```
   git fetch origin
   git switch -c sync/release-vX.Y.Z-to-staging origin/staging
   git merge --no-ff -m "sync: merge vX.Y.Z back into staging" origin/release
   ```

2. Resolve the conflicts. In the version files (`package.json`, `package-lock.json`, `public/script.js` and `src/endpoints/horde.js`), keep the version of `staging`. Commit the merge.
3. Check the version of `staging`. It must be at least the next major version after the release, with the suffix `-dev`. For the release `2.1.3`, that is `2.2.0-dev`. If it is lower, bump it and commit:

   ```
   npm run version:bump -- 2.2.0-dev
   ```

4. Push the branch. Open a PR into `staging` with the title `sync: merge vX.Y.Z back into staging`.
5. Close the plain PR that the workflow opened.
6. Merge the new PR with a merge commit. Never squash it.

---

## Hotfixes

Use a hotfix for a critical fix that cannot wait for the next release. A hotfix goes into `release` first. The back-merge PR then carries it into `staging`.

1. Create the branch `hotfix/<name>` from `release`, and make the fix.
2. Bump the minor version (the last number) with `npm run version:bump -- X.Y.Z`. CI fails the PR when the version is not higher than the version on `release`.
3. Add a section for the new version to `docs/CHANGELOG.md` from the template:

   ```
   node scripts/release-notes.js scaffold --version X.Y.Z
   ```

4. Replace each `TODO(copy)` with a short list of what the hotfix fixed. Run `npm run release-notes:sync`, and commit both files. `✅ Check What's New` runs on `hotfix/*` branches, and it fails without this section.
5. Open a PR from the branch into `release`, and wait for the checks. A hotfix that changes no APK input re-attaches the previous APKs. It skips the Android smoke test when it also changes no file in `ANDROID_FILES` (see "Android APK Versions").
6. Merge the PR with a merge commit. We decide each hotfix case by case. A maintainer or code owner may merge a hotfix with less review when speed matters.
7. Follow steps 7 to 11 of "Preparing a Release": tag, check the draft, publish, merge the back-merge PR and check the Docker image.

---

## Release Candidates

A release candidate (RC) is a prerelease for testing. It opens no back-merge PR, and it gets no `latest` image tag.

1. Open a PR with the type `chore:` that bumps `staging` with `npm run version:bump -- X.Y.Z-rc.N`. Merge it.
2. Tag the commit as `vX.Y.Z-rc.N`, and push only that tag. The commit must be on `staging` or on `release`.
3. Check the **🏷️ Draft Release** run. The draft is marked as a prerelease. Publish it when it is correct.

Never reuse an RC number. A pushed tag cannot be moved or deleted.

---

## Rollbacks

A rollback restores the files of an earlier version on `release`. Never rewrite `release` to do this. Git installs update with `git pull --ff-only`, and that command fails on rewritten history.

A rollback needs a new release with a new version number. The tag of the earlier version exists already, and a pushed tag cannot be moved. Until the new release is published, the latest release, the Docker tag `latest` and the Android APK stay at the bad version.

1. Choose the earlier version to restore. Its tag is `vA.B.C`. Choose the new version `X.Y.Z`: the next minor version after the newest release.
2. Create the branch from `release`, and restore the files of the earlier version:

   ```
   git fetch origin
   git switch -c rollback/vX.Y.Z origin/release
   git restore --source vA.B.C --staged --worktree -- .
   ```

3. Set the new version:

   ```
   npm run version:bump -- X.Y.Z
   ```

4. Compare `android/`, `scripts/bootstrap/install.sh` and `.gitattributes` with the newest release. If one of them differs, set `versionCode` in `android/app-version.properties` above the highest released `versionCode`. The tag fails without this, and Android cannot install a lower `versionCode`. See "Android APK Versions".
5. Commit, push the branch, and open a PR into `release`. These checks behave differently on a rollback:
   - `✅ Check Release Version` checks that the version copies agree and that the branch name matches `package.json`.
   - `✅ Check Android APK Version` does not run, so step 4 is yours to check.
   - `✅ Check What's New` makes no check on a `rollback/*` branch.
6. Merge the PR with a merge commit. Git installs get the restored files at their next update.
7. Follow steps 7 to 12 of "Preparing a Release": tag, check the draft, publish, merge the back-merge PR, check the Docker image and refresh the DeepWiki page. If the restored version has no `.devin/wiki.json`, skip the refresh, because DeepWiki would then plan its own pages. A rollback has no section in `docs/CHANGELOG.md`, so the draft holds only the generated list. Write in the release notes what you rolled back and why.

The back-merge PR also removes the rolled-back changes from `staging`. To keep them in `staging` for a later fix, revert the restore commit of step 5 in a follow-up PR into `staging`:

```
git revert <restore commit>
```

---

## Android APK Versions

The Android APK has its own version in `android/app-version.properties`. It is separate from the SillyBunny version. The tag of a release starts the APK build. These rules apply:

- **`versionCode`** — bump it whenever an APK input changes. `android/release/inputs-hash.mjs` lists the inputs: every file in `android/` except Markdown files outside `android/app/src/`, `scripts/bootstrap/install.sh`, and tracked `.gitattributes` files in the root, `scripts/` and `scripts/bootstrap/`. Android cannot install a lower `versionCode`, so a bad APK is replaced by one with a higher number.
- **`android/min-app-version`** — never set it above the `versionCode` of the same release. The update check on Android would block users who run the newest APK.
- **Unchanged inputs** — when no input changed since the previous release of the same channel, the release re-attaches the previous APKs. When an input changed, it builds and signs new APKs. A build always runs the Android smoke test. A re-attach runs it only when a file that the app runs or installs changed since the previous release tag of the same channel. `ANDROID_FILES` in `.github/workflows/release.yml` lists these files. It must stay the same as the list in `.github/workflows/bootstrap-smoke.yml`, and `tests/release-workflows.test.js` fails when the two lists differ. A change of only the `version` field in `package.json` and `package-lock.json` does not count. When the workflow cannot compare the two tags, it runs the smoke test.

`✅ Check Android APK Version` makes the same decision that the tag would make. It runs on every PR into `release` except a rollback. A missed `versionCode` bump fails the PR, and not the tag.

`android/signing-cert-sha256` holds the SHA-256 fingerprint of the certificate that signs the APKs. Each release compares three values with this file: the certificate of a new signed APK, the certificate of re-attached APKs, and the certificate that the `android-update.json` files of earlier releases name. The release fails when one of them differs, or when the file is missing or malformed. Android installs an update only when the same certificate signed it.

To check the file, compare it with the release keystore:

```
keytool -list -v -keystore <release keystore> -alias <key alias>
```

Use the `SHA256:` line without its colons, in lower case. For a signed APK, `apksigner verify --print-certs <APK>` prints the same value.

Change the file only when you replace the signing key. The release workflow cannot rotate a key, so users must uninstall the app before they can install an APK signed with a new key, and an uninstall deletes the app's files.

Bundled Node.js, Bun and Termux packages are pinned in `android/runtime.lock`. After you change the Node.js pin on `staging`, the **Android Node Runtime** workflow builds the Node.js binaries. It opens a PR that records their checksums in `android/runtime.lock` and the hash of that lock in `android/runtime/sources.lock`. Bun is not built in this repository: the lock pins the checksums of Bun's own release archives.

A release build reads the pinned Termux packages and Bun archives only from a mirror in the GitHub container registry. The same workflow fills the mirror. The release fails when the mirror lacks them.

The APK contains GPL and LGPL software, including `git` and `bash`. We must provide the matching source code. Every release that builds new APKs attaches `SillyBunny-android-sources.tar.zst`. It also holds the source of Bun and of the WebKit code that Bun links.

---

## Release Branch Rules

You can open a PR into `release` from a branch in this repository, in these cases:

- **`release/vX.Y.Z`** — preparing a release. The Prepare Release workflow opens it.
- **`hotfix/<name>`** — fixing a critical bug.
- **`rollback/vX.Y.Z`** — rolling back a release.
- **`actions/<name>`** — changing GitHub Actions only. The PR may change only `.github/`, `tests/`, `scripts/bump-version.js`, `scripts/check-copy-placeholders.js` and `scripts/release-notes.js`.
- **Any branch name** — a PR that changes only `.github/CODEOWNERS`, and optionally `.github/workflows/pr-metadata.yml`.

The check `✅ Validate PR Metadata` rejects every other PR into `release`. All other PRs target `staging`.

A workflow change also needs an `actions/<name>` PR into `release`. GitHub runs a scheduled workflow only from the default branch. It shows the "Run workflow" button only for a file on that branch. A `pull_request_target` workflow runs in the context of that branch. The default branch is `release`.

Never rewrite `release`. The rulesets block force pushes and deletion on `release` and on `staging`.

Maintainers follow these rules:

- Never commit directly to `staging` or `release`. Every change goes through a PR.
- Do not merge your own PR. Another maintainer reviews it. The one exception is that code owners may merge `docs` and `chore` PRs without another maintainer's review.
- Merge release, back-merge and upstream sync PRs with a merge commit. Never squash them. The ruleset for `release` allows only merge commits. The ruleset for `staging` also allows a squash, so choose the merge commit there yourself.

Both branches require one approving review, a review from a code owner and resolved review threads. A new push dismisses earlier approvals. Code owners can bypass these requirements for the `docs`/`chore` exception above or under exceptional circumstances, and only through a PR.
