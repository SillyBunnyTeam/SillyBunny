import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { describe, expect, jest, test } from '@jest/globals';

const publicRoot = fileURLToPath(new URL('../../../public/', import.meta.url));

const registeredMacros = new Map();
await jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ findExtension: jest.fn(() => null) }));
await jest.unstable_mockModule('../../../public/scripts/macros/engine/MacroRegistry.js', () => ({
    MacroCategory: new Proxy({}, { get: (_target, name) => String(name) }),
    MacroRegistry: { registerMacro: (name, definition) => registeredMacros.set(name, definition) },
}));
const { eventSource, event_types } = await import('../../../public/scripts/events.js');
const { registerStateMacros } = await import('../../../public/scripts/macros/definitions/state-macros.js');

/**
 * Every file of the page that mentions `GENERATION_STARTED`, with how its listener treats a dry run (a prompt or token
 * preview that emits the event without sending anything). A file that is not here fails the inventory test until
 * someone reads its listener and adds it.
 * `first`: the listener returns first thing when its third argument is true (the test checks the syntax).
 * `tested`: the test of that title in that file runs the listener with a dry run.
 * `listed`: read by hand; the reason says what a dry run does or does not change there.
 */
const LISTENERS = {
    'script.js': { kind: 'emitter' },
    'scripts/events.js': { kind: 'definition' },
    'scripts/macros.js': { kind: 'first' },
    'scripts/sillybunny-conversation/init.js': { kind: 'first' },
    'scripts/extensions/in-chat-agents/index.js': { kind: 'first' },
    'scripts/macros/definitions/state-macros.js': { kind: 'tested', file: 'tests/unit/chat/generation-started-dry-run.test.js', title: 'names the type of a real start, and not the type of a dry run after it' },
    'scripts/extensions/connection-manager/profile-kept-notices.js': { kind: 'tested', file: 'tests/unit/connections/connection-profile-kept-notices.test.js', title: 'a dry run and an auxiliary generation are not counted' },
    'scripts/sillybunny-message-actions.js': { kind: 'listed', reason: 'closes the action menu unless the third argument is true' },
    'scripts/sillybunny-running-work.js': { kind: 'first' },
    'scripts/sillybunny-tabs.js': { kind: 'listed', reason: 'showReplyAsWork() returns when isDryRun is true, before any state' },
    'scripts/extensions/tts/index.js': { kind: 'listed', reason: 'onGenerationStarted() returns when isDryRun is true, before any state' },
    'scripts/extensions/in-chat-agents/agent-runner.js': { kind: 'listed', reason: 'onGenerationStarted() returns when dryRun is true, after it clears the swipe navigation flag' },
    'scripts/extensions/guided-generations/index.js': { kind: 'listed', reason: 'refreshes the Flush Guides button from the stored guides, which a dry run does not change' },
    'scripts/extensions/input-history/index.js': { kind: 'listed', reason: 'ignores its arguments: a dry run records the last typed text again' },
};

/** @returns {string[]} Paths under public/ of the scripts that the page loads, without vendored code */
function listPageScripts(directory = '') {
    return readdirSync(join(publicRoot, directory)).flatMap((name) => {
        const relative = join(directory, name);
        if (['lib', 'third-party', 'quick-image-gen', 'node_modules'].includes(name)) {
            return [];
        }
        if (statSync(join(publicRoot, relative)).isDirectory()) {
            return listPageScripts(relative);
        }
        return name.endsWith('.js') && readFileSync(join(publicRoot, relative), 'utf8').includes('GENERATION_STARTED') ? [relative] : [];
    });
}

function walk(node, visit) {
    if (!node || typeof node.type !== 'string') {
        return;
    }
    visit(node);
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (child && typeof child === 'object') {
                walk(child, visit);
            }
        }
    }
}

/** The functions that are given to `.on(event_types.GENERATION_STARTED, <function>)` in a file. */
function readInlineListeners(file) {
    const ast = parse(readFileSync(join(publicRoot, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
    const listeners = [];
    walk(ast, (node) => {
        const [event, handler] = node.type === 'CallExpression' ? node.arguments : [];
        if (event?.type === 'MemberExpression' && event.property.name === 'GENERATION_STARTED' && /Function/.test(handler?.type ?? '')) {
            listeners.push(handler);
        }
    });
    return listeners;
}

describe('listeners of GENERATION_STARTED and a dry run', () => {
    test('every file that listens is known, so a new listener is read for the dry-run rule', () => {
        const found = listPageScripts().map(file => file.split('\\').join('/')).sort();

        expect(found).toEqual(Object.keys(LISTENERS).sort());
    });

    test.each(Object.entries(LISTENERS).filter(([, row]) => row.kind === 'first'))('%s: the listener returns first thing when the third argument is true', (file) => {
        const listeners = readInlineListeners(file);

        expect(listeners).toHaveLength(1);
        const [handler] = listeners;
        const dryRun = handler.params[2]?.name;
        const [first] = handler.body.body;
        expect(dryRun).toBeDefined();
        expect(first.type).toBe('IfStatement');
        expect(first.test).toMatchObject({ type: 'Identifier', name: dryRun });
        expect(JSON.stringify(first.consequent)).toMatch(/ReturnStatement/);
    });

    test.each(Object.entries(LISTENERS).filter(([, row]) => row.kind === 'tested'))('%s: the test that runs the listener still exists', (_file, row) => {
        expect(readFileSync(fileURLToPath(new URL(`../../../${row.file}`, import.meta.url)), 'utf8')).toContain(`'${row.title}'`);
    });

    describe('the lastGenerationType macro', () => {
        registerStateMacros();
        const read = () => registeredMacros.get('lastGenerationType').handler();

        test('names the type of a real start, and not the type of a dry run after it', async () => {
            await eventSource.emit(event_types.GENERATION_STARTED, 'swipe', {}, false);
            expect(read()).toBe('swipe');

            await eventSource.emit(event_types.GENERATION_STARTED, 'continue', {}, true);

            expect(read()).toBe('swipe');
        });
    });
});
