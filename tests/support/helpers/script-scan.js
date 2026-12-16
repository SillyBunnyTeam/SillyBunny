/**
 * A scan of the browser scripts by structure, for the rules that a stylesheet or a page cannot observe: a call, a read or an
 * import that code must route through one helper. A scan parses every script (acorn, as the other scans do), so a comment or a
 * string that names a helper is not a site, and a site is reported with its file, line and enclosing function.
 *
 * The vendored folders are left out: they are not written here and carry their own rules.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

export const ROOT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));

const VENDORED = /(^|\/)(lib|third-party|quick-image-gen|guided-generations|input-history|node_modules|locales)(\/|$)/;
const DEBUGGER_LIB = /(^|\/)sillybunny-debugger\/lib(\/|$)/;

/** Every script of the browser code that this repository writes: `public/script.js` and `public/scripts/**`, vendored code left out. */
export function scriptFiles() {
    const files = ['public/script.js'];
    const visit = directory => {
        for (const entry of readdirSync(path.join(ROOT, directory), { withFileTypes: true })) {
            const relative = `${directory}/${entry.name}`;
            if (VENDORED.test(relative) || DEBUGGER_LIB.test(relative)) continue;
            if (entry.isDirectory()) visit(relative);
            else if (/\.js$/.test(entry.name) && !entry.name.endsWith('.min.js')) files.push(relative);
        }
    };
    visit('public/scripts');
    return files.sort();
}

export const readScript = file => readFileSync(path.join(ROOT, file), 'utf8');

export function parseScript(source) {
    const options = { ecmaVersion: 'latest', locations: true, allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true };
    try {
        return acorn.parse(source, { ...options, sourceType: 'module' });
    } catch {
        return acorn.parse(source, { ...options, sourceType: 'script' });
    }
}

function walk(node, visit, ancestors) {
    if (!node || typeof node.type !== 'string') return;
    visit(node, ancestors);
    ancestors.push(node);
    for (const key of Object.keys(node)) {
        if (key === 'loc') continue;
        const value = node[key];
        if (Array.isArray(value)) value.forEach(child => walk(child, visit, ancestors));
        else if (value && typeof value.type === 'string') walk(value, visit, ancestors);
    }
    ancestors.pop();
}

/** Visits every node of a parsed script, with the nodes above it as the second argument. */
export const walkScript = (ast, visit) => walk(ast, visit, []);

/** The name of the function that holds a node: a declaration, a method, a property or a variable that names the function, `<module>` outside any. */
function enclosingName(ancestors) {
    for (let index = ancestors.length - 1; index >= 0; index--) {
        const node = ancestors[index];
        if (!/^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type)) continue;
        if (node.id?.name) return node.id.name;
        const parent = ancestors[index - 1];
        if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier') return parent.id.name;
        if ((parent?.type === 'MethodDefinition' || parent?.type === 'Property') && !parent.computed && parent.key.type === 'Identifier') return parent.key.name;
        if (parent?.type === 'AssignmentExpression' && parent.left.type === 'MemberExpression' && parent.left.property.type === 'Identifier') return parent.left.property.name;
    }
    return '<module>';
}

/**
 * Every node that `match` accepts, over every script. `match` gets `(node, source, ancestors)` and returns a description or a falsy value.
 * `prefilter` is a regular expression that every file with a site contains, so that the other files are not parsed.
 * `source` replaces the text of the one file in `files`, for a test of a matcher on a snippet.
 * `prepare(ast, source)` runs once per parsed file, and its result is the fourth argument of `match` (a table of the file's constants, say).
 * @returns {{ file: string, line: number, inside: string, text: string }[]}
 */
export function findSites(prefilter, match, { files = scriptFiles(), source: given = null, prepare = () => null } = {}) {
    const sites = [];
    for (const file of files) {
        const source = given ?? readScript(file);
        if (!prefilter.test(source)) continue;
        const ast = parseScript(source);
        const context = prepare(ast, source);
        walk(ast, (node, ancestors) => {
            const text = match(node, source, ancestors, context);
            if (text) sites.push({ file, line: node.loc.start.line, inside: enclosingName(ancestors), text });
        }, []);
    }
    return sites;
}

/**
 * The sites that no allow-list entry covers, as `file:line (inside) text` lines. An entry names a file, and the function that
 * may hold the site (every function of the file when `inside` is left out), with the reason it is legitimate. The entries that cover no site are returned too, so that a list does
 * not keep a site that has gone.
 * @param {{ file: string, line: number, inside: string, text: string }[]} sites
 * @param {{ file: string, inside?: string, reason: string }[]} allowed
 */
export function checkSites(sites, allowed) {
    const covers = (entry, site) => entry.file === site.file && (entry.inside === undefined || entry.inside === site.inside);
    return {
        unlisted: sites.filter(site => !allowed.some(entry => covers(entry, site))).map(site => `${site.file}:${site.line} (${site.inside}) ${site.text}`),
        stale: allowed.filter(entry => !sites.some(site => covers(entry, site))).map(entry => `${entry.file} (${entry.inside ?? 'any function'})`),
    };
}
