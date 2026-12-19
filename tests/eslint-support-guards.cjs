// The guards of the support modules, which `.eslintrc.cjs` extends. The selector of the first rule below is the one of
// `.eslintrc.cjs`, because an override replaces the `no-restricted-syntax` list of the rules it matches.
const NO_ASYNC_WAIT_PREDICATE = {
    selector: 'CallExpression[callee.property.name=\'waitForFunction\'] > :matches(ArrowFunctionExpression, FunctionExpression)[async=true]',
    message: 'Do not pass an async predicate to waitForFunction(); use expect.poll() with page.evaluate() or wait on a synchronous predicate.',
};

// The forms that the support modules own. A spec starts the app with bootApp() and opens a page with openPage(), and a
// route handler hands a request on with route.fallback(), so that the stubbed writes of bootApp() answer it. A call that a test
// needs in the old form has an `eslint-disable-next-line no-restricted-syntax -- <what the test needs>` at the call.
const SUPPORT_MODULE_GUARDS = [
    {
        selector: 'Literal[value=\'app_ready\']',
        message: 'GUARD-1 app_ready: start the app with bootApp() (tests/support/app/boot.js) and wait for a page that a spec loads itself with waitUntilReady(); do not read app_ready in a spec.',
    },
    {
        selector: 'CallExpression[callee.property.name=\'waitForFunction\'] MemberExpression[property.name=\'APP_READY\']',
        message: 'GUARD-1b APP_READY: start the app with bootApp() (tests/support/app/boot.js) and wait for a page that a spec loads itself with waitUntilReady(); do not wait for APP_READY in a spec.',
    },
    {
        selector: 'CallExpression[callee.property.name=\'openTab\'][callee.object.property.name=\'SillyBunnyShell\']',
        message: 'GUARD-2 openTab: open a settings page or a shell tab with openPage() (tests/support/app/open.js).',
    },
    {
        selector: 'CallExpression[callee.property.name=\'goto\'][arguments.0.value=\'/\']',
        message: 'GUARD-3 goto: start the app with bootApp() (tests/support/app/boot.js); page.goto(\'/\') is its job.',
    },
    {
        selector: 'ImportDeclaration[source.value=/frontent-test-utils(\\.js)?$/]',
        message: 'GUARD-4 testSetup: import frontend/frontent-test-utils.js only in tests/frontend/; start the app with bootApp() (tests/support/app/boot.js).',
    },
    {
        selector: 'ImportSpecifier[imported.name=\'keepWelcomeClosed\']',
        message: 'GUARD-4b keepWelcomeClosed: only testSetup of tests/frontend/ uses it; bootApp() closes Welcome in its own settings route.',
    },
    {
        selector: 'CallExpression[callee.property.name=\'continue\'][callee.object.name=\'route\']',
        message: 'GUARD-5 route.continue: end a route handler in route.fallback(). continue() sends the request to the server and skips the stubbed writes of bootApp(); fallback() hands it to them, and to the server when no route is left.',
    },
    {
        // The WebKit and Firefox configs select by `grep`, so a misspelt tag drops a test from both engines without a message.
        selector: 'Property[key.name=\'tag\'] Literal[value=/^@/]:not([value=/^@(engines|no-firefox|no-webkit|smoke)$/])',
        message: 'GUARD-6 tag: the test tags are @engines (use inEngines() of tests/support/engines.js), @no-firefox, @no-webkit and @smoke. Any other tag matches no config.',
    },
    {
        selector: ':matches(Literal[value=/^\\x2ftmp\\x2f/], TemplateElement[value.raw=/^\\x2ftmp\\x2f/])',
        message: 'GUARD-7 /tmp: write the files of a spec under testInfo.outputPath(name), and those of a script under a folder that an argument or an environment variable names, with a default in test-results/. A fixed path in /tmp is shared by every run. A path that a test only types or compares has an eslint-disable-next-line with that reason.',
    },
];

module.exports = {
    overrides: [
        {
            // The guards apply to every file of tests/ except the upstream specs, the modules that own the forms (support/app/), the proof
            // of the modules, the fixture that shows a write skipping the stubs, the server prime, and the Jest files.
            files: ['**/*.js'],
            excludedFiles: [
                'frontend/**', 'support/app/**', 'support/engines.js', 'e2e/ci/support-modules.e2e.js', 'support/fixtures/write-escape/**', 'e2e-servers-prime.js',
                'unit/**', 'support/util/**', '**/*.test.js', 'node_modules/**',
            ],
            rules: {
                'no-restricted-syntax': ['error', NO_ASYNC_WAIT_PREDICATE, ...SUPPORT_MODULE_GUARDS],
            },
        },
        {
            // These helper steps open a page and then wait for what they read next themselves. Moving them to openPage() changes
            // the waits of every spec that calls them, so it goes with a run of those specs; the other guards stay on.
            files: [
                'support/helpers/character-import-fixtures.js', 'support/helpers/chats-archive.js', 'support/helpers/misc-dialogs.js', 'support/helpers/button-state-review.js',
                'support/helpers/settings-page-frames.js', 'support/helpers/window-content-dialogs.js', 'support/helpers/window-dialogs.js',
                'support/helpers/surfaces/dialog-alert.js', 'support/helpers/surfaces/dialog-extensions.js', 'support/helpers/surfaces/dialog-form.js',
                'support/helpers/surfaces/dialog-window.js', 'support/helpers/surfaces/editor.js', 'support/helpers/surfaces/header-steps.js',
                'support/helpers/surfaces/list-steps.js', 'support/helpers/surfaces/menu-steps.js', 'support/helpers/surfaces/menu.js',
                'support/helpers/surfaces/panel-steps.js', 'support/helpers/surfaces/status.js',
            ],
            rules: {
                'no-restricted-syntax': ['error', NO_ASYNC_WAIT_PREDICATE, ...SUPPORT_MODULE_GUARDS.filter(guard => !guard.message.startsWith('GUARD-2'))],
            },
        },
    ],
};
