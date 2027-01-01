# Dependencies, lock files and Android packaging

**Read this when you change:** `package.json`, `package-lock.json`, `bun.lock`, `.npmrc`, `Dockerfile`, `start.sh`, `src/endpoints/server-admin.js`, `src/server-admin-updater.js`, `android/runtime.lock`, `android/runtime/**`, `android/release/**`, `android/build-logic/**`, `android/app/src/main/**`, `android/gradle.properties`, `.github/workflows/android-runtime.yml`.

## Two lock files

- **Rule:** Commit `package-lock.json` and `bun.lock` together. Change dependencies with npm, then move `bun.lock` aside and run `bun pm migrate`. `npm audit` reads only `package-lock.json`; check `bun.lock` with `bun audit`.
- **Why:** The Bun launchers and the Dockerfile run `bun install --frozen-lockfile`. When it fails, `start.sh` and `Start.bat` retry without the flag, and the retry resolves from the registry and ignores the committed `bun.lock`.
- **Guard:** none: no test compares the two lock files or covers the retry (`start.sh`, `Start.bat`).

## The release-age gate stops npm only

- **Rule:** Do not count on `min-release-age` in `.npmrc` for a Bun resolve. Bun ignores it. Resolve with npm and migrate, as above. The Android Pure Bun path passes `--minimum-release-age=604800` itself (`start.sh`).
- **Why:** A Bun resolve, such as a lock refresh or the unfrozen retry, can pick a release that is younger than seven days.
- **Guard:** none: `tests/unit/ci/npm-settings.test.js` only keeps `tests/.npmrc` equal to `.npmrc`.

## Bun lock file version and overrides

- **Rule:** Keep `"lockfileVersion": 1` in `bun.lock` and `overrides` at the top level of `package.json`. After a migrate, set it back to 1. After an `overrides` edit, regenerate both lock files. Check frozen installs on Bun 1.4 and 1.3.14: `bun.lock` stays unchanged.
- **Why:** Bun 1.4 writes version 2, which the Bun 1.3.x that launchers leave in older installs cannot read. A nested override gives version 3. A changed `overrides` fails a frozen install.
- **Guard:** none: no test reads `lockfileVersion` of `bun.lock`.

## A dependency refresh changes behaviour

- **Rule:** For each package that a refresh moves, read its diff and test the call sites under Node.js and Bun. Prefer `npm update <names> --package-lock-only` to `npm audit fix`, which also moves unrelated packages. Keep `bing-translate-api` at exactly 4.1.0 until a translate call under Bun finishes with a newer release.
- **Why:** Install, lint and unit tests miss such changes: `bing-translate-api` 4.2 sends HTTP/2 requests that never finish under Bun.
- **Guard:** partial: `tests/unit/ci/dependency-floors.test.js` (`package.json` and both lock files hold exactly 4.1.0). No test runs a translate call.

## Server status discards dependency edits

- **Rule:** `POST /api/server-admin/status` and `/update` restore `bun.lock`, `package-lock.json` and `package.json` when they are the only local changes (`restoreGeneratedInstallFileChanges()`). Commit dependency edits before you start a server in that checkout.
- **Why:** The server discards uncommitted dependency edits without a prompt.
- **Guard:** `tests/unit/server/server-admin-git.test.js` (which paths count as generated), `tests/unit/server/server-admin-status-restore.test.js` (the status poll against a real repository, and the fallback).

## A dependency floor for the backup import

- **Rule:** Keep `yauzl` at `^3.4.0` or later in `package.json`, and do not lower the lock entry.
- **Why:** The test for large ZIP entries exists because an older `yauzl` stalled the import and left a truncated file; the version that stalls was not reproduced here.
- **Guard:** partial: `tests/unit/server/users-import-sillytavern.test.js` (large deflated and stored entries import without stalling; it runs on the installed version only), `tests/unit/ci/dependency-floors.test.js` (`package.json` and both lock files)

## Termux pins expire

- **Rule:** `android/runtime.lock` pins exact Termux packages, and the Termux repository keeps only the newest version of each. After a Termux update, refresh both locks: `bash android/runtime/fetch-termux.sh --update-lock`, then `bash android/runtime/build-sources.sh --refresh-lock`.
- **Why:** A pin whose package left the repository answers 404, and the build fails.
- **Guard:** none: this is a procedure.

## Never delete a mirror input set

- **Rule:** Never delete an `inputs-<12 hex>` version of the Node runtime's GHCR package. To publish a set whose `mirror` run a newer push cancelled, re-run that run of `.github/workflows/android-runtime.yml`.
- **Why:** Release builds read every pin only from the mirror, and an old set is the only copy of the pinned files and of the source of the GPL packages in it.
- **Guard:** none: `docs/RELEASE-PROCESS.md` says the release fails when the mirror lacks a pin, but nothing stops a deletion.

## Bun in the APK follows runtime.lock

- **Rule:** A non-null `bun` pin in `android/runtime.lock` makes every release APK bundle `libbun.so`. A null pin makes it Node.js only. Four places must agree: `android/runtime/fetch-bun.py`, `BunPackaging.kt` in `android/build-logic`, `android/release/check-staged-runtime.mjs` with `update-manifest.mjs`, and the smoke checks in `tests/android-smoke/`.
- **Why:** A place that disagrees fails the release build late, or ships an APK whose manifest names a Bun that it lacks.
- **Guard:** partial: `tests/unit/ci/release-workflows.test.js` (the staged Bun must come from the lock), `tests/unit/android/android-release-tooling.test.js` (when a pin counts as pinned; `runtime.bun`), `tests/unit/android/android-smoke-runner.test.js` (an APK's Bun against the lock) run in CI. The Gradle and staging tests (`BunPackagingTest.kt`, `test-fetch-bun.py`) run in no workflow.

## Where Bun may run on a device

- **Rule:** `BunSupport.canRun(abi, pageSize)` is false only for `x86_64` with a page size above 4096. A rule for another CPU or page size changes `BunSupport.kt` and `bunRunsOn()` in `tests/android-smoke/smoke-config.js` together.
- **Why:** JavaScriptCore on `x86_64` aborts on larger pages, and the smoke test then expects a runtime that the app does not start.
- **Guard:** partial: `tests/unit/android/android-smoke-runner.test.js` (`bunRunsOn()` and step 13) runs in CI; `android/app/src/test/java/io/github/sillybunnyteam/sillybunny/runtime/BunSupportTest.kt` tests the app rule and runs in no workflow; no test compares the two rules.

## Gradle heap on a local build

- **Rule:** To test a change of `org.gradle.jvmargs` in `android/gradle.properties`, pass `-Dorg.gradle.jvmargs=...` or move the `gradle.properties` of the Gradle home away.
- **Why:** The file in the Gradle home overrides the project's, so a local file with a bigger heap hides the `OutOfMemoryError` that APK packaging throws on CI.
- **Guard:** none: no test reads the property.

## Fetch oven-sh/WebKit by git cat-file, not GitHub archives or git archive

- **Rule:** Build the Bun LGPL WebKit subset in `android/runtime/sources.py` with shallow `git fetch` plus `git cat-file --batch` (and `fetch.negotiationAlgorithm=noop` for blobless Termux fetches, and `curl --output` instead of stdout on retried downloads).
- **Why:** GitHub returns HTTP 422 for `oven-sh/WebKit` archives, `git archive` strips `export-ignore` files and rewrites line endings, and retried curl stdout corrupts response bodies and downloads.
- **Guard:** `android/runtime/test-sources.py` (not run in CI).

## Keep Android runtime-switch backups gitignored and NodeFallback checks aligned

- **Rule:** Place any runtime-switch backup in a subfolder named `node_modules` (such as `.sillybunny-runtime-switch/node_modules`) so `.gitignore` covers it, and keep `NodeFallback.isOffered()` aligned with `errorScreenOffersNode()` in `tests/android-smoke/smoke-config.js`.
- **Why:** An untracked sibling like `node_modules.previous` fails `scripts/self-update.sh`'s clean-tree check, and drifted fallback conditions break Android smoke tests.
- **Guard:** partial: `tests/unit/android/android-app-mode-scripts.test.js` and `tests/unit/android/android-smoke-runner.test.js` run in CI; `android/app/src/test/java/io/github/sillybunnyteam/sillybunny/app/NodeFallbackTest.kt` runs in no workflow; no test compares Kotlin and JS.

## A path of the user in the Android app

- **Rule:** The app's server reads only the app's own storage, so a feature that takes a path from the user needs a picker there: `pickImportFolder()` in `public/scripts/sillybunny-android-folders.js`, or a file input. Keep the app's copy until the server has read it, also when the page is gone.
- **Why:** Android refuses any other path with `EACCES`.
- **Guard:** partial: `tests/unit/settings/sillybunny-tabs-importer-ui.test.js`, `android/app/src/test/java/io/github/sillybunnyteam/sillybunny/web/files/FolderImportTest.kt` (this import only); no test finds a new path field.
