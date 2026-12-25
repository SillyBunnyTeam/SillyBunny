# SillyBunny Contributing Guide

## Table of Contents

- [Before You Start](#before-you-start)
- [Developer Environment Setup](#developer-environment-setup)
- [Code Rules](#code-rules)
- [Records to Keep Current](#records-to-keep-current)
- [Branches, Commits and PR Titles](#branches-commits-and-pr-titles)
- [Writing a Pull Request](#writing-a-pull-request)
- [Checks Before You Open It](#checks-before-you-open-it)
- [Review and Merge](#review-and-merge)
- [Licence](#licence)

---

## Before You Start

Thank you for wanting to contribute to SillyBunny! We welcome pull requests (PRs) of various kinds, including small fixes.

We liberally use LLMs in this project, and you are welcome to contribute with AI assistance. Follow this guide, and make sure that you understand your code well enough to explain it in your own words. Code quality matters, not the source. The project's [README](/README.md) has our general AI disclaimer.

[docs/PRODUCT.md](PRODUCT.md) states our project's direction. Read it before you plan a large change. For a change to the user interface, please read [docs/DESIGN.md](DESIGN.md) - we are strict with SillyBunny's UI/UX direction, and will reject anything non-compliant.

The sections of this document follow the order of the work. A small fix needs these steps:

1. Set up your machine and your fork (see [Developer Environment Setup](#developer-environment-setup)).
2. Follow the [Code Rules](#code-rules) while you change the code.
3. Name your branch and your PR title as described in [Branches, Commits and PR Titles](#branches-commits-and-pr-titles).
4. Run the checks in [Checks Before You Open It](#checks-before-you-open-it).
5. Open the PR against `staging`, and write its title and description yourself (see [Writing a Pull Request](#writing-a-pull-request)).
6. Wait for review (see [Review and Merge](#review-and-merge)).

Some work has its own document. You only need to read these when relevant:

- **Releases, hotfixes and rollbacks** — [docs/RELEASE-PROCESS.md](RELEASE-PROCESS.md).
- **Upstream sync** — [docs/UPSTREAM-SYNC.md](UPSTREAM-SYNC.md).
- **Installers, launchers, runtimes and updates** — [docs/INSTALLATION.md](INSTALLATION.md).
- **Security** — [docs/SECURITY.md](SECURITY.md). Report a vulnerability privately, never in a PR or an issue.
- **Dialogs, menus and sheets** — [docs/DIALOGS.md](DIALOGS.md).
- **The frontend production build** — [docs/FRONTEND-BUILD.md](FRONTEND-BUILD.md).
- **Features and help topics that users can see** — [docs/LEXICON.md](LEXICON.md).
- **Tests** — [docs/TESTING.md](TESTING.md).

---

## Developer Environment Setup

1. Install the required tools:
   - **git.**
   - **Bun 1.4.5 or later.** Bun is the main runtime.
   - **Node.js 22.13 or later, with npm.** You need it for the `npm` commands below and for Node.js tests. CI runs Node.js 24.
   - **A Chromium, a Firefox and a WebKit browser,** to check your change in each engine.
2. Fork the repository on GitHub, and clone your fork. Create your branch from `staging`.
3. Install the dependencies and prepare the server. Run these three commands in the repository root:

   ```
   npm ci
   npm ci --prefix tests
   npm run init
   ```

4. Start the server with one of these commands. The server listens on `http://127.0.0.1:4444` by default.

   ```
   bun run start
   npm run start:node
   ```

5. To run end-to-end tests, install a Playwright browser. Run `npx playwright install chromium` inside `tests/`.

The launchers (`./start.sh`, `Start.bat` and others) choose a runtime for you. [docs/INSTALLATION.md](INSTALLATION.md) lists every launcher, the runtimes they use, and how to force a specific runtime.

### Android Development

You need these tools only for work in `android/`:

- JDK 21, and the Android SDK and NDK versions that `android/app/build.gradle.kts` sets.
- To build a debug APK, run `./gradlew assembleDebug` inside `android/`. The Gradle wrapper is in the repository.
- To run the smoke test, boot an x86_64 Android emulator. Then run `node tests/android-smoke/run-smoke.js preflight`, and `run` with your APKs. The `AGENTS.md` file lists the flags.

---

## Code Rules

- **Stay close to upstream.** SillyBunny is a fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern). Keep your code as compatible with upstream as you can. This helps keep upstream sync jobs easy, improves backwards compatibility, and reduces code drift.
- **Keep SillyTavern data working.** A user must be able to import SillyTavern settings, characters, chats, presets and extensions, and use them as expected.
- **Keep changes focused.** Prefer larger PRs that address a specific larger feature or issue than multiple smaller ones. We prefer small PRs for fixes and small additions/removals.
- **Use `TODO(copy)` as a placeholder for AI wording.** Do not use AI to write project text that you have not supplied, such as help text, descriptions or documentation, unless you have heavily supervised its output. In HTML, also add `data-sb-copy-placeholder="true"`. Tell us where each placeholder is in the PR description. A PR into `release` fails the "Check Placeholder Copy" check while a placeholder remains in shipped app files, installer scripts, or `README.md` (it does not scan `docs/` or `.github/`).
- **Reuse code and formats.** Write shared logic so that other files can import it. Keep existing IDs, metadata keys, state formats, migration paths and bundled-template update flows. Try not to add a new persistent structure when an existing format fits.
- **Put SillyBunny code in its own files.** Change base SillyTavern code only when you must. UI changes are the exception: markup and styles in an upstream file may change in place. Logic, UI logic too, goes into a SillyBunny module, and the upstream file only calls it.
- **Add new providers in core.** SillyTavern sends new named providers to extensions. We accept them in core, even when upstream will not.
- **Move inline fork code when you change it.** When a PR changes SillyBunny code that sits inside an upstream-origin file, move that code into a SillyBunny module in the same PR. If the move does not fit the PR, name the planned module in the Target seam field of the file's touch-ledger entry.
- **Keep a module deep.** New behaviours should reside in one module with a small set of exports. Other files should call those exports; they do not read or change the module's state.
- **Write only what the change needs.** Add a setting, an option, a fallback or a compatibility path only when the task asks for one.
- **Replace, do not layer.** When new code takes over from old code, remove the old code and its tests in the same PR.
- **Mark every change to an upstream-origin file.** An upstream-origin file is a file that comes from SillyTavern. Do these two things for each change:
  1. Put a comment on the divergence that starts with `SillyBunny:` and gives the reason. Use `// SillyBunny: <why>` in JavaScript, `/* SillyBunny: <why> */` in CSS and `<!-- SillyBunny: <why> -->` in HTML.
  2. Add or update the file's entry in [docs/UPSTREAM-TOUCH-LEDGER.md](UPSTREAM-TOUCH-LEDGER.md), the table of every upstream file we changed. Fill in every field of the entry.
- **Write short code comments.** Write comments in ASD-STE100 Simplified Technical English. A comment explains why complex code does what it does, when the code cannot say it. Do not refer to other parts of the code. Match the file's comment style.
- **Keep Node.js working.** Bun is the main runtime, and Node.js must work too. Do not use a Bun-only API, such as `Bun.file()` or `Bun.serve()`, unless you add a standard Node.js fallback. Test structural changes in both runtimes.
- **Support desktop and mobile.** A new feature must work on both. A UI change must not break the other platform. We support:
  - Safari and iOS Safari 16.4 or later.
  - The current releases of Chromium and Firefox.
- **Check World Info in all modes.** Lorebooks must work in every chat mode, so test a World Info change in each one.
- **Add `-webkit-` companions.** Write a `-webkit-` companion for `backdrop-filter` and `user-select`. Write only the `-webkit-` form of `line-clamp`, `text-size-adjust` and `text-stroke`. Do not remove an existing companion, because tests check some of them.
- **Do not weaken `.npmrc`.** It turns off install scripts, so a package cannot run code when you install it. It makes npm skip package versions that are less than 7 days old. It blocks dependencies from directories, files and git URLs.
- **Do not edit version numbers by hand.** The version is in several files. `npm run version:bump -- X.Y.Z` changes all of them together, and the [release process](RELEASE-PROCESS.md) uses it.
- **Change `default/` with care.** It holds the bundled presets, agents, templates and characters that a new install receives. A change there reaches fresh installs and existing users, so test both.
- **Do not add a ZIP install path.** Installs are git checkouts, Docker, or the Android app. We do not support ZIP installs from v2.0.0.

---

## Records to Keep Current

Note: if you are not a SillyBunny maintainer or running an agent, it is OK to skip these records when you submit a PR. We will check and write them during our review. We will keep them current with every approved PR.

- **Touch ledger.** Update the entry for each upstream-origin file that you change, in the same PR (see Code Rules).
- **Lexicon.** The SillyBunny Lexicon is a bundled lorebook that teaches the bundled assistants how SillyBunny works. When you add, rename, move or remove something that users can see or do, update the Lexicon and its manifest in the same PR. [docs/LEXICON.md](LEXICON.md) gives the steps and the tests.
- **Help handbook.** SillyBunny comes bundled with an in-app Help handbook, which serves as an intermediary way to provide documentation, advice, and knowledge to its users. The Help handbook should include a new topic when introducing a significant new feature, or when editing older topics and their functionality. See [docs/HELP-GUIDE.md](HELP-GUIDE.md) for more information.
- **DeepWiki outline.** `.devin/wiki.json` defines our [DeepWiki](https://deepwiki.com/SillyBunnyTeam/SillyBunny) page integration, including its pages, the files that each page covers, and the SillyBunny-only files whose names do not start with `sillybunny-`. When you add, rename, move or remove a subsystem or a file that it names, or add a file of that last kind, update `.devin/wiki.json` in the same PR. `tests/unit/ci/devin-wiki-config.test.js` automatically checks this.
- **Lessons.** [docs/LESSONS.md](LESSONS.md) is an index of the lessons found in `docs/lessons/`. These lessons state rules about bug classes that new code can potentially repeat. Read the files it names for the paths you change. Add an entry only for such a class, or for a limit that no test can guard. A fix in one place needs a test, not an entry.

---

## Branches, Commits and PR Titles

Start your PR's title with a type from the table, an optional scope in brackets, a colon and a space. For example: `fix(ui): keep the menu open`. The "Validate PR Metadata" check rejects other titles. A `!` before the colon marks a breaking change.

| Type | Use it for |
|---|---|
| `fix` | A bug fix. |
| `hotfix` | A critical fix that ships from `release` before the next release. Maintainers decide each case. |
| `chore` | Maintenance. |
| `feat` | A new feature. |
| `sync` | A sync with upstream SillyTavern. |
| `docs` | New or changed documentation. |
| `refactor` | A code change that neither fixes a bug nor adds a feature. |
| `perf` | A code change that improves performance. |
| `test` | New or corrected tests. |
| `ci` | Changes to CI configuration and workflows, such as GitHub Actions. |
| `build` | Changes to the build system or to dependencies. |
| `style` | Formatting that does not change behaviour, such as whitespace. Use `fix` or `feat` for CSS and UI changes. |
| `revert` | A revert of an earlier change. |

Write your commits in [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/#summary) form: `type(scope): summary`. You can use any type that the specification allows. Mark a breaking change with `!` after the type or scope, or with a `BREAKING CHANGE:` footer. Commits that a sync brings in from upstream SillyTavern are exempt.

Name your branch `<type>/<short-slug>`, with the same types. For example: `fix/group-rename`.

---

## Writing a Pull Request

Write the title and the description yourself, without AI help. The PR template has three headings. Answer each one:

1. **What is this PR's goal?** Write a paragraph.
2. **How is this PR implemented?** Write a paragraph, and include the steps to test it.
3. **Screenshots.** For a change to the user interface, show before and after, on desktop and on mobile.

We ask for a description in your own words for these reasons:

- It shows what you intend, with less room for error than a model's reading of your change.
- It stays short, and it has no extraneous detail.
- It helps us easily identify regressions.
- It shows that you understand your code and intent.

We ask the author to change a description that an LLM wrote. If the author does not change it, we may close the PR.

Maintainers can test your code and change it before they merge. To help us:

- Check the "Allow edits from maintainers" option.
- Open the PR as a draft while you work on it. We assume that a PR that is not a draft is ready to merge.
- Undraft the PR when the work is ready to merge.

---

## Checks Before You Open It

Run these checks on your machine before you open the PR. CI will run them after a new commit. Items 3 to 7 apply only when your change touches that area.

1. Run `npm run lint` in the repository root. If you changed `tests/`, also run `npm run lint` inside `tests/`.
2. Run the unit tests inside `tests/`. To run one file, use `npm run test:unit -- <file>`. Then run `npm run test:unit` for all files.
3. If you changed `public/`, run `npm run check:frontend-budgets` in the repository root. If you changed a stylesheet, run `npm run stamp:css`. It writes the `?v=` cache keys. `sillybunny-theme.css`, `sillybunny-tabs.css` and `sillybunny-settings.css` in `public/css/` are generated: edit the parts in the folder of the same name, and the command writes the sheet. If you changed `src/`, run `npm run check:server-types`.
4. If you changed the backend, the startup or the structure, start the server with both `bun run start` and `npm run start:node`.
5. If you changed the UI, run the affected end-to-end spec with `npm run test:e2e -- <spec>` inside `tests/`. Run the whole spec file, not only the tests whose titles you expect to change. The command starts its own test server. Check desktop and mobile widths, and take before and after screenshots. If you changed colours, check every bundled theme, not only Libadwaita.
6. If you changed a bundled in-chat agent template, run `npm run agents:bump-template-versions`.
7. If you changed an upstream-origin file, add the `SillyBunny:` comment and update the touch ledger.

Do not commit `data/default-user/` or `dist/`. CI fails when git tracks a file under `data/default-user/`. `dist/` is in `.gitignore`.

### CI Checks

CI runs these checks on every PR to `staging`. A PR cannot merge until they pass. GitHub shows each name with a ✅ before it.

| Check | What it does | Run it yourself |
|---|---|---|
| Block tracked default-user state | Fails when git tracks a file under `data/default-user/`. | `git ls-files 'data/default-user/**'` prints nothing. |
| Check ESLint on PR | Lints the root and `tests/`. | `npm run lint` in both. |
| Check Server Types | Fails on a new type error in a server file. | `npm run check:server-types` |
| Run Unit Tests on PR | Checks agent template versions and the coverage baseline, runs the unit tests with coverage, then checks the coverage ratchet. | `npm run test:unit` inside `tests/` |
| Run Unit Tests on Windows | Runs the unit tests on Windows. | The same command, on Windows. |
| Check Frontend Assets | Checks the frontend budgets, then builds the frontend. | `npm run check:frontend-budgets`, `npm run build:frontend` |
| Check Bun Runtime | Installs with Bun, runs three Bun test files and the runtime parity checks. | Item 4 above. |
| Check Node Runtime | Runs the runtime parity checks under Node.js. | Item 4 above. |
| Run E2E Smoke on PR | Runs the Chromium smoke suite. It passes without a run when the PR changes only documentation, Android files, issue templates or unit tests. | `npm run test:e2e:smoke` inside `tests/` |
| Run Chromium E2E on PR | Runs the full Chromium suite in 12 shards when the PR is ready for review. It passes without a run on a draft, and when the PR changes only documentation, Android files, issue templates or unit tests. | `npm run test:e2e` inside `tests/` |
| Validate PR Metadata | Checks the target branch and the title type. | See Branches, Commits and PR Titles, and Review and Merge. |

The coverage ratchet fails when coverage falls below the recorded baseline. A maintainer can allow a lower baseline with the `coverage-baseline-drop` label.

Other workflows start only when your PR changes files that they cover. They are the Docker image smoke, the bootstrap installer smoke (which also starts the Android smoke test), the art derive check and the README mirror check. A merge does not need them to pass, but fix what they report.

A PR of 3,000 changed lines or more gets a size warning. Keep each PR to one subject.

---

## Review and Merge

Open every PR against the `staging` branch. We test changes there before a release. Documentation goes to `staging` like everything else.

Only these branches from this repository can target `release`: `releases/vX.Y.Z`, `hotfix/<name>`, `rollback/vX.Y.Z` and `actions/<name>`. CI enforces this. See [docs/RELEASE-PROCESS.md](RELEASE-PROCESS.md) for more detailed explanations.

Nobody can commit directly to `staging` or `release`. Every change must go through a PR.

Before a PR can merge into `staging`:

- A maintainer who is a code owner must approve it. We need at least one approval.
- You must resolve every review conversation.
- Your branch must be up to date with `staging`.
- The required checks in [CI Checks](#ci-checks) must pass.

A new push dismisses earlier approvals. For upstream syncs, see [docs/UPSTREAM-SYNC.md](UPSTREAM-SYNC.md).

---

## Licence

SillyBunny is free software under the [GNU Affero General Public License version 3](https://www.gnu.org/licenses/agpl-3.0.html) (AGPL-3.0). It comes with NO warranty. Keep to the copyleft terms. You must release any derivative or modification of this program under the same licence.
