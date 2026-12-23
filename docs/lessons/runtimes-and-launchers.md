# Runtimes, launchers and Bun differences

**Read this when you change:** `start.sh`, `Start.bat`, `Start-Node.bat`, `Start-Bun.bat`, `scripts/self-update.sh`, `scripts/self-update.js`, `scripts/install-prerequisites.sh`, `scripts/Install-Prerequisites.ps1`, `src/npm-launcher.js`, `src/server-listen.js`, `src/resumable-generations.js`, `src/file-identity.js`, `src/path-containment.js`, `src/server-plugin-manager.js`, `src/server-plugin-update-helper.js`, `src/server-supervisor.js`, `src/endpoints/server-admin.js`, `src/server-admin-updater.js`, `src/server-admin-auto-stash.js`, `src/import-partial-files.js`, `tests/support/util/runtime-parity-harness.js`, `package.json` (`engines`).

## Launcher twins

- **Rule:** `Start.bat`, `Start-Node.bat` and `start.sh` each hold their own copy of the start, update, install and warm-boot logic. The `.command`, `start-bun.sh`, `start-node.sh` and `start-termux-*.sh` files only set `SILLYBUNNY_USE_*` variables and call another launcher. Change behaviour in all three launchers, not in a wrapper.
- **Why:** A change on one platform alone makes the other platforms start, update or install in a different way.
- **Guard:** partial: `tests/unit/server/cross-platform-launchers.test.js` runs `start.sh` on Linux and the batch files on `win32` (CI job "Run Unit Tests on Windows"); no test compares the three launchers with each other.

## The required Bun version

- **Rule:** Read the Bun version that a launcher installs or checks from `packageManager` in `package.json`. Do not write the number into a launcher or an installer. A launcher installs Bun only when none runs, and it never upgrades or replaces one.
- **Why:** A literal in a launcher goes stale at the next Bun update, and a replaced Bun breaks other projects that share it.
- **Guard:** partial: `tests/unit/server/launcher-bun-version.test.js` (`start.sh` and `install-prerequisites.sh` run on POSIX; `Start.bat` and `Install-Prerequisites.ps1` run on `win32` with stubbed tools); no live network install test runs on Windows.

## Warm-boot stamp inputs

- **Rule:** Put every input that decides whether `dependency-state.js check` or `server-init.js` must run into the boot stamp (`node_modules/.cache/.sillybunny-boot-stamp`) of all three launchers. It holds the runtime, the HEAD commit, config.yaml, `default/config.yaml` and both `mime` copies under `node_modules`.
- **Why:** A missing input skips `init` after a restored config, or skips the dependency check on a half-updated `node_modules`.
- **Guard:** partial: `tests/unit/server/cross-platform-launchers.test.js` (`start.sh`: a config.yaml change and missing `mime` run the steps again; `Start-Node.bat`, `win32` only: missing nested `mime` and a changed `default/config.yaml`); no test changes the root config.yaml for a batch launcher, and a new input has no test.

## Spawning npm on Windows

- **Rule:** Start npm from Node.js code through `getNpmCommand()` in `src/npm-launcher.js`, or `runNpm()` in `scripts/lib/npm-launcher.js`. Do not call `spawn('npm')`. On Windows the helper runs `npm-cli.js` with `node` and passes the arguments without a shell.
- **Why:** Node.js on Windows cannot start `npm.cmd` without a shell, and a shell breaks argument quoting.
- **Guard:** partial: `tests/unit/server/frontend-foundation-launcher.test.js`, `tests/unit/extensions/server-plugin-manager.test.js` and `tests/unit/server/server-admin-update-install.test.js` test the helper and two callers; no test finds a new direct `spawn('npm')`.

## Batch launchers: parentheses and paths

- **Rule:** In a parenthesised `if`, `else` or `for` block of a batch file, escape `)` in `echo` text and in `::` comments (`^)`). Keep every launcher working from a folder with spaces and parentheses, such as `Silly Bunny (test)`.
- **Why:** An unescaped `)` closes the block early and `cmd.exe` stops the launcher with a syntax error.
- **Guard:** partial: `tests/unit/server/start-node-bat-syntax.test.js` (a block linter over `Start-Node.bat`, `Start.bat` and `Start-Bun.bat` only), `tests/unit/server/launcher-path-legs.test.js` (the smoke workflow installs into such a folder).

## Client disconnect under Bun

- **Rule:** SillyBunny supports the Bun version pinned in `package.json` (`packageManager`). Add no code and no test for an older Bun version, such as a socket listener that stands in for a response `close` event.
- **Why:** The pinned Bun raises the response `close` event when the client leaves, so a listener for an older Bun is dead code that no supported runtime exercises.
- **Guard:** none: a rule about what not to add.

## Fetch idle timeout under Bun

- **Rule:** Pass `timeout: 0` in the options of a `node-fetch` call to a provider that can stay silent for minutes, such as long thinking or a slow prompt pass. The Mistral, Cohere, generateContent, Interactions and KoboldCpp generation requests in `src/endpoints/backends/chat-completions.js` do.
- **Why:** Bun ends a fetch with `TimeoutError` after a fixed time without bytes, also in the middle of a stream. Node.js has no such limit.
- **Guard:** partial: `tests/unit/connections/provider-contract-request-timeout.test.js` (Mistral and Cohere, streamed and not), `tests/unit/connections/gemini-interactions.test.js`, `tests/unit/connections/koboldcpp-chat.test.js`; a new provider that can stay silent is not found.

## Stopping a fetch under Bun

- **Rule:** Stop a fetch with `AbortController.abort()`. Cancelling the body reader or leaving a `for await` loop does not close the connection.
- **Why:** `node-fetch` is a shim over the native fetch under Bun, and an endless hostile body stays open upstream.
- **Guard:** partial: `tests/unit/settings/sillybunny-bundled-themes.test.js` (the request signal is aborted after the size cap); it covers one route.

## Child processes that keep the listen port

- **Rule:** Keep `gc.auto=0` and `maintenance.auto=false` in `GIT_OPTIONS` (`src/server-admin-updater.js`), and keep the listen retry window in `src/server-listen.js`, while installs can still run Bun before 1.4.0: `engines.bun` asks for 1.4.5, but the launchers keep the Bun an install already has.
- **Why:** On Windows with those Bun versions, a git process that an update started inherits the listen socket and keeps the port bound after the server exits.
- **Guard:** partial: `tests/unit/server/server-listen.test.js` (retry window; `hasBunSocketInheritBug()`), `tests/unit/server/server-admin-status-restore.test.js` (`GIT_OPTIONS` reach git and git reads them).

## A process tree on Windows

- **Rule:** Wait until `process.kill(pid, 0)` fails for each process of a tree that you ended, with one `taskkill` per tree. Identify a process by its PID and its start time, and do not count a process that is older than its parent as a child.
- **Why:** `taskkill` does not wait, and Windows gives the PID of an ended process, or of an ended parent, to a new process.
- **Guard:** partial: `tests/unit/android/android-smoke-fixtures.test.js`, only the fixture Git server and the fixture launcher.

## Git environment in simple-git

- **Rule:** Every `simpleGit()` call in `src/` takes `...getAndroidAppGitOptions()` from `src/android-app-gate.js`. Write git long options in full (`--depth`, not `--dep`), and pass only `-c` keys that simple-git accepts (`GIT_OPTIONS` sets `gc.auto` and `maintenance.auto`).
- **Why:** simple-git 4 removes inherited `GIT_*` variables that `allowEnvironment` does not name, so the app's git loses its exec path and CA bundle without the options. It also sets `GIT_TEST_DISALLOW_ABBREVIATED_OPTIONS` and refuses unsafe `-c` keys such as `core.sshCommand`.
- **Guard:** partial: `tests/unit/android/android-app-git-environment.test.js` checks ten fixed call sites in and outside the app; a new `simpleGit()` call is not found. `tests/unit/server/server-admin-status-restore.test.js` covers the `-c` keys of `GIT_OPTIONS`.

## A conflicting stash apply resolves in simple-git

- **Rule:** Apply a stash entry by its SHA, not its position. Look for unmerged paths before you report a restore, as `createAutoStash()` in `src/server-admin-auto-stash.js` does. If the apply fails, take it back out of the tree.
- **Why:** On a conflict git exits 1 with output on stdout only, so simple-git resolves, and the tree keeps markers and files that make a later `git stash apply` fail.
- **Guard:** partial: `tests/unit/server/server-admin-auto-stash.test.js` (real git, this one call site); no test finds another unchecked `git.stash()`.

## Runtime parity checks

- **Rule:** Add a check to `tests/support/util/runtime-parity-harness.js` when a server feature can behave differently under Bun and Node.js (request bodies, streaming, cancellation, uploads). Import only `node:*` built-ins there and in `tests/runtime-parity.js`; `verifyCaptionImageDecode()` also imports `src/fetch-patch.js` and `src/transformers.js` lazily. Import no `tests/` package such as `@jest/globals`, which Bun maps to its own test API.
- **Why:** `run-bun-checks` and `run-node-checks` install the root dependencies only, so a package that only `tests/` holds fails both runtime jobs.
- **Guard:** `tests/unit/server/runtime-parity.test.js` (the imports of the two parity files).

## File identity across stat and fstat on Windows

- **Rule:** Compare a path `stat` or `lstat` with a descriptor `fstat` through `sameFileDev()` or `sameFileIdentity()` in `src/file-identity.js`. Do not compare `dev` with `===`.
- **Why:** On Windows with libuv before 1.51 (Node.js 22.13 ships 1.49.2), path stats report `dev` 0, so a direct comparison fails every chat save with `ESTALE` and skips files in backups.
- **Guard:** partial: `tests/unit/server/file-identity.test.js` (helpers, with libuv `1.50.0` and `1.51.0`); no test finds a new raw `dev` comparison.

## Hard links on storage that refuses them

- **Rule:** Publish a new file with `publishNewFile()` (`src/sillybunny-publish-file.js`), or fall back to a copy when `fs.linkSync` fails with `EPERM`, `ENOTSUP`, `EXDEV` or `ENOSYS`, as `HARDLINK_FALLBACK_ERROR_CODES` does in `src/chat-io-fastpath.js`.
- **Why:** exFAT and some Android storage refuse hard links, and a bare `linkSync` then throws and the write fails.
- **Guard:** partial: `tests/unit/data/sillybunny-publish-file.test.js` (the helper); `tests/unit/data/util-durable-write.test.js` (the recovery link of `src/durable-file-write.js`); no test finds a new bare `fs.linkSync`.

## A rename over an existing file on Windows

- **Rule:** Replace an existing file through `withWindowsRenameRetry()` in `src/import-partial-files.js`, and wrap a whole write-file-atomic call in it, as `writeMetadataIndex()` does. Where POSIX modes exist, copy only the old permission bits, as `movePartialFileIntoPlace()` does.
- **Why:** On Windows, an open handle (an unlocked reader, a scanner) blocks a rename for a moment, so a bare `rename()` stops an import or loses a metadata batch; on POSIX, a plain rename drops the old mode.
- **Guard:** partial: `tests/unit/data/users-backup-zip-failures.test.js` (ZIP import, permission bits), `tests/unit/data/image-metadata-windows-retry.test.js` (metadata index), `tests/unit/data/import-partial-files.test.js` (retry limits); no test finds a new bare `rename()` over an existing file.

## Canonical paths on Windows volumes

- **Rule:** Where a throw of `fs.realpathSync.native` would stop start-up or its result decides which directory a path is (plugin identity, journal paths), use `realpathSyncWithFallback()` and `areSameCanonicalPath()` from `src/path-containment.js`. A bare call whose caller degrades safely on the error may stay, as in `src/middleware/frontend-assets.js` and `src/node-compile-cache.js`.
- **Why:** Native realpath throws `EISDIR` on Windows volumes that the Mount Manager does not know (RAM disks, some encrypted mounts), so a bare call stops the server.
- **Guard:** partial: `tests/unit/server/path-containment.test.js`, `tests/unit/extensions/server-plugin-update-helper.test.js`, `tests/unit/server/server-supervisor.test.js` (native realpath that fails with `EISDIR`); no test finds a new bare call.
