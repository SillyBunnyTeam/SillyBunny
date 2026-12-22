# Testing: state that specs share through one server

**Read this when you change:** `tests/support/app/boot.js`, `tests/support/app/writes.js`, `tests/support/app/account.js`, `tests/support/helpers/maintainer-server.js`, `tests/support/helpers/saves-in-page.js`, `tests/support/helpers/welcome-dialog.js`, `tests/support/helpers/getting-started-state.js`, `tests/support/helpers/fixture-chats.js`, `tests/support/helpers/misc-dialogs.js`, `tests/support/helpers/conversation-isolation.js`, `tests/support/helpers/conversation-seed.js`, `tests/support/helpers/chat-scroll-regression-helpers.js`.

## A spec must not save into the shared data root

- **Rule:** A spec that changes settings, presets, keys or chats starts with `bootApp(page, { writes: 'stubbed' })` and lets through only the one real route that it needs. `keepSavesInPage()` keeps the spec's own saves, and its `kept.replay` in `settings` gives them back on each read.
- **Why:** A saved fake connection, key or option reaches every later boot on that server, and real saves at the same time meet the settings conflict prompt.
- **Guard:** none: a spec that skips the helpers passes alone. `SILLYBUNNY_SETTINGS_AUDIT` makes the stubbed writes log each settings save.

## Pages that write one chat file

- **Rule:** A spec that writes a real chat opens a new chat on each page (`tests/e2e/chat/server-generation-commit.e2e.js`).
- **Why:** Pages that write one chat file at the same time fail each other's chat integrity check.
- **Guard:** none: no test covers it.

## Saved reduced motion and font scale

- **Rule:** Set what a test depends on in the `/api/settings/get` answer of its boot: `reduced_motion: false` for motion, `waifuMode: false` where the chat column is measured (`tests/e2e/mobile/side-panel-engine.e2e.js`), `font_scale: 1` where size matters (`bootMiscDialogs()` in `tests/support/helpers/misc-dialogs.js`).
- **Why:** A save that `bootApp()` does not give back, or an earlier run, leaves its changes in the account of the worker, and a stubbed boot loads that account. Later tests then fail.
- **Guard:** none: each boot helper sets the value itself.

## A spec of real writes leaves the backend and the motion flag as it found them

- **Rule:** A spec whose saves must reach the server boots with `bootApp(page, { writes: 'real' })`, which writes `main_api` and `reduced_motion` back at close. Add a behaviour setting to `SWITCHES` in `tests/support/app/account.js`.
- **Why:** The next spec of the worker loads the account. A left `main_api` makes a temporary chat post `/api/tokenizers/llama/encode`; a save under a reduced motion preference stores `reduced_motion` on.
- **Guard:** partial: `tests/e2e/ci/support-modules.e2e.js`, `tests/unit/ci/support-app-account.test.js`; other settings, presets, chats and characters are not given back.

## A save that falls due as a test ends

- **Rule:** Keep the cut of `bootApp()` and `stubWrites()`, which takes a context offline as `context.close()` starts, with `writes: 'real'` too. Boot a spec's own context with `bootApp()`. Wait for no late save.
- **Why:** Once `close()` begins no route of the test answers, and WebKit sends the pending save with the whole page state to the server, where the next test of the worker boots.
- **Guard:** `tests/e2e/ci/support-modules.e2e.js` (a save that falls due after a test) and `tests/unit/ci/support-app-writes.test.js`.

## A save stub answers like the server

- **Rule:** Answer `/api/settings/save` with a `version` above the `_version` that the page sent, as `keepSavesInPage()` and the stubbed writes of `bootApp()` do. A plain stub answers `{ version: ++settingsVersion }`.
- **Why:** An answer of `{}` makes `saveSettingsInner()` throw "Settings save returned an invalid version token". The error toast stays until dismissed and covers the control that a touch test presses.
- **Guard:** none: `public/script.js` is the throw. A spec with its own `{}` stub fails only under load. A sync gives each new upstream spec the version.

## A stubbed save never stores a "seen" flag

- **Rule:** Where a spec stubs the settings save, serve the flag in the `/api/settings/get` answer: `power_user.world_import_dialog = false` for a bundled character with a lorebook, `applyWelcomeSettings()` for Welcome. `bootApp(page, { writes: 'stubbed' })` closes Welcome in its settings answer, and `bootApp()` answers a first-run Welcome that opens anyway. `waitUntilReady()` waits for the app and answers nothing.
- **Why:** The prompt returns on every boot and covers the editor or the page.
- **Guard:** partial: `tests/unit/ci/welcome-helper-coverage.test.js` fails a file that serves `firstRun: false` without a Welcome helper. Other flags have no guard.

## State that the app derives from live data

- **Rule:** A spec of Getting Started or the Home counts calls `stubGettingStarted()` or `applyGettingStartedSettings()` (`tests/support/helpers/getting-started-state.js`). A spec that needs chats uses `installFixtureChats()` and `pickFixtureCharacters()`, not `character.chat`.
- **Why:** Live signals (a connection that reports a status, a card in the library) mark steps done. A character has a chat only where an earlier spec saved one.
- **Guard:** none: a spec that skips them passes on one data root and fails on another.

## A spec that expects no toast hides Getting Started

- **Rule:** A spec that clears the toasts and then waits for none boots with the checklist hidden: `gettingStartedValue({ hidden: true, hiddenBy: 'account' })` under `GETTING_STARTED_KEY` in `accountStorage`.
- **Why:** Opening a chat finishes the Get a Character Card step, and its toast comes at a time that no wait knows, after the clear.
- **Guard:** partial: `tests/e2e/dialogs/toast-over-dialog.e2e.js` boots hidden; nothing finds a toast spec that does not.

## A spec shares the account of its worker with the specs that run after it

- **Rule:** A spec that makes a card or a chat through a real write deletes it in `afterEach`. A spec that reads the account forces its read (`sb:chat-list-mutated` makes the chat pickers read their list again).
- **Why:** One account serves a worker's specs in the order of their paths, so a moved spec puts a leftover in front of a spec that read a clean account.
- **Guard:** partial: `tests/e2e/extensions/expressions-settings.e2e.js` deletes its cards; nothing finds a spec that leaves a record.

## Backend and selected character differ between data roots

- **Rule:** A spec that opens Chat Completion prompt rows forces `main_api: 'openai'` in the settings answer (`tests/e2e/extensions/in-chat-agents-list.e2e.js`). A spec that names the selected character reads it from the page, as `tests/e2e/dialogs/sillybunny-overlays.e2e.js` does.
- **Why:** Prompt rows render only for the Chat Completion backend, and the saved character differs between data roots.
- **Guard:** none: no test covers it.

## A step that expects a row on the first page

- **Rule:** A step pages to its row (`openPersonaEditorEntry()` in `tests/support/helpers/surfaces/panel-steps.js`). The audit global setup seeds every fixture for every run, so a narrowed run sees the same data.
- **Why:** The persona list shows a batch behind Show More and Home hides older chats, so a row can sit off the first page once other fixtures add data.
- **Guard:** none: no test covers it.

## Removing a dialog leaves its popup waiting

- **Rule:** A helper that clears dialogs completes each popup in `Popup.util.popups` with `completeCancelled()` and removes only the other dialogs (`dismissOpenDialogIfPresent()` in `tests/support/helpers/chat-scroll-regression-helpers.js`).
- **Why:** A popup settles only through `complete()`. `saveSettings()` chains saves on one queue, so a removed conflict prompt holds every later save of the page until the test times out.
- **Guard:** none: the helper is the guard.

## Specs that share one server

- **Rule:** All specs of a run share one server. Use `bootApp(page, { writes: 'stubbed' })`, which installs `isolateConversations()` for the browser context. A spec that patches the settings sets `uniquePersona()` as `settings.user_avatar` in its `settings` function. Seed through the routes (`seedConversation()`). Call `conversationData.flush()` before a spec counts writes.
- **Why:** Another spec's conversations change a count (Recent Chats on Home), and a debounced write lands in a count of writes.
- **Guard:** none: the helpers apply the rule, and no test fails when a spec skips them.

## A test helper that serves `firstRun: false`

- **Rule:** Do not leave `firstRun: false` in a non-test file under `tests/` that imports no Welcome helper.
- **Why:** `tests/unit/ci/welcome-helper-coverage.test.js` reads such a file as a browser fixture and fails.
- **Guard:** `tests/unit/ci/welcome-helper-coverage.test.js`.
