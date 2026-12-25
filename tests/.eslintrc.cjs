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
            files: ['*.e2e.js', 'support/helpers/chat-scroll-regression-helpers.js', 'frontend/frontent-test-utils.js'],
            plugins: ['playwright'],
            extends: ['plugin:playwright/recommended'],
        },
        {
            // SillyBunny: the guards that keep the old forms of starting the app and answering a route out of the specs. They are
            // an override here, after the rules above, because a rule of an extended config would lose to them.
            files: ['**/*.js'],
            extends: ['./eslint-support-guards.cjs'],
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
        // SillyBunny: ban async waitForFunction() predicates because Playwright treats truthy Promises as immediate matches.
        'no-restricted-syntax': [
            'error',
            {
                selector: 'CallExpression[callee.property.name=\'waitForFunction\'] > :matches(ArrowFunctionExpression, FunctionExpression)[async=true]',
                message: 'Do not pass an async predicate to waitForFunction(); use expect.poll() with page.evaluate() or wait on a synchronous predicate.',
            },
        ],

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
