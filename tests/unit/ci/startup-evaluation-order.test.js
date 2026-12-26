import { describe, expect, test } from '@jest/globals';
import * as acorn from 'acorn';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * The module scripts of a page, in document order. The browser runs them in this order, each after the modules that it
 * imports, so the order of these tags is part of what decides which module body runs first.
 */
function moduleEntries(html) {
    const uncommented = html.replace(/<!--[\s\S]*?-->/g, '');
    return [...uncommented.matchAll(/<script\b[^>]*>/g)]
        .map(match => match[0])
        .filter(tag => /\btype="module"/.test(tag))
        .map(tag => /\bsrc="([^"]+)"/.exec(tag)?.[1])
        .filter(Boolean)
        .map(source => path.posix.normalize(source.split(/[?#]/)[0]).replace(/^\/+/, ''));
}

function resolveSpecifier(from, specifier) {
    const clean = specifier.split(/[?#]/)[0];
    if (clean.startsWith('./') || clean.startsWith('../')) {
        return path.posix.join(path.posix.dirname(from), clean);
    }
    if (clean.startsWith('/')) {
        return path.posix.normalize(clean).replace(/^\/+/, '');
    }
    return null;
}

function declarePattern(declared, pattern, kind) {
    if (!pattern) return;
    if (pattern.type === 'Identifier') declared.set(pattern.name, kind);
    else if (pattern.type === 'ObjectPattern') pattern.properties.forEach(property => declarePattern(declared, property.value ?? property.argument, kind));
    else if (pattern.type === 'ArrayPattern') pattern.elements.forEach(element => declarePattern(declared, element, kind));
    else if (pattern.type === 'AssignmentPattern') declarePattern(declared, pattern.left, kind);
    else if (pattern.type === 'RestElement') declarePattern(declared, pattern.argument, kind);
}

function parseModule(file, source) {
    const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, locations: true });
    const info = {
        file,
        imports: [],
        bindings: new Map(),
        declared: new Map(),
        exported: new Map(),
        reexports: new Map(),
        stars: [],
        reads: [],
        hasTopLevelAwait: false,
    };
    const addImport = specifier => {
        const target = resolveSpecifier(file, specifier);
        if (target && !info.imports.includes(target)) info.imports.push(target);
        return target;
    };

    for (const node of ast.body) {
        const isNamedExport = node.type === 'ExportNamedDeclaration';
        const declaration = isNamedExport ? node.declaration : node;
        if (declaration?.type === 'VariableDeclaration') {
            declaration.declarations.forEach(item => {
                declarePattern(info.declared, item.id, declaration.kind);
                if (isNamedExport) declarePattern(info.exported, item.id, declaration.kind);
            });
        } else if (declaration?.type === 'ClassDeclaration' && declaration.id) {
            info.declared.set(declaration.id.name, 'class');
            if (isNamedExport) info.exported.set(declaration.id.name, 'class');
        } else if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
            info.declared.set(declaration.id.name, 'function');
            if (isNamedExport) info.exported.set(declaration.id.name, 'function');
        }
        if (node.type === 'ImportDeclaration') {
            const target = addImport(String(node.source.value));
            if (target) {
                for (const specifier of node.specifiers) {
                    const imported = specifier.type === 'ImportSpecifier'
                        ? specifier.imported.name ?? specifier.imported.value
                        : specifier.type === 'ImportDefaultSpecifier' ? 'default' : '*';
                    info.bindings.set(specifier.local.name, { from: target, name: imported });
                }
            }
        } else if (node.type === 'ExportNamedDeclaration' && node.source) {
            const target = addImport(String(node.source.value));
            if (target) {
                for (const specifier of node.specifiers) {
                    info.reexports.set(specifier.exported.name ?? specifier.exported.value, {
                        from: target,
                        name: specifier.local.name ?? specifier.local.value,
                    });
                }
            }
        } else if (node.type === 'ExportAllDeclaration' && node.source) {
            const target = addImport(String(node.source.value));
            if (target) {
                if (node.exported) {
                    info.reexports.set(node.exported.name ?? node.exported.value, { from: target, name: '*' });
                } else {
                    info.stars.push(target);
                }
            }
        } else if (node.type === 'ExportNamedDeclaration' && !node.source && !node.declaration) {
            for (const specifier of node.specifiers) {
                info.reexports.set(specifier.exported.name ?? specifier.exported.value, { local: specifier.local.name ?? specifier.local.value });
            }
        } else if (node.type === 'ExportDefaultDeclaration') {
            if (node.declaration?.type === 'ClassDeclaration' || node.declaration?.type === 'FunctionDeclaration') {
                const kind = node.declaration.type === 'ClassDeclaration' ? 'class' : 'function';
                if (node.declaration.id) {
                    info.declared.set(node.declaration.id.name, kind);
                }
                info.exported.set('default', kind);
            } else {
                info.exported.set('default', 'const');
            }
        }
    }

    // A function that the module body calls at once is not followed. This guard checks direct body reads only.
    // `shadowed` holds the names that a block around the node declares itself: such a name is not the import.
    const blockNames = (statements) => {
        const names = new Map();
        for (const statement of statements ?? []) {
            if (statement?.type === 'VariableDeclaration' && statement.kind !== 'var') {
                statement.declarations.forEach(item => declarePattern(names, item.id, statement.kind));
            } else if ((statement?.type === 'ClassDeclaration' || statement?.type === 'FunctionDeclaration') && statement.id) {
                names.set(statement.id.name, 'local');
            }
        }
        return [...names.keys()];
    };
    const visit = (node, shadowed) => {
        if (!node || typeof node.type !== 'string') return;
        if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ImportDeclaration', 'ExportAllDeclaration', 'MetaProperty', 'BreakStatement', 'ContinueStatement'].includes(node.type)) return;
        if (node.type === 'LabeledStatement') {
            visit(node.body, shadowed);
            return;
        }
        if (node.type === 'ExportNamedDeclaration') {
            if (node.declaration) visit(node.declaration, shadowed);
            return;
        }
        if (node.type === 'ExportDefaultDeclaration') {
            visit(node.declaration, shadowed);
            return;
        }
        if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
            visit(node.superClass, shadowed);
            for (const member of node.body.body) {
                if (member.computed) visit(member.key, shadowed);
                if (member.type === 'StaticBlock') member.body.forEach(statement => visit(statement, new Set([...shadowed, ...blockNames(member.body)])));
                else if (member.type === 'PropertyDefinition' && member.static) visit(member.value, shadowed);
            }
            return;
        }
        if (node.type === 'BlockStatement' || node.type === 'SwitchCase') {
            const inner = new Set([...shadowed, ...blockNames(node.body ?? node.consequent)]);
            if (node.type === 'SwitchCase') visit(node.test, shadowed);
            (node.body ?? node.consequent).forEach(statement => visit(statement, inner));
            return;
        }
        if (node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
            if (node.type === 'ForOfStatement' && node.await) info.hasTopLevelAwait = true;
            const inner = new Set([...shadowed, ...blockNames([node.init ?? node.left])]);
            for (const part of [node.init, node.left, node.right, node.test, node.update, node.body]) visit(part, inner);
            return;
        }
        if (node.type === 'CatchClause') {
            const names = new Map();
            declarePattern(names, node.param, 'let');
            visit(node.body, new Set([...shadowed, ...names.keys()]));
            return;
        }
        if (node.type === 'AwaitExpression') info.hasTopLevelAwait = true;
        if (node.type === 'MemberExpression') {
            const namespace = node.object.type === 'Identifier' && !shadowed.has(node.object.name) ? info.bindings.get(node.object.name) : null;
            if (namespace?.name === '*') {
                // A read of one export through a namespace import throws like a read of the named import.
                const name = node.computed ? (node.property.type === 'Literal' ? String(node.property.value) : null) : node.property.name;
                if (name !== null) info.reads.push({ name: `${node.object.name}.${name}`, line: node.loc.start.line, binding: { from: namespace.from, name } });
                if (node.computed) visit(node.property, shadowed);
                return;
            }
            visit(node.object, shadowed);
            if (node.computed) visit(node.property, shadowed);
            return;
        }
        if (node.type === 'Property') {
            if (node.computed) visit(node.key, shadowed);
            if (node.kind !== 'get' && node.kind !== 'set') visit(node.value, shadowed);
            return;
        }
        for (const [key, value] of Object.entries(node)) {
            if (key === 'loc' || key === 'type') continue;
            if (Array.isArray(value)) value.forEach(item => visit(item, shadowed));
            else if (value && typeof value === 'object') visit(value, shadowed);
        }
        if (node.type === 'Identifier' && info.bindings.has(node.name) && !shadowed.has(node.name)) {
            info.reads.push({ name: node.name, line: node.loc.start.line, binding: info.bindings.get(node.name) });
        }
    };
    ast.body.forEach(node => visit(node, new Set()));
    return info;
}

function analyze(entries, readSource) {
    const modules = new Map();
    const status = new Map();
    const order = [];
    const load = file => {
        if (modules.has(file)) return modules.get(file);
        const source = readSource(file);
        const info = source === undefined ? { file, imports: [], bindings: new Map(), declared: new Map(), exported: new Map(), reexports: new Map(), stars: [], reads: [], hasTopLevelAwait: false, missing: true } : parseModule(file, source);
        modules.set(file, info);
        return info;
    };
    const evaluate = file => {
        if (status.has(file)) return;
        status.set(file, 'running');
        const info = load(file);
        info.imports.forEach(evaluate);
        status.set(file, 'done');
        order.push(file);
    };
    entries.forEach(evaluate);
    const position = new Map(order.map((file, index) => [file, index]));
    const origin = (file, name, seen = new Set()) => {
        const key = `${file}\n${name}`;
        if (seen.has(key)) return null;
        seen.add(key);
        const info = modules.get(file);
        if (!info || info.missing) return null;
        if (info.exported.has(name)) return { file, kind: info.exported.get(name) };
        const reexport = info.reexports.get(name);
        if (reexport?.from) return reexport.name === '*' ? null : origin(reexport.from, reexport.name, seen);
        if (reexport?.local) {
            if (info.declared.has(reexport.local)) return { file, kind: info.declared.get(reexport.local) };
            if (info.bindings.has(reexport.local)) {
                const binding = info.bindings.get(reexport.local);
                return origin(binding.from, binding.name, seen);
            }
            return null;
        }
        if (name !== 'default') {
            for (const star of info.stars) {
                const found = origin(star, name, seen);
                if (found) return found;
            }
        }
        return null;
    };
    const earlyReads = [];
    for (const file of order) {
        const info = modules.get(file);
        for (const read of info.reads) {
            const source = read.binding.name === '*' ? null : origin(read.binding.from, read.binding.name);
            if (!source || !['const', 'let', 'class'].includes(source.kind)) continue;
            if (position.get(source.file) > position.get(file)) {
                earlyReads.push({
                    file,
                    line: read.line,
                    name: read.name,
                    declaringFile: source.file,
                    message: `${file}:${read.line} reads ${read.name} while it loads, but ${source.file} declares it (${source.kind}) and its body loads later. The import order of the modules in the cycle around script.js decides which body runs first; restore the import that was removed or reordered, or move the read into a function that runs after start-up.`,
                });
            }
        }
    }
    const importers = new Map();
    for (const [file, info] of modules) {
        for (const target of info.imports) {
            if (!importers.has(target)) importers.set(target, []);
            importers.get(target).push(file);
        }
    }
    // A module with a top-level await suspends, and the modules that import it then run in an order that this depth-first
    // walk does not give. Such a module is a problem only when an application module imports it.
    const topLevelAwaitProblems = order
        .filter(file => modules.get(file).hasTopLevelAwait && importers.has(file))
        .map(file => `${file} has top-level await and is imported by application modules (${importers.get(file).join(', ')}). The startup order guard cannot model that module graph.`);
    return { modules, order, earlyReads, topLevelAwaitProblems };
}

function realTreeAnalysis() {
    const publicRoot = path.join(repoRoot, 'public');
    const html = fs.readFileSync(path.join(publicRoot, 'index.html'), 'utf8');
    return analyze(moduleEntries(html), file => {
        const fullPath = path.join(publicRoot, file);
        return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : undefined;
    });
}

describe('the rules of the start-up evaluation-order guard', () => {
    const analysisOf = (sources, entries) => analyze(entries, file => sources[file]);

    test('a cycle that reads a later module const is reported with the load-order action', () => {
        const analysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export const a = 1;',
            'b.js': 'import { a } from \'./a.js\'; export const b = a;',
        }, ['a.js']);

        expect(analysis.earlyReads).toEqual([expect.objectContaining({ file: 'b.js', name: 'a', declaringFile: 'a.js' })]);
        expect(analysis.earlyReads[0].message).toContain('restore the import that was removed or reordered');
    });

    test('a read inside a function is not a body read', () => {
        const analysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export const a = () => b;',
            'b.js': 'import { a } from \'./a.js\'; export const b = () => a;',
        }, ['a.js']);

        expect(analysis.earlyReads).toEqual([]);
    });

    test('hoisted functions and var declarations are not reported', () => {
        const functionAnalysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export function a() {}',
            'b.js': 'import { a } from \'./a.js\'; export const b = a;',
        }, ['a.js']);
        const varAnalysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export var a = 1;',
            'b.js': 'import { a } from \'./a.js\'; export const b = a;',
        }, ['a.js']);

        expect(functionAnalysis.earlyReads).toEqual([]);
        expect(varAnalysis.earlyReads).toEqual([]);
    });

    test('a class extends expression is a body read', () => {
        const analysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export const a = 1;',
            'b.js': 'import { a } from \'./a.js\'; export class b extends a {}',
        }, ['a.js']);

        expect(analysis.earlyReads).toEqual([expect.objectContaining({ file: 'b.js', name: 'a', declaringFile: 'a.js' })]);
    });

    test('a read of one export through a namespace import is a body read', () => {
        const analysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export const a = 1; export function later() {}',
            'b.js': 'import * as all from \'./a.js\'; export const b = all.a; export const fine = all.later;',
        }, ['a.js']);

        expect(analysis.earlyReads).toEqual([expect.objectContaining({ file: 'b.js', name: 'all.a', declaringFile: 'a.js' })]);
    });

    test('a name that a block declares itself is not the import of the same name', () => {
        const analysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export const a = 1;',
            'b.js': [
                'import { a } from \'./a.js\';',
                'export const b = 2;',
                '{ const a = 3; console.log(a); }',
                'for (const a of [1]) console.log(a);',
                'try { throw new Error(\'x\'); } catch (a) { console.log(a); }',
            ].join('\n'),
        }, ['a.js']);

        expect(analysis.earlyReads).toEqual([]);
    });

    test('a read in a block that does not declare the name is still the import', () => {
        const analysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export const a = 1;',
            'b.js': 'import { a } from \'./a.js\'; export const b = 2; { const other = a; console.log(other); }',
        }, ['a.js']);

        expect(analysis.earlyReads).toEqual([expect.objectContaining({ file: 'b.js', name: 'a' })]);
    });

    test('a re-exported name is traced to its declaring module', () => {
        const analysis = analysisOf({
            'entry.js': 'import \'./declaring.js\';',
            'declaring.js': 'import { a } from \'./reading.js\'; export const value = 1;',
            'reading.js': 'import { b } from \'./reexport.js\'; import \'./declaring.js\'; export const a = b;',
            'reexport.js': 'export { value as b } from \'./declaring.js\';',
        }, ['entry.js']);

        expect(analysis.order).toEqual(['reexport.js', 'reading.js', 'declaring.js', 'entry.js']);
        expect(analysis.earlyReads).toEqual([expect.objectContaining({ file: 'reading.js', name: 'b', declaringFile: 'declaring.js' })]);
    });

    test('the order of entry scripts changes which body runs first', () => {
        const sources = {
            'entry-a.js': 'import \'./b.js\';',
            'entry-c.js': 'import \'./c.js\';',
            'b.js': 'import { c } from \'./c.js\'; export const b = 1;',
            'c.js': 'import { b } from \'./b.js\'; export const c = b;',
        };

        expect(analysisOf(sources, ['entry-a.js', 'entry-c.js']).earlyReads).toHaveLength(1);
        expect(analysisOf(sources, ['entry-c.js', 'entry-a.js']).earlyReads).toEqual([]);
    });

    test('module scripts are read in document order, whatever the order of their attributes, and other scripts are left out', () => {
        const html = [
            '<script src="lib/classic.js" defer></script>',
            '<script type="module" src="scripts/first.js?v=1"></script>',
            '<script src="second.js" type="module"></script>',
            '<script type="module">inline();</script>',
        ].join('\n');

        expect(moduleEntries(html)).toEqual(['scripts/first.js', 'second.js']);
    });

    test('a module imported by two entries runs once', () => {
        const analysis = analysisOf({
            'first.js': 'import \'./shared.js\';',
            'second.js': 'import \'./shared.js\';',
            'shared.js': 'export const value = 1;',
        }, ['first.js', 'second.js']);

        expect(analysis.order).toEqual(['shared.js', 'first.js', 'second.js']);
    });

    test('a top-level await imported by application code is reported', () => {
        const analysis = analysisOf({
            'entry.js': 'import \'./awaited.js\';',
            'awaited.js': 'await Promise.resolve(); export const value = 1;',
        }, ['entry.js']);

        expect(analysis.topLevelAwaitProblems).toEqual([expect.stringContaining('awaited.js has top-level await')]);
    });

    test('a top-level for-await loop is reported as top-level await', () => {
        const analysis = analysisOf({
            'entry.js': 'import \'./awaited.js\';',
            'awaited.js': 'for await (const item of []) { void item; } export const value = 1;',
        }, ['entry.js']);

        expect(analysis.topLevelAwaitProblems).toEqual([expect.stringContaining('awaited.js has top-level await')]);
    });

    test('default expression exports are treated as lexical bindings', () => {
        const analysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export default { value: 1 };',
            'b.js': 'import a from \'./a.js\'; export const b = a;',
        }, ['a.js']);

        expect(analysis.earlyReads).toEqual([expect.objectContaining({ file: 'b.js', name: 'a', declaringFile: 'a.js' })]);
    });

    test('unexported declarations do not match namespace reads or shadow export-star re-exports', () => {
        const analysis = analysisOf({
            'entry.js': 'import \'./reexporter.js\';',
            'source.js': 'export const shared = 1;',
            'reexporter.js': 'import { reader } from \'./reader.js\'; export * from \'./source.js\'; const internal = 2; const shared = 3; void internal; void shared;',
            'reader.js': 'import * as mod from \'./reexporter.js\'; export const reader = [mod.internal, mod.shared];',
        }, ['entry.js']);

        expect(analysis.earlyReads).toEqual([expect.objectContaining({ file: 'reader.js', name: 'mod.shared', declaringFile: 'source.js' })]);
    });

    test('import.meta and statement labels are not treated as reads of imported bindings', () => {
        const analysis = analysisOf({
            'a.js': 'import { b } from \'./b.js\'; export const meta = 1; export const done = 2;',
            'b.js': 'import { meta, done } from \'./a.js\'; export const b = import.meta.url; done: { break done; }',
        }, ['a.js']);

        expect(analysis.earlyReads).toEqual([]);
    });

    test('commented-out module scripts are ignored and leading slashes or dot-slashes are normalized', () => {
        const html = [
            '<!-- <script type="module" src="scripts/ignored.js"></script> -->',
            '<script type="module" src="./scripts/first.js?v=1#hash"></script>',
            '<script type="module" src="/scripts/second.js"></script>',
        ].join('\n');

        expect(moduleEntries(html)).toEqual(['scripts/first.js', 'scripts/second.js']);
    });
});

describe('the start-up evaluation-order guard on the real tree', () => {
    test('no imported binding is read before its declaring body runs', () => {
        const analysis = realTreeAnalysis();

        // An empty order would pass every check below, so first make sure that the walk reached the application.
        expect(analysis.order).toEqual(expect.arrayContaining(['script.js', 'scripts/i18n.js', 'scripts/power-user.js', 'scripts/sillybunny-tabs.js']));
        expect(analysis.topLevelAwaitProblems).toEqual([]);
        expect(analysis.earlyReads).toEqual([]);
    });
});
