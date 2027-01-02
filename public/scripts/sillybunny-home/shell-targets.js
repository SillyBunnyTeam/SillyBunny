/**
 * Where Home sends the user: each target opens one place of the shell through `globalThis.SillyBunnyShell`.
 * Targets keep the shell's own tab ids in one place. Every opener is idempotent: a second call leaves the
 * place open, and `characters` names its tab so the shell does not reopen on the last tab the user visited.
 */
const TARGET_OPENERS = Object.freeze({
    connections: shell => shell.openTab('left', 'connections'),
    presets: shell => shell.openTab('left', 'prompting'),
    characters: shell => shell.openTab('characters', 'characters'),
    personas: shell => shell.openTab('characters', 'persona'),
    'mode-menu': shell => shell.openModeMenu(),
    'ui-theme': shell => shell.revealSetting('right', 'appearance', '#themes'),
    customize: shell => shell.openTab('right'),
    groups: shell => shell.openTab('characters', 'groups'),
    sampling: shell => shell.openTab('left', 'sampling'),
    'prompt-editor': shell => shell.openTab('left', 'editor'),
    formatting: shell => shell.openTab('left', 'context'),
    'world-info': shell => shell.openTab('characters', 'world-info'),
    agents: shell => shell.openTab('left', 'agents'),
    extensions: shell => shell.openTab('right', 'extensions'),
    'chat-style': shell => shell.openTab('right', 'chat-style'),
    backgrounds: shell => shell.openTab('right', 'backgrounds'),
    server: shell => shell.openTab('right', 'server'),
    appearance: shell => shell.openTab('right', 'appearance'),
    interface: shell => shell.openTab('right', 'interface'),
    'data-security': shell => shell.openTab('right', 'data-security'),
});

const REQUIRED_SHELL_METHODS = Object.freeze({
    connections: 'openTab',
    presets: 'openTab',
    characters: 'openTab',
    personas: 'openTab',
    'mode-menu': 'openModeMenu',
    'ui-theme': 'revealSetting',
    customize: 'openTab',
    groups: 'openTab',
    sampling: 'openTab',
    'prompt-editor': 'openTab',
    formatting: 'openTab',
    'world-info': 'openTab',
    agents: 'openTab',
    extensions: 'openTab',
    'chat-style': 'openTab',
    backgrounds: 'openTab',
    server: 'openTab',
    appearance: 'openTab',
    interface: 'openTab',
    'data-security': 'openTab',
});

export const SHELL_TARGETS = Object.freeze(Object.keys(TARGET_OPENERS));

/**
 * @param {string} target One of {@link SHELL_TARGETS}.
 * @param {object} [shell] The shell API.
 * @returns {unknown} Whatever the shell returns, for example a promise that settles when the place is shown.
 */
export function openShellTarget(target, shell = globalThis.SillyBunnyShell) {
    const open = TARGET_OPENERS[target];
    if (!open) {
        throw new Error(`Unknown Home shell target: ${target}`);
    }
    const method = REQUIRED_SHELL_METHODS[target];
    if (typeof shell?.[method] !== 'function') {
        throw new Error(`The shell does not provide ${method}, which the "${target}" target needs.`);
    }
    return open(shell);
}

/**
 * Opens the settings of one extension on the Extensions page.
 * @param {string} selector An element of these settings.
 */
export function openExtensionSettings(selector) {
    return globalThis.SillyBunnyShell?.revealSetting('right', 'extensions', selector);
}
