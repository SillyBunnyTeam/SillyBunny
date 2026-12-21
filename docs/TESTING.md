# SillyBunny Testing Guide

This guide documents our test layout. It also explains how to write tests with our helpers and how to run them, and it details CI's workflow process. [docs/CONTRIBUTING.md](CONTRIBUTING.md#checks-before-you-open-it) lists all the checks that you have to run before you open a PR.

## Table of Contents

- [Kinds of Tests](#kinds-of-tests)
- [Run the Tests](#run-the-tests)
- [Write a Unit Test](#write-a-unit-test)
- [Write a Browser Spec](#write-a-browser-spec)
- [Prove the Test](#prove-the-test)
- [What CI Runs](#what-ci-runs)

---

## Kinds of Tests

`tests/` is its own npm package, with its own `package.json` and ESLint configuration.

| | Unit test | Browser spec |
|---|---|---|
| File | `tests/unit/<area>/<name>.test.js` | `tests/e2e/<area>/<name>.e2e.js` |
| Runs with | Jest, in Node.js, as ES modules | Playwright, against a test server that it starts |
| Use it for | Server code, scripts, and browser modules that a harness can load | Anything that needs the page: the DOM, `script.js`, the app state or the layout |

- The areas are the folders in `tests/unit/` and `tests/e2e/`. `tests/unit/ci/test-layout.test.js` lists them and fails on a file in the wrong place. To add an area, add it to that list.
- `tests/frontend/` is SillyTavern's folder. This folder only holds upstream SillyTavern tests. Put SillyBunny specs in `tests/e2e/<area>/`. `tests/unit/ci/frontend-folder-upstream-only.test.js` will automatically check this.
- `tests/audit/` and `tests/foundation/` have their own Playwright configs, and the default suite does not run them.
- Shared code goes into `tests/support/`: `app/` starts and drives the app, `helpers/` holds browser helpers, `util/` holds unit harnesses, and `fixtures/` holds data.

---

## Run the Tests

Run these commands inside `tests/`:

| To run | Command |
|---|---|
| One unit test file | `npm run test:unit -- <file>` |
| All unit tests | `npm run test:unit` |
| One spec file | `npm run test:e2e -- <spec>` |
| The smoke suite | `npm run test:e2e:smoke` |
| The WebKit or Firefox suite | `npm run test:e2e:webkit`, `npm run test:e2e:firefox` |
| The `tests/` lint | `npm run lint` |

Before the first browser run, run `npm run init` in the repository root, and `npx playwright install chromium` inside `tests/`. Install `webkit` or `firefox` in the same way before you run their suites.

By default, Playwright starts its own test server on a free port, with a throwaway data root, so it does not touch your own data. A base URL variable (`SILLYBUNNY_TEST_BASE_URL`, `ST_BASE_URL` or `PLAYWRIGHT_BASE_URL`) makes it use a server that runs already. `SILLYBUNNY_TEST_SERVERS=0` without a base URL points it at `http://127.0.0.1:4444`, SillyBunny's default address, where your own server may run. Outside CI, Playwright refuses that address unless you set `SILLYBUNNY_ALLOW_MAINTAINER_SERVER=1`. `tests/e2e-servers.js` describes these variables and the ones that choose the number of servers, the runtime and compression.

Run the whole spec file relevant to what you changed, not only the tests whose titles you expect to change.

---

## Write a Unit Test

- Put a new test in `tests/unit/<area>/`, beside the area's other tests.
- Test what a caller sees: the returned value, the saved file, a route's response. [Testing: unit harnesses, module mocks and jsdom](lessons/testing-unit-harnesses.md) explains why a test reads behaviour through a harness and not the source text.
- Load a browser module through a harness in `tests/support/util/`. `script-harness.js` loads `public/script.js`, and a `<module>-module-harness.js` file loads one module and replaces its imports.
- Where a harness exists, test a server route without starting a server. `character-router-harness.js` serves the character routes for one user in a temporary folder. `mock-server.js` stands in for a provider.
- Replace only what is outside the code under test: the network, the clock, the disk. Do not replace the code that you test with a mock.
- Use a temporary folder for files, and remove it when the test ends.
- Use fake timers, or wait for a condition. Do not wait for real time.

---

## Write a Browser Spec

- Put the spec in `tests/e2e/<area>/`.
- Start the app with `bootApp(page, options)` from `tests/support/app/boot.js`. It loads the page and returns when the page takes input. Its JSDoc lists every option.
- `bootApp()` needs `writes`, and it has no default:
  - `'stubbed'` answers every request that writes settings, chats, characters, presets, secrets or agents, and sends none of them to the server. Use it for a spec that changes something.
  - `'real'` lets writes reach the worker's account, for a spec that must reload what it saved. The saves stay in the account for that worker's next specs. `tests/support/app/account.js` restores only the settings that decide how the app behaves.
- `bootApp()` closes the Welcome dialog, or answers it on a first run. Give `firstRun: 'show'` only to a spec that tests Welcome.
- A spec that loads the page itself keeps Welcome closed with the helpers in `tests/support/helpers/welcome-dialog.js`. `testSetup` in `tests/frontend/` calls `keepWelcomeClosed()` for SillyTavern's specs.
- Open a shell page with `openPage(page, id)` from `tests/support/app/open.js`.
- Several specs share one server and one account per worker. Read [Testing: state that specs share through one server](lessons/testing-shared-server-state.md) before you let a spec save anything.
- Check a UI change at a desktop width and at a phone width.

[docs/LESSONS.md](LESSONS.md#when-you-write-or-change-a-test) names the lesson files for each of our helpers. Read the files for the helpers that you use.

---

## Prove the Test

A test for a bug fix must fail without the fix. Run it once on the old code, see it fail, then run it on your change and see it pass. Say in the PR that you did this.

When a test fails before your change as well, or you could not run a test, say so in the PR.

---

## What CI Runs

`.github/workflows/pr-checks.yml` runs the checks on every PR to `staging`. [CI Checks](CONTRIBUTING.md#ci-checks) lists most of them. These facts apply to tests:

- **Unit tests** run on Linux with coverage, then the coverage ratchet runs. They also run on Windows.
- **The smoke suite** runs in Chromium on every PR, unless the PR changes only documentation, Android files, issue templates or unit tests.
- **The full Chromium suite** runs in 12 shards on a PR to `staging` that is ready for review. It does not run on a draft, or on a PR that changes only documentation, Android files, issue templates or unit tests. The required check "Run Chromium E2E on PR" fails when a shard fails.
- **`.github/workflows/release-e2e.yml`** runs the full suite on a PR to `release`.
- **The WebKit and Firefox suites** run in `.github/workflows/nightly.yml`. CI does not run them on a PR. Run the WebKit or Firefox suite yourself when browser engines may treat your change differently.
