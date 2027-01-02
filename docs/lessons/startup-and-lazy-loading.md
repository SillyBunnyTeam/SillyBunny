# Start-up requests and lazy loading

**Read this when you change:** `public/script.js`, `public/index.html`, `public/scripts/sillybunny-tabs.js`, `public/scripts/sillybunny-tabs/**`, `public/scripts/deferred-module.js`, `public/scripts/deferred-panel.js`, `public/scripts/sillybunny-conversation/lazy-parts.js`, `public/scripts/sillybunny-splash.js`, `public/scripts/sillybunny-home/**`, `tests/e2e/settings/frontend-performance.e2e.js`, `tests/unit/ci/startup-evaluation-order.test.js`.

## Modules that load at start

- **Rule:** Import a module statically at start only when the first page of every user needs it. Load the rest on first use with `createLazyController()` or `import()`. Put a helper that start code or a lazy module needs into a module that start loads already (`mergeBackgroundFolders()` in `sillybunny-folders.js`, spinners in `sillybunny-editor/status-page.js`).
- **Why:** Each start-up module is one more request on every start, and the user waits for it before the first paint.
- **Guard:** `tests/unit/server/startup-module-graph.test.js` (the files reached by static import equal the recorded list), `tests/e2e/settings/frontend-performance.e2e.js` (`STARTUP_RESOURCE_LIMIT`), `tests/unit/conversation/sillybunny-conversation-startup.test.js`

## The start-up budget

- **Rule:** Do not raise `STARTUP_RESOURCE_LIMIT` or add a module to `tests/support/fixtures/startup-modules.txt` to fit new code. Move start code into a module or stylesheet that start already loads, or load it on first use. Raise a limit, or add to the list, only with a maintainer's approval.
- **Why:** Every request at start slows each start for every user, a stylesheet as much as a module. A raised limit also hides the next addition.
- **Guard:** partial: `tests/e2e/settings/frontend-performance.e2e.js`, `tests/unit/server/startup-module-graph.test.js`; nothing stops an edit of a limit or of the list.

## The bar does not import the mode

- **Rule:** The mode publishes its unread count on the root element (`data-sb-conversation-unread`, `data-sb-conversation-unread-name`, event `sb:conversation-unread-changed`). The bar draws it. `sillybunny-tabs.js` imports `constants.js` and `state.js` of the mode only, never `notifications.js`.
- **Why:** An import of `notifications.js` puts the whole mode into the import graph of the bar, which loads at start-up.
- **Guard:** `tests/unit/conversation/sillybunny-conversation-startup.test.js` (the imports of `sillybunny-tabs.js` and `sillybunny-tabs/` into the mode are `constants.js` and `state.js`)

## Status pages built at startup

- **Rule:** Build a status page (`createStatusPage`) when its place first scrolls into view, not at startup.
- **Why:** The first call loads `sillybunny-editor-shell.css`, which adds a startup resource, and the startup resource cap fails.
- **Guard:** partial: `tests/e2e/settings/frontend-performance.e2e.js` (the resource count stays within `STARTUP_RESOURCE_LIMIT`; it names no one status page)

## Boot scripts that `index.html` does not name

- **Rule:** Measure `sb-app-ready` with `scripts/measure-frontend-performance.js` before you add a script that `sillybunny-splash.js` injects. Inject it when the browser is idle (`requestIdleCallback`, within `LOOP_IDLE_LIMIT_MS`).
- **Why:** `scripts/check-frontend-budgets.js` counts the static tags of `public/index.html`, so an injected script and its frames download during boot with no budget check, and one injected at once delays `sb-app-ready`.
- **Guard:** none: no test covers it.

## Boot code does not wait for a lazy module

- **Rule:** Code that runs at boot (`refreshChatbarState()`, the bottom bar refresh) must not call a lazy module. Fetch the data in the shell (`getChatFilesForContext()` in `sillybunny-tabs.js`). Render the list only when the controller is set. Opening the panel loads the module and refreshes again.
- **Why:** A request for the module after the start delays the fetch, and a failed import rejects every refresh.
- **Guard:** partial: `tests/unit/mobile/viewport-coordinator-and-tabs-split.test.js` ("the chat list refresh at boot"; it runs `refreshChatbarState()` only)

## A lazy module that fails to load is reported

- **Rule:** Load a lazy tab module through `loadControllerOrReport()` in `sillybunny-tabs.js`, or report its failure with `reportImportFailure()` in `deferred-module.js`. They log, show one `toastr.error` with `preventDuplicates` per failed import, and the action stops. A page that a lazy module builds shows its own error page and makes no toast.
- **Why:** Without a report, the settings search shows "No matching pages" and a chat action does nothing.
- **Guard:** partial: `tests/unit/mobile/viewport-coordinator-and-tabs-split.test.js` ("a lazy controller that cannot load is reported, not dropped"; the search, the results, a chat pick and the Editor panel)

## A dialog adapter that fails to load is reported

- **Rule:** Load a dialog adapter on demand with `importOrReport(import('./…/adapters/x.js'), label)` from `deferred-module.js`, and stop the opener when it gives `undefined`. Pass the `import()` expression itself, so the build sees the literal specifier. It logs and shows one `toastr.error` with `preventDuplicates` per failed import.
- **Why:** A bare `await import()` in an opener rejects with nothing to report it, so the dialog does not open and the user sees nothing.
- **Guard:** `tests/unit/dialogs/dialog-adapter-load-failure.test.js` (each dialog opener file wraps its adapter imports; `changePassword()` reports once and does not open), `tests/unit/settings/deferred-module.test.js`

## A wait on a lazy page ends in a handler

- **Rule:** End each `.then()` or `await` on `ensureReady()`, a `load*Controller()` or a deferred module in `.catch()`, `Promise.allSettled()` or a page that shows the error. When the held page shows its own error page, call `logHeldPageFailure()` and make no toast.
- **Why:** A page that cannot load raises an unhandled rejection, and Node 24 ends a test worker on one.
- **Guard:** partial: `tests/unit/settings/shell-lazy-guards.test.js` (the Sampling wait runs in a child process with a real `unhandledRejection` listener; the settings search; other chains are not run)

## Chat actions that wait for a lazy module

- **Rule:** Start a chat action that needs `chat-actions-search.js` through `runChatAction()`, which uses `createLoadGate()`: a second activation while the module loads is dropped, and the last chat pick wins. Call `holdChatButton()` in the click only for an action that keeps the Chat Actions sheet open (Auto-name).
- **Why:** The sheet on a phone closes unless the button is disabled by then, and two clicks open two dialogs.
- **Guard:** `tests/unit/settings/shell-lazy-guards.test.js`, `tests/unit/settings/deferred-module.test.js` ("the gate of actions that wait for a lazy module"), `tests/unit/mobile/viewport-coordinator-and-tabs-split.test.js` ("a chat action that marks its button busy does it at the click")

## Names read from a module that `import()` returns

- **Rule:** Read from `await import()` only names that the module exports. A name that the module imports is no export of it: `selected_group` comes from `group-chats.js`, not from `script.js`. Mock the module with its real exports only.
- **Why:** A static import of a missing name fails at load, but a property of a module namespace is `undefined` without an error, so the code takes the wrong branch.
- **Guard:** partial: `tests/unit/lists/sillybunny-chat-history-owner.test.js` (its mock of `script.js` has no `selected_group`, like the real module); nothing checks other dynamic imports.

## A page built by a deferred module is held from registration

- **Rule:** A settings tab that a lazy module builds sets `holdUntilBuilt: true` on its bundle, so `registerShellTab()` holds it with `holdPanel()`. Add the page to `PAGES` in `tests/audit/settings-open-wait.e2e.js`. A settings open step goes through `openSettingsTab()` (`tests/support/helpers/surfaces/steps.js`), which calls `waitForPageBuilt()`.
- **Why:** A page that shows before its build shows raw upstream rows or an empty panel.
- **Guard:** partial: `tests/unit/settings/held-panel.test.js` (a flagged bundle is held at registration); `tests/audit/settings-open-wait.e2e.js` (opt-in; slows the modules by 6 s). No test checks that each deferred tab sets the flag, and the surface steps that call `openTab('right', …)` directly skip `waitForPageBuilt()`.

## One failed build is one report

- **Rule:** A held page that fails to build shows the error page with Retry and makes no toast. Other callers of the same module (`updateEditorPanel()`, `activateHeldSettingsPages()`) only log (`logHeldPageFailure()`). Retry puts the focus on the active page tab, or on Close where the sidebar is inert.
- **Why:** Each caller that toasts makes its own report for one failed import, and the removed button takes the focus.
- **Guard:** `tests/unit/settings/held-panel.test.js` (no toast, one log), `tests/unit/settings/held-panel.test.js` (focus after Retry)

## The files of a lazy module come one after the other

- **Rule:** An action that loads a module with imports of its own asks for all of the files at once, as `loadNotificationParts()` in `sillybunny-tabs.js` does, also for a module whose content the surface must not miss.
- **Why:** The browser finds an import only in the file before it, so each level is another trip to the server. On a slow connection the press seems to do nothing.
- **Guard:** partial: `tests/unit/server/startup-module-graph.test.js`, `tests/e2e/dialogs/notification-centre.e2e.js` (the notification centre only)

## A window waits for the lazy module that its menus read

- **Rule:** A window whose menus or rows use a lazy module awaits `importOrReport(import(…))` before it opens, and the module loads one file. Its own helpers load when an action needs them (the ZIP helpers of `sillybunny-chat-history-selection.js`).
- **Why:** A window that opens first shows menus without their items until the import ends, and each file of a new graph adds a request to that wait.
- **Guard:** partial: `tests/e2e/lists/chat-history-selection.e2e.js` (opens the menus at once after the window shows); nothing counts the files of a lazy module.

## A module reads a const before its cycle initialises it

- **Rule:** The module script order in `public/index.html` and the import order inside the cycle around `script.js` decide which body runs first. A change to either needs the evaluation-order guard and a start in a browser.
- **Why:** A body that reads a `const`, `let` or `class` from a later body in the same cycle throws before the application starts.
- **Guard:** partial: `tests/unit/ci/startup-evaluation-order.test.js` (direct body reads only; it does not follow a function that the body calls at once)
