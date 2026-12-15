import { describe, expect, test } from '@jest/globals';
import * as acorn from 'acorn';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));

function parseStaticSource(source) {
    try {
        return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
    } catch {
        return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
    }
}

function collectStaticModules(entrypoints) {
    const visited = new Set();
    const missing = new Set();
    const visit = file => {
        if (visited.has(file)) return;
        if (!existsSync(file)) {
            missing.add(file);
            return;
        }
        visited.add(file);
        const ast = parseStaticSource(readFileSync(file, 'utf8'));
        for (const node of ast.body) {
            if (
                (node.type !== 'ImportDeclaration' && node.type !== 'ExportNamedDeclaration' && node.type !== 'ExportAllDeclaration')
                || typeof node.source?.value !== 'string'
            ) {
                continue;
            }
            const specifier = node.source.value.split(/[?#]/, 1)[0];
            if (specifier.startsWith('.')) {
                visit(path.resolve(path.dirname(file), specifier));
            } else if (specifier.startsWith('/') && !specifier.startsWith('//')) {
                visit(path.join(publicRoot, specifier.slice(1)));
            }
        }
    };
    for (const entrypoint of entrypoints) visit(path.join(publicRoot, entrypoint));
    return { missing, visited };
}

// Each eager module is one more request on every start (docs/lessons/startup-and-lazy-loading.md).
const MAX_EAGER_MODULES = 409;
const LIMIT_GUIDANCE = 'Load the new module on first use with createLazyController() or import(), as docs/lessons/startup-and-lazy-loading.md describes. '
    + 'When a module leaves the start-up graph, lower MAX_EAGER_MODULES in this file to the new count. '
    + 'Raise it only with the approval of a maintainer.';

describe('startup module graph', () => {
    function getStartupModules() {
        const html = readFileSync(path.join(publicRoot, 'index.html'), 'utf8');
        const entrypoints = [
            ...Array.from(html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)(?:\?[^" ]*)?"[^>]*>/g), match => match[1]),
            ...Array.from(html.matchAll(/<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"?]+)(?:\?[^" ]*)?"[^>]*>/g), match => match[1]),
        ];
        expect(entrypoints).toContain('script.js');
        return collectStaticModules(entrypoints);
    }

    test('ships every local module required to build the top menu on a clean install', () => {
        const { missing } = getStartupModules();
        expect([...missing].map(file => path.relative(publicRoot, file))).toEqual([]);
    });

    test('keeps optional administration and cleanup out of eager imports', () => {
        const { visited: eager } = getStartupModules();
        for (const deferred of ['sillybunny-server-tools.js', 'data-maid-dialog.js']) {
            expect(eager.has(path.join(publicRoot, 'scripts', deferred))).toBe(false);
        }
        // Live provider exports remain available to third-party extensions at startup.
        for (const shared of ['openai.js', 'textgen-settings.js', 'kai-settings.js', 'nai-settings.js', 'server-restart-monitor.js']) {
            expect(eager.has(path.join(publicRoot, 'scripts', shared))).toBe(true);
        }
    });

    test('the start-up module graph does not grow: each eager module is a request on every start', () => {
        const { visited: eager } = getStartupModules();
        const failure = eager.size > MAX_EAGER_MODULES
            ? `The start-up graph holds ${eager.size} modules and the limit is ${MAX_EAGER_MODULES}. ${LIMIT_GUIDANCE}`
            : '';
        expect(failure).toBe('');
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
            'scripts/sillybunny-tabs/persona-picker.js',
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
