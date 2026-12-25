# Testing: unit harnesses, module mocks and jsdom

**Read this when you change:** `tests/support/util/script-harness.js`, `tests/support/util/tabs-harness.js`, `tests/support/util/*-module-harness.js`, `tests/jest.config.json`, `tests/support/util/v8-coverage-compact-test-runner.js`, `tests/support/helpers/font-fixtures.js`, `tests/unit/server/frontend-assets.test.js`, `tests/unit/server/esm-importmap-and-frontend-build.test.js`, `tests/unit/conversation/sillybunny-conversation-details-pages.test.js`, any test that calls `jest.unstable_mockModule()` or `vm.createContext()`.

## Test behaviour through a harness, not the source text

- **Rule:** Load a browser module with a harness (`importScriptModule()` in `tests/support/util/script-harness.js`, `importTabsModule()` in `tests/support/util/tabs-harness.js`, or a `*-module-harness.js`) and assert on its behaviour or its DOM. A test that must read source reads every module of the directory, as `tests/unit/dialogs/native-dialog-replacements.test.js` does.
- **Why:** A regular expression over one file fails when the module splits or the markup it names goes, and it says nothing about behaviour.
- **Guard:** none: a new source-text test is a choice that nothing blocks.

## A module mock stays for the whole file

- **Rule:** After a test or harness mocks a path with `jest.unstable_mockModule()`, no later test of the file can import the real module, even after `jest.resetModules()`. Run the real-module test first, list the path in `keepReal`, or split the mocking tests into sibling files.
- **Why:** A later test gets the mock where it needs the real module and fails with a missing export or a wrong value.
- **Guard:** none: `keepReal` is an option of `importScriptModule()`; nothing finds a file that mixes real and mocked imports.

## Module mock factories

- **Rule:** A `jest.unstable_mockModule()` factory replaces the whole module. Return every named export that the code under test, or a module in its graph, imports (`rows.js` imports `play`, `stopMotion`, `MOTION_FAST` and `MOTION_SLOW`), and the default export when any code imports it. A mock copies its exports once, so a test cannot change one while code runs.
- **Why:** A missing export fails the whole test file before any test runs.
- **Guard:** none: `tests/unit/server/server-admin-android-gate.test.js` follows the rule for `simple-git`, and nothing enforces it.

## Functions that a test runs in a VM context

- **Rule:** Some tests run a function of `public/scripts/openai.js` in `vm.createContext()` with only the globals that the test lists (`loadDeclarations()` in `tests/unit/extensions/in-chat-agent-runtime-row.test.js`; source slices in `tests/unit/connections/openai-squash-system-messages.test.js`). A new module-level helper or DOM lookup in such a function needs a `typeof x !== 'undefined'` or `typeof document?.getElementById === 'function'` guard, or an entry in the test's context.
- **Why:** The test fails with a `ReferenceError` that does not name the cause.
- **Guard:** none: `prepareOpenAIMessages()` follows the rule (`public/scripts/openai.js`), and the failing test is the only signal.

## What jsdom and the harness lack

- **Rule:** In a jsdom test without a harness, mock `public/lib.js` and mock `globalThis.fetch` as well as `window.fetch`. Read a Blob with `FileReader`, open a dialog with `setAttribute('open', '')`, stub `getClientRects()` for `isActuallyVisible()`, and stub `$.fn.slideUp` and `slideDown` to call `hide()` and `show()`.
- **Why:** jsdom has no `Blob.text()`, does not reflect `dialog.open`, returns `[]` from `getClientRects()`, and a jQuery slide leaves timers. Imported ESM uses `globalThis.fetch`.
- **Guard:** none: no test names these gaps. A test that misses one fails at that call.

## Fonts and APIs that the test runtime lacks

- **Rule:** Build a font for a test with `buildTrueTypeFont()` from `tests/support/helpers/font-fixtures.js`. A jsdom test that reads a font sets `TextDecoder` from `node:util`; a jsdom test that reaches a `matchMedia` check sets `window.matchMedia` with a mock and deletes it afterwards.
- **Why:** The browser's font sanitiser refuses a font with an invalid table (an empty `glyf`, a short `maxp`). jsdom has neither `TextDecoder` nor `matchMedia`.
- **Guard:** none: the first test that needs them fails with a clear error.

## `loading` of an image in jsdom

- **Rule:** In a unit test of an image builder, read `image.loading`, not `getAttribute('loading')`.
- **Why:** jsdom keeps `loading` as a plain property and does not reflect it to an attribute.
- **Guard:** `tests/unit/editors/sillybunny-lazy-image.test.js`

## Pending work and listeners outlive a test

- **Rule:** A test that triggers a deferred dynamic `import()` in `sillybunny-tabs.js` (a click on Backend, Characters or Data & Security) awaits `loaded.flush()` before `cleanup()`. A harness removes its `document` and `window` listeners, timers, `MutationObserver`s and `ResizeObserver`s between tests.
- **Why:** A pending import or observer from one test runs into the next and fails it.
- **Guard:** none: `flush()` is in `tests/support/util/tabs-harness.js`; nothing checks that a test calls it.

## An imported module instance stays in memory

- **Rule:** Give a module that a test imports after `jest.resetModules()` only small objects through its mocks. Parse `public/index.html` once per file, and hand such a test a copy of the few elements that the module reads.
- **Why:** V8's compilation cache keeps each module instance, and its mocks keep what they close over, so one parsed page per test grows the worker until it runs out of heap.
- **Guard:** none: nothing measures the heap that a file uses. When a worker runs out, Jest reports that its process was terminated and names no failed test.

## Coverage settings in `tests/jest.config.json`

- **Rule:** Keep the `testRunner` (`tests/support/util/v8-coverage-compact-test-runner.js`), the reporter `tests/support/util/v8-coverage-compact-reporter.js` and `workerIdleMemoryLimit` in `tests/jest.config.json`.
- **Why:** With `--coverageProvider=v8`, a suite that imports `public/script.js` many times after `jest.resetModules()` makes a worker result too large for JSON IPC, and the main process runs out of heap while it buffers every suite's coverage. Without the limit, worker heaps run out of memory in plain runs too.
- **Guard:** partial: `tests/unit/ci/v8-coverage-compact-reporter.test.js` checks the merge. Nothing checks that the config names them.

## A test of the frontend build uses a temporary dist directory

- **Rule:** A test that builds, rewrites or serves the frontend passes its own temporary `distRoot` to `loadFrontendManifest()`, `rewriteFrontendHtml()`, `readRewrittenFrontendHtml()`, `shouldServeFrontendAssets()` and `getFrontendAssetMiddleware()`. It never writes or removes `dist/frontend/` of the checkout.
- **Why:** A unit run that removes a developer's asset-manifest.json and .inputs-stamp.json makes the server fall back to raw `public/` without a message.
- **Guard:** partial: `tests/unit/server/esm-importmap-and-frontend-build.test.js` (case (i) compares the repository's `dist/frontend/` before and after the suite; no other suite has it)

## Unit tests of a start-up module

- **Rule:** Mock `lazy-parts.js` and the function of the mode that you want to see run. Await one turn of the event loop where the call passes a gate that has not loaded (`tests/unit/conversation/sillybunny-conversation-persona-runtime.test.js`). Mock `conversation-folders-browser.js` in a test of `interface.js`, which imports it.
- **Why:** A gate loads its part after the call returns, and `interface.js` pulls the folders module in.
- **Guard:** none: a test that skips the mock imports the part for real.

## Details controllers and jest

- **Rule:** A details controller takes the dialog's helpers from its frame (`createIconButton` in `bulk-selection.js`), so that its unit test loads without `sillybunny-editor/dialog.js`. A test that needs the real dialog mocks `sillybunny-action-menu.js`, `sillybunny-editor/picker.js` and `i18n.js`, as `tests/unit/dialogs/sillybunny-dialog.test.js` does. A test of a page mocks `dialog.js`.
- **Why:** A module that imports the dialog needs those mocks before it loads.
- **Guard:** none: `tests/unit/conversation/sillybunny-conversation-bulk-selection.test.js` and `tests/unit/conversation/sillybunny-conversation-details-pages.test.js` show the pattern.

## Show More in unit tests

- **Rule:** A press of Show More is ignored while the first press still runs (`createListShowMore()` awaits `onShowMore`). A unit test awaits a few microtasks between presses.
- **Why:** A second press in the same tick does nothing, and the test counts the wrong rows.
- **Guard:** none: no test covers it.

## Check selection overlap with Range.intersectsNode, not Selection.containsNode

- **Rule:** Test whether a selection touches a node with `Range.intersectsNode`, not `Selection.containsNode`.
- **Why:** jsdom's `Selection.containsNode` returns `false` for the selected container and `true` for an unrelated node, so unit tests pass or fail opposite to real browsers.
- **Guard:** none: jsdom bug; real browsers pass `Selection.containsNode`, so only unit tests hit it.

## Tests that replace the translation function

- **Rule:** Replace `i18n.js` with `createI18nMock()` from `tests/support/util/i18n-mock.js` when a test needs the default translation behavior.
- **Why:** A stand-in that drops template values hides what the code interpolated.
- **Guard:** partial: `tests/unit/settings/i18n-mock-parity.test.js` checks parity with the real module; it does not prevent a new hand-written mock.
