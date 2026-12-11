#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, '..');

// Ratchet budgets: lower ceilings as cleanup lands, and never raise them without a review note explaining why.
// Only active `will-change` and `backdrop-filter` / `-webkit-backdrop-filter` declarations in fork CSS count
// (resets such as `auto`, `none`, and CSS-wide keywords are excluded), and a rule with a `-webkit-` companion counts as two.
export const FRONTEND_BUDGETS = Object.freeze({
    blockingStylesheetCount: 16,
    blockingStylesheetBytes: 1024 * 1024,
    widthMediaStylesheetCount: 4,
    widthMediaStylesheetBytes: 125 * 1024,
    importedStylesheetCount: 19,
    importedStylesheetBytes: 160 * 1024,
    startupScriptCount: 26,
    startupScriptBytes: 3_600 * 1024,
    extensionLargeAssetBytes: 2_250 * 1024,
    forkWillChangeCount: 2,
    forkBackdropFilterCount: 4,
});

// Local user CSS is intentionally gitignored and may be absent in CI.
const OPTIONAL_PUBLIC_ASSETS = new Set([
    'css/user.css',
]);

const NORMALIZED_TEXT_ASSET_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.map', '.mjs', '.svg', '.txt']);

const LARGE_EXTENSION_ASSETS = Object.freeze([
    'scripts/extensions/tts/lib/kokoro.web.js',
    'scripts/extensions/gallery/jquery.nanogallery2.min.js',
    'scripts/extensions/sillybunny-debugger/lib/eruda.js',
]);

function stripQuery(value) {
    return String(value).split(/[?#]/)[0];
}

function getAttribute(tag, name) {
    const match = tag.match(new RegExp(`\\s${name}=(["'])(.*?)\\1`, 'i'));
    return match?.[2] ?? '';
}

export function stripCssComments(cssSource) {
    return String(cssSource ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
}

export function formatBytes(bytes) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
}

const WILL_CHANGE_RESET_VALUE_RE = /^(?:auto|initial|unset|revert|revert-layer)(?:\s*!\s*important)?$/i;
const BACKDROP_FILTER_RESET_VALUE_RE = /^(?:none|initial|unset|revert|revert-layer)(?:\s*!\s*important)?$/i;
const EMPTY_DECLARATION_VALUE_RE = /^(?:!\s*important)?$/i;
// Match declaration starts after `{`, `}`, `;`, or start-of-input so `@supports (backdrop-filter: ...)` and custom properties do not count.
const FORK_CSS_HAZARD_DECL_RE = /(?:^|[{};])\s*((?:-webkit-)?backdrop-filter|will-change)\s*:\s*([^;{}]*)/gi;
// Strip comments and mask both quote styles in one left-to-right pass so quotes inside strings, `/*` in strings, and escaped newlines stay scoped.
const CSS_COMMENT_OR_STRING_RE = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g;

function sanitizeCssForHazardScan(cssSource) {
    return String(cssSource ?? '').replace(
        CSS_COMMENT_OR_STRING_RE,
        token => (token.startsWith('/*') ? ' ' : `${token[0]}${token[0]}`),
    );
}

export function countForkCssHazards(publicRoot) {
    const cssDir = path.join(publicRoot, 'css');
    if (!fs.existsSync(cssDir)) {
        return { willChange: 0, backdropFilter: 0, files: [] };
    }

    let willChange = 0;
    let backdropFilter = 0;
    const files = [];

    for (const fileName of fs.readdirSync(cssDir).filter(name => name.startsWith('sillybunny-') && name.endsWith('.css')).sort()) {
        const source = sanitizeCssForHazardScan(fs.readFileSync(path.join(cssDir, fileName), 'utf8'));
        let fileWillChange = 0;
        let fileBackdropFilter = 0;

        for (const match of source.matchAll(FORK_CSS_HAZARD_DECL_RE)) {
            const property = match[1].toLowerCase();
            const normalizedValue = match[2].replace(/\s+/g, ' ').trim();
            if (EMPTY_DECLARATION_VALUE_RE.test(normalizedValue)) {
                continue;
            }
            if (property === 'will-change') {
                if (!WILL_CHANGE_RESET_VALUE_RE.test(normalizedValue)) {
                    fileWillChange += 1;
                }
            } else if (!BACKDROP_FILTER_RESET_VALUE_RE.test(normalizedValue)) {
                fileBackdropFilter += 1;
            }
        }

        willChange += fileWillChange;
        backdropFilter += fileBackdropFilter;
        if (fileWillChange > 0 || fileBackdropFilter > 0) {
            files.push({ file: fileName, willChange: fileWillChange, backdropFilter: fileBackdropFilter });
        }
    }

    return { willChange, backdropFilter, files };
}

export function collectFrontendAssetSnapshot(repoRoot = defaultRepoRoot) {
    const publicRoot = path.join(repoRoot, 'public');
    const indexPath = path.join(publicRoot, 'index.html');
    const indexHtml = fs.readFileSync(indexPath, 'utf8');
    const errors = [];

    function getPublicFileSize(url) {
        const cleanUrl = stripQuery(url).replace(/^\/+/, '');
        const filePath = path.resolve(publicRoot, cleanUrl);
        const isPublicPath = filePath === publicRoot || filePath.startsWith(`${publicRoot}${path.sep}`);

        if (!isPublicPath) {
            errors.push(`Asset path escapes public directory: ${url}`);
            return 0;
        }

        if (!fs.existsSync(filePath)) {
            if (OPTIONAL_PUBLIC_ASSETS.has(cleanUrl)) {
                return 0;
            }

            errors.push(`Referenced asset is missing: ${url}`);
            return 0;
        }

        if (NORMALIZED_TEXT_ASSET_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
            const source = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
            return Buffer.byteLength(source, 'utf8');
        }

        return fs.statSync(filePath).size;
    }

    // A sheet that style.css imports is fetched only after style.css arrives and blocks rendering.
    function collectImportedStylesheets(cssUrl, seen = new Set()) {
        const cssPath = path.resolve(publicRoot, stripQuery(cssUrl).replace(/^\/+/, ''));
        if (!cssPath.startsWith(`${publicRoot}${path.sep}`) || !fs.existsSync(cssPath)) {
            return [];
        }
        const source = stripCssComments(fs.readFileSync(cssPath, 'utf8'));
        const imports = [];
        for (const match of source.matchAll(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1/gi)) {
            const target = stripQuery(match[2]);
            if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(target) || target.startsWith('data:')) {
                continue;
            }
            const resolvedPath = target.startsWith('/')
                ? path.resolve(publicRoot, target.replace(/^\/+/, ''))
                : path.resolve(path.dirname(cssPath), target);
            const resolved = path.relative(publicRoot, resolvedPath).split(path.sep).join('/');
            if (seen.has(resolved)) {
                continue;
            }
            seen.add(resolved);
            imports.push({ href: resolved, size: getPublicFileSize(resolved) });
            imports.push(...collectImportedStylesheets(resolved, seen));
        }
        return imports;
    }

    const linkTags = Array.from(indexHtml.matchAll(/<link\b[^>]*>/gi)).map(match => match[0]);

    const blockingStylesheets = linkTags
        .filter(tag => /\brel=(["'])stylesheet\1/i.test(tag))
        .filter(tag => {
            const media = getAttribute(tag, 'media');
            return !media || media === 'all' || media === 'screen';
        })
        .map(tag => ({
            href: getAttribute(tag, 'href'),
            size: getPublicFileSize(getAttribute(tag, 'href')),
        }))
        .filter(asset => asset.href);

    const widthMediaStylesheets = linkTags
        .filter(tag => /\brel=(["'])stylesheet\1/i.test(tag))
        .filter(tag => /\bwidth\b/i.test(getAttribute(tag, 'media')))
        .map(tag => ({
            href: getAttribute(tag, 'href'),
            size: getPublicFileSize(getAttribute(tag, 'href')),
        }))
        .filter(asset => asset.href);

    const importedStylesheetSeen = new Set();
    const importedStylesheets = blockingStylesheets
        .filter(asset => stripQuery(asset.href).endsWith('.css'))
        .flatMap(asset => collectImportedStylesheets(asset.href, importedStylesheetSeen));

    const startupScripts = Array.from(indexHtml.matchAll(/<script\b[^>]*>/gi))
        .map(match => match[0])
        .map(tag => ({
            src: getAttribute(tag, 'src'),
            size: getPublicFileSize(getAttribute(tag, 'src')),
        }))
        .filter(asset => asset.src);

    const largeExtensionAssets = LARGE_EXTENSION_ASSETS.map(asset => ({
        asset,
        size: getPublicFileSize(asset),
    }));

    const forkCssHazards = countForkCssHazards(publicRoot);

    return {
        errors,
        blockingStylesheets,
        blockingStylesheetBytes: blockingStylesheets.reduce((total, asset) => total + asset.size, 0),
        widthMediaStylesheets,
        widthMediaStylesheetBytes: widthMediaStylesheets.reduce((total, asset) => total + asset.size, 0),
        importedStylesheets,
        importedStylesheetBytes: importedStylesheets.reduce((total, asset) => total + asset.size, 0),
        startupScripts,
        startupScriptBytes: startupScripts.reduce((total, asset) => total + asset.size, 0),
        largeExtensionAssets,
        forkCssHazards,
    };
}

// Appended to every budget failure so that a contributor who meets one knows what the options are.
const BUDGET_RULE = 'To change a budget, edit FRONTEND_BUDGETS in scripts/check-frontend-budgets.js: lower budgets as cleanup PRs land, and never raise one without a review note explaining the regression.';

function listHazardFiles(forkCssHazards, key) {
    const carriers = (forkCssHazards?.files ?? []).filter(entry => entry[key] > 0);
    return carriers.length > 0 ? ` Found in: ${carriers.map(entry => `${entry.file} (${entry[key]})`).join(', ')}.` : '';
}

export function evaluateFrontendBudgets(snapshot, budgets = FRONTEND_BUDGETS) {
    const failures = [...(snapshot.errors ?? [])];
    const over = message => failures.push(`${message} ${BUDGET_RULE}`);

    if (snapshot.blockingStylesheets.length > budgets.blockingStylesheetCount) {
        over(`Blocking stylesheet count ${snapshot.blockingStylesheets.length} exceeds budget ${budgets.blockingStylesheetCount}.`);
    }
    if (snapshot.blockingStylesheetBytes > budgets.blockingStylesheetBytes) {
        over(`Blocking stylesheet bytes ${formatBytes(snapshot.blockingStylesheetBytes)} exceed budget ${formatBytes(budgets.blockingStylesheetBytes)}.`);
    }
    if (snapshot.widthMediaStylesheets.length > budgets.widthMediaStylesheetCount) {
        over(`Width-media stylesheet count ${snapshot.widthMediaStylesheets.length} exceeds budget ${budgets.widthMediaStylesheetCount}.`);
    }
    if (snapshot.widthMediaStylesheetBytes > budgets.widthMediaStylesheetBytes) {
        over(`Width-media stylesheet bytes ${formatBytes(snapshot.widthMediaStylesheetBytes)} exceed budget ${formatBytes(budgets.widthMediaStylesheetBytes)}.`);
    }
    if (snapshot.importedStylesheets.length > budgets.importedStylesheetCount) {
        over(`Imported stylesheet count ${snapshot.importedStylesheets.length} exceeds budget ${budgets.importedStylesheetCount}.`);
    }
    if (snapshot.importedStylesheetBytes > budgets.importedStylesheetBytes) {
        over(`Imported stylesheet bytes ${formatBytes(snapshot.importedStylesheetBytes)} exceed budget ${formatBytes(budgets.importedStylesheetBytes)}.`);
    }
    if (snapshot.startupScripts.length > budgets.startupScriptCount) {
        over(`Startup script count ${snapshot.startupScripts.length} exceeds budget ${budgets.startupScriptCount}.`);
    }
    if (snapshot.startupScriptBytes > budgets.startupScriptBytes) {
        over(`Startup script bytes ${formatBytes(snapshot.startupScriptBytes)} exceed budget ${formatBytes(budgets.startupScriptBytes)}.`);
    }
    if ((snapshot.forkCssHazards?.willChange ?? 0) > budgets.forkWillChangeCount) {
        over(`Fork CSS will-change declarations ${snapshot.forkCssHazards.willChange} exceed budget ${budgets.forkWillChangeCount}; only active declarations count (resets such as \`auto\` are excluded).${listHazardFiles(snapshot.forkCssHazards, 'willChange')}`);
    }
    if ((snapshot.forkCssHazards?.backdropFilter ?? 0) > budgets.forkBackdropFilterCount) {
        over(`Fork CSS backdrop-filter declarations ${snapshot.forkCssHazards.backdropFilter} exceed budget ${budgets.forkBackdropFilterCount}; a rule that declares backdrop-filter and its -webkit- companion counts as two, and resets such as \`none\` are excluded.${listHazardFiles(snapshot.forkCssHazards, 'backdropFilter')}`);
    }
    for (const { asset, size } of snapshot.largeExtensionAssets ?? []) {
        if (size > budgets.extensionLargeAssetBytes) {
            over(`${asset} is ${formatBytes(size)}, above budget ${formatBytes(budgets.extensionLargeAssetBytes)}.`);
        }
    }

    return failures;
}

export function run(repoRoot = defaultRepoRoot, budgets = FRONTEND_BUDGETS) {
    const snapshot = collectFrontendAssetSnapshot(repoRoot);
    const failures = evaluateFrontendBudgets(snapshot, budgets);

    console.log(`Blocking stylesheets: ${snapshot.blockingStylesheets.length}, ${formatBytes(snapshot.blockingStylesheetBytes)}`);
    console.log(`Width-media stylesheets: ${snapshot.widthMediaStylesheets.length}, ${formatBytes(snapshot.widthMediaStylesheetBytes)}`);
    console.log(`Imported stylesheets: ${snapshot.importedStylesheets.length}, ${formatBytes(snapshot.importedStylesheetBytes)}`);
    console.log(`Startup scripts: ${snapshot.startupScripts.length}, ${formatBytes(snapshot.startupScriptBytes)}`);
    console.log(`Fork CSS hazards: will-change=${snapshot.forkCssHazards.willChange}, backdrop-filter=${snapshot.forkCssHazards.backdropFilter}`);
    for (const { asset, size } of snapshot.largeExtensionAssets) {
        console.log(`${asset}: ${formatBytes(size)}`);
    }

    for (const failure of failures) {
        console.error(failure);
        process.exitCode = 1;
    }

    return { snapshot, failures };
}

/**
 * True when this module is the script that the process was started with. The check compares real paths: `import.meta.url`
 * is always the real path of the file, while `process.argv[1]` keeps a symlink in the path it was given. A guard that
 * answers false for a direct start makes the check print nothing and exit 0, which reads as a pass.
 * @param {string | undefined} entryPath The path the process was started with
 * @param {string} modulePath The real path of this file
 * @param {{ platform?: string, realpath?: (filePath: string) => string }} [options]
 */
export function isDirectRun(entryPath = process.argv[1], modulePath = fileURLToPath(import.meta.url), {
    platform = process.platform,
    realpath = fs.realpathSync,
} = {}) {
    if (!entryPath) {
        return false;
    }

    // Windows file systems ignore case, and the path of a start can differ from the real one in case alone.
    const canonical = filePath => {
        const real = realpath(filePath);
        return platform === 'win32' ? real.toLowerCase() : real;
    };

    // `node scripts/check-frontend-budgets` leaves the file extension off `process.argv[1]`.
    for (const candidate of [entryPath, `${entryPath}.js`]) {
        try {
            if (canonical(candidate) === canonical(modulePath)) {
                return true;
            }
        } catch {
            // A candidate that does not exist cannot be this module.
        }
    }

    return false;
}

if (isDirectRun()) {
    run();
}
