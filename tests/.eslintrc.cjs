// SillyBunny: ban async waitForFunction() predicates because Playwright treats truthy Promises as immediate matches.
const NO_ASYNC_WAIT_PREDICATE = {
    selector: 'CallExpression[callee.property.name=\'waitForFunction\'] > :matches(ArrowFunctionExpression, FunctionExpression)[async=true]',
    message: 'Do not pass an async predicate to waitForFunction(); use expect.poll() with page.evaluate() or wait on a synchronous predicate.',
};

// SillyBunny: forms that the support modules own. A spec starts the app with bootApp() and opens a page with openPage(), and a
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
];

module.exports = {
    root: true,
    plugins: [
        'jest',
    ],
    extends: [
        'eslint:recommended',
        'plugin:jest/recommended',
    ],
    env: {
        es6: true,
        node: true,
        browser: true,
        jquery: true,
        'jest/globals': true,
    },
    parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
    },
    overrides: [
        {
            files: ['*.e2e.js', 'chat-scroll-regression-helpers.js', 'frontend/frontent-test-utils.js'],
            plugins: ['playwright'],
            extends: ['plugin:playwright/recommended'],
        },
        {
            // The guards apply to every file of tests/ except the upstream specs, the modules that own the forms, the proof
            // of the modules, the fixture that shows a write skipping the stubs, the server prime, and the Jest files.
            files: ['**/*.js'],
            excludedFiles: [
                'frontend/**', 'support/**', 'support-modules.e2e.js', 'fixtures/write-escape/**', 'e2e-servers-prime.js',
                'unit/**', 'util/**', '**/*.test.js', 'node_modules/**',
            ],
            rules: {
                'no-restricted-syntax': ['error', NO_ASYNC_WAIT_PREDICATE, ...SUPPORT_MODULE_GUARDS],
            },
        },
        {
            // These helper steps open a page and then wait for what they read next themselves. Moving them to openPage() changes
            // the waits of every spec that calls them, so it goes with a run of those specs; the other guards stay on.
            files: [
                'helpers/character-import-fixtures.js', 'helpers/chats-archive.js', 'helpers/misc-dialogs.js', 'helpers/q56-review.js',
                'helpers/settings-page-frames.js', 'helpers/window-content-dialogs.js', 'helpers/window-dialogs.js',
                'helpers/surfaces/dialog-alert.js', 'helpers/surfaces/dialog-extensions.js', 'helpers/surfaces/dialog-form.js',
                'helpers/surfaces/dialog-window.js', 'helpers/surfaces/editor.js', 'helpers/surfaces/header-steps.js',
                'helpers/surfaces/list-steps.js', 'helpers/surfaces/menu-steps.js', 'helpers/surfaces/menu.js',
                'helpers/surfaces/panel-steps.js', 'helpers/surfaces/status.js',
            ],
            rules: {
                'no-restricted-syntax': ['error', NO_ASYNC_WAIT_PREDICATE, ...SUPPORT_MODULE_GUARDS.filter(guard => !guard.message.startsWith('GUARD-2'))],
            },
        },
    ],
    ignorePatterns: [
        '*.min.js',
        'node_modules/**/*',
    ],
    globals: {
        SillyTavern: 'readonly',
    },
    rules: {
        'no-unused-vars': ['error', { args: 'none' }],
        'no-control-regex': 'off',
        'no-constant-condition': ['error', { checkLoops: false }],
        'require-yield': 'off',
        'quotes': ['error', 'single'],
        'semi': ['error', 'always'],
        'indent': ['error', 4, { SwitchCase: 1, FunctionDeclaration: { parameters: 'first' } }],
        'comma-dangle': ['error', 'always-multiline'],
        'eol-last': ['error', 'always'],
        'no-trailing-spaces': 'error',
        'object-curly-spacing': ['error', 'always'],
        'space-infix-ops': 'error',
        'no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
        'no-cond-assign': 'error',
        'no-restricted-syntax': ['error', NO_ASYNC_WAIT_PREDICATE],

        // These rules should eventually be enabled.
        'no-async-promise-executor': 'off',
        'no-inner-declarations': 'off',
    },
    settings: {
        jest: {
            version: 29,
        },
        playwright: {
            // `sizeFreeTestFor()` in helpers/matrix.js hands a spec its `test` or a no-op, so the Playwright rules must see the alias as a test.
            globalAliases: {
                test: ['sizeFreeTest'],
            },
        },
    },
};
