import { describe, expect, test } from '@jest/globals';
import * as acorn from 'acorn';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fixturePath = 'tests/support/fixtures/import-cycles.json';
const readJson = file => JSON.parse(fs.readFileSync(path.join(repoRoot, file), 'utf8'));
const fixture = readJson(fixturePath);

/**
 * SillyTavern's own modules. The ratchet does not judge them: SillyTavern has a cycle of its own around
 * `public/script.js`, and a sync that changes it must not fail a check of SillyBunny's code.
 */
const upstreamModules = new Set([
    ...readJson('tests/support/fixtures/upstream-origin-public-files.json'),
    ...readJson('tests/support/fixtures/source-size-ceilings.json').upstreamServerModules,
]);

const MODULE_ROOTS = ['public/scripts', 'src'];
const MODULE_FILES = ['public/script.js'];
// Vendored code cannot import a SillyBunny module, and its bundles are large, so it is left out of the graph.
const VENDORED_FOLDERS = [
    'public/scripts/extensions/third-party/',
    'public/scripts/extensions/quick-image-gen/',
    'public/scripts/extensions/guided-generations/',
    'public/scripts/extensions/input-history/',
    'public/scripts/extensions/sillybunny-debugger/lib/',
];

function listModules() {
    const walk = (directory) => {
        const absolute = path.join(repoRoot, directory);
        if (!fs.existsSync(absolute)) {
            return [];
        }
        return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
            const relative = `${directory}/${entry.name}`;
            if (entry.isDirectory()) {
                return entry.name === 'node_modules' ? [] : walk(relative);
            }
            return /\.m?js$/.test(entry.name) ? [relative] : [];
        });
    };
    return [...MODULE_FILES, ...MODULE_ROOTS.flatMap(walk)]
        .filter(file => !VENDORED_FOLDERS.some(folder => file.startsWith(folder)))
        .sort();
}

/**
 * The specifiers of the static imports of a module: `import ... from` and `export ... from`. An `import()` expression
 * is left out on purpose, because the module that it names loads later and cannot be part of a load-order cycle.
 *
 * @param {string} source
 * @returns {string[]}
 */
function staticImportSpecifiers(source) {
    let program;
    try {
        program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
    } catch {
        // A classic script has no import declarations. A file that is neither a module nor a script throws here, because
        // a file that the parser cannot read would lose its edges without a sign.
        acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
        return [];
    }
    return program.body
        .filter(node => ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source)
        .map(node => String(node.source.value));
}

/**
 * @param {string} from The importing module, relative to the repository.
 * @param {string} specifier
 * @returns {string|null} The imported file, or null for a package or a URL.
 */
function resolveSpecifier(from, specifier) {
    // A cache key (`./x.js?v=1`) or fragment (`./x.js#a`) names the same module.
    const clean = specifier.split(/[?#]/)[0];
    if (clean.startsWith('./') || clean.startsWith('../')) {
        return path.posix.join(path.posix.dirname(from), clean);
    }
    // The browser resolves a root-relative specifier against the origin, which serves `public/`.
    if (clean.startsWith('/') && from.startsWith('public/')) {
        return path.posix.join('public', path.posix.normalize(clean).replace(/^\/+/, ''));
    }
    return null;
}

/**
 * @param {string[]} files
 * @param {(file: string) => string} read
 * @returns {Map<string, string[]>} For each module, the modules of `files` that it imports statically.
 */
function buildGraph(files, read) {
    const known = new Set(files);
    return new Map(files.map((file) => {
        const targets = staticImportSpecifiers(read(file))
            .map(specifier => resolveSpecifier(file, specifier))
            .filter(target => target !== null && target !== file && known.has(target));
        return [file, [...new Set(targets)]];
    }));
}

/**
 * The groups of modules that reach each other through static imports (Tarjan's strongly connected components,
 * iterative so deep module graphs cannot hit call-stack limits).
 *
 * @param {Map<string, string[]>} graph
 * @returns {string[][]} Every group of two or more modules.
 */
function findCycles(graph) {
    const state = new Map();
    const stack = [];
    const cycles = [];
    let counter = 0;
    const enter = (node) => {
        state.set(node, { index: counter, low: counter, onStack: true });
        counter += 1;
        stack.push(node);
        return { node, targets: graph.get(node) ?? [], next: 0 };
    };
    for (const start of graph.keys()) {
        if (state.has(start)) {
            continue;
        }
        const work = [enter(start)];
        while (work.length > 0) {
            const frame = work[work.length - 1];
            const own = state.get(frame.node);
            if (frame.next < frame.targets.length) {
                const target = frame.targets[frame.next];
                frame.next += 1;
                if (!state.has(target)) {
                    work.push(enter(target));
                } else if (state.get(target).onStack) {
                    own.low = Math.min(own.low, state.get(target).index);
                }
                continue;
            }
            work.pop();
            if (work.length > 0) {
                const parent = state.get(work[work.length - 1].node);
                parent.low = Math.min(parent.low, own.low);
            }
            if (own.low === own.index) {
                const members = [];
                let member;
                do {
                    member = stack.pop();
                    state.get(member).onStack = false;
                    members.push(member);
                } while (member !== frame.node);
                if (members.length > 1) {
                    cycles.push(members.sort());
                }
            }
        }
    }
    return cycles;
}

/**
 * @param {Map<string, string[]>} graph
 * @param {Set<string>} members The cycle that `start` is in.
 * @param {string} start
 * @returns {string[]} The shortest chain of imports from `start` back to `start`, with `start` at both ends.
 */
function shortestPathBack(graph, members, start) {
    const cameFrom = new Map();
    const queue = [start];
    while (queue.length > 0) {
        const node = queue.shift();
        for (const target of graph.get(node) ?? []) {
            if (target === start) {
                const chain = [start];
                for (let step = node; step !== start; step = cameFrom.get(step)) {
                    chain.push(step);
                }
                return [start, ...chain.slice(1).reverse(), start];
            }
            if (members.has(target) && !cameFrom.has(target)) {
                cameFrom.set(target, node);
                queue.push(target);
            }
        }
    }
    return [start];
}

/**
 * @param {object} input
 * @param {Map<string, string[]>} input.graph
 * @param {(file: string) => boolean} input.isUpstream
 * @param {string[]} input.listed The modules that the fixture allows inside a cycle.
 * @returns {string[]} One message for each thing that is wrong, each with what to do about it.
 */
function findProblems({ graph, isUpstream, listed }) {
    const problems = [];
    const cycleOf = new Map();
    for (const members of findCycles(graph)) {
        const set = new Set(members);
        for (const member of members) {
            cycleOf.set(member, set);
        }
    }
    for (const [file, members] of cycleOf) {
        if (isUpstream(file) || listed.includes(file)) {
            continue;
        }
        const chain = shortestPathBack(graph, members, file).join(' imports ');
        problems.push(`${file} is in a static import cycle of ${members.size} modules: ${chain}. A module in a cycle cannot load without the others, and an import that it uses while it loads may not be initialised yet. Cut one import of the chain: move the shared piece into a module that both sides import, pass it in as an argument, or load it with import(). If the cycle must stay, add "${file}" to "ownModulesInCycles" in ${fixturePath}.`);
    }
    for (const file of listed) {
        if (!graph.has(file)) {
            problems.push(`${file} is in "ownModulesInCycles" in ${fixturePath} and is not a module any more. Remove the entry.`);
        } else if (isUpstream(file)) {
            problems.push(`${file} is in "ownModulesInCycles" in ${fixturePath} and is one of SillyTavern's files, which the ratchet does not judge. Remove the entry.`);
        } else if (!cycleOf.has(file)) {
            problems.push(`${file} is in "ownModulesInCycles" in ${fixturePath} and is not in a static import cycle any more. Remove the entry.`);
        }
    }
    return problems.sort();
}

describe('the rules of the import cycle ratchet', () => {
    const graphOf = edges => new Map(Object.entries(edges));
    const none = () => false;

    test('a module of SillyBunny in a cycle that the list does not name is a problem, with the chain of imports that closes the cycle', () => {
        const graph = graphOf({ 'a.js': ['b.js'], 'b.js': ['c.js'], 'c.js': ['a.js', 'd.js'], 'd.js': [] });

        const problems = findProblems({ graph, isUpstream: none, listed: ['b.js', 'c.js'] });

        expect(problems).toHaveLength(1);
        expect(problems[0]).toMatch(/^a\.js is in a static import cycle of 3 modules: a\.js imports b\.js imports c\.js imports a\.js\. /);
        expect(problems[0]).toContain(`add "a.js" to "ownModulesInCycles" in ${fixturePath}`);
    });

    test('the chain is the shortest way back, not the first one found', () => {
        const graph = graphOf({ 'a.js': ['b.js', 'd.js'], 'b.js': ['c.js'], 'c.js': ['a.js'], 'd.js': ['a.js'] });

        expect(shortestPathBack(graph, new Set(graph.keys()), 'a.js')).toEqual(['a.js', 'd.js', 'a.js']);
    });

    test('a listed module in a cycle is not a problem, and neither is a module outside every cycle', () => {
        const graph = graphOf({ 'a.js': ['b.js'], 'b.js': ['a.js'], 'c.js': ['a.js'], 'd.js': [] });

        expect(findProblems({ graph, isUpstream: none, listed: ['a.js', 'b.js'] })).toEqual([]);
    });

    test('one of SillyTavern\'s modules in a cycle is never a problem, and the module of SillyBunny beside it is', () => {
        const graph = graphOf({ 'upstream.js': ['own.js'], 'own.js': ['upstream.js'] });

        const problems = findProblems({ graph, isUpstream: file => file === 'upstream.js', listed: [] });

        expect(problems).toEqual([expect.stringMatching(/^own\.js is in a static import cycle of 2 modules: own\.js imports upstream\.js imports own\.js\. /)]);
    });

    test('a listed module that has left its cycle is a problem, so that the list can only shrink', () => {
        const graph = graphOf({ 'a.js': ['b.js'], 'b.js': [] });

        expect(findProblems({ graph, isUpstream: none, listed: ['a.js'] })).toEqual([
            `a.js is in "ownModulesInCycles" in ${fixturePath} and is not in a static import cycle any more. Remove the entry.`,
        ]);
    });

    test('a listed name that is not a module, or that is one of SillyTavern\'s, is a problem', () => {
        const graph = graphOf({ 'upstream.js': ['own.js'], 'own.js': ['upstream.js'] });

        const problems = findProblems({ graph, isUpstream: file => file === 'upstream.js', listed: ['gone.js', 'own.js', 'upstream.js'] });

        expect(problems).toEqual([
            expect.stringMatching(/^gone\.js is in "ownModulesInCycles" .* is not a module any more\. Remove the entry\.$/),
            expect.stringMatching(/^upstream\.js is in "ownModulesInCycles" .* one of SillyTavern's files, .* Remove the entry\.$/),
        ]);
    });

    test('two cycles that do not touch are found apart, each with its own size', () => {
        const graph = graphOf({ 'a.js': ['b.js'], 'b.js': ['a.js'], 'c.js': ['d.js'], 'd.js': ['e.js'], 'e.js': ['c.js'], 'f.js': ['a.js', 'c.js'] });

        expect(findCycles(graph).sort((left, right) => left.length - right.length)).toEqual([['a.js', 'b.js'], ['c.js', 'd.js', 'e.js']]);
    });

    test('static imports and re-exports are edges, and an import() expression is not', () => {
        const source = [
            'import { a } from \'./a.js\';',
            'import \'./side-effect.js\';',
            'export { b } from \'../b.js\';',
            'export * from \'./c.js\';',
            'export const own = 1;',
            'const lazy = () => import(\'./lazy.js\');',
        ].join('\n');

        expect(staticImportSpecifiers(source)).toEqual(['./a.js', './side-effect.js', '../b.js', './c.js']);
    });

    test('a relative specifier resolves against its module, a root-relative one against public/, and a cache key is cut off', () => {
        expect(resolveSpecifier('public/scripts/extensions/x/index.js', '../../utils.js')).toBe('public/scripts/utils.js');
        expect(resolveSpecifier('public/scripts/extensions/x/index.js', '/scripts/popup.js')).toBe('public/scripts/popup.js');
        expect(resolveSpecifier('public/scripts/a.js', './b.js?v=3')).toBe('public/scripts/b.js');
        expect(resolveSpecifier('src/a.js', 'node:fs')).toBeNull();
        expect(resolveSpecifier('src/a.js', '/etc/passwd')).toBeNull();
    });

    test('a classic script has no edges, and a file that does not parse fails loudly', () => {
        expect(staticImportSpecifiers('var legacy = 1; with (legacy) {}')).toEqual([]);
        expect(() => staticImportSpecifiers('import { broken from')).toThrow(SyntaxError);
    });

    test('an import of a file outside the graph, or of the module itself, is not an edge', () => {
        const sources = { 'public/scripts/a.js': 'import \'./b.js\';\nimport \'./a.js\';\nimport \'../lib.js\';', 'public/scripts/b.js': '' };

        expect(buildGraph(Object.keys(sources), file => sources[file])).toEqual(new Map([['public/scripts/a.js', ['public/scripts/b.js']], ['public/scripts/b.js', []]]));
    });
});

describe('the import cycle ratchet of SillyBunny\'s own modules', () => {
    const graph = buildGraph(listModules(), file => fs.readFileSync(path.join(repoRoot, file), 'utf8'));

    test('the graph holds the browser modules and the server modules', () => {
        expect([...graph.keys()]).toEqual(expect.arrayContaining([
            'public/script.js',
            'public/scripts/i18n.js',
            'public/scripts/sillybunny-editor/dialog.js',
            'public/scripts/extensions/in-chat-agents/agent-runner.js',
            'src/conversation-store.js',
        ]));
        expect(graph.get('public/scripts/sillybunny-editor/dialog.js')).toContain('public/scripts/i18n.js');
    });

    test('the list names each module once, in order', () => {
        expect(fixture.ownModulesInCycles).toEqual([...new Set(fixture.ownModulesInCycles)].sort());
    });

    test('no module of SillyBunny joins a static import cycle, and the list names only modules that are still in one', () => {
        expect(findProblems({ graph, isUpstream: file => upstreamModules.has(file), listed: fixture.ownModulesInCycles })).toEqual([]);
    });
});
