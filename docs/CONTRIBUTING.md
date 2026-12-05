# SILLYBUNNY CONTRIBUTING

> [!NOTE]
> ### AI Disclaimer (Vibe Coding)
> LLMs are liberally used in this project to implement changes to the codebase. You are more than welcome to submit a PR with AI-assistance, as long as it aligns with the following contribution guidelines and you understand the implications of the code being submitted in your own words.

## Before You Start

Thanks for wanting to contribute to SillyBunny! We are more than happy to accept PR submissions. Before submitting a pull request, please keep the following project goals and best practices in mind:

<!-- PROPOSED CUT: the goals leave CONTRIBUTING: PRODUCT is the single home (decision-log.md Q6; contributor-docs-facts.md § 4, row lines 11–19); line 13 "summarise PRODUCT.md and README.md" is wrong: PRODUCT has no goals list (contributor-docs-facts.md § 1, line 13); line 15 contradicts PRODUCT.md and DESIGN.md, which cite the GNOME HIG only (contributor-docs-facts.md § 1, line 15; § 7). The block keeps its old "####" heading -->
#### Project Goals

The following goals summarise `PRODUCT.md` and `README.md`; `PRODUCT.md` is authoritative for SillyBunny's direction. `DESIGN.md` details the graphical user interface's direction.

1) **Simple by default; powerful when needed.** Directly inspired by KDE Plasma's main driving philosophy and GNOME's Libadwaita HIG visuals, SillyBunny is aimed to be simple to understand and intuitive to use by default, with most of the complex settings hidden away from the default workspace. Sane defaults are implemented while all the extra complexity is hidden behind the shell. Our graphical shell best embodies this philosophy.
2) **A focus on roleplay and storytelling.** SillyBunny has a more opinionated purpose compared to upstream SillyTavern. Our goals align closely with the creative writing scene for models, and the general direction of the fork is aimed for that use case. We facilitate this with pre-bundled tutorials/add-ons/presets designed to get you started with LLM creative writing in fun ways.
3) **Modernised features.** We aim to implement new features that can greatly take advantage of modern models and their strong, agentic capabilities while leveraging upstream SillyTavern's ecosystem. If it's an idea that helps people interact with models in creative and interesting ways, it can be considered.
4) **Better performance & UX.** SillyBunny uses a Bun runtime to increase general performance and startup times, while optimising for lower power devices like smartphones. Node.js is supported as a compatibility fallback. The user experience is heavily centred on maintaining focus on the main chat window while tucking away settings until they're actually required. Mobile development gets equal attention to desktop development, so the program remains easy to use regardless of your platform of choice.
5) **Compatibility**. We remain as closely backwards compatible with upstream SillyTavern as possible. This facilitates easy synchronising with upstream. We aim to not remove any pre-existing features, unless replacing with a direct alternative. The backend is already very solid, so primary work is done in the frontend space. In addition, we aim to make all our new features compatible with models of all sizes, not just the frontier, SOTA ones.
<!-- /PROPOSED CUT -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 4 (one sentence that names docs/PRODUCT.md as the statement of direction; DESIGN.md for UI work); decision-log.md Q6, Q22 -->

---

## Setting Up

<!-- PROPOSED CUT: stale: "matching CI behaviour" is wrong, CI uses Node 24 and 22.13 is the floor for the node:sqlite caches (contributor-docs-facts.md § 1, line 151) -->
1. Required software: git and Bun (≥ 1.3.14) for normal local development. Node.js (≥ 22.13) and npm are also required when testing Node.js compatibility or matching CI behaviour.
<!-- /PROPOSED CUT -->

<!-- PROPOSED CUT: not needed to open a PR: editor suggestion (contributor-docs-facts.md § 4, row 152) -->
2. An IDE or editor of your choice. Visual Studio Code is a safe default.
<!-- /PROPOSED CUT -->

3. A Chromium, Gecko (Firefox), and WebKit browser for compatibility checks.
4. For the Android app in `android/`: JDK 21, plus the Android SDK and NDK versions pinned in `android/app/build.gradle.kts`. The Gradle wrapper is committed, so run `./gradlew` from `android/`.

Native Termux contributors should use `bash start-termux-node.sh` for Node.js + npm unless specifically testing Bun behaviour; use `bash start-termux-bun.sh` when checking Bun-specific behaviour.

- **Build the APK locally:** Install JDK 21 along with the Android SDK and NDK versions listed in `android/app/build.gradle.kts`. The Gradle wrapper is already included in the repo, so run `./gradlew assembleDebug` from inside the `android/` folder.
- **Run the smoke test locally:** Boot an x86_64 Android emulator, then run `node tests/android-smoke/run-smoke.js` (`preflight`, then `run` against the built test APKs). Full setup and flag details are in `AGENTS.md`.

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.1 (root npm ci and npm run init) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.4 and § 1 line 151 (which runtime a launcher picks, start.sh:86-99; the Node.js 22.13 floor) -->

<!-- PROPOSED CUT: not needed to open a PR: generic git steps (contributor-docs-facts.md § 4, row 160–167) -->
1. Register a GitHub account.
2. Fork this repository under your account.
3. Clone the fork onto your machine.
4. Open the cloned repository in the code editor.
5. Create a git branch (recommended), review the [git book](https://git-scm.com/book/en/v2/Getting-Started-About-Version-Control) if you haven't.
6. Make your changes and test them locally.
7. Commit the changes and push the branch to the remote repo.
8. Go to GitHub, and open a pull request, targeting the appropriate upstream branch.
<!-- /PROPOSED CUT -->

---

## Code Rules

- SillyBunny is a successive fork of [SillyTavern](https://github.com/SillyTavern/SillyTavern). Sustainability to upstream is critical: keep SillyBunny's general code compatibility as close to upstream as possible.
- Backwards compatibility with SillyTavern is a key design goal of the project. A user should be able to open SillyBunny, import their pre-existing SillyTavern settings, and feel right at home with SillyTavern's pre-existing featureset.
- A solution to a problem should not have any excess overreach. Use small, focused PRs to address bug fixes. A new feature or design decision should be delegated to one larger PR for easier tracking and development.
- Prefer reusable logic that other files can easily import, whenever that logic applies in multiple locations. Reuse existing metadata/state formats where possible instead of inventing new persistent structures.
- SillyBunny exclusive changes should be self-contained in their own files where possible. With the exception of UI modifications, try to minimise actual changes to base SillyTavern code unless it is completely necessary.
- Code comments should be explicit and direct in ASD-STE100 Simplified Technical English - verbose comments are difficult to read and are heavily discouraged. Comments are only necessary to help explain the *why* of complex logic in isolation that the code cannot explain alone. Comments should not reference other parts of the code. Match the existing comment style of the file you're working on.
- When modifying base SillyTavern files, leave clear inline comments indicating where and why SillyBunny code diverges from upstream. This aids maintainers during future upstream merge conflict resolutions. Start these comments with `SillyBunny:` (`// SillyBunny: <why>` in JavaScript, `/* SillyBunny: <why> */` in CSS, `<!-- SillyBunny: <why> -->` in HTML), and add or update the file's entry in `docs/upstream-touch-ledger.md`.
- While Bun is the default runtime, Node.js backwards compatibility is required. Do not use Bun-exclusive APIs (such as Bun.file() or Bun.serve()) unless a standard Node.js fallback is included. Test all structural changes in both runtime environments.
- Make sure new features work elegantly with parity on both mobile and desktop environments. SillyBunny must support Chromium, Gecko, and WebKit browsers: Safari and iOS Safari 16.4 or later, plus the current and previous releases of Chromium and Firefox. UI changes should not break the other platform - this is very important!

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.6 (.npmrc hardening, .npmrc:1-5; AGENTS.md says allow-*=none but .npmrc:6-8 has allow-remote commented out) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.7 (never hand-edit version strings) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.11 (TODO(copy) and data-sb-copy-placeholder="true") -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.12 (the default/ change rule) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.5 (ZIP installs are unsupported; git or Docker only) -->

---

## Records to Keep Current

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.8 (the touch ledger field rule) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.9 (Lexicon upkeep, docs/LEXICON.md) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 3.10 (LESSONS upkeep) -->

---

## Branches, Commits and PR Titles

Pull requests should use the following [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/#summary) PR prefixes before the title, with an optional scope such as `fix(ui):`:
- `fix` - a direct bug fix.
- `hotfix` - a critical fix that must ship from `release` ahead of the next release. Hotfixes are on a per-case basis, and can be merged as an exception to favour speed over thoroughness by maintainers/code owners.
- `chore` - a simple maintenance change.
- `feat` - a new feature implementation.
- `sync` - synchronising with upstream.
- `docs` - new documentation or modifications to documentation.
- `refactor` - a code change that neither fixes a bug nor adds a feature.
- `perf` - a code change that improves performance.
- `test` - new tests or corrections to existing tests.
- `ci` - changes to CI configuration and workflows, such as GitHub Actions.
- `build` - changes to the build system or dependencies.
- `style` - code formatting changes that do not change behaviour, such as whitespace or semicolons. Use `fix` or `feat` for CSS and UI changes.
- `revert` - reverts an earlier change.

Commits follow Conventional Commits as well: `type(scope): summary`, using any type the specification allows (for example `refactor`, `perf`, `test`, `ci`, `build`, `revert`). Mark breaking changes with `!` after the type or scope, or with a `BREAKING CHANGE:` footer. Upstream SillyTavern commits brought in by a sync are exempt.

Name branches `<type>/<short-slug>` with the same types (for example `fix/group-rename`). Pull requests into `release` must come from `release/vX.Y.Z`, `hotfix/<name>`, `rollback/vX.Y.Z` or `actions/<name>` branches in this repository.

---

## Writing the Pull Request

When submitting a PR, follow this template:
- Write a paragraph denoting what the PR wants to achieve.
- Write a paragraph denoting how the PR achieves its goal.
- Include steps that designate how to use the feature, so it's easier for us to test.
- Include before and after screenshots for both desktop and mobile when making changes to the user interface.

All PRs must have their descriptions *manually* written, without AI assistance. Any PR that has an LLM genned description will be asked to change to a manual description, or be closed. This is to ensure the following:
1) Better describes the actual intention behind a PR, instead of having a model interpret it, leaving less room for error.
2) Reduces model verbosity that clutters up PR tracking and introduces completely unnecessary information.
3) Makes it easier to backtrack on a PR and pinpoint exactly what causes a regression.
4) Ensures PRs and their code are understood by submitters, regardless of AI assistance.

Project maintainers will test and can change your code before merging. To keep our workflow smooth, please ensure the following:
- The "Allow edits from maintainers" option is checked.
- That you submit your PR as a draft if it is currently being worked on. Otherwise, we will assume it is ready to merge.
- Undraft your PR when it is actually ready to be merged.

---

## Checks Before You Open It

Run the checks that CI runs, plus the ones that apply to your change:

- `npm run lint` in the repository root. If you changed `tests/`, also run `npm run lint` inside `tests/`.
- `npm run test:unit` inside `tests/` (run `npm ci` there first).

<!-- PROPOSED CUT: stale: CI runs the budgets on every PR (contributor-docs-facts.md § 1, line 103; pr-checks.yml:239-240) -->
- `npm run check:frontend-budgets` if you changed anything in `public/`.
<!-- /PROPOSED CUT -->

- For backend, startup, or structural changes, boot with both `bun run start` and `npm run start:node`.
- For UI changes, run the affected end-to-end spec (`npm run test:e2e -- <spec>` inside `tests/`, which starts its own test server), check desktop and mobile widths, and take before and after screenshots.
- If you changed an existing bundled in-chat agent template, run `npm run agents:bump-template-versions`.
- If you changed an upstream SillyTavern file, mark the divergence with a `SillyBunny:` comment and update `docs/upstream-touch-ledger.md`.
- Never commit `data/default-user/` or `dist/`.

<!-- facts: contributor-docs-facts.md § 1 (line 108: "Never commit data/default-user/ or dist/" is partly enforced; CI blocks data/default-user only, /dist is in .gitignore) -->

TODO(copy)
<!-- facts: contributor-docs-facts.md § 2 (CI jobs with no line here: server typecheck, coverage ratchet and its coverage-baseline-drop label, Windows tests, Bun-only tests and runtime parity, Node parity, build:frontend, smoke e2e on every code PR, the 3,000-line PR warning); § 3.2, 3.13, 3.14, 3.15; one unit test file: npm run test:unit -- <file> -->

---

## Review and Merge

Always create pull requests using the `staging` branch; 99% of contributions should go there. This way, we can ensure stability before a proper release version.

Documentation goes to `staging` like everything else.

TODO(copy)
<!-- facts: contributor-docs-facts.md § 4 (short form of the release-branch sources, :37-41, and the maintainer review rule, :45); § 1 (verified: review rule); AGENTS.md "Hard rules" point here for target branch, no direct commits, no self-merge -->

[docs/RELEASE-PROCESS.md](RELEASE-PROCESS.md)

[docs/UPSTREAM-SYNC.md](UPSTREAM-SYNC.md)

<!-- MOVED TO docs/RELEASE-PROCESS.md (Release Branch Rules: "You can still send a pull request for `release`…" and "**Maintainers: Never commit directly…**") -->

<!-- MOVED TO docs/RELEASE-PROCESS.md (Release Cadence and Version Numbers: "We prefer release synchronisations…") -->

<!-- MOVED TO docs/RELEASE-PROCESS.md (Release Notes: "If you're helping ship a SillyBunny release…") -->

<!-- MOVED TO docs/RELEASE-PROCESS.md (Preparing a Release, Hotfixes, Release Candidates: "1. A maintainer runs the **Prepare Release** workflow…") -->

<!-- MOVED TO docs/RELEASE-PROCESS.md (Android APK Versions: "**Android APK:**…", "- **Keep versions and runtime pins in sync:**…", "- **Source archives and GPL/LGPL rules:**…") -->

<!-- MOVED TO docs/UPSTREAM-SYNC.md (Upstream sync: "When upstream SillyTavern publishes a new release tag:" and its nine bullets) -->

---

## Licence

This program is licensed as free software under the [AGPL 3.0](https://www.gnu.org/licenses/agpl-3.0.html). This implies NO warranty, and due diligence to maintain adherence to the copyleft structure of the license. Any derivatives or modifications of this program must be released under the same license.
