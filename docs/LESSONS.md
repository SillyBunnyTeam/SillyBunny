# SillyBunny Lessons

This file is the index of the lessons in `docs/lessons/`. A lesson is a rule about a class of bug that new code can repeat, or about a limit that no test can guard. Find the files for the paths you change in the tables below, and read only those files.

## What Goes Into a Lesson

Add an entry only when all of these are true:

- New code in another place can make the same mistake, or nothing can test the rule.
- No project document and no comment at the place already states the rule.
- You verified the rule in the code, and you read the body of the test you name as its guard.

Do not add these:

- **A fix of one place that a test guards** — the test is the guard. Write the test.
- **History** — the story of a fix, commit hashes, pull request numbers, dates and measurements. Git keeps them.
- **Work that is not done** — an untested path or a known defect goes into an issue, not into a lesson.

## Form of an Entry

```
## <The bug class, as a short noun phrase>

- **Rule:** <what must stay true, or what to do, in one or two sentences>
- **Why:** <what breaks otherwise, in one sentence>
- **Guard:** `tests/path.test.js` | partial: `tests/path.test.js`, <what it does not cover> | none: <why nothing guards it>
```

Each file starts with its title and a line `**Read this when you change:**` that lists the paths the file covers. A file of traps in writing tests is named `testing-<topic>.md`.

## Budgets

- A file holds at most 2,000 words.
- An entry holds at most 110 words. Rule and Why together hold at most 70.
- A Guard line names at most three tests, without line numbers.

`tests/unit/ci/lessons-format.test.js` checks the form, the budgets, that every path an entry names exists, and that this index lists every file. When a file is full, merge two entries or remove one before you add another.

## When to Remove an Entry

- Its guard test now covers the rule fully, and the rule concerns one place.
- The code it names is gone, or the code no longer behaves as the entry says.
- A project document now states the rule.

## Find the Lessons for Your Change

| If you change | Read |
|---|---|
| `src/endpoints/**`, `src/route-errors.js`, `src/endpoints/data-maid.js`, `src/middleware/validateFileName.js` | [Server routes: input, paths, errors, limits and scans](lessons/route-input-errors-and-scans.md) |
| `src/endpoints/characters.js`, `src/external-media-import.js`, `src/png/extract.js`, `src/jimp-safe.js`, `src/provider-image-download.js`, `src/provider-url-validation.js` | [Untrusted files, image bytes and URLs on the server](lessons/untrusted-files-and-urls.md) |
| Any code that puts model, card, provider or imported text into the page: `public/scripts/**` | [Untrusted text in the page](lessons/untrusted-text-in-the-page.md) |
| `src/file-stamp.js`, `src/chat-file-lock.js`, `src/chat-backup-store.js`, `src/file-lock.js`, `src/sidecar-json-store.js`, `src/sqlite-cache.js`, `src/character-index.js`, `src/conversation-index.js`, `src/endpoints/thumbnails.js`, `src/conversation-store.js`, `src/endpoints/chats.js` | [File caches, derived indexes and locks](lessons/file-caches-and-locks.md) |
| `src/middleware/sessionAuth.js`, `src/users.js`, `src/private-request-filter.js`, `public/scripts/card-script-runtime.js`, `public/scripts/secrets.js`, `public/scripts/csrf-token-refresh.js`, `public/scripts/sillybunny-signed-out.js` | [Accounts, security boundaries and credentials](lessons/security-accounts-and-credentials.md) |
| `src/endpoints/groups.js`, `public/scripts/sillybunny-retired-keys.js`, `public/scripts/sillybunny-folders.js`, `public/scripts/sillybunny-roleplay-drafts.js`, `public/scripts/sillybunny-roleplay-draft-store.js`, `public/scripts/power-user.js`, `public/scripts/personas.js`, `public/scripts/sillybunny-conversation/personas.js`, `public/scripts/world-info.js`, `public/scripts/world-info-character-book.js` | [Settings, stored keys and boot-time state](lessons/settings-and-stored-state.md) |
| `default/**`, `src/endpoints/content-manager.js`, `src/sillybunny-managed-content.js`, `scripts/build-managed-manifest.js` | [Bundled content, managed versions and themes](lessons/bundled-content-and-themes.md) |
| `src/endpoints/backends/**`, `public/scripts/textgen-settings.js`, `public/scripts/sillybunny-server-keys.js`, `public/scripts/sillybunny-request-errors.js`, `src/util.js`, `src/outbound-keep-alive.js`, `src/request-proxy.js`, `src/private-request-filter.js` | [Provider connections and requests](lessons/provider-connections.md) |
| `public/scripts/sillybunny-tabs.js`, `public/scripts/sillybunny-settings-content.js`, `public/scripts/sillybunny-settings-search.js` | [Settings pages and sidebar search](lessons/settings-pages-and-search.md)<br>[Start-up requests and lazy loading](lessons/startup-and-lazy-loading.md)<br>[Mobile viewport, touch and side panels](lessons/mobile-viewport-and-side-panels.md) |
| `public/scripts/sillybunny-settings-presentation.js`, `public/scripts/sillybunny-appearance.js`, `public/scripts/group-chats.js`, `public/scripts/sillybunny-editor/select-row.js`, `public/scripts/sillybunny-preset-autosave.js`, `public/scripts/extensions/**` | [Adapters for upstream controls and extensions](lessons/upstream-adapters-and-extensions.md)<br>[Label, copy and button-form checks](lessons/copy-and-label-checks.md) |
| `public/css/**`, `public/style.css` | [CSS specificity, cascade and upstream rules](lessons/css-specificity-and-cascade.md)<br>[CSS focus rings, forced colours and tokens](lessons/css-focus-rings-and-tokens.md)<br>[UI hot paths, long lists and containment](lessons/ui-performance.md) |
| `public/scripts/sillybunny-home/footer-fit.js`, `public/scripts/sillybunny-editor/list-header.js`, `public/scripts/sillybunny-prompt-editor.js` | [Bars and fit decisions](lessons/bars-and-fit-decisions.md) |
| `public/scripts/sillybunny-home/**`, `public/css/sillybunny-home.css`, `public/scripts/sillybunny-splash.js`, `public/scripts/sillybunny-login-art.js` | [Home page and art in the app](lessons/home-and-art-in-the-app.md) |
| `public/scripts/sillybunny-toast-form.js`, `public/scripts/sillybunny-toast-motion.js`, `public/scripts/sillybunny-toast-notification.js`, `public/scripts/sillybunny-toast-placement.js`, `public/scripts/sillybunny-notification-centre.js`, `public/scripts/sillybunny-notification-storage.js`, `public/scripts/sillybunny-notification-kept.js`, `public/scripts/sillybunny-notification-swipe.js`, `src/sillybunny-notifications.js`, any toastr call | [Toasts and in-app notifications](lessons/toasts-and-notifications.md) |
| Any visible label or caption, `public/locales/*.json`, an accessible name or a row role | [Label, copy and button-form checks](lessons/copy-and-label-checks.md)<br>[Accessible names, roles and descriptions](lessons/accessible-names-and-roles.md) |
| `public/scripts/sillybunny-editor/dialog.js`, `public/scripts/popup.js`, `public/css/sillybunny-windows.css` | [Dialog frame, Popup adapters, pages and Windows](lessons/dialogs-frame-pages-and-windows.md) |
| `public/scripts/sillybunny-action-menu.js`, `public/scripts/sillybunny-editor/picker.js`, `public/scripts/sillybunny-world-info-filter-names.js`, `public/scripts/sillybunny-editor/sheet-gestures.js`, `public/scripts/sillybunny-sheet.js`, `public/scripts/sillybunny-message-actions.js`, `public/scripts/sillybunny-notification-centre.js`, a menu that opens on a key | [Menus, popovers and pickers](lessons/menus-and-pickers.md) |
| `public/scripts/sillybunny-editor/reorder-menu.js`, `public/scripts/sillybunny-editor/rows.js`, `public/scripts/sillybunny-editor/list-rows.js`, `public/scripts/sillybunny-editor/list-focus.js`, `public/scripts/sillybunny-editor/list-header.js`, `public/scripts/sillybunny-editor/list-show-more.js`, `public/scripts/sillybunny-editor/selection-mode.js`, `public/scripts/sillybunny-character-list.js`, `public/scripts/sillybunny-world-info-editor.js`, `public/scripts/sillybunny-world-info-entry.js`, `public/scripts/sillybunny-prompt-editor.js` | [Lists, row handlers and editors](lessons/lists-and-editors.md) |
| `src/generation-commit.js`, `public/scripts/server-generations.js`, `public/scripts/sillybunny-temporary-chat*.js`, `public/scripts/sillybunny-chat-history-selection.js`, `src/endpoints/chats.js`, `src/chat-backup-store.js`, `src/chat-save-comparison.js`, `src/chat-io-fastpath.js`, code in an extension that writes the result of a request into a chat | [Chat saves, temporary chats and server-written replies](lessons/chat-saves-and-server-replies.md) |
| `src/prompt-caching.js`, `public/scripts/openai.js`, `public/scripts/tokenizers.js`, `src/endpoints/tokenizers.js`, `public/scripts/macros/**`, `public/scripts/slash-commands/**`, `tests/support/fixtures/golden-prompts/` | [Prompt assembly, macros and prompt caching](lessons/prompt-macros-and-caching.md) |
| `public/scripts/chat-render-lifecycle/scroll-state.js`, `public/scripts/chat-reload-guard.js`, `public/script.js` (`Generate()`, `generateRaw()`), `public/scripts/group-chats.js`, `public/scripts/generation-response-length-overrides.js` | [Generation events, response length and streaming](lessons/generation-and-streaming.md) |
| `public/scripts/sillybunny-conversation/conversation-data.js`, `auto-engine.js`, `reply-finalizer.js` in the same folder | [Conversation data in the browser and background work](lessons/conversation-data-and-background-work.md) |
| `src/conversation-*.js`, `src/endpoints/sillybunny-conversation.js`, `src/endpoints/data-maid.js`, `public/scripts/sillybunny-conversation/legacy-import.js`, `public/scripts/sillybunny-conversation/constants.js`, `public/scripts/sillybunny-conversation/context.js`, `public/scripts/sillybunny-conversation/conversation-data-browser.js` | [Conversation storage on the server](lessons/conversation-server-storage.md) |
| `public/scripts/sillybunny-conversation/details/**` | [Conversation details window](lessons/conversation-details-window.md) |
| `public/scripts/sillybunny-conversation/conversation-list-view.js`, `message-menu.js`, `timeline-render.js`, `composer-draft.js` in the same folder | [Conversation list, timeline and composer](lessons/conversation-list-timeline-and-composer.md) |
| `public/scripts/viewport-coordinator.js`, `public/css/sillybunny-mobile-shell.css`, `public/css/sillybunny-tabs/`, `public/css/sillybunny-conversation.css`, `public/scripts/sillybunny-editor/touch-focus.js`, `public/scripts/sillybunny-swipe-back.js`, `public/scripts/sillybunny-editor/side-panel.js`, `public/scripts/sillybunny-editor/adapters/utility-dialogs.js` | [Mobile viewport, touch and side panels](lessons/mobile-viewport-and-side-panels.md) |
| `public/sw.js`, `public/index.html` (`?v=` keys), `public/css/**` (a changed sheet), `scripts/stamp-css-cache-keys.js`, `scripts/compose-stylesheets.js`, `src/middleware/response-compression.js`, `src/server-boot-marker.js` | [Cache keys and static serving](lessons/cache-keys-and-static-serving.md) |
| A new start-up import, a name read from `import()`, `public/scripts/deferred-module.js`, `public/scripts/sillybunny-conversation/lazy-parts.js` | [Start-up requests and lazy loading](lessons/startup-and-lazy-loading.md) |
| `public/scripts/performance-loader.js`, `public/scripts/dynamic-styles.js`, `public/scripts/sillybunny-editor/list-shell.js` | [Stylesheet loading](lessons/stylesheet-loading.md) |
| `public/scripts/sillybunny-editor/list-shell.js`, `public/scripts/sillybunny-message-actions.js` | [UI hot paths, long lists and containment](lessons/ui-performance.md) |
| `start.sh`, `Start.bat`, `scripts/install-prerequisites.sh`, `scripts/Install-Prerequisites.ps1`, `src/npm-launcher.js`, `src/server-listen.js`, `src/file-identity.js`, `src/path-containment.js`, `src/server-plugin-manager.js`, `src/server-plugin-update-helper.js`, `src/server-supervisor.js` | [Runtimes, launchers and Bun differences](lessons/runtimes-and-launchers.md) |
| `package.json`, `bun.lock`, `.npmrc`, `start.sh`, `android/runtime.lock`, `android/runtime/**`, `android/app/src/main/**` | [Dependencies, lock files and Android packaging](lessons/dependencies-and-android-packaging.md) |
| `.github/workflows/*.yml`, `tsconfig.server.json`, `tests/jest.config.json`, any file that SillyTavern has | [CI workflows and ratchets](lessons/ci-workflows-and-ratchets.md) |
| `assets-src/art/**`, `scripts/art/**`, `default/content/sillybunny-managed.json` | [Derived art files](lessons/art-pipeline.md) |

## When You Write or Change a Test

| If you | Read |
|---|---|
| Start servers, pick a config, use the size matrix or a performance budget: `tests/e2e-servers.js`, `tests/playwright*.config.js`, `tests/support/helpers/matrix.js` | [Testing: managed servers, configs and budgets](lessons/testing-servers-and-configs.md) |
| Stub or save settings, chats, a Welcome flag or the data root: `tests/support/app/boot.js`, `tests/support/app/writes.js`, `tests/support/app/account.js`, `tests/support/helpers/maintainer-server.js`, `tests/support/helpers/saves-in-page.js` | [Testing: state that specs share through one server](lessons/testing-shared-server-state.md) |
| Wait, poll, use timers, the Playwright clock or animation: `tests/support/app/boot.js`, `tests/support/app/open.js`, `tests/support/helpers/settled-read.js`, `tests/support/helpers/page-clock.js` | [Testing: waits, timers, clocks and animation](lessons/testing-waiting-and-timing.md) |
| Run in WebKit or Firefox, emulate a phone, a keyboard or forced colours: `tests/support/helpers/browser-neutral.js`, `tests/support/engines.js`, `tests/e2e/mobile/mobile-*.e2e.js` | [Testing: engine differences, mobile and what emulation cannot show](lessons/testing-engines-mobile-and-emulation.md) |
| Write a locator, a `page.route()` stub or an assertion on a record: `tests/support/helpers/action-sheet.js`, `tests/support/helpers/route-fetch.js`, `tests/support/helpers/toasts.js` | [Testing: locators, routes and asserted values](lessons/testing-locators-and-routes.md) |
| Test a browser module with Jest, a module mock, jsdom or a VM context: `tests/support/util/script-harness.js`, `tests/support/util/tabs-harness.js` | [Testing: unit harnesses, module mocks and jsdom](lessons/testing-unit-harnesses.md) |
| Test a server route, a file cache, git, a started server, seeded accounts or a node-persist store, two processes on one lock, Windows or Android: `tests/support/util/character-router-harness.js`, `tests/support/util/platform-capabilities.js`, `tests/support/util/sillybunny-user-storage.js` | [Testing: server routes, files, processes and platforms](lessons/testing-server-units-and-platforms.md) |
| Add an audit surface, change a baseline or a parity rule: `tests/audit/**`, `tests/support/helpers/surfaces/**`, `tests/support/fixtures/axe-baseline.json`, `tests/support/helpers/parity/**` | [Testing: audit specs, the surface registry and accessibility probes](lessons/testing-audit-specs.md)<br>[Testing: audit baselines, ratchets and parity rules](lessons/testing-audit-baselines.md) |
| Test Conversation mode: `tests/support/helpers/conversation-seed.js`, `tests/e2e/conversation/conversation-startup.e2e.js` | [Testing Conversation mode](lessons/testing-conversation-mode.md) |
| Test a dialog, a toast, a page slide or a reduced-motion rule: `tests/support/helpers/dialog-pages.js`, `tests/e2e/home/welcome-transitions.e2e.js` | [Testing: dialogs, motion and notifications](lessons/testing-dialogs-and-motion.md) |
| Test Home, chat layout, pictures or art: `tests/e2e/home/home-layout.e2e.js`, `tests/e2e/art/art-*.e2e.js` | [Testing: layout, art, Home and chat specs](lessons/testing-layout-art-and-chat-specs.md) |
| Test a label or a button form: `tests/support/helpers/capitalisation.js`, `tests/support/helpers/button-forms.js` | [Label, copy and button-form checks](lessons/copy-and-label-checks.md) |

## All Files

- [Server routes: input, paths, errors, limits and scans](lessons/route-input-errors-and-scans.md) (16): request fields, paths, response types, route errors, limits, Data Maid scans
- [Untrusted files, image bytes and URLs on the server](lessons/untrusted-files-and-urls.md) (8): upload bytes, image decode, URLs from imports and providers
- [Untrusted text in the page](lessons/untrusted-text-in-the-page.md) (6): text, CSS and URLs from untrusted sources
- [File caches, derived indexes and locks](lessons/file-caches-and-locks.md) (13): stat stamps, change times, file locks, derived indexes, thumbnails
- [Chat saves, temporary chats and server-written replies](lessons/chat-saves-and-server-replies.md) (10): chat saves, opening a character, runs over several chats, results that arrive late, work that has not ended, backup pruning, temporary chats, server-written replies
- [Conversation storage on the server](lessons/conversation-server-storage.md) (9): conversation files, ids, migration and settings
- [Accounts, security boundaries and credentials](lessons/security-accounts-and-credentials.md) (11): addresses, passwords, CSRF tokens, sandbox, secrets
- [Settings, stored keys and boot-time state](lessons/settings-and-stored-state.md) (11): migration markers, retired keys, boot-time state, saved arrays, lorebook card records, one normaliser per stored value, drafts kept for a reload, text that code puts in the composer, state stored under the name of a chat
- [Bundled content, managed versions and themes](lessons/bundled-content-and-themes.md) (9): seeding, managed versions, theme revisions, default config lists, Lexicon
- [Prompt assembly, macros and prompt caching](lessons/prompt-macros-and-caching.md) (8): golden prompts, cache markers, token estimates, macros, parser errors
- [Provider connections and requests](lessons/provider-connections.md) (14): status checks, provider errors, reasoning effort, parameter exclusions, keep-alive, proxy idle timeout, context maximum, key and URL pairs, requests without a key ID, typed server addresses
- [Generation events, response length and streaming](lessons/generation-and-streaming.md) (11): dry runs, response length, streamed blocks, auto-continue, busy token, a run that waits for a command or a listener, `CHAT_CHANGED` while a reply goes on, Send before the run has ended, scroll flags and listener order
- [Runtimes, launchers and Bun differences](lessons/runtimes-and-launchers.md) (17): launchers, Bun and Node.js differences, Windows files and processes, stash pop
- [Dependencies, lock files and Android packaging](lessons/dependencies-and-android-packaging.md) (14): lock files, version floors, Termux pins, Bun in the APK, WebKit source fetch, runtime switch, user paths in the app
- [CI workflows and ratchets](lessons/ci-workflows-and-ratchets.md) (10): workflow copies, required checks, pins, typecheck ratchet, markers on upstream files
- [Cache keys and static serving](lessons/cache-keys-and-static-serving.md) (8): module URLs, stylesheet keys, service worker cache key, static cache, boot scans
- [Start-up requests and lazy loading](lessons/startup-and-lazy-loading.md) (16): start-up imports, lazy modules, names read from `import()`, held pages
- [Stylesheet loading](lessons/stylesheet-loading.md) (10): deferred sheets, panel sheets, `media`, when a sheet is in effect, fonts, focus into the held settings body, a style read right after a control is shown
- [UI hot paths, long lists and containment](lessons/ui-performance.md) (18): layout reads, pollers, `:has()`, long lists, containment, animated size containers
- [CSS specificity, cascade and upstream rules](lessons/css-specificity-and-cascade.md) (22): specificity, `[hidden]`, upstream rules, imported sheets, quote marks, dead rules, text-shadow resets, adopted `small` text, classes of message HTML, a scrollbar in a rounded corner
- [CSS focus rings, forced colours and tokens](lessons/css-focus-rings-and-tokens.md) (13): focus rings, forced colours, row tokens, theme focus shadows
- [Bars and fit decisions](lessons/bars-and-fit-decisions.md) (8): measuring fit, folded forms, top bar controls
- [Mobile viewport, touch and side panels](lessons/mobile-viewport-and-side-panels.md) (14): visible viewport, keyboard, full-height layers, touch focus, side panels, a button that keeps the focus in a field, a gesture that hands over to a slide
- [Dialog frame, Popup adapters, pages and Windows](lessons/dialogs-frame-pages-and-windows.md) (16): Popup adapters, dialog pages, Window rows, a disabled opener
- [Menus, popovers and pickers](lessons/menus-and-pickers.md) (13): popovers, pickers, glyph boxes, context-menu key, secondary click, clicks that a control stops, a press on a popover trigger, arrow keys, a first focus that a frame delays, a field for a stored ID, Back, the tap after a flick
- [Toasts and in-app notifications](lessons/toasts-and-notifications.md) (22): toast rules, timeouts, `onHidden`, `about`, the state of a message, a card that a finger swipes, the list of notifications, events of the server, late actions, what a message promises, what a load of the page leaves, retries, layout reads, a resting pointer, toastr calls, colours, a raw error, a step that fails after a save, helpers that show their own error
- [Settings pages and sidebar search](lessons/settings-pages-and-search.md) (10): page frame, scrollbars, one switch, search index, document Escape, focus into a page that has just opened
- [Adapters for upstream controls and extensions](lessons/upstream-adapters-and-extensions.md) (21): adopted controls, hover text, extension rows, sprites
- [Lists, row handlers and editors](lessons/lists-and-editors.md) (21): row handlers, keyboard moves, key guards of selection lists, Show More focus, editor headers, fields set again after a save
- [Accessible names, roles and descriptions](lessons/accessible-names-and-roles.md) (8): names that hold visible text, row roles, descriptions
- [Label, copy and button-form checks](lessons/copy-and-label-checks.md) (8): label checker, locale keys, placeholders, button forms
- [Conversation data in the browser and background work](lessons/conversation-data-and-background-work.md) (13): patches, landing replies, deleted targets, automatic messages
- [Conversation details window](lessons/conversation-details-window.md) (6): row writer, signatures, bulk actions, icons
- [Conversation list, timeline and composer](lessons/conversation-list-timeline-and-composer.md) (11): list redraws, switch guard, drafts, message menu
- [Derived art files](lessons/art-pipeline.md) (5): masters, derive, managed versions, cache keys
- [Home page and art in the app](lessons/home-and-art-in-the-app.md) (8): Home render, thumbnails, pixel art, login art, window width, fits that read text
- [Testing: managed servers, configs and budgets](lessons/testing-servers-and-configs.md) (10): managed servers, configs, size matrix, budgets
- [Testing: state that specs share through one server](lessons/testing-shared-server-state.md) (15): shared data root, save stubs, seen flags, saves as a test ends, the account after real writes
- [Testing: waits, timers, clocks and animation](lessons/testing-waiting-and-timing.md) (22): polling, timers, clocks, animation waits
- [Testing: engine differences, mobile and what emulation cannot show](lessons/testing-engines-mobile-and-emulation.md) (20): WebKit, Firefox, phone and keyboard emulation
- [Testing: locators, routes and asserted values](lessons/testing-locators-and-routes.md) (16): locators, routes, recorded requests, the data of one dry run
- [Testing: unit harnesses, module mocks and jsdom](lessons/testing-unit-harnesses.md) (16): harnesses, module mocks, jsdom, worker memory, coverage
- [Testing: server routes, files, processes and platforms](lessons/testing-server-units-and-platforms.md) (23): route harnesses, git, servers, storage timers, process locks, Windows paths, the conversation index, Android
- [Testing: audit baselines, ratchets and parity rules](lessons/testing-audit-baselines.md) (10): baselines, parity rules, allow-lists
- [Testing: audit specs, the surface registry and accessibility probes](lessons/testing-audit-specs.md) (17): opt-in audits, surface registry, probes
- [Testing Conversation mode](lessons/testing-conversation-mode.md) (10): seeds, isolation, closed-page tests
- [Testing: dialogs, motion and notifications](lessons/testing-dialogs-and-motion.md) (18): page slides, toasts, reduced motion
- [Testing: layout, art, Home and chat specs](lessons/testing-layout-art-and-chat-specs.md) (18): fit helpers, scale, art pictures, chat specs, a card menu read while Home replaces its cards, a reload test of the composer text, a `display: contents` wrapper in a layout walk
