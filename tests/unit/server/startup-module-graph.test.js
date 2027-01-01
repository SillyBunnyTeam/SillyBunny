import { describe, expect, test } from '@jest/globals';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicRoot = fileURLToPath(new URL('../../../public/', import.meta.url));

const STARTUP_LIST_FILE = fileURLToPath(new URL('../../support/fixtures/startup-modules.txt', import.meta.url));
const extensionsRoot = path.join(publicRoot, 'scripts', 'extensions');

/**
 * Every module that a static `import` or `export ... from` reaches from the entries, with the module that pulled it
 * in. A root-relative specifier (`/scripts/utils.js`) is a real edge too: the browser resolves it against the origin.
 */
function collectStaticModules(entrypoints) {
    const importedBy = new Map();
    const missing = new Set();
    const queue = [];
    const enqueue = (file, from) => {
        if (importedBy.has(file) || missing.has(file)) return;
        if (!existsSync(file)) {
            missing.add(file);
            return;
        }
        importedBy.set(file, from);
        queue.push(file);
    };
    for (const entrypoint of entrypoints) enqueue(path.join(publicRoot, entrypoint), null);
    while (queue.length) {
        const file = queue.shift();
        const source = readFileSync(file, 'utf8');
        const imports = source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[^;'"()]*?\s+from\s*)?['"]([^'"]+)['"]/g);
        for (const [, specifier] of imports) {
            if (specifier.startsWith('.')) enqueue(path.resolve(path.dirname(file), specifier), file);
            else if (specifier.startsWith('/')) enqueue(path.join(publicRoot, specifier), file);
        }
    }
    return { missing, visited: new Set(importedBy.keys()), importedBy };
}

/** The entry file of each built-in extension that the app loads at start (`bundled_opt_in` ones wait for the user). */
function getBuiltInExtensionEntries() {
    const entries = [];
    for (const directory of readdirSync(extensionsRoot, { withFileTypes: true })) {
        const manifestFile = path.join(extensionsRoot, directory.name, 'manifest.json');
        if (!directory.isDirectory() || !existsSync(manifestFile)) continue;
        const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
        if (manifest.js && manifest.bundled_opt_in !== true) {
            entries.push(path.relative(publicRoot, path.join(extensionsRoot, directory.name, manifest.js)).split(path.sep).join('/'));
        }
    }
    return entries.sort();
}

function describeChain(importedBy, file) {
    const chain = [];
    for (let current = file; current; current = importedBy.get(current)) chain.unshift(path.relative(publicRoot, current));
    return chain.join(' -> ');
}

describe('startup module graph', () => {
    function getStartupModules() {
        const html = readFileSync(path.join(publicRoot, 'index.html'), 'utf8');
        const entrypoints = [
            ...Array.from(html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)(?:\?[^" ]*)?"[^>]*>/g), match => match[1]),
            ...Array.from(html.matchAll(/<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"?]+)(?:\?[^" ]*)?"[^>]*>/g), match => match[1]),
            ...getBuiltInExtensionEntries(),
        ];
        expect(entrypoints).toContain('script.js');
        expect(entrypoints).toContain('scripts/extensions/in-chat-agents/index.js');
        return collectStaticModules(entrypoints);
    }

    test('ships every local module required to build the top menu on a clean install', () => {
        const { missing } = getStartupModules();
        expect([...missing].map(file => path.relative(publicRoot, file))).toEqual([]);
    });

    test('keeps optional administration and cleanup out of eager imports', () => {
        const { visited: eager } = getStartupModules();
        // Each of these is created with `createDeferredModule()` or `import()` and loads on first use.
        for (const deferred of [
            'sillybunny-server-tools.js',
            'data-maid-dialog.js',
            'sillybunny-settings-search.js',
            'sillybunny-tabs/chat-actions-search.js',
        ]) {
            expect(eager.has(path.join(publicRoot, 'scripts', deferred))).toBe(false);
        }
        // Live provider exports remain available to third-party extensions at startup.
        for (const shared of ['openai.js', 'textgen-settings.js', 'kai-settings.js', 'nai-settings.js', 'server-restart-monitor.js']) {
            expect(eager.has(path.join(publicRoot, 'scripts', shared))).toBe(true);
        }
    });

    test('the press that opens the notification centre asks for all of its files at once, and not for one after the other', () => {
        const { visited: eager } = getStartupModules();
        const centre = 'scripts/sillybunny-notification-centre.js';
        const needed = [...collectStaticModules([centre, 'scripts/sillybunny-running-work.js']).visited].filter(file => !eager.has(file))
            .map(file => path.relative(publicRoot, file).split(path.sep).join('/'));
        const tabs = readFileSync(path.join(publicRoot, 'scripts', 'sillybunny-tabs.js'), 'utf8');
        const asked = tabs.match(/const loadNotificationParts = [\s\S]*?\n\]\);/)[0].matchAll(/import\('\.\/([^']+)'\)/g);
        expect([centre, ...Array.from(asked, match => `scripts/${match[1]}`)].sort()).toEqual(needed.sort());
    });

    test('loads no module at start that the recorded list does not name', () => {
        const { visited, importedBy } = getStartupModules();
        const recorded = new Set(readFileSync(STARTUP_LIST_FILE, 'utf8').split('\n').filter(Boolean));
        const current = [...visited].map(file => path.relative(publicRoot, file).split(path.sep).join('/')).sort();

        const added = current.filter(file => !recorded.has(file));
        const addedMessage = added.map(file => `  ${file}\n    via ${describeChain(importedBy, path.join(publicRoot, file))}`).join('\n');
        expect(added.length === 0 ? '' : `${added.length} new start-up module(s) (every user downloads each before the first paint):\n${addedMessage}\n` +
            'Load it with createLazyController() or import() on first use. Do not edit tests/support/fixtures/startup-modules.txt to make this pass: ' +
            'an addition to the start-up set needs the maintainer.').toBe('');

        const currentSet = new Set(current);
        const removed = [...recorded].filter(file => !currentSet.has(file));
        expect(removed.length === 0 ? '' : `${removed.length} module(s) left the start-up set (or were renamed): ${removed.join(', ')}. ` +
            'Remove them from tests/support/fixtures/startup-modules.txt (one sorted path per line, relative to public/).').toBe('');
    });

    test('keeps modules that load on a user action out of the eager graph', () => {
        const { visited: eager } = getStartupModules();
        const lazy = [
            'scripts/sillybunny-data-security.js',
            'scripts/sillybunny-splash-setting.js',
            'scripts/sillybunny-tabs/backend-panels.js',
            'scripts/sillybunny-tabs/character-panel.js',
            'scripts/sillybunny-tabs/importer-ui.js',
            'scripts/sillybunny-tabs/interface-settings-ui.js',
            'scripts/sillybunny-switcher/index.js',
            'scripts/sillybunny-notification-centre.js',
            'scripts/sillybunny-server-notifications.js',
            'scripts/sillybunny-signed-out.js',
            'scripts/sillybunny-conversation/legacy-import.js',
            'scripts/sillybunny-conversation/conversation-store-utils.js',
            'scripts/sillybunny-conversation/schedule-utils.js',
            'scripts/sillybunny-conversation/message-menu.js',
            'scripts/sillybunny-conversation/memory-utils.js',
            'scripts/sillybunny-editor/adapters/data-bank-dialog.js',
            'scripts/sillybunny-editor/adapters/misc-dialogs.js',
            'scripts/sillybunny-editor/adapters/preset-lorebook-dialogs.js',
            'scripts/sillybunny-editor/adapters/window-content-dialogs.js',
            'scripts/sillybunny-editor/adapters/window-tools-dialogs.js',
            'scripts/sillybunny-home/greeting-art-viewer.js',
            'scripts/sillybunny-home/getting-started-toast.js',
            'scripts/sillybunny-home/menu.js',
            'scripts/sillybunny-home/assistant-chat.js',
            'scripts/sillybunny-home/assistant-actions.js',
            'scripts/sillybunny-home/assistant-managed-actions.js',
            'scripts/sillybunny-tabs/universal-search-panel.js',
        ];
        for (const file of lazy) {
            expect(existsSync(path.join(publicRoot, file))).toBe(true);
            expect(eager.has(path.join(publicRoot, file))).toBe(false);
        }
    });
});
