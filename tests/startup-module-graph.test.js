import { describe, expect, test } from '@jest/globals';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicRoot = fileURLToPath(new URL('../public/', import.meta.url));

function stripComments(source) {
    let out = '';
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        const next = source[i + 1];
        if (ch === '/' && next === '/') {
            while (i < source.length && source[i] !== '\n') i++;
            if (i < source.length) out += '\n';
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
            i++;
            continue;
        }
        if (ch === '\'' || ch === '"' || ch === '`') {
            const quote = ch;
            out += ch;
            i++;
            while (i < source.length) {
                const c = source[i];
                out += c;
                if (c === '\\') {
                    i++;
                    if (i < source.length) out += source[i];
                } else if (c === quote) {
                    break;
                }
                i++;
            }
            continue;
        }
        out += ch;
    }
    return out;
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
        const source = stripComments(readFileSync(file, 'utf8'));
        const imports = source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[^;'"()]*?\s+from\s*)?['"]([^'"]+)['"]/g);
        for (const [, specifier] of imports) {
            if (specifier.startsWith('.')) {
                visit(path.resolve(path.dirname(file), specifier));
            } else if (specifier.startsWith('/')) {
                visit(path.join(publicRoot, specifier.slice(1)));
            }
        }
    };
    for (const entrypoint of entrypoints) visit(path.join(publicRoot, entrypoint));
    return { missing, visited };
}

// Each eager module is one more request on every start (docs/lessons/startup-and-lazy-loading.md).
const MAX_EAGER_MODULES = 445;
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
            'scripts/sillybunny-tabs/persona-picker.js',
        ];
        for (const file of lazy) {
            expect(existsSync(path.join(publicRoot, file))).toBe(true);
            expect(eager.has(path.join(publicRoot, file))).toBe(false);
        }
    });
});
