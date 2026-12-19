# CI workflows and ratchets

**Read this when you change:** `.github/workflows/*.yml`, `.github/pr-auto-comments.yml`, `.github/pr-auto-labels-by-branch.yml`, `tests/unit/*/*workflow*.test.js`, `scripts/check-server-typecheck.js`, `scripts/server-typecheck-baseline.json`, `tsconfig.server.json`, `jsconfig.json`, `tests/jest.config.json`, any file that SillyTavern has (`docs/UPSTREAM-TOUCH-LEDGER.md`), `tests/support/fixtures/upstream-marker-baseline.json`.

## Which copy of a workflow runs

- **Rule:** A `pull_request` workflow runs from the PR's merge ref, so a PR into `release` uses the `release` copy unless it changes the file. A `push` workflow runs from the pushed commit, a `workflow_dispatch` workflow from the chosen branch. A reusable workflow that a scheduled caller names by local path reaches `release` with its callers.
- **Why:** A caller on `release` fails to find a callee that is only on `staging`.
- **Guard:** partial: `tests/unit/ci/nightly-workflow.test.js` (a called local workflow exists on the checked-out branch, not on `release`), `tests/unit/ci/workflows-common.test.js` (the inputs of every local call)

## Required checks

- **Rule:** A required job keeps its `name`, sits in a workflow with no `paths` filter, and has `if: always()`. A gathering job (`run-release-e2e`, `run-chromium-e2e`) fails unless `needs.<job>.result` is `success`. A path-filtered workflow cannot be required: skip steps inside the job instead (`scope` of `run-e2e-smoke`), and read a draft state through the API.
- **Why:** A renamed or skipped job leaves the check without a report, and every PR stays blocked.
- **Guard:** partial: `tests/unit/ci/pr-checks-workflow.test.js` (the Chromium E2E scope and gate), `tests/unit/ci/release-workflows.test.js`, `tests/unit/ci/workflows-common.test.js` (names, `if: always()` of `pr-checks.yml`, no path filter). Which checks are required is set in GitHub, not in the repository.

## Events that `GITHUB_TOKEN` causes

- **Rule:** A job that opens a PR or pushes a branch uses the token of `actions/create-github-app-token` (`vars.ST_BOT_CLIENT_ID`, `secrets.ST_BOT_PRIVATE_KEY`) for the checkout and for `gh`. It never uses `github.token` for this.
- **Why:** GitHub starts no workflow for an event that `GITHUB_TOKEN` causes, except `workflow_dispatch` and `repository_dispatch`. The PR then gets none of the checks that `staging` requires.
- **Guard:** `tests/unit/ci/workflows-common.test.js` (every job of every workflow that pushes or opens a PR).

## Checkout ref from an expression

- **Rule:** In a job that runs `npm ci` or `bun install`, no checkout `ref` contains `${{ }}`, except the ones that `EXPRESSION_REF_EXCEPTIONS` names with a reason. Otherwise check out `refs/heads/staging` and pin a SHA that `git merge-base --is-ancestor` finds in it. Set `persist-credentials: false`.
- **Why:** Scheduled, dispatched and called runs share the default branch's cache scope, so a chosen ref can poison it (CodeQL `actions/cache-poisoning/poisonable-step`).
- **Guard:** partial: `tests/unit/ci/workflows-common.test.js` (every job that runs `npm ci` or `bun install`), `tests/unit/ci/nightly-workflow.test.js`.

## Steps that must report after a cancel

- **Rule:** A diagnostics upload runs on `failure() || cancelled()`. A flaky-test report step runs on `always()` and never fails the job. A Playwright step runs under `timeout --signal=SIGINT` at least 10 minutes below the job's `timeout-minutes`.
- **Why:** A job-level timeout cancels the job, so a plain `failure()` step never runs, and Playwright writes no report.
- **Guard:** partial: `tests/unit/ci/pr-checks-workflow.test.js`, `tests/unit/ci/nightly-workflow.test.js`, `tests/unit/ci/report-playwright-flaky.test.js`; a new job has no guard until its test is added.

## One pin for each action

- **Rule:** Pin every action to a full commit SHA, with a version comment, and to the same SHA in every workflow. After a merge of `staging`, search `.github/workflows/` for a second SHA of one action.
- **Why:** A merge can leave one action under two pins without a conflict, and the older pin keeps an old action version in one workflow.
- **Guard:** partial: `tests/unit/ci/workflows-common.test.js` (every `uses:` of every workflow is a full SHA, and no action has two).

## Playwright version and runner image

- **Rule:** Playwright jobs pin `ubuntu-24.04`, not `ubuntu-latest`. After a bump of `@playwright/test` in `tests/package.json`, run `npx playwright install chromium` in `tests/`, because each version expects its own browser build.
- **Why:** A Playwright release can refuse to install a browser on a newer runner image, and a local run with the old browser build fails to launch.
- **Guard:** partial: `tests/unit/ci/workflows-common.test.js` (every job with a Playwright step).

## The server typecheck uses its own config

- **Rule:** Run `npm run check:server-types` (`tsconfig.server.json`), not `tsc -p jsconfig.json`. A failing check prints the refresh command, and `--allow-increase` for a moved file.
- **Why:** `jsconfig.json` has no `include`, so `tsc` on it reads `tests/` and `scripts/` too, which the ratchet does not count.
- **Guard:** partial: `tests/unit/ci/server-typecheck-ratchet.test.js` (the options and scope of `tsconfig.server.json`; the npm script and the `✅ Check Server Types` job); nothing stops a run of `jsconfig.json`.

## Jest roots and ignore patterns

- **Rule:** Keep `rootDir: ".."` and the four `roots` in `tests/jest.config.json`. Add a `public/` folder that holds user data or third-party code to `testPathIgnorePatterns` and `modulePathIgnorePatterns`.
- **Why:** Without `rootDir: ".."`, V8 coverage omits files outside `tests/`. Because `roots` includes `public`, a `tests/` folder inside a data folder is collected as test code.
- **Guard:** `tests/unit/ci/jest-config.test.js` (`rootDir`, the four `roots`, and both ignore lists against third-party and data folders). A change that stops Jest from starting is caught by the suite itself.

## Changed blocks of a file that SillyTavern has

- **Rule:** Put a `SillyBunny:` comment in or just above each changed block of such a file; changes up to six unchanged lines apart are one block. The baseline only shrinks: add no entry; rebuild it only after a sync. Find blocks with `blocksOfFile`, not `git diff`.
- **Why:** A sync keeps only a divergence a person can find. Git aligns the same texts differently between git versions, so its keys failed the nightly.
- **Guard:** partial: `tests/unit/ci/upstream-markers.test.js` (needs the full history in CI); JSON and Markdown files are exempt, and nothing checks the ledger entry.
