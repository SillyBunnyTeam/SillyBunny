# AGENTS.md

Never ignore, delete or rename `AGENTS.md` or the `CLAUDE.md` symlink that points to it.

## Required reading

Read the docs below in full before you start; they change more often than this file. If this file disagrees with a linked doc, the linked doc wins: follow it and report the mismatch to the user.

| When | Read | What it is |
|---|---|---|
| Always | `docs/CONTRIBUTING.md` | Contributing workflow guidance, project priorities, and code styling, design, and etiquette. |
| Always | `docs/PRODUCT.md` | The design direction and featureset for the program, both user-facing and used by agents for a primer on SillyBunny's philosophy. |
| Any UI, CSS, markup or copy-placement change | `docs/DESIGN.md`, `docs/DESIGN.json` | The design direction for SillyBunny's user interface and user experience, and a companion reference for UI parameters. |
| Adding or changing a dialog, menu or sheet | `docs/DIALOGS.md` | How to build dialogs, menus and sheets with the shared components. |
| Changing a feature that has its own design rules | `docs/FEATURE-DESIGN-RULES.md` | Design rules that apply to one feature, kept out of DESIGN.md. |
| Server routes, file or path handling, updater or launchers, secrets, extensions, sanitisation, remote requests | `docs/SECURITY.md` | Security best practices for user safety. |
| Fixing bugs in known hotspots, or any non-trivial change | `docs/LESSONS.md` | Index of the lessons in `docs/lessons/`: bug classes that new code can repeat. Read the files it names for the paths you change. |
| Install, launcher or update flows, or anything else README covers | `README.md` | Primary user-facing documentation for the project description, installation procedure, credits, and so on. |
| Install, launcher or update detail | `docs/INSTALLATION.md` | Technical reference for installing, launching, choosing a runtime and updating. |
| Upstream SillyTavern sync | `docs/UPSTREAM-SYNC.md` | Documentation for sync behaviour. |
| Editing an upstream-origin file | `docs/UPSTREAM-TOUCH-LEDGER.md` | |
| Build, cache or generated-asset changes | `docs/FRONTEND-BUILD.md` | |
| Adding, changing or removing a user-facing feature, setting or Help topic | `docs/LEXICON.md` | How to keep the SillyBunny Lexicon, the assistants' shared lorebook, in step with the program. |
| Release, RC, hotfix, tagging or CI workflow work | `docs/RELEASE-PROCESS.md` | How releases, hotfixes, release candidates and rollbacks are prepared, checked and tagged, and where release notes are written. |

## Hard rules

- Target `staging`. Only `release/vX.Y.Z`, `hotfix/<name>`, `rollback/vX.Y.Z` and `actions/<name>` branches from this repository may target `release`; CI enforces this. → CONTRIBUTING § Review and Merge
- Never commit directly to `staging` or `release`, and never merge your own PR. → CONTRIBUTING § Review and Merge, `docs/RELEASE-PROCESS.md` § Release Branch Rules
- Keep compatibility with upstream SillyTavern data, settings, characters, chats, presets and extensions unless the task explicitly changes it. → CONTRIBUTING § Code Rules
- Preserve existing IDs, metadata keys, state formats, migration paths and bundled-template update flows; reuse existing formats instead of adding persistent schemas. → CONTRIBUTING § Code Rules
- Put SillyBunny behaviour in self-contained files. When an upstream-origin file must change, mark each divergence with `// SillyBunny: <why>` (`/* SillyBunny: <why> */` in CSS, `<!-- SillyBunny: <why> -->` in HTML) and add or update its entry in `docs/UPSTREAM-TOUCH-LEDGER.md`. Fill in every field of the entry, including Divergence reason, Rollback path and Owner; an agent writes them from the change it makes. → CONTRIBUTING § Code Rules
- Bun is the primary runtime, but Node.js parity is required: no Bun-only API without a Node.js fallback. → CONTRIBUTING § Code Rules
- New UI and features must work on desktop and mobile. Baseline: Safari/iOS 16.4+, plus current Chromium and Firefox. Pair `backdrop-filter` and `user-select` with `-webkit-` companions; `line-clamp`, `text-size-adjust` and `text-stroke` are `-webkit-` only. Never remove existing companions; tests assert some of them. → CONTRIBUTING § Code Rules
- Upstream syncs are standalone `sync:` PRs, never mixed with feature or fix work. → `docs/UPSTREAM-SYNC.md`
- Never loosen `.npmrc` (`ignore-scripts`, `min-release-age`, `allow-*=none`) to make an install pass.
- ZIP installs are unsupported from v2.0.0; installs are git checkouts (via the bootstrap installer) or Docker. Never add ZIP code paths.
- Never hand-edit version strings (use `npm run version:bump`), `public/scripts/sillybunny-whats-new.js` (run `npm run release-notes:sync` after an edit of `docs/CHANGELOG.md`), or `.github/readme.md` (run `bash scripts/sync-readme-mirror.sh` after a human edits `README.md`).
- Release work: hotfixes bump the minor version (`vX.Y.Z`; `vX.Y.0` is a major version and `vX.0.0` an overhaul); merge release, back-merge and sync PRs with a merge commit, never a squash; never rewrite `release`, because git installs update fast-forward only; push one tag at a time, never `git push --tags`; workflow changes also need an `actions/*` PR into `release`, because scheduled and `pull_request_target` workflows run from the default branch's copy. → `docs/RELEASE-PROCESS.md`
- The Android APK has its own version in `android/app-version.properties`. Bump `versionCode` when any APK input changes (listed in `android/release/inputs-hash.mjs`). Never set `android/min-app-version` above the `versionCode` shipped in the same release. → `docs/RELEASE-PROCESS.md`

## Commands

- Install: `npm ci` in the root and `npm ci --prefix tests`. `.npmrc` disables install scripts on purpose.
- Start: `bun run start`; force Node.js with `npm run start:node`. Launchers: `./start.sh`, `./start-bun.sh`, `./start-node.sh`.
- Lint: `npm run lint` (autofix: `npm run lint:fix`). `tests/` has its own `npm run lint`.
- Unit tests, from `tests/`: `npm run test:unit -- <file>` for one file, `npm run test:unit` for all.
- E2E tests: run `npm run init`, then from `tests/` run `npm run test:e2e -- <spec>`. Playwright starts one server on a free port with a throwaway data root. To use a server that runs already, set `SILLYBUNNY_TEST_BASE_URL` to its URL; Playwright refuses `http://127.0.0.1:4444` outside CI unless `SILLYBUNNY_ALLOW_MAINTAINER_SERVER=1`.
  - Without a base URL variable, `SILLYBUNNY_TEST_SERVERS=N` starts N servers with throwaway data roots and spreads the workers over them; `SILLYBUNNY_TEST_SERVER_RUNTIME=node` starts them with Node.js instead of Bun. `SILLYBUNNY_TEST_COMPRESSION=1` or `0` turns response compression on or off for any run; by default it is off only for the servers that Playwright starts.
- Frontend: `npm run check:frontend-budgets`; `npm run build:frontend` writes the gitignored `dist/frontend/`.
- Versions: `npm run version:bump -- X.Y.Z`; check with `npm run version:check`.
- After editing an existing in-chat agent template: `npm run agents:bump-template-versions`.
- Android debug build: `cd android && ./gradlew assembleDebug` (needs JDK 21).
- Android smoke: on a booted x86_64 emulator, `node tests/android-smoke/run-smoke.js preflight`, then `run --apk <app> --update-apk <app, versionCode + 1> --test-apk <test>`; build the APKs as `.github/workflows/android-smoke.yml` does.

## Repo map

- `server.js` supervises restarts, then imports `src/server-main.js`; keep its startup-order-sensitive imports intact.
- `public/` is browser code, `src/` is server code, `scripts/` holds maintenance scripts; launchers live in the root. JavaScript is ESM (`"type": "module"`).
- `tests/` is a separate npm package: Jest unit tests and Playwright e2e specs.
- `android/` is a separate Gradle project with a committed wrapper; root npm scripts and ESLint do not cover it.
- `scripts/bootstrap/` installers run before the repository exists, so they must stay self-contained; they ship as release assets.
- Root lint ignores vendored and generated code, including `public/lib/**`, `public/scripts/extensions/quick-image-gen/**`, `public/scripts/extensions/third-party/**`, `data/**`, `cache/**` and `backups/**`; do not reformat them unless the task targets them.
- `default/` contains bundled presets, agents, templates, characters and install-time defaults. Change it deliberately and verify fresh installs and existing users. Bundled in-chat agent templates live in `public/scripts/extensions/in-chat-agents/templates/`.
- Never commit `data/default-user/**` (CI fails) or `dist/`.

## Before you finish

Run what applies, then report what you verified and what you did not. → CONTRIBUTING § Checks Before You Open It

1. `npm run lint`; if you changed `tests/`, also `npm run lint` in `tests/`.
2. In `tests/`: the focused unit test, then the full `npm run test:unit`.
3. Changed `public/`: `npm run check:frontend-budgets`.
4. Backend, startup or structural change: boot with both `bun run start` and `npm run start:node`.
5. UI change: run the affected e2e spec, check desktop and mobile widths, and take before and after screenshots for the PR.
6. Changed an existing in-chat agent template: `npm run agents:bump-template-versions`.
7. Changed an upstream-origin file: `SillyBunny:` marker and ledger entry.
8. Nothing from `data/default-user/**` or `dist/` is staged.
9. List every placeholder you added, with its file and location.
10. Fixed a bug of a class that new code can repeat, or found a limit that no test can guard: add or correct an entry in `docs/lessons/` (rules in `docs/LESSONS.md`). A fix of one place needs a test, not an entry.
11. Added, changed or removed a user-facing feature, setting or Help topic: update the SillyBunny Lexicon and its manifest (`docs/LEXICON.md`).

## Commits, branches and PRs

- Branches: `<type>/<short-slug>`, using the PR title types (for example `fix/group-rename`).
- Commits: Conventional Commits, `type(scope): summary`, with an imperative, lowercase summary. Any type the spec allows; mark breaking changes with `!` or a `BREAKING CHANGE:` footer.
- PR titles: `fix`, `chore`, `feat`, `sync`, `docs`, `hotfix`, `refactor`, `perf`, `test`, `ci`, `build`, `style` or `revert`, with an optional `(scope)`; CI rejects other types.
- You may prepare branches, commits and a ready-to-open PR link. The user writes every PR title and body, without AI assistance.

## Copy and docs

- Never write documentation, changelogs, release notes, PR titles or bodies, marketing copy or other prose that represents the project; ask the user for it.
- When code needs text the user has not supplied, use the placeholder `TODO(copy)`; in markup, also add `data-sb-copy-placeholder="true"`. Report every location.
- `lorum ipsum` marks older placeholders. Leave them for maintainers, never add new ones, and list any you find in your report.
- Comments follow CONTRIBUTING § Code Rules. Never use comments as hidden documentation drafts.
- Every root `*.md` file and everything in `docs/` is human-written, including this file, except `docs/LESSONS.md`, `docs/lessons/`, `docs/UPSTREAM-TOUCH-LEDGER.md`, `docs/DIALOGS.md` and `docs/FEATURE-DESIGN-RULES.md`. Only make mechanical edits there (paths, command names, links, versions) when asked, unless a contributor explicitly authorises or supplies the wording.
- Keep `docs/lessons/` true and small. An entry is a rule, its reason and its guard, for a bug class that new code can repeat or a limit that no test can guard; `docs/LESSONS.md` has the form, the budgets and when to remove an entry. Do not record a single fix, its history, or work that is not done. Record only what you verified in the code and in the guard test.
