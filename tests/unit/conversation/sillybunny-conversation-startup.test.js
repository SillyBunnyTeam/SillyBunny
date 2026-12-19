/* global globalThis */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, jest, test } from '@jest/globals';

const publicScripts = fileURLToPath(new URL('../../../public/scripts/', import.meta.url));
const conversationDirectory = path.join(publicScripts, 'sillybunny-conversation') + path.sep;
const entry = path.join(publicScripts, 'sillybunny-conversation.js');

// The modules that a start fetches for the mode: `tests/e2e/settings/frontend-performance.e2e.js` counts every one of them against
// STARTUP_RESOURCE_LIMIT. A module belongs here only when the page of a user who has no conversation needs it: the start
// of the data module on SETTINGS_LOADED, the unread badges and the favicon, the notifications, and Home's recents.
// Legacy localStorage migration loads only when legacy keys exist. The worker, the asides, the reply stream and the
// generation behind them are the runtime (`runtime.js`), and the interface is the workspace (`chrome.js`). Both load
// through `lazy-parts.js`.
const STARTUP_MODULES = [
    'constants.js',
    'context.js',
    'conversation-data-browser.js',
    'conversation-data-merge.js',
    'conversation-data.js',
    'conversation-summary.js',
    'deletion-guards.js',
    'init.js',
    'lazy-parts.js',
    'notifications.js',
    'pending-reply.js',
    'reminders.js',
    'render-scheduler.js',
    'settings-store.js',
    'state.js',
];

const STATIC_IMPORT = /(?:^|\n)\s*(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT = /import\(\s*['"]([^'"]+)['"]\s*\)/g;

/** The source without its comments, whose JSDoc types name modules with `import('...')`. */
function readCode(file) {
    return readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function resolveRelative(from, specifier) {
    return specifier.startsWith('.') ? path.resolve(path.dirname(from), specifier) : null;
}

/** The modules of the mode that a start file imports with `import`, each with the module that pulled it in. */
function findStaticClosure(start = entry) {
    const importedBy = new Map([[start, null]]);
    const queue = [start];
    while (queue.length) {
        const file = queue.shift();
        for (const [, specifier] of readCode(file).matchAll(STATIC_IMPORT)) {
            const target = resolveRelative(file, specifier);
            if (target && target.startsWith(conversationDirectory) && !importedBy.has(target)) {
                importedBy.set(target, file);
                queue.push(target);
            }
        }
    }
    return importedBy;
}

function describeChain(importedBy, file) {
    const chain = [];
    for (let current = file; current; current = importedBy.get(current)) {
        chain.unshift(path.basename(current));
    }
    return chain.join(' -> ');
}

describe('the modules that the startup of Conversation Mode imports', () => {
    test('are the ones that the page of a user without a conversation needs, with no interface or runtime module', () => {
        const importedBy = findStaticClosure();
        const startup = [...importedBy.keys()].filter(file => file !== entry);
        const unexpected = startup
            .filter(file => !STARTUP_MODULES.includes(path.relative(conversationDirectory, file)))
            .map(file => describeChain(importedBy, file));

        expect(unexpected).toEqual([]);
        expect(startup.map(file => path.relative(conversationDirectory, file)).sort()).toEqual(STARTUP_MODULES);
    });

    test('do not pull any Conversation module into the Roleplay message actions entrypoint at startup', () => {
        // `sillybunny-message-actions.js` loads with the page; the Conversation message menu initializes when the workspace opens.
        const startup = [...findStaticClosure(path.join(publicScripts, 'sillybunny-message-actions.js')).keys()]
            .filter(file => file.startsWith(conversationDirectory))
            .map(file => path.relative(conversationDirectory, file));

        expect(startup).toEqual([]);
    });

    test('reach the workspace and the runtime only through dynamic imports in lazy-parts.js', () => {
        const source = readCode(path.join(conversationDirectory, 'lazy-parts.js'));
        const staticTargets = [...source.matchAll(STATIC_IMPORT)].map(([, specifier]) => specifier);
        const dynamicTargets = [...source.matchAll(DYNAMIC_IMPORT)].map(([, specifier]) => specifier);

        expect(staticTargets).not.toContain('./chrome.js');
        expect(staticTargets).not.toContain('./runtime.js');
        expect(dynamicTargets.sort()).toEqual(['./chrome.js', './runtime.js']);
    });

    test('completes startup when accessing localStorage throws SecurityError', async () => {
        jest.resetModules();
        const prevWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
        const prevLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        const importLegacyLocalStorage = jest.fn(async () => 'none');
        const updateConversationNotificationIndicators = jest.fn();
        const startConversationWorker = jest.fn();
        const scheduleInterfaceRefresh = jest.fn();

        try {
            Object.defineProperty(globalThis, 'window', {
                configurable: true,
                value: {
                    addEventListener: jest.fn(),
                    removeEventListener: jest.fn(),
                    dispatchEvent: jest.fn(),
                },
            });
            Object.defineProperty(globalThis, 'localStorage', {
                configurable: true,
                get() {
                    throw Object.assign(new Error('Storage access is restricted'), { name: 'SecurityError' });
                },
            });

            await jest.unstable_mockModule('../../../public/scripts/events.js', () => ({
                eventSource: { on: jest.fn() },
                event_types: {
                    APP_READY: 'app_ready',
                    CHARACTER_DELETED: 'character_deleted',
                    CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
                    CHARACTER_RENAMED: 'character_renamed',
                    CHAT_CHANGED: 'chat_changed',
                    CHAT_LOADED: 'chat_loaded',
                    GENERATION_ENDED: 'generation_ended',
                    GENERATION_STARTED: 'generation_started',
                    GENERATION_STOPPED: 'generation_stopped',
                    ONLINE_STATUS_CHANGED: 'online_status_changed',
                    PERSONA_CHANGED: 'persona_changed',
                    PERSONA_DELETED: 'persona_deleted',
                    SETTINGS_LOADED: 'settings_loaded',
                    USER_MESSAGE_RENDERED: 'user_message_rendered',
                },
            }));
            await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings: {} }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/context.js', () => ({
                getConversationGroupById: () => null,
            }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/conversation-data-browser.js', () => ({
                conversationData: { onRemoval: jest.fn(), subscribe: jest.fn(), whenReady: () => Promise.resolve() },
                installConversationDataHooks: jest.fn(),
            }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/deletion-guards.js', () => ({
                generationTargets: new Set(),
                installPageLeaveEffects: jest.fn(),
                installRemovalEffects: jest.fn(),
            }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/lazy-parts.js', () => ({
                bindWorkspacePrefetch: jest.fn(),
                disableConversationModeForCurrentCharacter: jest.fn(),
                handleRoleplayCharacterMessage: jest.fn(),
                handleRoleplayUserMessage: jest.fn(),
                installConversationReplyStream: jest.fn(),
                openConversationWorkspaceFromRequest: jest.fn(),
                selectConversation: jest.fn(),
                startConversationWorker,
            }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/legacy-import.js', () => ({
                importLegacyLocalStorage,
            }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/notifications.js', () => ({
                getActiveConversationKey: () => '',
                updateConversationNotificationIndicators,
                updateModeToggleUnread: jest.fn(),
            }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/render-scheduler.js', () => ({
                scheduleConversationListRender: jest.fn(),
                scheduleInterfaceRefresh,
            }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/settings-store.js', () => ({
                hasAnyConversationModeUsage: () => true,
            }));
            await jest.unstable_mockModule('../../../public/scripts/sillybunny-conversation/state.js', () => ({
                conversationState: {
                    autoWorkerStarted: false,
                    conversationReplyTarget: null,
                    conversationSelectedGroupId: null,
                    conversationWorkspaceOpen: false,
                    initialized: false,
                },
                sendQueue: [],
                setExternalConversationGenerationActive: jest.fn(),
            }));

            const { init } = await import('../../../public/scripts/sillybunny-conversation/init.js');
            init();
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(importLegacyLocalStorage).not.toHaveBeenCalled();
            expect(updateConversationNotificationIndicators).toHaveBeenCalled();
            expect(startConversationWorker).toHaveBeenCalledTimes(1);
            expect(scheduleInterfaceRefresh).toHaveBeenCalledTimes(1);
        } finally {
            if (prevLocalStorageDescriptor) {
                Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDescriptor);
            } else {
                delete globalThis.localStorage;
            }
            if (prevWindowDescriptor) {
                Object.defineProperty(globalThis, 'window', prevWindowDescriptor);
            } else {
                delete globalThis.window;
            }
        }
    });
});

describe('the top bar and the mode', () => {
    // The mode publishes its unread count on the root element, and the bar draws it. The bar loads at start-up, so an import of
    // `notifications.js` (or of the entry) would put the whole mode into its import graph.
    const BAR_FILES = [
        path.join(publicScripts, 'sillybunny-tabs.js'),
        ...readdirSync(path.join(publicScripts, 'sillybunny-tabs')).filter(name => name.endsWith('.js')).map(name => path.join(publicScripts, 'sillybunny-tabs', name)),
    ];

    /** The files of the mode (its entry and its folder) that a file imports with `import` or `export ... from`. */
    const modeImportsOf = file => [...readCode(file).matchAll(STATIC_IMPORT)]
        .map(([, specifier]) => resolveRelative(file, specifier))
        .filter(target => target && (target === entry || target.startsWith(conversationDirectory)))
        .map(target => path.relative(publicScripts, target).split(path.sep).join('/'));

    test('the bar imports the constants and the state of the mode and nothing else', () => {
        const imports = Object.fromEntries(BAR_FILES.map(file => [path.relative(publicScripts, file).split(path.sep).join('/'), modeImportsOf(file).sort()]).filter(([, imported]) => imported.length));

        expect(imports).toEqual({
            'sillybunny-tabs.js': ['sillybunny-conversation/constants.js', 'sillybunny-conversation/state.js'],
            'sillybunny-tabs/persona-picker.js': ['sillybunny-conversation/constants.js'],
        });
    });

    test('those two modules import nothing of the mode in turn', () => {
        const closure = [...findStaticClosure(path.join(publicScripts, 'sillybunny-tabs.js')).keys()].map(file => path.relative(publicScripts, file).split(path.sep).join('/'));

        expect(closure.sort()).toEqual(['sillybunny-conversation/constants.js', 'sillybunny-conversation/state.js', 'sillybunny-tabs.js']);
    });
});
