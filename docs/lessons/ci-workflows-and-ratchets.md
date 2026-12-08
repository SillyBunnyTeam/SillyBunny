# CI workflows and ratchets

**Read this when you change:** `.github/workflows/*.yml`, `.github/pr-auto-comments.yml`, `.github/pr-auto-labels-by-branch.yml`, `tests/*workflow*.test.js`, `scripts/check-server-typecheck.js`, `scripts/server-typecheck-baseline.json`, `tsconfig.server.json`, `jsconfig.json`, `tests/jest.config.json`.

## Which copy of a workflow runs

- **Rule:** A `pull_request` workflow runs from the PR's merge ref, so a PR into `release` uses the `release` copy unless it changes the file. A `push` workflow runs from the pushed commit, a `workflow_dispatch` workflow from the chosen branch. A reusable workflow that a scheduled caller names by local path reaches `release` with its callers.
- **Why:** A caller on `release` fails to find a callee that is only on `staging`.
- **Guard:** partial: `tests/nightly-workflow.test.js` (a called local workflow exists on the checked-out branch, not on `release`)

## Required checks

- **Rule:** A required job keeps its `name`, sits in a workflow with no `paths` filter, and has `if: always()`. A gathering job (`run-release-e2e`) fails unless `needs.<job>.result` is `success`. A path-filtered workflow cannot be required: skip steps inside the job instead (`scope` of `run-e2e-smoke`).
- **Why:** A renamed or skipped job leaves the check without a report, and every PR stays blocked.
- **Guard:** partial: `tests/pr-checks-workflow.test.js` (five jobs), `tests/release-workflows.test.js` (`Run Chromium E2E suite`; the exact name of `✅ Check What's New`); no test names `✅ Validate PR Metadata` or the other jobs of `.github/workflows/release-checks.yml`.

## Events that `GITHUB_TOKEN` causes

- **Rule:** A job that opens a PR or pushes a branch uses the token of `actions/create-github-app-token` (`vars.ST_BOT_CLIENT_ID`, `secrets.ST_BOT_PRIVATE_KEY`) for the checkout and for `gh`. It never uses `github.token` for this.
- **Why:** GitHub starts no workflow for an event that `GITHUB_TOKEN` causes, except `workflow_dispatch` and `repository_dispatch`. The PR then gets none of the checks that `staging` requires.
- **Guard:** partial: `tests/android-runtime-workflow.test.js` (the `update-lock` job only); no test checks the token of `.github/workflows/post-release.yml`, `.github/workflows/prepare-release.yml` or `.github/workflows/sync-quick-image-gen.yml`.

## Checkout ref from an expression

- **Rule:** In a scheduled or dispatched workflow that runs `npm ci` and tests, no checkout `ref` contains `${{ }}`. Check out `refs/heads/staging`, then pin a 40-hex SHA that `git merge-base --is-ancestor` finds in that history. Set `persist-credentials: false` on every checkout.
- **Why:** These runs share the default branch's cache scope, so a chosen ref can poison caches (CodeQL `actions/cache-poisoning/poisonable-step`).
- **Guard:** partial: `tests/nightly-workflow.test.js` (`.github/workflows/nightly.yml` and `.github/workflows/e2e-chromium-shards.yml` only); other workflows are not read.

## Steps that must report after a cancel

- **Rule:** A diagnostics upload runs on `failure() || cancelled()`. A flaky-test report step runs on `always()` and never fails the job. A Playwright step runs under `timeout --signal=SIGINT` at least 10 minutes below the job's `timeout-minutes`.
- **Why:** A job-level timeout cancels the job, so a plain `failure()` step never runs, and Playwright writes no report.
- **Guard:** partial: `tests/pr-checks-workflow.test.js`, `tests/nightly-workflow.test.js`, `tests/report-playwright-flaky.test.js`; a new job has no guard until its test is added.

## One pin for each action

- **Rule:** Pin every action to a full commit SHA, with a version comment, and to the same SHA in every workflow. After a merge of `staging`, search `.github/workflows/` for a second SHA of one action.
- **Why:** A merge can leave one action under two pins without a conflict, and the older pin keeps an old action version in one workflow.
- **Guard:** partial: `tests/android-runtime-workflow.test.js` (`.github/workflows/android-runtime.yml` against the others), `tests/docker-smoke.test.js` (`.github/workflows/docker-smoke.yml` against two files); each workflow test checks the SHA form only.

## Playwright version and runner image

- **Rule:** Playwright jobs pin `ubuntu-24.04`, not `ubuntu-latest`. After a bump of `@playwright/test` in `tests/package.json`, run `npx playwright install chromium` in `tests/`, because each version expects its own browser build.
- **Why:** A Playwright release can refuse to install a browser on a newer runner image, and a local run with the old browser build fails to launch.
- **Guard:** partial: `tests/pr-checks-workflow.test.js` (`run-e2e-smoke`), `tests/android-smoke-workflow.test.js`; the nightly and shard jobs pin the image with no test.

## The server typecheck uses its own config

- **Rule:** Run `npm run check:server-types` (`tsconfig.server.json`), not `tsc -p jsconfig.json`. A failing check prints the refresh command, and `--allow-increase` for a moved file.
- **Why:** `jsconfig.json` has no `include`, so `tsc` on it reads `tests/` and `scripts/` too, which the ratchet does not count.
- **Guard:** partial: `tests/server-typecheck-ratchet.test.js` (the options and scope of `tsconfig.server.json`; the npm script and the `✅ Check Server Types` job); nothing stops a run of `jsconfig.json`.

## Jest roots and ignore patterns

- **Rule:** Keep `rootDir: ".."` and the four `roots` in `tests/jest.config.json`. Add a `public/` folder that holds user data or third-party code to `testPathIgnorePatterns` and `modulePathIgnorePatterns`.
- **Why:** Without `rootDir: ".."`, V8 coverage omits files outside `tests/`. Because `roots` includes `public`, a `tests/` folder inside a data folder is collected as test code.
- **Guard:** none: no test reads `tests/jest.config.json` for these keys.
