# Testing: server routes, files, processes and platforms

**Read this when you change:** `tests/support/util/isolated-git-env.js`, `tests/support/util/working-directory-guard.js`, `tests/support/util/remove-temp-dir.js`, `tests/support/util/character-router-harness.js`, `tests/support/util/lower-risk-contract-harness.js`, `tests/support/util/module-reload-timeout.js`, `tests/support/util/conversation-store-sandbox.js`, `tests/support/util/hostile-file-names-harness.js`, `tests/support/util/hostile-file-names-suite.js`, `tests/support/util/mock-server.js`, `tests/support/util/platform-capabilities.js`, `tests/support/util/sillybunny-user-storage.js`, `tests/support/util/middleware-harness.js`, `tests/support/util/user-account-harness.js`, `tests/unit/ci/release-asset-attestation.test.js`, `tests/unit/ci/list-sb-class-changes.test.js`, `tests/unit/chat/chat-save-fastpath-differential.test.js`, `tests/unit/conversation/conversation-store-concurrency-hardening.test.js`, `tests/unit/data/file-stamp-caches.test.js`, `android/app/src/test/**`, `android/gradle/libs.versions.toml`, `.github/workflows/pr-checks.yml` (`run-tests-windows`).

## A cache test waits out the racy window

- **Rule:** A test that expects a cache hit right after it writes its fixture waits `RACY_WINDOW_MS` first, as `tests/unit/connections/secrets-cache.test.js` does with `sleep(RACY_WINDOW_MS + 20)`.
- **Why:** A file written inside the window is read again, so the test sees a miss.
- **Guard:** none: the test fails by itself, and nothing warns before.

## A backup ring test sets explicit mtimes

- **Rule:** A test that fills a backup ring gives the older files explicit mtimes with `fs.utimesSync()`, as `tests/unit/chat/chat-save-fastpath-differential.test.js` does.
- **Why:** Pruning sorts by mtime (`removeOldBackups()`, `pruneBackupsByPrefix()`), and files made in one clock tick tie, so the wrong file goes.
- **Guard:** none: the failure shows only on some runs.

## A route test fails at a deadline, not at the test timeout

- **Rule:** Start the character router with `startCharacterRouter(prefix, { requestTimeoutMs })` from `tests/support/util/character-router-harness.js`, so a request that a route never answers fails at its own deadline.
- **Why:** An unanswered request otherwise ends as a generic test timeout with no sign of the route.
- **Guard:** none: a harness option, used in `tests/unit/conversation/conversation-cleanup-routes.test.js`.

## A test that reloads server modules passes the reload timeout

- **Rule:** Pass `MODULE_RELOAD_TIMEOUT_MS` from `tests/support/util/module-reload-timeout.js` to every test of a file that reloads the server modules, as `tests/unit/server/session-auth-routes.test.js` does.
- **Why:** Jest's 5 s default is too short for a module reload.
- **Guard:** none: a slow machine shows the failure.

## A contract test reaches no real network

- **Rule:** Mount a real router through `tests/support/util/lower-risk-contract-harness.js`, which sends `node-fetch`, `fetch`, `node:http` and `node:https` to a fake upstream on `127.0.0.1` through a fail-closed guard. Copy `default/config.yaml` with `initContractConfig()` before you import a router whose module init calls `getConfigValue()`.
- **Why:** A contract test otherwise calls a real provider, or fails at import for a missing config.
- **Guard:** none: harness behaviour; the guard is `createLoopbackNetworkGuard()` in the harness.

## Server tests with a sandbox

- **Rule:** A test that saves one chat twice uses fake timers and runs them before it removes its folder, or gives each request its own handle.
- **Why:** The regular backup is throttled for ten seconds per handle and chat name, and a second save inside the window leaves a timer that fires after the test.
- **Guard:** none: no test covers it.

## A suite that git starts writes to the real repository

- **Rule:** Run the unit suite from a normal shell, not from `git rebase --exec` or a hook. A test that runs `git` in a temporary repository passes `isolatedGitEnv()` (`tests/support/util/isolated-git-env.js`), which drops every `GIT_` variable.
- **Why:** git exports those variables to `--exec` commands and hooks, and a child `git` follows `GIT_DIR`, not its working directory. `git init --bare` in a temporary folder then re-initialises the real repository.
- **Guard:** `tests/unit/ci/isolated-git-env.test.js` (the helper, and a scan that fails for a test file that creates a repository without it). Not covered: `readFilesAtRef()` in `scripts/list-sb-class-changes.js` starts `git` with the real environment.

## A temporary repository ignores the user's git configuration

- **Rule:** A test that commits in a temporary repository runs `git` with `isolatedGitEnv()`, which sets `GIT_CONFIG_GLOBAL` to `/dev/null` and `GIT_CONFIG_NOSYSTEM`. A test that runs on Windows and sets `GIT_CONFIG_GLOBAL` itself gives `/dev/null` or an empty file, not `os.devNull`.
- **Why:** A developer's hooks and signing settings then cannot change the result. Git for Windows cannot open `os.devNull` (`\\.\nul`) as a config file, so `git init` and `git commit` stop with an error.
- **Guard:** partial: the scan in `tests/unit/ci/isolated-git-env.test.js`, which does not look for `os.devNull`.

## Line ends in a temporary repository

- **Rule:** Start `git` for a temporary repository that commits CRLF fixtures with `isolatedGitEnv()`, or pass `-c core.autocrlf=false` (`tests/unit/ci/list-sb-class-changes.test.js`). When the code under test runs `git` in the repository with the machine's configuration, set `core.autocrlf=false` in the repository itself (`tests/unit/server/server-admin-status-restore.test.js`).
- **Why:** Git for Windows defaults to `core.autocrlf=true`, which strips `\r` from committed blobs and writes CRLF on a checkout or restore when the repository has no `.gitattributes`.
- **Guard:** `tests/unit/ci/isolated-git-env.test.js` (a machine setting of `core.autocrlf=true` does not reach the helper's `git`). The failure of a call without it shows on Windows only.

## A test file leaves the working directory unchanged

- **Rule:** Derive the repository root from the location of the file (`path.dirname(fileURLToPath(import.meta.url))`), never from `process.cwd()`. Capture `process.cwd()` before `process.chdir()` and restore it in a top-level `afterAll()`, or in a `finally` block when every block can be skipped.
- **Why:** Jest never resets the directory between files in a worker, so a leak breaks a later file that reads `process.cwd()`. `afterAll()` does not run when every block is skipped.
- **Guard:** `tests/unit/ci/working-directory-guard.test.js`, `tests/support/util/working-directory-guard.js` (the test runner fails a file that ends in another directory; a `setupFilesAfterEnv` hook cannot, because it runs before the file's own `afterAll()`)

## Paths from `import.meta.url`

- **Rule:** Turn a file URL into a path with `fileURLToPath()`, never with `URL.pathname`.
- **Why:** `pathname` keeps percent escapes such as `%20` for a space, and on Windows it starts with `/D:/…`, so `fs` and the Jest module resolver cannot find the file.
- **Guard:** none: the failure shows on Windows only, or in a checkout whose path has a space.

## Path separators in a test on Windows

- **Rule:** Join the parts of a relative path with forward slashes (`path.relative(...).split(path.sep).join('/')`) before you compare it with a literal, and give bash a forward-slash path where its script globs it.
- **Why:** On Windows `path.relative()` returns backslashes, and a backslash in a bash glob escapes the next character, so the comparison or the glob fails on the Windows job only.
- **Guard:** the Windows unit job (`run-tests-windows` in `.github/workflows/pr-checks.yml`), after the fact; Linux and macOS pass with either form.

## Teardown of a server that a test starts

- **Rule:** Read every response body to its end, and call `server.closeAllConnections()` before `server.close()` in the `finally` block or the `afterEach` hook, as `tests/unit/server/esm-importmap-and-frontend-build.test.js` does.
- **Why:** `server.close()` ends idle connections once. A client socket with an unread body stays busy until the keep-alive timeout, so the test fails with Jest's timeout after every assertion passed.
- **Guard:** none: a test that closes the other way passes on a fast disk and fails now and then.

## Removing a temp folder in a teardown

- **Rule:** Remove a temp folder with `removeTempDir()` (`tests/support/util/remove-temp-dir.js`) when the test started a server, a lock or a background write. A plain `fs.rmSync(directory, { recursive: true, force: true })` does not retry.
- **Why:** Work that is still closing can write into the folder while it is removed, and the remove fails with `ENOTEMPTY`, `EBUSY` or `EPERM` after every assertion passed.
- **Guard:** none: most teardowns still call `fs.rmSync()` without `maxRetries`.

## Storage timers in a temporary data root

- **Rule:** Give a store that a test makes with `storage.init()` or `storage.create()` `expiredInterval: 0`, as `initUserStorage()` in `src/users.js` does, unless the test checks the expiry timer. Await `closeUserStorage(instance)` from `tests/support/util/sillybunny-user-storage.js` before you replace a store, reset its module registry or remove its data root. For `seedAccounts()`, use `closeSeededAccounts()`.
- **Why:** `storage.init()` keeps the replaced store's timers. An expiry scan of a removed folder rejects in the test that runs then.
- **Guard:** partial: `tests/unit/server/sillybunny-user-storage.test.js` checks the helper and `seedAccounts()`, not that each fixture calls them or that a store that a test makes has `expiredInterval: 0`.

## A data root that the conversation routes used

- **Rule:** Call `conversationIndex.close()` before you remove a data root that the conversation routes used (`tests/support/util/user-account-harness.js`). A tree that you hash and restore leaves out only the index's database file and its `-wal` and `-shm` files (`tests/support/util/hostile-file-names-harness.js`).
- **Why:** The index keeps `_cache/conversations.sqlite` open and has no setting that turns it off, and Windows cannot delete an open file. A wider skip hides a hostile write into `_cache`.
- **Guard:** the Windows unit job (`run-tests-windows` in `.github/workflows/pr-checks.yml`), after the fact; Linux and macOS delete an open file without an error.

## Two processes that contend for one lock

- **Rule:** Release the holder when the other process reports `ELOCKED`, not after a fixed time, and let that process wait until the lock file is gone before it tries again. Read a child's output on `close`, not on `exit`.
- **Why:** `lockFileSync()` gives up after a few seconds, and a holder on a slow runner can need longer. Output that comes after `exit` is lost, so the failure shows no reason.
- **Guard:** none: a test that waits a fixed time passes on most runs. The migration test in `tests/unit/conversation/conversation-store-concurrency-hardening.test.js` shows the form.

## Temp folders that a native path must match

- **Rule:** A unit test that compares its temp path with a `realpath`, a `git rev-parse --show-toplevel` result or a `path.resolve` of server output builds the path from `nativeTmpDir()` in `tests/support/util/platform-capabilities.js`, not from `os.tmpdir()`.
- **Why:** On Windows runners `os.tmpdir()` returns an 8.3 short path (`RUNNER~1`), and the native resolution of the same folder differs, so the equality assertion fails.
- **Guard:** none: many unit tests still call `os.tmpdir()` directly, and nothing flags one that compares paths.

## Symlinks in a unit test

- **Rule:** Create a directory link with `createDirectoryLink()`, which falls back to a junction. Run a test of a file symlink only when `canCreateFileSymlinks()` is true, and skip it with a stated reason when it is false.
- **Why:** Unprivileged Windows rejects `symlinkSync` with `EPERM` or `EACCES`, so a test that links directly fails on the Windows job and never reaches its assertion.
- **Guard:** none: no test asserts that a symlink test uses the helpers.

## Fixture names and links in a git test on Windows

- **Rule:** Leave a newline and `<>:"|?*` out of fixture file names on Windows. In a git test, read a committed link from the link or from the plain file that holds its target.
- **Why:** Windows rejects those characters in a name, and Git for Windows writes a link as a plain file when `core.symlinks` is off, so `readlinkSync` fails with `EINVAL`.
- **Guard:** none: Linux and macOS runs pass with either form; only the Windows unit job fails.

## Android update tests and the build versionCode

- **Rule:** An Android unit test never reads the build's `versionCode`. Pin the installed version in set-up with `CoreTestFixtures.pinInstalledVersion(context)` (`INSTALLED_VERSION` is 1), write each other version as a distance from it, or inject `installedVersionCode`. For another installed version, call `pinInstalledVersion(context, version)`.
- **Why:** Robolectric reports the `versionCode` of `android/app-version.properties`, so every bump of it fails tests that assume version 1.
- **Guard:** none: only the tests that use `CoreTestFixtures` follow it, and the Kotlin tests run in no workflow.

## Robolectric SDK jars come from Gradle, not from Robolectric

- **Rule:** The Android unit tests run Robolectric with `robolectric.dependency.dir`, filled by `stageRobolectricAndroidAll` in `android/app/build.gradle.kts`. A test that names a new `@Config(sdk = ...)` level, and a Robolectric upgrade, need the matching `robolectric-android-all-sdkNN` entry in `android/gradle/libs.versions.toml`.
- **Why:** Robolectric's own download runs outside Gradle, without its cache or retries, and a failed download fails whole test classes. A missing jar fails with "Path is not a file".
- **Guard:** none: the unit tests fail on the missing jar, and nothing checks the levels against the catalog ahead of a run.

## Compose clock in Android tests

- **Rule:** With `mainClock.autoAdvance = false`, call `Snapshot.sendApplyNotifications()` after a touch handler writes state.
- **Why:** The state applies only then, and the test reads the old screen.
- **Guard:** none: `HiddenTitleBarTest.kt` follows the rule, and nothing enforces it.
