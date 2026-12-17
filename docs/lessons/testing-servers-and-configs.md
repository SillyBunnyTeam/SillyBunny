# Testing: managed servers, configs and budgets

**Read this when you change:** `tests/e2e-servers.js`, `tests/e2e-servers-prime.js`, `tests/playwright.config.js`, `tests/playwright.smoke.config.js`, `tests/playwright.webkit.config.js`, `tests/playwright.firefox.config.js`, `tests/support/helpers/matrix.js`, `tests/support/helpers/shared-page.js`, `tests/support/helpers/surfaces/fixtures.js`, `tests/e2e/settings/frontend-performance.e2e.js`, `tests/support/helpers/runtime-budget.js`, `tests/support/helpers/require-metric.js`.

## A context that a spec builds itself needs the worker's storage state

- **Rule:** A spec or helper that calls `browser.newContext()` or `playwrightRequest.newContext()` passes the worker's `storageState` (`SILLYBUNNY_TEST_STORAGE_STATE`, or `workerInfo.project.use.storageState`), as `tests/support/helpers/shared-page.js` and `seedServer()` in `tests/support/helpers/surfaces/fixtures.js` do.
- **Why:** A managed server has user accounts on, so a context without the worker's cookies lands on `/login` and every wait times out.
- **Guard:** none: the spec fails at its first wait. `tests/e2e/ci/e2e-servers.e2e.js` checks the server and account of each worker, not the contexts that a spec makes.

## A new subset config sets its own projects

- **Rule:** A Playwright config that spreads `baseConfig` sets `projects` itself: explicit projects as in `tests/playwright.smoke.config.js`, or `getBrowserProjects(browser)` for a browser. A non-Chromium config also sets `timeout: 60_000`.
- **Why:** Inherited `sequential` and `parallel` projects of `e2e-servers.js` carry their own `testMatch` and pull in specs outside the subset. Slower boots then pass the 30 s default.
- **Guard:** partial: `tests/unit/ci/e2e-smoke-config.test.js` (`smoke config uses Chromium…`, `every config that spreads the base blocks service workers…`) covers the existing configs, not a new one.

## `sizeFreeTest` or `test`

- **Rule:** Register a test of state, text, focus, roles or requests with `sizeFreeTest` (from `sizeFreeTestFor()` in `tests/support/helpers/matrix.js`). Register a test of a rect, computed layout, sheet or art scale with plain `test`. When unsure, use `test`.
- **Why:** `sizeFreeTest` in the wrong place hides a layout failure at every size that a `SB_QUICK_MATRIX=1` run skips. CI runs the full matrix, so run it once before you hand a change over.
- **Guard:** partial: `tests/unit/ci/e2e-matrix-helper.test.js` covers what the stand-in registers, not which function a spec picks.

## One server serves one main thread

- **Rule:** Give a start-up wait an explicit timeout (`bootApp({ timeout })` or a `timeout` on a `#preloader` check), and set a test timeout on a long boot journey. Leave the worker and server counts to `e2e`.
- **Why:** All workers share one server, so app start slows as workers rise. A check on the 5 s `expect` default passes at 4 workers and fails at 8 or more.
- **Guard:** none: `getDefaultWorkers()` caps one server at 16 workers (`tests/unit/ci/e2e-servers.test.js`), and a slow host still shows the failure.

## Test output goes under `testInfo.outputPath()`

- **Rule:** Write screenshots, JSON and other files that a spec produces to `testInfo.outputPath(name)`, as `tests/support/helpers/button-state-review.js` does. Never write to a fixed folder in a home or temporary directory.
- **Why:** A recursive `mkdir` under a home folder that does not exist throws `EACCES`, so the spec fails on every other machine.
- **Guard:** partial: `tests/eslint-support-guards.cjs` (GUARD-7 refuses a string that starts with `/tmp/` in a spec or a helper); a path built from `os.tmpdir()` or from a home folder is not found.

## Removing `serial` mode can expose a test that never ran

- **Rule:** When a change removes `test.describe.configure({ mode: 'serial' })` and a test then fails, run that test alone on the old tree with only it selected before you call the failure a regression.
- **Why:** Serial mode skips the rest of its group after a failure, so a test behind it may have been failing for a long time without a report.
- **Guard:** none: a procedure.

## A byte budget needs compressed responses

- **Rule:** A spec that asserts a byte budget on `transferSize` asks for compressed responses itself with `test.use({ extraHTTPHeaders: { 'Accept-Encoding': 'gzip, deflate, br' } })`, whatever the config or runner sends.
- **Why:** The servers that the config starts send uncompressed responses by default, so the uncompressed size of the same page fails a budget that is set for compressed responses.
- **Guard:** `tests/e2e/settings/frontend-performance.e2e.js` is the pattern; no check finds a new spec that lacks it.

## A new start-up import changes the request count

- **Rule:** When a change adds a file under `public/scripts/` that a start-up module imports, run `tests/e2e/settings/frontend-performance.e2e.js` against `STARTUP_RESOURCE_LIMIT`. Raise the limit only for a request that you add on purpose.
- **Why:** The limit sits a few requests above a repeat start. Modules that merge unmeasured make the next branch fail on a count that it did not change.
- **Guard:** partial: `tests/e2e/settings/frontend-performance.e2e.js` fails on growth, but only when someone runs it.

## A runtime budget must fail on the defect that it guards

- **Rule:** Run a new runtime budget against a build that has the defect and one that does not. Take app functions from the app context (`getContext().updateReasoningUI`), not `window`, and throw when a fixture node is missing. Read each metric with `requireMetric()`.
- **Why:** A budget that the defective build also passes proves nothing. A counter that the browser does not report reads as `0` and passes every upper bound.
- **Guard:** partial: `tests/support/helpers/require-metric.js` throws on a missing value. Nothing checks a new budget against a defective build.

## Idle checks run in a phone context

- **Rule:** Run the idle check behind Settings with `isMobile`, `hasTouch` and a device scale factor, start its sample after `waitForPageQuiet()` (`scripts/measure-frontend-performance.js`), and keep `test.use({ trace: 'off' })` in the file.
- **Why:** A desktop context does not start the Home hero art motion that Settings must pause. A fixed wait measures work that the app starts after it is ready. Trace snapshots add layouts to the sample.
- **Guard:** `tests/e2e/settings/frontend-performance.e2e.js` (the phone context; `trace: 'off'`) hold the setup. No test fails when a later edit removes either.

## A spec shares the account of its worker with the specs that run after it

- **Rule:** A spec that makes a card or a chat through a real write deletes it in `afterEach`. A spec that reads the account forces its read (`sb:chat-list-mutated` makes the chat pickers read their list again).
- **Why:** One account serves a worker's specs in the order of their paths, so a moved spec puts a leftover in front of a spec that read a clean account.
- **Guard:** partial: `tests/e2e/extensions/expressions-settings.e2e.js` deletes its cards; nothing finds a spec that leaves a record.
