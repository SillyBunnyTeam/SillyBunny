# AGENTS.md

Never ignore, delete or rename `AGENTS.md` or `CLAUDE.md`, which imports it with `@AGENTS.md`.

## Required reading

Only read each document that matches your task in full before you start. All documentation found in `docs/` is kept the most up-to-date. If there is a mismatch with our skills or this AGENTS.md file, please report it to the user.

| When | Read |
|---|---|
| Always | `docs/CONTRIBUTING.md` (workflow, code rules, checks) and `docs/PRODUCT.md` (SillyBunny's program direction and its feature philosophy) |
| UI, CSS, markup, copy placement or any text that users see | `docs/DESIGN.md`, `docs/DESIGN.json` |
| A dialog, menu or sheet | `docs/DIALOGS.md` |
| A feature that has its own design rules | `docs/FEATURE-DESIGN-RULES.md` |
| Server routes, file or path handling, updater, launchers, secrets, extensions, sanitisation, remote requests | `docs/SECURITY.md` |
| Any non-trivial change | `docs/LESSONS.md`, then the lesson files it names for any paths you change |
| Writing, running or fixing a test | `docs/TESTING.md` |
| Install, launcher, runtime or update behaviour | `docs/INSTALLATION.md`, and `README.md` when its steps or its feature list change |
| An upstream-origin file | `docs/UPSTREAM-TOUCH-LEDGER.md` |
| An upstream SillyTavern sync | `docs/UPSTREAM-SYNC.md` |
| Build, cache keys or generated assets | `docs/FRONTEND-BUILD.md` |
| A user-facing feature, setting or Help topic | `docs/LEXICON.md` |
| Writing, checking or adding a Help topic | `docs/HELP-GUIDE.md` |
| Release, hotfix, tag, APK version or CI workflow work | `docs/RELEASE-PROCESS.md` |

`https://deepwiki.com/SillyBunnyTeam/SillyBunny` is SillyBunny's AI-generated technical wiki. DeepWiki builds it from `release` at the commit that the page shows as last indexed, so it can be older than `staging`. Use it for orientation only: SillyBunny's code and our `docs/` take priority. Read it through the DeepWiki MCP server at `https://mcp.deepwiki.com/mcp`. `.devin/wiki.json` defines its structure.

## Skills

`.agents/skills/` contains SillyBunny's specialised task skills for agents. Each skill is a short entry point into `docs/` that names the required task, documents and sections, and the execution order. Our documents always take priority over skills. When a skill and a document disagree, follow the document and fix the skill. Agents write these skills, and a maintainer reviews each new or changed skill.

After your required reading, read any skill that matches your task in full before you start:

| When | Skill |
|---|---|
| UI, CSS, markup, dialogs, menus or motion | `.agents/skills/sb-ui/SKILL.md` |
| Any text that users see | `.agents/skills/sb-ui-text/SKILL.md` |
| Writing, running or fixing a test | `.agents/skills/sb-testing/SKILL.md` |
| Conversation mode | `.agents/skills/sb-conversation/SKILL.md` |
| Server routes, storage, accounts or security | `.agents/skills/sb-server/SKILL.md` |
| Prompts, presets, Connection Profiles, model APIs or providers | `.agents/skills/sb-generation/SKILL.md` |
| World Info | `.agents/skills/sb-world-info/SKILL.md` |
| Macros | `.agents/skills/sb-macros/SKILL.md` |
| Slash commands or STscript | `.agents/skills/sb-stscript/SKILL.md` |
| A UI extension or an in-chat agent template | `.agents/skills/sb-writing-extensions/SKILL.md` |
| Install, launcher, runtime, update or dependency work | `.agents/skills/sb-installs/SKILL.md` |
| The Android app or an APK input | `.agents/skills/sb-android/SKILL.md` |
| The records and documents that a change reaches | `.agents/skills/sb-documentation/SKILL.md` |

`.agents/sillytavern-skills/` contains upstream SillyTavern's skills, unchanged, for any shared SillyTavern code. Read one when a SillyBunny skill references it. `docs/` and the SillyBunny skills always take priority over these.

## Hard rules

- Target `staging`. Only `releases/vX.Y.Z`, `hotfix/<name>`, `rollback/vX.Y.Z` and `actions/<name>` branches of this repository target `release`; CI enforces this. Every change goes through a PR that another maintainer merges. → CONTRIBUTING § Review and Merge
- Keep upstream SillyTavern data, settings, characters, chats, presets and extensions working. Keep existing IDs, metadata keys, state formats and migration paths, and reuse a format before you add one. → CONTRIBUTING § Code Rules
- Put SillyBunny behaviour in its own files. Mark each change to an upstream-origin file with a `SillyBunny: <why>` comment, and update its entry in `docs/UPSTREAM-TOUCH-LEDGER.md`, every field.
- Keep a module deep, write only what the change needs, and replace old code instead of layering on it. → CONTRIBUTING § Code Rules
- Everything that runs on Bun also runs on Node.js: a Bun-only API needs a Node.js fallback.
- Every feature works on desktop and mobile: Safari and iOS 16.4 or later, and current Chromium and Firefox. The `-webkit-` rules are in CONTRIBUTING § Code Rules.
- An upstream sync is its own `sync:` PR. → `docs/UPSTREAM-SYNC.md`
- Leave `.npmrc` as strict as it is (`ignore-scripts`, `min-release-age`, `allow-*=none`).
- Installs are git checkouts, Docker, or the Android app. Add no ZIP install path.
- Change these only with their command: version strings (`npm run version:bump`), `public/scripts/sillybunny-whats-new.js` (`npm run release-notes:sync` after an edit of `docs/CHANGELOG.md`), `.github/readme.md` (`bash scripts/sync-readme-mirror.sh` after an edit of `README.md`), the three composed stylesheets (`npm run stamp:css` after an edit of a part).
- Never rewrite `release`, and never squash a release, back-merge or sync PR. A workflow change also needs an `actions/*` PR into `release`, because scheduled and `pull_request_target` workflows run from the default branch. → `docs/RELEASE-PROCESS.md`
- When an APK input changes (`android/release/inputs-hash.mjs` lists them), bump `versionCode` in `android/app-version.properties`. → `docs/RELEASE-PROCESS.md` § Android APK Versions

## Commands

- Install: `npm ci` in the root and `npm ci --prefix tests`. `.npmrc` disables install scripts on purpose.
- Start: `bun run start`; with Node.js, `npm run start:node`. Launchers: `./start.sh`, `./start-bun.sh`, `./start-node.sh`.
- Lint: `npm run lint` (autofix: `npm run lint:fix`). `tests/` has its own `npm run lint`.
- Unit tests, from `tests/`: `npm run test:unit -- <file>` for one file, `npm run test:unit` for all.
- E2E tests: `npm run init` once, then from `tests/` run `npm run test:e2e -- <spec>`. Playwright starts its own server on a free port with a throwaway data root, and refuses `http://127.0.0.1:4444` outside CI. `tests/e2e-servers.js` describes the variables that choose another server, the server count, the runtime and compression.
- Frontend: `npm run check:frontend-budgets`; `npm run build:frontend` writes the gitignored `dist/frontend/`.
- Stylesheets: `public/css/sillybunny-theme.css`, `sillybunny-tabs.css` and `sillybunny-settings.css` are generated from the parts in the folder of the same name (`public/css/sillybunny-tabs/`). Edit a part, then run `npm run stamp:css`: it writes the sheets and the `?v=` keys of every sheet. `npm run stamp:css -- --check` lists stale sheets and keys and changes nothing.
- After a change to an existing in-chat agent template: `npm run agents:bump-template-versions`.
- Android debug build: `cd android && ./gradlew assembleDebug` (needs JDK 21).
- Android smoke: on a booted x86_64 emulator, `node tests/android-smoke/run-smoke.js preflight`, then `run --apk <app> --update-apk <app, versionCode + 1> --test-apk <test>`; build the APKs as `.github/workflows/android-smoke.yml` does.

## Repo map

- `server.js` supervises restarts, then imports `src/server-main.js`; keep the order of its imports.
- `public/` is browser code, `src/` is server code, `scripts/` holds maintenance scripts, and the launchers are in the root. JavaScript is ESM.
- `tests/` is a separate npm package: Jest unit tests and Playwright e2e specs.
- `android/` is a separate Gradle project; root npm scripts and ESLint do not cover it.
- `scripts/bootstrap/` installers run before the repository exists, so they stay self-contained; they ship as release assets.
- Root lint ignores vendored and generated code (`public/lib/**`, `public/scripts/extensions/quick-image-gen/**`, `public/scripts/extensions/third-party/**`, `data/**`, `cache/**`, `backups/**`). Reformat it only when the task targets it.
- `default/` holds the bundled presets, templates, characters and install-time defaults; a change there reaches fresh installs and existing users, so verify both. Bundled in-chat agent templates are in `public/scripts/extensions/in-chat-agents/templates/`.
- `data/default-user/**` and `dist/` stay out of commits; CI fails on the first.

## Before you finish

Run what applies, then report what you verified and what you did not. → CONTRIBUTING § Checks Before You Open It

1. `npm run lint`; if you changed `tests/`, also `npm run lint` in `tests/`.
2. In `tests/`: the focused unit test, then the full `npm run test:unit`.
3. Changed `public/`: `npm run check:frontend-budgets`. Changed a stylesheet: `npm run stamp:css`. Changed `src/`: `npm run check:server-types`.
4. Backend, startup or structural change: boot with both `bun run start` and `npm run start:node`.
5. UI change: run the affected e2e spec, check desktop and mobile widths, and take before and after screenshots for the PR.
6. Changed an existing in-chat agent template: `npm run agents:bump-template-versions`.
7. Changed an upstream-origin file: `SillyBunny:` marker and ledger entry.
8. Nothing from `data/default-user/**` or `dist/` is staged.
9. List every `TODO(copy)` placeholder you added, with its file and location.
10. List every setting, option, fallback and helper that you added and the task did not ask for. Remove it, or say why it stays.
11. Fixed a bug of a class that new code can repeat, or found a limit that no test can guard: add or correct an entry in `docs/lessons/` (rules in `docs/LESSONS.md`). A fix of one place needs a test, not an entry.
12. Added, changed or removed a user-facing feature, setting or Help topic: update the SillyBunny Lexicon and its manifest (`docs/LEXICON.md`).
13. Added, renamed, moved or removed a subsystem or a path that `.devin/wiki.json` names: update the page or note that names it. Added a SillyBunny-only file whose name does not start with `sillybunny-`, in a folder that the File origin notes do not list: add it to those notes. `tests/unit/ci/devin-wiki-config.test.js` checks the paths and DeepWiki's limits.
14. If a new feature is complex enough to warrant its own Help topic in the Help handbook, guide the user into creating a topic for it (`docs/HELP-GUIDE.md`). The Help handbook requires detailed human review and editing as it is user-facing documentation, but you may write the initial draft if requested. Suggest edits to out-of-date information in the handbook where applicable.

## Commits, branches and PRs

- Branches: `<type>/<short-slug>`, with the PR title types (for example `fix/group-rename`).
- Commits: Conventional Commits, `type(scope): summary`, with an imperative, lowercase summary. Mark a breaking change with `!` or a `BREAKING CHANGE:` footer.
- PR titles: `fix`, `chore`, `feat`, `sync`, `docs`, `hotfix`, `refactor`, `perf`, `test`, `ci`, `build`, `style` or `revert`, with an optional `(scope)`; CI rejects other types.
- Prepare the branch, the commits and a ready-to-open PR link. The user writes every PR title and body.

## Copy and docs

- The user writes the project's prose: documentation, changelogs, release notes, PR titles and bodies, and marketing copy. Ask for it.
- Where code needs text that the user has not supplied, put `TODO(copy)`; in markup, also add `data-sb-copy-placeholder="true"`.
- Comments follow CONTRIBUTING § Code Rules, and hold no drafts of documentation.
- Every root `*.md` file and every file in `docs/` except the agent-maintained ones below is human-written, including this file. Agents write `docs/LESSONS.md`, `docs/lessons/`, `docs/UPSTREAM-TOUCH-LEDGER.md`, `docs/DIALOGS.md` and `docs/FEATURE-DESIGN-RULES.md`. In the others, make only mechanical edits (paths, command names, links, versions) unless a maintainer authorises or supplies the wording.
