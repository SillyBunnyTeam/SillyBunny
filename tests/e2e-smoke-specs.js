export const SMOKE_SPECS = [
    'sample',
    'home-observers',

    'conversation-start-picker',

    'chat-send-scroll',
    'server-generation-commit',

    'toast-position-setting',

    'popup-scroll',
    'mobile-shell-smoke',

    'frontend/CoreBrowserParity',
];

// Large specs contribute only their `@smoke`-tagged tests so the PR suite stays within budget.
export const SMOKE_TAGGED_SPECS = [
    'character-list',
    'world-info-editor',
    'golden-prompts',
];
